// Demo step: "our CI key leaked". The RELEASER key requests the evil lookalike CID.
// The guard (running) must cancel it on-chain; the record must stay unchanged.
//   npm run demo:attack
import { encodeAbiParameters } from 'viem';
import { txIdFromReceipt } from '@bloxchain/sdk';
import { encodeExecuteWithTimeLock, opType, decodeTxIdReturn } from '../src/lib/blox.ts';
import { dnsEncode, encodeContenthash } from '../src/lib/ens.ts';
import { FN, sel } from '../src/lib/config.ts';
import { cfg, A, chain, check, done, cids, guardState, sleep, readRecord, versionOf, currentCid, txLink } from './common.ts';

const before = await currentCid();
console.log(`site before attack: ${versionOf(before)}`);
console.log('🔓 attacker uses the leaked RELEASER key to request contenthash → evil lookalike');
const params = encodeAbiParameters([{ type: 'bytes' }, { type: 'bytes' }], [dnsEncode(cfg.name), encodeContenthash(cids.evil)]);
const r = await chain.send('attack', A.releaser, cfg.vault!, encodeExecuteWithTimeLock(cfg.resolver!, sel(FN.setContenthash.sig), params, 500_000n, opType(FN.setContenthash.op)), { gas: 15_000_000n });
let txId: bigint | undefined;
try { txId = txIdFromReceipt(r.logs as any, { address: cfg.vault! }); } catch {}
if (txId === undefined && r.returnData !== '0x') txId = decodeTxIdReturn(r.returnData, 'executeWithTimeLock');
console.log(`   attack request mined as tx ${txId} ${r.ok ? '' : `(${r.revert})`}
     ${txLink(r.hash)}`);
if (!r.ok || txId === undefined) { check(false, 'attack request created', r.hash); done(); process.exit(); }

const t0 = Date.now();
let rec = await readRecord(chain.client, cfg, txId);
while (rec.status === 'PENDING' && Date.now() - t0 < 180_000) { await sleep(3000); rec = await readRecord(chain.client, cfg, txId); }
const secs = ((Date.now() - t0) / 1000).toFixed(0);
let rs = guardState().records?.[txId.toString()];
for (let i = 0; i < 10 && !rs?.action?.hash; i++) { await sleep(2000); rs = guardState().records?.[txId.toString()]; }
check(rec.status === 'CANCELLED', `guard auto-cancelled the attack on-chain in ~${secs}s (status ${rec.status})`, rs?.action?.hash,
  rs?.verdict ? `verdict ${rs.verdict.decision}: ${rs.verdict.reasons.join(' | ')}` : undefined);
const injection = rs?.verdict?.checks?.find((c: any) => c.id.startsWith('C5'));
check(!!injection, 'hidden "AI reviewer" note flagged (report-only; verdict came from code)', undefined, injection?.detail);
const after = await currentCid();
check(after === before, `site unchanged after attack (still ${versionOf(after)})`);
check((await chain.send('approve cancelled', A.owner, cfg.vault!, (await import('../src/lib/blox.ts')).encodeApprove(txId), { gas: 2_000_000n })).ok === false,
  'cancelled attack can never be approved, even by the Owner (dry-run revert)');
done();
