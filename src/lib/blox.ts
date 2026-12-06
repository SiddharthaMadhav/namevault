// Bloxchain helpers, following ref/Bloxchain-Protocol/scripts/sanity-sdk/provision-account.ts
// and guard-controller/{base-test,erc20-mint-controller-tests}.ts.
import {
  ABIS, CORE_ROLE_HASHES, GuardController, MetaTransactionSigner, TxAction, TxStatus,
  GuardConfigActionType, RoleConfigActionType,
  GUARD_CONTROLLER_FUNCTION_SELECTORS as GC_SEL, GUARD_CONTROLLER_OPERATION_TYPES as GC_OP,
  RUNTIME_RBAC_FUNCTION_SELECTORS as RBAC_SEL, RUNTIME_RBAC_OPERATION_TYPES as RBAC_OP,
  guardConfigBatchExecutionParams, roleConfigBatchExecutionParams, readInnerOutcomes,
  encodeRegisterFunction, encodeAddTargetToWhitelist, encodeCreateRole, encodeAddWallet, encodeAddFunctionToRole,
  createBitmapFromActions, getBitValue, GAS_ENVELOPE,
} from '@bloxchain/sdk';
import { encodeFunctionData, decodeFunctionResult, keccak256, toBytes, stringToHex, type Abi, type Address, type Hex, type PrivateKeyAccount } from 'viem';
import { sepolia } from 'viem/chains';
import { decodeRevert, type Chain, type SendResult } from './chain.ts';

export const BLOX = {
  BasicFactory: '0xd0b7fb73518a6f02a06213c909ecb9f410c48da8',
  GuardControllerDefinitions: '0xc3978841885f8c6f7b408b7264c63842d66d0b2c',
  RuntimeRBACDefinitions: '0xebf95ea80e5a5576f49b1458babbe5694e01c895',
} as const satisfies Record<string, Address>;

export const ACCOUNT_ABI = ABIS.BasicAccount as Abi;
const FACTORY_ABI = ABIS.BasicFactory as Abi;
export { TxAction, TxStatus, GC_SEL, CORE_ROLE_HASHES };
export const roleHash = (name: string) => keccak256(toBytes(name));
export const opType = (name: string) => keccak256(stringToHex(name));
export const bitmap = (actions: TxAction[]) => getBitValue(createBitmapFromActions(actions));
export const CLONE_GAS = 100_000_000n;
export const BATCH_GAS = 30_000_000n;
export const INNER_BATCH_GAS = 20_000_000n;
const ZERO32 = `0x${'00'.repeat(32)}` as Hex;

export async function cloneVault(chain: Chain, owner: PrivateKeyAccount, broadcaster: Address, recovery: Address, timeLockSec: bigint, index: bigint) {
  const predicted = (await chain.client.readContract({
    address: BLOX.BasicFactory, abi: FACTORY_ABI, functionName: 'predictClone', args: [owner.address, owner.address, index, ZERO32],
  })) as Address;
  const r = await chain.send('BasicFactory.cloneBloxDeterministic', owner, BLOX.BasicFactory,
    encodeFunctionData({ abi: FACTORY_ABI, functionName: 'cloneBloxDeterministic', args: [owner.address, broadcaster, recovery, timeLockSec, index, ZERO32] }),
    // SDK GAS_ENVELOPE.cloneSendGasLimit (16.7M) is stale: real Sepolia clones use ~76.7M (seen Dec 2026).
    { gas: CLONE_GAS });
  return { ...r, vault: predicted };
}

/** Owner signs a request-and-approve meta-tx for a config batch; broadcaster submits it. Asserts inner COMPLETED. */
async function submitBatch(chain: Chain, vault: Address, owner: PrivateKeyAccount, broadcaster: PrivateKeyAccount, kind: 'guard' | 'role', executionParams: Hex, label: string) {
  const isGuard = kind === 'guard';
  const gc = new GuardController(chain.client as any, undefined, vault, sepolia);
  const signer = new MetaTransactionSigner(chain.client as any, undefined, vault, sepolia);
  // Inner execution gas, signed into the meta-tx. SDK envelope (1M/2M) is too low here: the inner batch
  // ran out of gas with no revert data (TxStatus FAILED while the outer tx succeeded).
  const gasLimit = INNER_BATCH_GAS;
  const metaTxParams = await gc.createMetaTxParams(vault, isGuard ? GC_SEL.GUARD_CONFIG_BATCH_META_SELECTOR : RBAC_SEL.ROLE_CONFIG_BATCH_META_SELECTOR,
    TxAction.SIGN_META_REQUEST_AND_APPROVE, 3600n as any, 0n, owner.address);
  const unsigned = await signer.createUnsignedMetaTransactionForNew({
    requester: owner.address, target: vault, value: 0n, gasLimit,
    operationType: isGuard ? GC_OP.CONTROLLER_CONFIG_BATCH : RBAC_OP.ROLE_CONFIG_BATCH,
    executionSelector: isGuard ? GC_SEL.GUARD_CONFIG_BATCH_EXECUTE_SELECTOR : RBAC_SEL.ROLE_CONFIG_BATCH_EXECUTE_SELECTOR,
    executionParams,
  } as any, metaTxParams);
  // Private key stays in memory; the signed meta-tx is never logged (CLAUDE.md §2.6).
  const signed = await signer.signMetaTransaction(unsigned, owner.address, (owner as any).__pk);
  const data = encodeFunctionData({ abi: ACCOUNT_ABI, functionName: isGuard ? 'guardConfigBatchRequestAndApprove' : 'roleConfigBatchRequestAndApprove', args: [signed] });
  // SDK GAS_ENVELOPE batch figures (1M/2M) look stale like the clone one; callers log gasUsed.
  const r = await chain.send(label, broadcaster, vault, data, { gas: BATCH_GAS });
  return assertInner(chain, vault, owner.address, r);
}

/** CLAUDE.md §2.4: a mined tx is not a successful one. Check inner outcome from logs AND the record. */
export async function assertInner(chain: Chain, vault: Address, reader: Address, r: SendResult): Promise<SendResult & { inner?: string; txId?: bigint }> {
  if (!r.ok) return r;
  const outcomes = readInnerOutcomes(r.logs as any, { address: vault } as any) as any[];
  const last = outcomes[outcomes.length - 1];
  if (!last) return { ...r, ok: false, revert: 'no inner outcome in logs' };
  const rec = await getTx(chain, vault, BigInt(last.txId), reader);
  const status = Number(rec.status);
  const ok = status === TxStatus.COMPLETED;
  const why = last.failure?.name ?? last.failure?.message ?? (last.result ? decodeRevert(last.result) : 'no result data');
  return { ...r, ok, txId: BigInt(last.txId), inner: TxStatusName(status), revert: ok ? undefined : `outer ok but inner ${TxStatusName(status)}: ${why}` };
}

export const TxStatusName = (s: number) => Object.entries(TxStatus).find(([, v]) => v === s)?.[0] ?? String(s);

export async function getTx(chain: Chain, vault: Address, txId: bigint, reader: Address): Promise<any> {
  return chain.client.readContract({ address: vault, abi: ACCOUNT_ABI, functionName: 'getTransaction', args: [txId], account: reader } as any);
}
export async function pending(chain: Chain, vault: Address, reader: Address): Promise<bigint[]> {
  return chain.client.readContract({ address: vault, abi: ACCOUNT_ABI, functionName: 'getPendingTransactions', args: [], account: reader } as any) as any;
}

export interface FnReg { signature: string; operationName: string; actions: TxAction[]; target: Address }
export async function guardBatch(chain: Chain, vault: Address, owner: PrivateKeyAccount, broadcaster: PrivateKeyAccount, regs: FnReg[]) {
  const actions = [] as { actionType: number; data: Hex }[];
  for (const f of regs) {
    const sel = keccak256(toBytes(f.signature)).slice(0, 10) as Hex;
    actions.push({ actionType: GuardConfigActionType.REGISTER_FUNCTION, data: encodeRegisterFunction(chain.client as any, BLOX.GuardControllerDefinitions, f.signature, f.operationName, f.actions) });
    actions.push({ actionType: GuardConfigActionType.ADD_TARGET_TO_WHITELIST, data: encodeAddTargetToWhitelist(chain.client as any, BLOX.GuardControllerDefinitions, sel, f.target) });
  }
  const params = guardConfigBatchExecutionParams(chain.client as any, BLOX.GuardControllerDefinitions, actions as any);
  return submitBatch(chain, vault, owner, broadcaster, 'guard', params, `guard config batch (${regs.map((r) => r.operationName).join(', ')})`);
}

export type RoleAction =
  | { kind: 'create'; name: string; maxWallets: bigint }
  | { kind: 'wallet'; role: Hex; wallet: Address }
  | { kind: 'grant'; role: Hex; selector: Hex; actions: TxAction[]; handlers?: Hex[] };
export async function roleBatch(chain: Chain, vault: Address, owner: PrivateKeyAccount, broadcaster: PrivateKeyAccount, items: RoleAction[], label: string) {
  const c = chain.client as any, d = BLOX.RuntimeRBACDefinitions;
  const actions = items.map((it) => {
    if (it.kind === 'create') return { actionType: RoleConfigActionType.CREATE_ROLE, data: encodeCreateRole(c, d, it.name, it.maxWallets) };
    if (it.kind === 'wallet') return { actionType: RoleConfigActionType.ADD_WALLET, data: encodeAddWallet(c, d, it.role, it.wallet) };
    return { actionType: RoleConfigActionType.ADD_FUNCTION_TO_ROLE, data: encodeAddFunctionToRole(c, d, it.role, {
      functionSelector: it.selector, grantedActionsBitmap: bitmap(it.actions), handlerForSelectors: it.handlers ?? [it.selector] } as any) };
  });
  const params = roleConfigBatchExecutionParams(c, d, actions as any);
  return submitBatch(chain, vault, owner, broadcaster, 'role', params, label);
}

export const encodeExecuteWithTimeLock = (target: Address, selector: Hex, params: Hex, gasLimit: bigint, op: Hex) =>
  encodeFunctionData({ abi: ACCOUNT_ABI, functionName: 'executeWithTimeLock', args: [target, 0n, selector, params, gasLimit, op] });
export const encodeApprove = (txId: bigint) => encodeFunctionData({ abi: ACCOUNT_ABI, functionName: 'approveTimeLockExecution', args: [txId] });
export const encodeCancel = (txId: bigint) => encodeFunctionData({ abi: ACCOUNT_ABI, functionName: 'cancelTimeLockExecution', args: [txId] });
export const decodeTxIdReturn = (data: Hex, fn: 'executeWithTimeLock' | 'approveTimeLockExecution' | 'cancelTimeLockExecution') =>
  decodeFunctionResult({ abi: ACCOUNT_ABI, functionName: fn, data }) as bigint;

/**
 * Two-key hotfix: the Owner signs a request-and-approve meta-tx for an EXTERNAL call (target + selector),
 * the Broadcaster submits it via requestAndApproveExecution. Executes immediately (no time lock).
 * Needs: the selector registered with SIGN_META_REQUEST_AND_APPROVE + EXECUTE_META_REQUEST_AND_APPROVE and the
 * target whitelisted; OWNER granted SIGN_*, BROADCASTER granted EXECUTE_* on the selector (handler grants for
 * requestAndApproveExecution are built into BasicAccount). Asserts the inner call COMPLETED.
 */
export async function requestAndApproveExternal(chain: Chain, vault: Address, owner: PrivateKeyAccount, broadcaster: PrivateKeyAccount,
  call: { target: Address; selector: Hex; params: Hex; operation: string; gasLimit: bigint }, label: string, opts: { broadcastRevert?: boolean } = {}) {
  const gc = new GuardController(chain.client as any, undefined, vault, sepolia);
  const signer = new MetaTransactionSigner(chain.client as any, undefined, vault, sepolia);
  const metaTxParams = await gc.createMetaTxParams(vault, GC_SEL.REQUEST_AND_APPROVE_EXECUTION_SELECTOR as Hex,
    TxAction.SIGN_META_REQUEST_AND_APPROVE, 3600n as any, 0n, owner.address);
  const unsigned = await signer.createUnsignedMetaTransactionForNew({
    requester: owner.address, target: call.target, value: 0n, gasLimit: call.gasLimit,
    operationType: opType(call.operation), executionSelector: call.selector, executionParams: call.params,
  } as any, metaTxParams);
  // The signed meta-tx stays in memory and is never logged (CLAUDE.md §2.6).
  const signed = await signer.signMetaTransaction(unsigned, owner.address, (owner as any).__pk);
  const data = encodeFunctionData({ abi: ACCOUNT_ABI, functionName: 'requestAndApproveExecution', args: [signed] });
  const r = await chain.send(label, broadcaster, vault, data, { gas: 3_000_000n, ...opts });
  return assertInner(chain, vault, owner.address, r);
}
