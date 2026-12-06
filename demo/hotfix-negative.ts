// Live proof that the two-key hotfix needs BOTH keys, and that the guard can't use it at all.
//   NAMEVAULT_DIR=demo/instance-adopt npx tsx demo/hotfix-negative.ts
// Each attempt is mined (broadcastRevert) so its revert is visible on Etherscan; each must FAIL.
import { encodeAbiParameters, type Hex } from 'viem';
import { liveChain, txLink } from '../src/lib/chain.ts';
import { actors } from '../src/lib/keys.ts';
import { requestAndApproveExternal, encodeExecuteWithTimeLock, opType } from '../src/lib/blox.ts';
import { resolverAbi, call, dnsEncode, encodeContenthash, universalContenthash } from '../src/lib/ens.ts';
import { loadConfig, sel, HOTFIX_FN, INSTANCE_DIR } from '../src/lib/config.ts';
import { loadReleases } from '../src/lib/config.ts';

const cfg = loadConfig();
if (!cfg.done?.hotfixRoles) throw new Error(`hotfix not enabled in ${INSTANCE_DIR}`);
const A = actors(true);
const chain = await liveChain();
const before = (await universalContenthash(chain, cfg.name)).cid;
// Target: the oldest official release, so an accidental success would be visible.
const target = loadReleases().find((r) => r.cid !== before)!;
const inner = call(resolverAbi, 'setContenthash', [dnsEncode(cfg.name), encodeContenthash(target.cid)]) as Hex;
const hot = { target: cfg.resolver!, selector: sel(HOTFIX_FN.sig) as Hex, params: encodeAbiParameters([{ type: 'bytes[]' }], [[inner]]), operation: HOTFIX_FN.op, gasLimit: 500_000n };
console.log(`hotfix negative tests on ${cfg.name} (instance ${INSTANCE_DIR}); live ${before}\n`);

let bad = 0;
const expectFail = (label: string, r: { ok: boolean; hash?: string; revert?: string }) => {
  if (r.ok) bad++;
  console.log(`${r.ok ? '❌ UNEXPECTED SUCCESS' : '✅ reverts'}: ${label}${r.hash ? `\n     ${txLink(r.hash)}` : ''}${r.revert ? `\n     ${r.revert}` : ''}`);
};
expectFail('Owner signs AND submits (one key: Owner lacks EXECUTE)', await requestAndApproveExternal(chain, cfg.vault!, A.owner, A.owner, hot, 'owner alone', { broadcastRevert: true }));
expectFail('Broadcaster signs AND submits (one key: Broadcaster lacks SIGN)', await requestAndApproveExternal(chain, cfg.vault!, A.broadcaster, A.broadcaster, hot, 'broadcaster alone', { broadcastRevert: true }));
expectFail('Guard signs, Broadcaster submits (guard has no hotfix permission)', await requestAndApproveExternal(chain, cfg.vault!, A.guard, A.broadcaster, hot, 'guard signs', { broadcastRevert: true }));
expectFail('Guard requests the hotfix function through the time lock (not registered for it)',
  await chain.send('guard timelock multicall', A.guard, cfg.vault!, encodeExecuteWithTimeLock(cfg.resolver!, hot.selector, hot.params, 500_000n, opType(HOTFIX_FN.op)), { gas: 3_000_000n, broadcastRevert: true }));
const after = (await universalContenthash(chain, cfg.name)).cid;
console.log(`\n${after === before ? '✅' : '❌'} site unchanged: ${after}`);
console.log(bad || after !== before ? '❌ some checks failed' : '✅ all hotfix negative checks passed');
process.exitCode = bad || after !== before ? 1 : 0;
