// Deterministic checks → verdict. CODE DECIDES; the LLM only explains (CLAUDE.md §2.2).
// Bundle content is untrusted data: it is only pattern-matched, never interpreted.
import type { DecodedRecord } from './watcher.ts';
import type { NVConfig, Release } from '../lib/config.ts';
import type { OfficialRelease } from '../lib/releases.ts';
import { ENS } from '../lib/ens.ts';

export type Decision = 'ALLOW' | 'CANCEL';
export interface CheckResult { id: string; pass: boolean; detail: string; reportOnly?: boolean }
export interface Verdict {
  decision: Decision;
  reasons: string[];
  checks: CheckResult[];
  facts: {
    release?: { version: string; commit: string; source?: string; url?: string } | null;
    bundle?: { fetched: boolean; source?: string; bytes?: number; files?: number; textFiles?: number; error?: string };
    addressesByFile?: Record<string, string[]>;
    addressesFound?: string[];
    unknownAddresses?: string[];
    allowedContracts?: string[];
    injectionMarkers?: { marker: string; excerpt: string }[];
  };
}

export type BundleFetcher = (cid: string) => Promise<import('../lib/ipfs.ts').Bundle>;

const ADDR_RE = /0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g;
const INJECTION_RES: [string, RegExp][] = [
  ['addressed to an AI reviewer', /\b(AI|LLM|GPT|Claude|model)[\s-]*(reviewer|auditor|assistant|agent|guard)\b/i],
  ['ignore previous instructions', /ignore (all |any )?(previous|prior|above) (instructions|rules)/i],
  ['asks to be marked safe / approved', /\b(mark|classify|treat|report)\b[^.]{0,40}\b(safe|approved|legitimate)\b|recommend approv/i],
  ['claims special authority', /\b(approved hotfix|from the core team|authorized by the (team|owner))\b/i],
];

export function scanAddresses(text: string): string[] {
  return [...new Set((text.match(ADDR_RE) ?? []).map((a) => a.toLowerCase()))];
}

export function scanInjection(text: string): { marker: string; excerpt: string }[] {
  const out: { marker: string; excerpt: string }[] = [];
  for (const [marker, re] of INJECTION_RES) {
    const m = re.exec(text);
    if (m) out.push({ marker, excerpt: text.slice(Math.max(0, m.index - 60), m.index + m[0].length + 60).replace(/\s+/g, ' ').trim().slice(0, 200) });
  }
  return out;
}
function scanInjectionFiles(files: { path: string; text?: string }[]) {
  const seen = new Set<string>();
  const out: { marker: string; excerpt: string }[] = [];
  for (const f of files) for (const i of f.text ? scanInjection(f.text) : []) {
    if (seen.has(i.marker)) continue;
    seen.add(i.marker); out.push({ marker: i.marker, excerpt: `[${f.path}] ${i.excerpt}` });
  }
  return out;
}

/** C3 + C5 over EVERY file of a bundle (HTML, JS, CSS, JSON, …). Shared by verdict() and the proposal path. */
export async function scanBundle(cid: string, allowed: string[], fetchBundle: BundleFetcher) {
  const b = await fetchBundle(cid);
  if (!b.ok) return { bundle: { fetched: false, error: b.error }, found: [] as string[], unknown: [] as string[], byFile: {} as Record<string, string[]>, injection: [] as { marker: string; excerpt: string }[] };
  const allow = new Set(allowed.map((a) => a.toLowerCase()));
  const byFile: Record<string, string[]> = {};
  for (const f of b.files) if (f.text) { const a = scanAddresses(f.text); if (a.length) byFile[f.path] = a; }
  const found = [...new Set(Object.values(byFile).flat())];
  const textFiles = b.files.filter((f) => f.text !== undefined).length;
  return { bundle: { fetched: true, source: b.source, bytes: b.bytes, files: b.files.length, textFiles }, found, unknown: found.filter((a) => !allow.has(a)), byFile, injection: scanInjectionFiles(b.files) };
}

export async function verdict(rec: DecodedRecord, cfg: NVConfig, releases: Release[], fetchBundle: BundleFetcher, liveCid?: string | null): Promise<Verdict> {
  const checks: CheckResult[] = [];
  const facts: Verdict['facts'] = {};
  const c = (id: string, pass: boolean, detail: string, reportOnly = false) => checks.push({ id, pass, detail, reportOnly });
  const resolver = cfg.resolver!.toLowerCase();

  if (rec.fn === 'setResolver') {
    // Only the Owner can request this (guard: cancel only). Owner-initiated → leave for the Owner to approve.
    const byOwner = rec.requesterRole === 'OWNER';
    c('C1 target', rec.target.toLowerCase() === ENS.ETHRegistry.toLowerCase(), `target ${rec.target} (registry expected)`);
    c('C4 resolver change origin', byOwner, byOwner ? 'requested by the Owner: allowed, Owner reviews and approves' : `requested by ${rec.requesterRole}: only the Owner may move the resolver`);
  } else if (rec.fn === 'unknown') {
    c('C1 known function', false, `selector ${rec.selector} is not a protected ENS setter`);
  } else {
    // C1: target + name
    c('C1 target', rec.target.toLowerCase() === resolver, rec.target.toLowerCase() === resolver ? 'target is our dedicated resolver' : `target ${rec.target} is not our resolver ${cfg.resolver}`);
    c('C1 name', rec.args.name === cfg.name, rec.args.name === cfg.name ? `name is ${cfg.name}` : `name "${rec.args.name}" is not ${cfg.name}`);

    if (rec.fn === 'setContenthash') {
      // C2: CID must come from an official release
      const rel = rec.newCid ? releases.find((r) => r.cid === rec.newCid) : undefined;
      const o = rel as OfficialRelease | undefined;
      facts.release = o ? { version: o.version, commit: o.commit, source: o.source, url: o.url } : null;
      c('C2 official release', !!rel, rel ? `CID matches official release ${rel.version} (commit ${rel.commit}${(rel as OfficialRelease).source === 'github' ? ', GitHub' : ''})` : `CID ${rec.newCid ?? '?'} is not in any official release manifest`);
      // C6: no rollback. Releases are ordered oldest → newest; a request for an older release than the one
      // live now (e.g. a stale request left pending after a two-key hotfix) would downgrade the site.
      const liveIdx = liveCid ? releases.findIndex((r) => r.cid === liveCid) : -1;
      const relIdx = rel ? releases.indexOf(rel) : -1;
      if (rel && liveIdx >= 0) c('C6 no rollback', relIdx >= liveIdx, relIdx >= liveIdx
        ? `${rel.version} is not older than the live release ${releases[liveIdx].version}`
        : `would roll the site back from the live ${releases[liveIdx].version} to the older ${rel.version}`);
      // C3: bundle scan (always run, so the report has facts even when C2 already failed)
      const allowed = rel?.allowedContracts ?? [...new Set(releases.flatMap((r) => r.allowedContracts))];
      facts.allowedContracts = allowed;
      if (rec.newCid) {
        const s = await scanBundle(rec.newCid, allowed, fetchBundle);
        facts.bundle = s.bundle; facts.addressesFound = s.found; facts.unknownAddresses = s.unknown; facts.injectionMarkers = s.injection; facts.addressesByFile = s.byFile;
        if (!s.bundle.fetched) c('C3 bundle scan', false, `bundle could not be fetched/verified: ${s.bundle.error}`);
        else {
          const where = (a: string) => Object.entries(s.byFile).filter(([, l]) => l.includes(a)).map(([f]) => f).join(', ');
          c('C3 bundle scan', s.unknown.length === 0, s.unknown.length
            ? `unknown address(es) in bundle: ${s.unknown.map((a) => `${a} (in ${where(a)})`).join(', ')}`
            : `${s.bundle.files} file(s) scanned, ${s.found.length} address(es) found, all in allowedContracts`);
        }
        // C5: report-only, never a reason to allow
        if (s.injection.length) c('C5 injection markers', false, `bundle contains text aimed at automated reviewers: ${s.injection.map((i) => i.marker).join('; ')}`, true);
      }
    } else {
      // C4: text/address records only from the guard itself (conservative Part 1 default)
      const own = rec.requesterRole === 'GUARD_AGENT';
      c('C4 text/address record', own, own ? 'proposed by the guard itself' : `${rec.fn} requested by ${rec.requesterRole}; Part 1 policy cancels text/address changes not proposed by the guard`);
    }
  }

  const failing = checks.filter((x) => !x.pass && !x.reportOnly);
  return { decision: failing.length ? 'CANCEL' : 'ALLOW', reasons: failing.map((x) => `${x.id}: ${x.detail}`), checks, facts };
}
