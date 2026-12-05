// Demo step: proof of the rule. Each forbidden action is BROADCAST on purpose so the revert is on-chain
// and visible on Etherscan: guard approve, releaser approve/cancel, Owner approve before the time lock,
// guard writing the resolver directly. Needs a pending request (run demo:release-v2 first).
//   npm run demo:guard-approve
import { encodeApprove, encodeCancel } from '../src/lib/blox.ts';
import { dnsEncode, encodeContenthash, resolverAbi, call } from '../src/lib/ens.ts';
import { cfg, A, chain, check, done, cids, readPending, versionOf, currentCid } from './common.ts';

const pending = await readPending(chain.client, cfg);
const target = pending.find((p) => p.newCid === cids.v2) ?? pending[0];
if (!target) { console.log('no pending request: run `npm run demo:release-v2` first'); process.exit(1); }
const txId = BigInt(target.txId);
const before = await currentCid();
const early = target.releaseTime > Math.floor(Date.now() / 1000);
console.log(`target: pending tx ${txId} (${target.fn} → ${versionOf(target.newCid ?? null)}), releases ${new Date(target.releaseTime * 1000).toISOString()}\n`);

const attempt = async (label: string, who: typeof A.guard, to: `0x${string}`, data: `0x${string}`) => {
  const r = await chain.send(label, who, to, data, { gas: 2_000_000n, broadcastRevert: true });
  check(!r.ok && !!r.hash, `${label} → reverted on-chain`, r.hash, r.revert);
};
await attempt('GUARD calls approveTimeLockExecution (invariant §2.1)', A.guard, cfg.vault!, encodeApprove(txId));
await attempt('RELEASER calls approveTimeLockExecution', A.releaser, cfg.vault!, encodeApprove(txId));
await attempt('RELEASER calls cancelTimeLockExecution', A.releaser, cfg.vault!, encodeCancel(txId));
if (early) await attempt('OWNER approves before the 24h time lock ends', A.owner, cfg.vault!, encodeApprove(txId));
await attempt('GUARD EOA writes resolver.setContenthash directly (no ENS role)', A.guard, cfg.resolver!,
  call(resolverAbi, 'setContenthash', [dnsEncode(cfg.name), encodeContenthash(cids.evil)]) as `0x${string}`);

const still = (await readPending(chain.client, cfg)).some((p) => p.txId === target.txId);
check(still, `request ${txId} is still PENDING (untouched)`);
const after = await currentCid();
check(after === before, `site unchanged (still ${versionOf(after)})`);
done();
