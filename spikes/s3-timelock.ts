// S3: does the Bloxchain time-lock flow work for an ENSv2 resolver call?
//   npx tsx s3-timelock.ts                 # simulate (crosses the 24h lock by moving block time)
//   npx tsx s3-timelock.ts --live          # real Sepolia: setup + pre-time-lock checks, saves state
//   npx tsx s3-timelock.ts --live --approve  # ≥24h later: owner approves the pending request
//
// Setup (everything S1/S2 learned): fresh BasicAccount vault (1-day lock) → dedicated resolver with
// vault-only roles → name registered to the Owner EOA pointing at the resolver → vault gets
// ROLE_SET_RESOLVER, Owner drops its resolver roles → guard batch (register setContenthash,
// whitelist resolver) → role batches (GUARD_AGENT: request+cancel, RELEASER: request, Owner: approve).
import { makeChain, type SendResult } from '../src/lib/chain.ts';
import { actors } from '../src/lib/keys.ts';
import {
  cloneVault, guardBatch, roleBatch, roleHash, opType, TxAction, TxStatus, TxStatusName, GC_SEL, CORE_ROLE_HASHES,
  encodeExecuteWithTimeLock, encodeApprove, encodeCancel, decodeTxIdReturn, assertInner, getTx, pending, ACCOUNT_ABI,
} from '../src/lib/blox.ts';
import {
  ENS, REG, RES, registryAbi, resolverAbi, registerName, deployResolver, resolverContenthash, universalContenthash,
  dnsEncode, cidFor, encodeContenthash, decodeContenthash, call, read,
} from '../src/lib/ens.ts';
import { encodeAbiParameters, decodeAbiParameters, keccak256, toBytes, type Address, type Hex } from 'viem';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const results: { step: string; ok: boolean }[] = [];
function check(step: string, expect: 'ok' | 'revert', r: { ok: boolean; revert?: string }, extra = '') {
  const pass = expect === 'ok' ? r.ok : !r.ok;
  results.push({ step, ok: pass });
  console.log(`${pass ? '✅' : '❌'} ${step} — expected ${expect}; ${r.ok ? 'succeeded' : r.revert ? 'reverted: ' + r.revert : 'false'}${extra ? ' ' + extra : ''}`);
  return pass;
}
function must(step: string, r: { ok: boolean; revert?: string }, extra = '') {
  if (!check(step, 'ok', r, extra)) throw new Error(`setup step failed: ${step}`);
}

const SIG = 'setContenthash(bytes,bytes)';
const SEL = keccak256(toBytes(SIG)).slice(0, 10) as Hex;
const OP_NAME = 'ENS_SET_CONTENTHASH';
const OP = opType(OP_NAME);
const INNER_GAS = 500_000n;
const TL_GAS = 15_000_000n; // request/approve/cancel; logged as gasUsed below
const STATE = 'state/s3-live.json';

async function main() {
  const chain = await makeChain();
  const live = chain.mode === 'live';
  const A = actors(live);
  if (live && process.argv.includes('--approve')) return approvePhase(chain, A);

  const label = `nvs3${Date.now().toString(36)}`;
  const name = `${label}.eth`;
  const dns = dnsEncode(name);
  const cid = { v1: await cidFor('namevault site v1'), v2: await cidFor('namevault site v2'), evil: await cidFor('evil lookalike') };
  const params = (c: string) => encodeAbiParameters([{ type: 'bytes' }, { type: 'bytes' }], [dns, encodeContenthash(c)]);
  const request = (who: typeof A.guard, c: string, target?: Address) =>
    chain.send(`executeWithTimeLock(${who === A.guard ? 'guard' : 'releaser'})`, who, vault, encodeExecuteWithTimeLock(target ?? resolver, SEL, params(c), INNER_GAS, OP), { gas: TL_GAS });
  const txIdOf = (r: SendResult) => (r.ok && r.returnData !== '0x' ? decodeTxIdReturn(r.returnData, 'executeWithTimeLock') : undefined);

  console.log('\n— setup —');
  const v = await cloneVault(chain, A.owner, A.broadcaster.address, A.recovery, 86400n, BigInt(process.env.VAULT_INDEX ?? (live ? 0 : 7)));
  must('mint vault (BasicFactory, 1-day lock)', v, `→ ${v.vault} (gas ${v.gasUsed})`);
  const vault: Address = v.vault;
  const lock = await chain.client.readContract({ address: vault, abi: ACCOUNT_ABI, functionName: 'getTimeLockPeriodSec', account: A.owner.address } as any) as bigint;
  check('time lock is 86400s', 'ok', { ok: lock === 86400n }, `(${lock})`);

  const vaultBits = RES.ROLE_SET_CONTENTHASH | RES.ROLE_SET_TEXT | RES.ROLE_SET_ADDRESS
    | RES.admin(RES.ROLE_SET_CONTENTHASH) | RES.admin(RES.ROLE_SET_TEXT) | RES.admin(RES.ROLE_SET_ADDRESS) | RES.ROLE_UPGRADE;
  const d = await deployResolver(chain, A.owner, BigInt(Date.now()), [{ account: vault, roleBitmap: vaultBits }], [
    call(resolverAbi, 'setContenthash', [dns, encodeContenthash(cid.v1)]),
    call(resolverAbi, 'setText', [dns, 'namevault', JSON.stringify({ vault, timelockSec: 86400, guard: A.guard.address })]),
  ]);
  must('deploy dedicated resolver (vault-only roles, v1 record)', d, `→ ${d.resolver} (gas ${d.gasUsed})`);
  const resolver: Address = d.resolver;

  const reg = await registerName(chain, A.owner, label, A.owner.address, resolver, console.log);
  must(`register ${name} → resolver`, reg);
  must('Owner grants vault ROLE_SET_RESOLVER', await chain.send('grantRoles', A.owner, ENS.ETHRegistry, call(registryAbi, 'grantRoles', [reg.tokenId!, REG.ROLE_SET_RESOLVER, vault])));
  must('Owner revokes its SET_RESOLVER + admin', await chain.send('revokeRoles', A.owner, ENS.ETHRegistry, call(registryAbi, 'revokeRoles', [reg.tokenId!, REG.ROLE_SET_RESOLVER | REG.ROLE_SET_RESOLVER_ADMIN, A.owner.address])));

  const gb = await guardBatch(chain, vault, A.owner, A.broadcaster, [
    { signature: SIG, operationName: OP_NAME, actions: [TxAction.EXECUTE_TIME_DELAY_REQUEST, TxAction.EXECUTE_TIME_DELAY_APPROVE, TxAction.EXECUTE_TIME_DELAY_CANCEL], target: resolver },
  ]);
  must("guard config batch: register setContenthash [REQUEST,APPROVE,CANCEL] + whitelist resolver", gb, `(gas ${gb.gasUsed}, inner ${(gb as any).inner})`);

  const GUARD = roleHash('GUARD_AGENT'), RELEASER = roleHash('RELEASER'), OWNER = CORE_ROLE_HASHES.OWNER_ROLE as Hex;
  const rb1 = await roleBatch(chain, vault, A.owner, A.broadcaster, [
    { kind: 'create', name: 'GUARD_AGENT', maxWallets: 3n }, { kind: 'wallet', role: GUARD, wallet: A.guard.address },
    { kind: 'create', name: 'RELEASER', maxWallets: 5n }, { kind: 'wallet', role: RELEASER, wallet: A.releaser.address },
  ], 'role batch 1');
  must('role batch 1: create GUARD_AGENT + RELEASER, add wallets', rb1, `(gas ${rb1.gasUsed})`);
  const rb2 = await roleBatch(chain, vault, A.owner, A.broadcaster, [
    // GUARD_AGENT: request + cancel, on the ENS selector and on the two handlers. No approve anywhere.
    { kind: 'grant', role: GUARD, selector: SEL, actions: [TxAction.EXECUTE_TIME_DELAY_REQUEST, TxAction.EXECUTE_TIME_DELAY_CANCEL] },
    { kind: 'grant', role: GUARD, selector: GC_SEL.EXECUTE_WITH_TIMELOCK_SELECTOR as Hex, actions: [TxAction.EXECUTE_TIME_DELAY_REQUEST] },
    { kind: 'grant', role: GUARD, selector: GC_SEL.CANCEL_TIMELOCK_EXECUTION_SELECTOR as Hex, actions: [TxAction.EXECUTE_TIME_DELAY_CANCEL] },
    // RELEASER: request only.
    { kind: 'grant', role: RELEASER, selector: SEL, actions: [TxAction.EXECUTE_TIME_DELAY_REQUEST] },
    { kind: 'grant', role: RELEASER, selector: GC_SEL.EXECUTE_WITH_TIMELOCK_SELECTOR as Hex, actions: [TxAction.EXECUTE_TIME_DELAY_REQUEST] },
    // OWNER: approve + cancel on the ENS selector. The handler grants (approve/cancel/request on
    // the time-lock handlers) are built into a fresh BasicAccount; re-adding them reverts ResourceAlreadyExists.
    { kind: 'grant', role: OWNER, selector: SEL, actions: [TxAction.EXECUTE_TIME_DELAY_APPROVE, TxAction.EXECUTE_TIME_DELAY_CANCEL] },
  ], 'role batch 2');
  must('role batch 2: grants', rb2, `(gas ${rb2.gasUsed})`);

  console.log('\n— flow 1: guard request → guard cancel —');
  const r1 = await request(A.guard, cid.v2);
  const tx1 = txIdOf(r1);
  check('guard executeWithTimeLock', 'ok', r1, `txId ${tx1} (gas ${r1.gasUsed})`);
  if (tx1 !== undefined) {
    // How the guard reads pending requests: it holds a role, so the permissioned views answer.
    const ids = await pending(chain, vault, A.guard.address);
    const rec = await getTx(chain, vault, tx1, A.guard.address);
    const [nameArg, hashArg] = decodeAbiParameters([{ type: 'bytes' }, { type: 'bytes' }], rec.params.executionParams);
    console.log(`   guard sees pending [${ids.join(', ')}]; record ${tx1}: status ${TxStatusName(Number(rec.status))}, requester ${rec.params.requester}, target ${rec.params.target}, selector ${rec.params.executionSelector}, releaseTime ${rec.releaseTime}`);
    console.log(`   decoded params: name ${nameArg} (== dns(${name}) ${nameArg === dns}), contenthash → ${decodeContenthash(hashArg)}`);
    check('guard can list + decode pending', 'ok', { ok: ids.includes(tx1) && nameArg === dns && decodeContenthash(hashArg) === cid.v2 });
    check('outsider (no role) cannot read pending', 'revert', await pending(chain, vault, '0x000000000000000000000000000000000000bEEF').then(() => ({ ok: true }), (e) => ({ ok: false, revert: (e.shortMessage ?? e.message).split('\n')[0] })));
    const c1 = await chain.send('cancel(guard)', A.guard, vault, encodeCancel(tx1), { gas: TL_GAS });
    check('guard cancelTimeLockExecution', 'ok', c1);
    const after = await getTx(chain, vault, tx1, A.guard.address);
    check(`record ${tx1} is CANCELLED`, 'ok', { ok: Number(after.status) === TxStatus.CANCELLED }, `(${TxStatusName(Number(after.status))})`);
  }

  console.log('\n— flow 2: releaser request → nobody but the Owner, after the lock, can approve —');
  const r2 = await request(A.releaser, cid.v2);
  const tx2 = txIdOf(r2);
  check('releaser executeWithTimeLock', 'ok', r2, `txId ${tx2}`);
  if (tx2 === undefined) throw new Error('no txId for flow 2');
  check('guard approveTimeLockExecution (INVARIANT §2.1)', 'revert', await chain.send('approve(guard)', A.guard, vault, encodeApprove(tx2), { gas: TL_GAS }));
  check('releaser approveTimeLockExecution', 'revert', await chain.send('approve(releaser)', A.releaser, vault, encodeApprove(tx2), { gas: TL_GAS }));
  check('releaser cancelTimeLockExecution', 'revert', await chain.send('cancel(releaser)', A.releaser, vault, encodeCancel(tx2), { gas: TL_GAS }));
  check('owner approve BEFORE release time', 'revert', await chain.send('approve(owner, early)', A.owner, vault, encodeApprove(tx2), { gas: TL_GAS }));
  check('broadcaster approve', 'revert', await chain.send('approve(broadcaster)', A.broadcaster, vault, encodeApprove(tx2), { gas: TL_GAS }));
  check('guard EOA calls resolver.setContenthash directly', 'revert', await chain.send('setContenthash(guard)', A.guard, resolver, call(resolverAbi, 'setContenthash', [dns, encodeContenthash(cid.evil)])));
  check('releaser requests a non-whitelisted target', 'revert', await chain.send('executeWithTimeLock(other target)', A.releaser, vault,
    encodeExecuteWithTimeLock(ENS.ETHRegistry, SEL, params(cid.evil), INNER_GAS, OP), { gas: TL_GAS }));
  check('releaser requests setText (not registered)', 'revert', await chain.send('executeWithTimeLock(setText)', A.releaser, vault,
    encodeExecuteWithTimeLock(resolver, keccak256(toBytes('setText(bytes,string,string)')).slice(0, 10) as Hex,
      encodeAbiParameters([{ type: 'bytes' }, { type: 'string' }, { type: 'string' }], [dns, 'url', 'https://evil']), INNER_GAS, opType('ENS_SET_TEXT')), { gas: TL_GAS }));
  check('record unchanged before approval (still v1)', 'ok', { ok: (await resolverContenthash(chain, resolver, name)) === cid.v1 });

  if (live) {
    if (!existsSync('state')) mkdirSync('state');
    writeFileSync(STATE, JSON.stringify({ vault, resolver, name, txId: tx2.toString(), cidV2: cid.v2, cidV1: cid.v1 }, null, 2));
    console.log(`\nlive: saved ${STATE}. Re-run with --live --approve after the release time (≥24h).`);
  } else {
    console.log('\n— crossing the 24h time lock (sim: block time +86 401s) —');
    await chain.advance(86_401n);
    check('guard approve AFTER release time (INVARIANT §2.1)', 'revert', await chain.send('approve(guard, late)', A.guard, vault, encodeApprove(tx2), { gas: TL_GAS }));
    const a = await assertInner(chain, vault, A.owner.address, await chain.send('approve(owner)', A.owner, vault, encodeApprove(tx2), { gas: TL_GAS }));
    check('owner approveTimeLockExecution after release time (inner COMPLETED)', 'ok', a, `(inner ${a.inner}, gas ${a.gasUsed})`);
    check('resolver contenthash is now v2', 'ok', { ok: (await resolverContenthash(chain, resolver, name)) === cid.v2 });
    const ur = await universalContenthash(chain, name);
    check('Universal Resolver returns v2', 'ok', { ok: ur.cid === cid.v2 }, `(${ur.cid})`);
    check('pending list now empty', 'ok', { ok: (await pending(chain, vault, A.guard.address)).length === 0 });
    check('approve twice', 'revert', await chain.send('approve(owner, again)', A.owner, vault, encodeApprove(tx2), { gas: TL_GAS }));

    console.log('\n— flow 3: leaked RELEASER key requests evil CID → guard cancels → owner cannot approve it —');
    const r3 = await request(A.releaser, cid.evil);
    const tx3 = txIdOf(r3)!;
    check('releaser requests evil CID', 'ok', r3, `txId ${tx3}`);
    check('guard cancels evil request', 'ok', await chain.send('cancel(guard)', A.guard, vault, encodeCancel(tx3), { gas: TL_GAS }));
    await chain.advance(86_401n);
    check('owner approve of a cancelled request', 'revert', await chain.send('approve(owner, cancelled)', A.owner, vault, encodeApprove(tx3), { gas: TL_GAS }));
    check('site still v2', 'ok', { ok: (await resolverContenthash(chain, resolver, name)) === cid.v2 });
  }
  summary(chain.mode);
}

async function approvePhase(chain: Awaited<ReturnType<typeof makeChain>>, A: ReturnType<typeof actors>) {
  const s = JSON.parse(readFileSync(STATE, 'utf8'));
  const txId = BigInt(s.txId);
  const rec = await getTx(chain, s.vault, txId, A.owner.address);
  console.log(`record ${txId}: ${TxStatusName(Number(rec.status))}, releaseTime ${rec.releaseTime}, now ${await chain.now()}`);
  check('guard approve after release time', 'revert', await chain.send('approve(guard)', A.guard, s.vault, encodeApprove(txId), { gas: TL_GAS }));
  const a = await assertInner(chain, s.vault, A.owner.address, await chain.send('approve(owner)', A.owner, s.vault, encodeApprove(txId), { gas: TL_GAS }));
  check('owner approve (inner COMPLETED)', 'ok', a, a.hash ? `tx ${a.hash}` : '');
  check('resolver contenthash is v2', 'ok', { ok: (await resolverContenthash(chain, s.resolver, s.name)) === s.cidV2 });
  const ur = await universalContenthash(chain, s.name);
  check('Universal Resolver returns v2', 'ok', { ok: ur.cid === s.cidV2 }, `(${ur.cid})`);
  summary('live approve');
}

function summary(mode: string) {
  const failed = results.filter((r) => !r.ok);
  console.log(`\nS3 (${mode}): ${results.length - failed.length}/${results.length} checks as expected`);
  if (failed.length) process.exitCode = 1;
}
main().catch((e) => {
  console.error(e?.shortMessage ?? e);
  console.error('details:', e?.details);
  console.error((e?.stack ?? '').split('\n').filter((l: string) => !l.includes('node_modules')).slice(0, 8).join('\n'));
  process.exit(1);
});
