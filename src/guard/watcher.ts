// Reads the vault's time-locked records as the guard (permissioned views need a role) and decodes them.
import { decodeAbiParameters, hexToBytes, type Address, type Hex, type PublicClient } from 'viem';
import { ACCOUNT_ABI, TxStatusName } from '../lib/blox.ts';
import { decodeContenthash } from '../lib/ens.ts';
import { FN, fnBySelector, type FnName, type NVConfig } from '../lib/config.ts';

export interface DecodedRecord {
  txId: string;
  status: string;
  requester: Address;
  requesterRole: 'GUARD_AGENT' | 'RELEASER' | 'OWNER' | 'UNKNOWN';
  target: Address;
  selector: Hex;
  fn: FnName | 'unknown';
  releaseTime: number;
  args: Record<string, string>;
  newCid?: string;
}

export function dnsDecode(hex: Hex): string {
  const b = hexToBytes(hex);
  const labels: string[] = [];
  for (let i = 0; i < b.length && b[i] !== 0;) { const n = b[i]; labels.push(new TextDecoder().decode(b.slice(i + 1, i + 1 + n))); i += n + 1; }
  return labels.join('.');
}

export function roleOf(cfg: NVConfig, a: string): DecodedRecord['requesterRole'] {
  const l = a.toLowerCase();
  if (l === cfg.guard.toLowerCase()) return 'GUARD_AGENT';
  if (l === cfg.releaser.toLowerCase()) return 'RELEASER';
  if (l === cfg.owner.toLowerCase()) return 'OWNER';
  return 'UNKNOWN';
}

export function decodeRecord(cfg: NVConfig, rec: any): DecodedRecord {
  const p = rec.params;
  const fn = fnBySelector(p.executionSelector) ?? 'unknown';
  const args: Record<string, string> = {};
  let newCid: string | undefined;
  try {
    if (fn === 'setContenthash') {
      const [name, hash] = decodeAbiParameters([{ type: 'bytes' }, { type: 'bytes' }], p.executionParams);
      args.name = dnsDecode(name); args.contenthash = hash;
      try { newCid = decodeContenthash(hash); args.cid = newCid; } catch { args.cid = '(undecodable contenthash)'; }
    } else if (fn === 'setText') {
      const [name, key, value] = decodeAbiParameters([{ type: 'bytes' }, { type: 'string' }, { type: 'string' }], p.executionParams);
      Object.assign(args, { name: dnsDecode(name), key, value });
    } else if (fn === 'setAddress') {
      const [name, coinType, addr] = decodeAbiParameters([{ type: 'bytes' }, { type: 'uint256' }, { type: 'bytes' }], p.executionParams);
      Object.assign(args, { name: dnsDecode(name), coinType: coinType.toString(), address: addr });
    } else if (fn === 'setResolver') {
      const [anyId, resolver] = decodeAbiParameters([{ type: 'uint256' }, { type: 'address' }], p.executionParams);
      Object.assign(args, { anyId: anyId.toString(), resolver });
    }
  } catch (e: any) { args.decodeError = e.shortMessage ?? e.message; }
  return {
    txId: rec.txId.toString(), status: TxStatusName(Number(rec.status)), requester: p.requester, requesterRole: roleOf(cfg, p.requester),
    target: p.target, selector: p.executionSelector, fn, releaseTime: Number(rec.releaseTime), args, newCid,
  };
}

export async function readPending(client: PublicClient, cfg: NVConfig): Promise<DecodedRecord[]> {
  const ids = (await client.readContract({ address: cfg.vault!, abi: ACCOUNT_ABI, functionName: 'getPendingTransactions', account: cfg.guard } as any)) as bigint[];
  return Promise.all(ids.map((id) => readRecord(client, cfg, id)));
}

export async function readRecord(client: PublicClient, cfg: NVConfig, txId: bigint): Promise<DecodedRecord> {
  const rec = await client.readContract({ address: cfg.vault!, abi: ACCOUNT_ABI, functionName: 'getTransaction', args: [txId], account: cfg.guard } as any);
  return decodeRecord(cfg, rec);
}

export const FN_SIGS = FN;
