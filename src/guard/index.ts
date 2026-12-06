// NameVault guard: polls the vault, decodes pending records, runs deterministic checks, cancels on
// failure, proposes new official releases, writes AI reports, and serves the API + dashboard.
//   npm run guard               # long-running loop + HTTP on :8787
//   npm run guard -- --once     # one tick, then exit (no HTTP)
import { createServer } from 'node:http';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { encodeAbiParameters, type Hex } from 'viem';
import { txIdFromReceipt } from '@bloxchain/sdk';
import { liveChain, txLink, type Chain } from '../lib/chain.ts';
import { actors } from '../lib/keys.ts';
import { encodeCancel, encodeApprove, encodeExecuteWithTimeLock, decodeTxIdReturn, opType } from '../lib/blox.ts';
import { dnsEncode, encodeContenthash, universalContenthash } from '../lib/ens.ts';
import { loadConfig, FN, sel, ROOT, STATE_PATH, type NVConfig } from '../lib/config.ts';
import { getReleases, githubRepo, githubReleases, type OfficialRelease } from '../lib/releases.ts';
import { fetchBundle } from '../lib/ipfs.ts';
import { readPending, readRecord, type DecodedRecord } from './watcher.ts';
import { verdict, scanBundle, type Verdict } from './checks.ts';
import { buildFacts, writeReport } from './report.ts';
import { runVerify, type Check } from '../verify.ts';

interface Action { kind: 'cancel' | 'none'; ok?: boolean; hash?: string; error?: string; at: string }
interface RecordState { rec: DecodedRecord; firstSeen: string; verdict?: Verdict; verdictLiveCid?: string | null; action?: Action; report?: { markdown: string; source: string; at: string } }
interface GuardState { records: Record<string, RecordState>; proposed: Record<string, { txId?: string; hash?: string; at: string; version: string }>; log: { t: string; msg: string }[] }

const TL_GAS = 15_000_000n;
const INNER_GAS = 500_000n;
const once = process.argv.includes('--once');

const cfg: NVConfig = loadConfig();
const A = actors(true);
if (A.guard.address.toLowerCase() !== cfg.guard.toLowerCase()) throw new Error('GUARD_PRIVATE_KEY does not match the guard in namevault.config.json');
const chain: Chain = await liveChain();
const state: GuardState = existsSync(STATE_PATH) ? JSON.parse(readFileSync(STATE_PATH, 'utf8')) : { records: {}, proposed: {}, log: [] };
const save = () => writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
let currentCid: string | null = null;

function log(msg: string) {
  const t = new Date().toISOString();
  console.log(`[${t.slice(11, 19)}] ${msg}`);
  state.log.push({ t, msg });
  if (state.log.length > 300) state.log.splice(0, state.log.length - 300);
}

async function cancel(rs: RecordState) {
  const txId = BigInt(rs.rec.txId);
  log(`🚨 CANCEL tx ${rs.rec.txId}: ${rs.verdict!.reasons.join(' | ')}`);
  try {
    const r = await chain.send(`cancel ${txId}`, A.guard, cfg.vault!, encodeCancel(txId), { gas: TL_GAS });
    // A mined tx is not a successful one (§2.4): confirm the record itself is CANCELLED.
    const after = await readRecord(chain.client, cfg, txId);
    rs.rec.status = after.status;
    const ok = r.ok && after.status === 'CANCELLED';
    rs.action = { kind: 'cancel', ok, hash: r.hash, error: ok ? undefined : r.revert ?? `status ${after.status}`, at: new Date().toISOString() };
    log(`${ok ? '✅' : '❌'} cancel tx ${rs.rec.txId} → status ${after.status} ${txLink(r.hash)}`);
  } catch (e: any) {
    rs.action = { kind: 'cancel', ok: false, error: e.shortMessage ?? e.message, at: new Date().toISOString() };
    log(`❌ cancel tx ${rs.rec.txId} failed: ${rs.action.error}`);
  }
  save();
}

async function report(rs: RecordState) {
  const action = rs.verdict!.decision === 'CANCEL'
    ? (rs.action?.ok ? `The guard cancelled this request on-chain (${txLink(rs.action.hash)}).` : 'The guard is cancelling this request on-chain.')
    : 'No action: left pending for the Owner, who alone can approve after the time lock.';
  const facts = buildFacts(rs.rec, rs.verdict!, currentCid, cfg.name, action);
  const r = await writeReport(facts);
  rs.report = { ...r, at: new Date().toISOString() };
  log(`📝 report for tx ${rs.rec.txId} (${r.source})`);
  save();
}

async function proposeLatestRelease(pending: DecodedRecord[]) {
  const releases = await getReleases();
  const latest = releases[releases.length - 1];
  if (!latest || latest.cid === currentCid || state.proposed[latest.cid]) return;
  if (latest.hotfix) return; // hotfix releases ship through the two-key path (npm run hotfix), not the time lock
  if (pending.some((p) => p.newCid === latest.cid)) return; // someone already requested it
  const s = await scanBundle(latest.cid, latest.allowedContracts, fetchBundle);
  if (!s.bundle.fetched || s.unknown.length) {
    log(`⚠️  not proposing ${latest.version}: ${!s.bundle.fetched ? s.bundle.error : `unknown addresses ${s.unknown.join(', ')}`}`);
    state.proposed[latest.cid] = { at: new Date().toISOString(), version: latest.version + ' (refused by own checks)' };
    return save();
  }
  log(`📦 new official release ${latest.version}${latest.source === 'github' ? ` (GitHub ${latest.url})` : ''} → ${latest.cid} passes C2/C3 → proposing setContenthash (24h time lock)`);
  const params = encodeAbiParameters([{ type: 'bytes' }, { type: 'bytes' }], [dnsEncode(cfg.name), encodeContenthash(latest.cid)]);
  const r = await chain.send('propose', A.guard, cfg.vault!, encodeExecuteWithTimeLock(cfg.resolver!, sel(FN.setContenthash.sig), params, INNER_GAS, opType(FN.setContenthash.op)), { gas: TL_GAS });
  let txId: bigint | undefined;
  try { txId = txIdFromReceipt(r.logs as any, { address: cfg.vault! }); } catch { /* fall through */ }
  if (txId === undefined && r.returnData !== '0x') txId = decodeTxIdReturn(r.returnData, 'executeWithTimeLock');
  state.proposed[latest.cid] = { txId: txId?.toString(), hash: r.hash, at: new Date().toISOString(), version: latest.version };
  log(`${r.ok ? '✅' : '❌'} proposed ${latest.version} as tx ${txId ?? '?'} ${txLink(r.hash)}${r.ok ? '' : ` (${r.revert})`}`);
  save();
}

let running = false;
let lastReleases: OfficialRelease[] = [];
async function tick() {
  if (running) return;
  running = true;
  try {
    const prevCid = currentCid;
    currentCid = (await universalContenthash(chain, cfg.name)).cid;
    const pending = await readPending(chain.client, cfg);
    const releases = await getReleases();
    lastReleases = releases;
    if (prevCid && currentCid !== prevCid) {
      // Approved time-locked request, or a two-key hotfix (which never shows up as pending).
      const rel = releases.find((r) => r.cid === currentCid);
      log(`${rel ? '🌐' : '🚨'} live site changed: ${prevCid} → ${currentCid} (${rel ? `official release ${rel.version}${rel.hotfix ? ', hotfix' : ''}` : 'NOT an official release'})`);
    }
    for (const rec of pending) {
      let rs = state.records[rec.txId];
      if (!rs) {
        rs = state.records[rec.txId] = { rec, firstSeen: new Date().toISOString() };
        log(`👀 new pending tx ${rec.txId}: ${rec.fn} by ${rec.requesterRole} ${rec.newCid ? `→ ${rec.newCid}` : JSON.stringify(rec.args)}`);
      }
      rs.rec = rec;
      // Re-judge when the live site changed since the verdict (C6 rollback depends on what's live).
      if (!rs.verdict || (rs.verdict.decision === 'ALLOW' && rs.verdictLiveCid !== undefined && rs.verdictLiveCid !== currentCid)) {
        const before = rs.verdict?.decision;
        rs.verdict = await verdict(rec, cfg, releases, fetchBundle, currentCid);
        rs.verdictLiveCid = currentCid;
        log(`⚖️  verdict tx ${rec.txId}: ${rs.verdict.decision}${before ? ` (re-checked: live site changed)` : ''}${rs.verdict.reasons.length ? ' — ' + rs.verdict.reasons.join(' | ') : ''}`);
        if (before && before !== rs.verdict.decision) rs.report = undefined;
        save();
      }
      if (rs.verdictLiveCid === undefined) { rs.verdictLiveCid = currentCid; save(); }
      if (rs.verdict.decision === 'CANCEL' && !rs.action?.ok) await cancel(rs); // decided by code only
      if (!rs.report) await report(rs);
    }
    // Refresh records that left the pending list (approved / cancelled / failed).
    const pendingIds = new Set(pending.map((p) => p.txId));
    for (const rs of Object.values(state.records)) {
      if (rs.rec.status === 'PENDING' && !pendingIds.has(rs.rec.txId)) {
        rs.rec = await readRecord(chain.client, cfg, BigInt(rs.rec.txId));
        log(`ℹ️  tx ${rs.rec.txId} is now ${rs.rec.status}`);
      }
    }
    await proposeLatestRelease(pending);
    save();
  } catch (e: any) {
    log(`⚠️  tick error: ${e.shortMessage ?? e.message}`);
  } finally {
    running = false;
  }
}

// ---------- HTTP API + dashboard ----------
let verifyCache: { at: number; checks: Check[] } | null = null;
async function verifyCached() {
  if (!verifyCache || Date.now() - verifyCache.at > 120_000) {
    try { verifyCache = { at: Date.now(), checks: await runVerify(chain.client, cfg) }; } catch (e: any) { return [{ ok: false, label: `verify failed: ${e.shortMessage ?? e.message}` }]; }
  }
  return verifyCache.checks;
}
function apiRecords() {
  return Object.values(state.records).sort((a, b) => Number(b.rec.txId) - Number(a.rec.txId)).map((rs) => ({
    ...rs, approveCalldata: encodeApprove(BigInt(rs.rec.txId)), cancelCalldata: encodeCancel(BigInt(rs.rec.txId)),
    release: lastReleases.find((r) => r.cid === rs.rec.newCid)?.version ?? null,
  }));
}

function serve() {
  const port = Number(process.env.GUARD_PORT || 8787);
  createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const json = (o: unknown) => { res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); res.end(JSON.stringify(o, (_, v) => (typeof v === 'bigint' ? v.toString() : v))); };
    try {
      if (url.pathname === '/' || url.pathname === '/index.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(readFileSync(resolve(ROOT, 'dashboard/index.html')));
      }
      if (url.pathname === '/api/state') {
        const releases = lastReleases;
        const gh = githubRepo() ? await githubReleases().catch((e: any) => ({ releases: [], errors: [e.message as string] })) : null;
        return json({
          name: cfg.name, vault: cfg.vault, resolver: cfg.resolver, guard: cfg.guard, owner: cfg.owner, releaser: cfg.releaser,
          currentCid, currentRelease: releases.find((r) => r.cid === currentCid)?.version ?? null,
          gateway: process.env.IPFS_GATEWAY || 'https://ipfs.io', now: Math.floor(Date.now() / 1000),
          records: apiRecords(), proposed: state.proposed,
          releases: releases.map((r) => ({ version: r.version, cid: r.cid, source: r.source, url: r.url, author: r.author })),
          github: githubRepo() ? { repo: githubRepo(), errors: gh?.errors ?? [] } : null, log: state.log.slice(-60).reverse(), setupTxs: cfg.txs,
        });
      }
      if (url.pathname === '/api/verify') return json(await verifyCached());
      if (url.pathname === '/pending') return json(apiRecords().filter((r) => r.rec.status === 'PENDING'));
      const m = url.pathname.match(/^\/reports\/(\d+)$/);
      if (m) {
        const rs = state.records[m[1]];
        res.writeHead(rs?.report ? 200 : 404, { 'content-type': 'text/markdown; charset=utf-8' });
        return res.end(rs?.report?.markdown ?? 'no report');
      }
      if (url.pathname === '/site') {
        // Serve a verified copy of a CID's site (stand-in for a gateway when content isn't pinned).
        const b = await fetchBundle(url.searchParams.get('cid') ?? '');
        const want = url.searchParams.get('path') || 'index.html';
        const f = b.ok ? b.files.find((x) => x.path === want) ?? b.files[0] : undefined;
        res.writeHead(f?.text !== undefined ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(f?.text ?? (b.ok ? 'not a text file' : b.error));
      }
      res.writeHead(404); res.end('not found');
    } catch (e: any) {
      res.writeHead(500); res.end(String(e?.message ?? e));
    }
  }).listen(port, () => log(`🌐 dashboard + API on http://localhost:${port}`));
}

log(`🛡️  NameVault guard for ${cfg.name} | vault ${cfg.vault} | guard ${cfg.guard}`);
await tick();
if (!once) {
  serve();
setInterval(tick, Number(process.env.GUARD_POLL_SECONDS || 10) * 1000);
}
