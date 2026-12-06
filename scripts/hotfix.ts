// Emergency two-key hotfix: switch the site to an official release NOW, without the 24h time lock.
//   npm run hotfix -- --version v3.0.1            # checks + dry run only, sends nothing
//   npm run hotfix -- --version v3.0.1 --yes      # Owner signs, Broadcaster submits
//
// Needs `npm run enable-hotfix` once. Before anything is signed, the guard's own checks run:
// the CID must be an official release (C2) and every file must verify against the CID with no unknown
// contract address (C3). The Owner key signs and the Broadcaster key submits: neither alone can do this.
import { encodeAbiParameters, type Hex } from 'viem';
import { liveChain, txLink, addrLink } from '../src/lib/chain.ts';
import { actors } from '../src/lib/keys.ts';
import { requestAndApproveExternal } from '../src/lib/blox.ts';
import { resolverAbi, call, dnsEncode, encodeContenthash, universalContenthash } from '../src/lib/ens.ts';
import { loadConfig, sel, cmd, HOTFIX_FN, INSTANCE_DIR } from '../src/lib/config.ts';
import { getReleases } from '../src/lib/releases.ts';
import { fetchBundle } from '../src/lib/ipfs.ts';
import { scanBundle } from '../src/guard/checks.ts';

// Returns an exit code; no process.exit() once network handles are open (libuv assertion on Windows).
async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const opt = (k: string) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
  const version = opt('version');
  const send = args.includes('--yes');
  if (!version) { console.log(`usage: ${cmd('hotfix', '--version <official release> [--yes]')}`); return 1; }

  const cfg = loadConfig();
  if (!cfg.done?.hotfixRoles) { console.error(`❌ the hotfix path is not enabled for this name: run ${cmd('enable-hotfix')} first`); return 1; }
  const A = actors(true);
  if (A.owner.address.toLowerCase() !== cfg.owner.toLowerCase()) { console.error('❌ OWNER_PRIVATE_KEY does not match the Owner in namevault.config.json'); return 1; }
  if (A.broadcaster.address.toLowerCase() !== cfg.broadcaster.toLowerCase()) { console.error('❌ BROADCASTER_PRIVATE_KEY does not match the Broadcaster in namevault.config.json'); return 1; }
  const chain = await liveChain();
  console.log(`🚑 hotfix for ${cfg.name} (instance: ${INSTANCE_DIR})`);

  // Same checks the guard applies to a time-locked request.
  const releases = await getReleases();
  const rel = releases.find((r) => r.version === version);
  if (!rel) { console.error(`❌ C2: ${version} is not an official release (known: ${releases.map((r) => r.version).join(', ') || 'none'})`); return 1; }
  console.log(`✅ C2 official release ${rel.version} → ${rel.cid} (${rel.source}${rel.url ? ` ${rel.url}` : ''})`);
  const live = await universalContenthash(chain, cfg.name);
  if (live.cid === rel.cid) { console.log(`ℹ️  ${cfg.name} already serves ${rel.version}; nothing to do`); return 0; }
  const s = await scanBundle(rel.cid, rel.allowedContracts, fetchBundle);
  if (!s.bundle.fetched) { console.error(`❌ C3: bundle could not be fetched and verified: ${s.bundle.error}`); return 1; }
  if (s.unknown.length) { console.error(`❌ C3: unknown address(es) in the bundle: ${s.unknown.join(', ')}`); return 1; }
  console.log(`✅ C3 ${s.bundle.files} file(s) verified against the CID, ${s.found.length} address(es), all allowed`);
  if (s.injection.length) console.log(`⚠️  C5 text aimed at automated reviewers: ${s.injection.map((i) => i.marker).join('; ')}`);

  const inner = call(resolverAbi, 'setContenthash', [dnsEncode(cfg.name), encodeContenthash(rel.cid)]) as Hex;
  const params = encodeAbiParameters([{ type: 'bytes[]' }], [[inner]]);
  console.log(`\nlive now:  ${live.cid ?? 'none'}\nhotfix to: ${rel.cid} (${rel.version})\nvault ${addrLink(cfg.vault!)}  resolver ${addrLink(cfg.resolver!)}`);
  if (!send) { console.log('\ndry run only. Add --yes to have the Owner sign and the Broadcaster submit (takes effect immediately, no 24h wait).'); return 0; }

  const r = await requestAndApproveExternal(chain, cfg.vault!, A.owner, A.broadcaster,
    { target: cfg.resolver!, selector: sel(HOTFIX_FN.sig) as Hex, params, operation: HOTFIX_FN.op, gasLimit: 500_000n },
    `hotfix ${rel.version}`);
  console.log(`${r.ok ? '✅' : '❌'} Owner-signed hotfix submitted by the Broadcaster${r.txId !== undefined ? ` (vault tx #${r.txId}, ${r.inner})` : ''}\n     ${txLink(r.hash)}${r.ok ? '' : `\n     ${r.revert}`}`);
  if (!r.ok) return 1;
  const after = await universalContenthash(chain, cfg.name);
  console.log(`${after.cid === rel.cid ? '✅' : '❌'} Universal Resolver now returns ${after.cid} for ${cfg.name}`);
  return after.cid === rel.cid ? 0 : 1;
}

process.exitCode = await main();
