// Demo step (≥24h after demo:release-v2): the Owner approves the pending v2 request; the site changes.
// Uses the SDK's inner-outcome check: a mined tx is not a successful one (§2.4).
//   npm run demo:approve
import { encodeApprove, assertInner } from '../src/lib/blox.ts';
import { cfg, A, chain, check, done, cids, readPending, versionOf, currentCid } from './common.ts';

const pending = await readPending(chain.client, cfg);
const target = pending.find((p) => p.newCid === cids.v2 && p.requesterRole === 'GUARD_AGENT') ?? pending.find((p) => p.newCid === cids.v2);
if (!target) { console.log('no pending v2 request'); process.exit(1); }
const wait = target.releaseTime - Math.floor(Date.now() / 1000);
if (wait > 0) { console.log(`time lock not over: ${(wait / 3600).toFixed(1)}h left (releases ${new Date(target.releaseTime * 1000).toISOString()})`); process.exit(1); }
console.log(`site before: ${versionOf(await currentCid())}`);
const r = await assertInner(chain, cfg.vault!, A.owner.address, await chain.send('approve', A.owner, cfg.vault!, encodeApprove(BigInt(target.txId)), { gas: 15_000_000n }));
check(r.ok, `Owner approved tx ${target.txId} (inner ${(r as any).inner})`, r.hash, r.revert);
const after = await currentCid();
check(after === cids.v2, `site is now ${versionOf(after)} via the Universal Resolver`, undefined, `${process.env.IPFS_GATEWAY || 'https://ipfs.io'}/ipfs/${after}`);
done();
