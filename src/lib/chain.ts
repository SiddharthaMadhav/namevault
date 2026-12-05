// Two backends behind one interface:
//   sim  — eth_simulateV1 on a pinned Sepolia block. Every write is appended as its own simulated
//          block; every read re-simulates the full history, so the SDK sees post-write state.
//          Block time is ours to set, so the 60s commit and the 24h time lock can be crossed.
//          No keys need funding; nothing is broadcast.
//   live — real Sepolia transactions from .env keys (throwaway keys only, CLAUDE.md §2.6).
//
// Never log private keys. Signed meta-transactions are never printed.
import {
  createPublicClient, createWalletClient, custom, http, decodeErrorResult, toHex, hexToBigInt,
  type Abi, type Address, type Hex, type PublicClient, type Log, type PrivateKeyAccount,
} from 'viem';
import { sepolia } from 'viem/chains';
import { ERROR_ABI } from './errors.ts';

export const DEFAULT_RPC = 'https://ethereum-sepolia-rpc.publicnode.com';
const BLOCK_GAS = 200_000_000n; // Sepolia block gas limit (Dec 2026)

export interface SendResult {
  ok: boolean;
  label: string;
  returnData: Hex;
  logs: Log[];
  gasUsed: bigint;
  revert?: string; // decoded revert, when !ok
  hash?: Hex; // live only
}

export interface Chain {
  mode: 'sim' | 'live';
  client: PublicClient; // hand this to the SDK
  send(label: string, from: PrivateKeyAccount, to: Address, data: Hex, opts?: { gas?: bigint; value?: bigint }): Promise<SendResult>;
  now(): Promise<bigint>;
  advance(seconds: bigint): Promise<void>;
}

export function decodeRevert(data: Hex | undefined, fallback = 'reverted (no data)'): string {
  if (!data || data === '0x') return fallback;
  try {
    const d = decodeErrorResult({ abi: ERROR_ABI as Abi, data });
    const args = (d.args ?? []).map((a) => (typeof a === 'bigint' ? a.toString() : String(a)));
    return `${d.errorName}(${args.join(', ')})`;
  } catch {
    return `unknown revert ${data.slice(0, 10)}${data.length > 10 ? '…' : ''}`;
  }
}

interface SimCall { from: Address; to: Address; data: Hex; gas: bigint; value: bigint; label: string }
interface SimBlock { number: bigint; time: bigint; calls: SimCall[] }

class RpcRevert extends Error {
  code = 3;
  data: Hex;
  constructor(data: Hex, message: string) { super(message); this.data = data; }
}

export async function simChain(rpcUrl = process.env.SEPOLIA_RPC_URL || DEFAULT_RPC): Promise<Chain> {
  const upstream = createPublicClient({ chain: sepolia, transport: http(rpcUrl, { timeout: 120_000 }) });
  // Pin a few blocks behind head so every node behind the load balancer has it.
  const head = await upstream.getBlockNumber();
  const base = await upstream.getBlock({ blockNumber: head - 8n });
  const baseTag = toHex(base.number);
  const blocks: SimBlock[] = [];
  let nextTime = base.timestamp + 12n;
  let nextNumber = base.number + 1n;
  console.log(`[sim] pinned Sepolia block ${base.number} (t=${base.timestamp}); nothing is broadcast`);

  const encodeBlock = (b: SimBlock) => ({
    blockOverrides: { number: toHex(b.number), time: toHex(b.time), gasLimit: toHex(BLOCK_GAS), baseFeePerGas: '0x0' },
    calls: b.calls.map((c) => ({
      from: c.from, to: c.to, data: c.data, gas: toHex(c.gas), value: toHex(c.value),
      maxFeePerGas: '0x0', maxPriorityFeePerGas: '0x0',
    })),
  });

  // The public RPC load-balances across nodes that disagree: some lag (header not found), some cap
  // simulation gas below the ~76.7M a Bloxchain clone needs. Every history call already succeeded
  // once, so a response where any of them fails came from a bad node: retry it.
  async function simulateOnce(all: SimBlock[]): Promise<any[] | null> {
    try {
      const res = (await upstream.request({
        method: 'eth_simulateV1' as any,
        params: [{ blockStateCalls: all.map(encodeBlock), validation: false, traceTransfers: false }, baseTag] as any,
      })) as any[];
      const historyOk = res.slice(0, blocks.length).every((b: any) => b.calls.every((c: any) => c.status === '0x1'));
      return historyOk ? res : null;
    } catch (e: any) {
      if (/header not found|limit reached|rate limit|too many|timeout|timed out|fetch failed|429|503|502/i.test(String(e?.details ?? e?.message))) return null;
      throw e;
    }
  }
  async function simulate(extra?: SimBlock): Promise<any[]> {
    const all = extra ? [...blocks, extra] : blocks;
    for (let attempt = 1; attempt <= 12; attempt++) {
      const res = await simulateOnce(all);
      if (res) return res;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
    throw new Error('[sim] RPC kept returning inconsistent results (lagging or gas-capped nodes); set SEPOLIA_RPC_URL to a dedicated endpoint');
  }
  /**
   * Success wins: a gas-capped node can fake a revert (deterministically, so "same revert twice"
   * proves nothing) but cannot fake a success. A failing new call is retried; any success is taken.
   * 16 tries. Histories that already contain the clone also fail the history check on capped nodes,
   * so an "expected revert" after the mint always comes from a full-capacity node.
   */
  async function simulateConfirmed(extra: SimBlock): Promise<any[]> {
    let res = await simulate(extra);
    for (let i = 0; i < 15 && res[res.length - 1].calls[0].status !== "0x1"; i++) res = await simulate(extra);
    return res;
  }

  const transport = custom({
    async request({ method, params }: { method: string; params?: any }) {
      switch (method) {
        case 'eth_chainId': return toHex(sepolia.id);
        case 'eth_blockNumber': return toHex(nextNumber - 1n);
        case 'eth_getBlockByNumber': {
          const blk = await upstream.request({ method: 'eth_getBlockByNumber', params: [baseTag, false] }) as any;
          return { ...blk, number: toHex(nextNumber - 1n), timestamp: toHex(nextTime - 12n) };
        }
        case 'eth_call': {
          const [call] = params as [any, any];
          const block: SimBlock = {
            number: nextNumber, time: nextTime,
            calls: [{ from: call.from ?? '0x0000000000000000000000000000000000000000', to: call.to, data: call.data ?? call.input,
              gas: 30_000_000n, value: call.value ? hexToBigInt(call.value) : 0n, label: 'read' }],
          };
          const res = await simulateConfirmed(block);
          const r = res[res.length - 1].calls[0];
          if (r.status === '0x1') return r.returnData;
          const data = (r.error?.data ?? r.returnData ?? '0x') as Hex;
          throw new RpcRevert(data, `execution reverted: ${decodeRevert(data)}`);
        }
        case 'eth_getCode':
        case 'eth_getStorageAt':
          // Pre-existing contracts only. Contracts created inside the simulation are invisible here.
          return upstream.request({ method: method as any, params: [params[0], ...(method === 'eth_getStorageAt' ? [params[1]] : []), baseTag] as any });
        default:
          return upstream.request({ method: method as any, params });
      }
    },
  });
  const client = createPublicClient({ chain: sepolia, transport }) as PublicClient;

  return {
    mode: 'sim',
    client,
    async send(label, from, to, data, opts = {}) {
      const block: SimBlock = { number: nextNumber, time: nextTime,
        calls: [{ from: from.address, to, data, gas: opts.gas ?? 3_000_000n, value: opts.value ?? 0n, label }] };
      const res = await simulateConfirmed(block);
      const r = res[res.length - 1].calls[0];
      const ok = r.status === '0x1';
      if (ok) {
        blocks.push(block); nextNumber += 1n; nextTime += 12n;
      }
      // A reverted call is not kept in history (same as a reverted tx changing no state).
      const out: SendResult = { ok, label, returnData: r.returnData, logs: r.logs ?? [], gasUsed: BigInt(r.gasUsed ?? 0) };
      if (!ok) out.revert = decodeRevert((r.error?.data ?? r.returnData) as Hex, r.error?.message);
      return out;
    },
    async now() { return nextTime - 12n; },
    async advance(seconds) { nextTime += seconds; },
  };
}

export async function liveChain(rpcUrl = process.env.SEPOLIA_RPC_URL): Promise<Chain> {
  if (!rpcUrl) throw new Error('live mode needs SEPOLIA_RPC_URL');
  const client = createPublicClient({ chain: sepolia, transport: http(rpcUrl, { timeout: 120_000 }) }) as PublicClient;
  return {
    mode: 'live',
    client,
    async send(label, from, to, data, opts = {}) {
      // Dry-run first: an expected revert is recorded from eth_call and not broadcast (saves gas).
      try {
        await client.call({ account: from.address, to, data, value: opts.value, gas: opts.gas });
      } catch (e: any) {
        const raw = e?.cause?.data ?? e?.data ?? e?.cause?.cause?.data;
        return { ok: false, label, returnData: '0x', logs: [], gasUsed: 0n, revert: decodeRevert(raw, e?.shortMessage ?? 'reverted') };
      }
      const wallet = createWalletClient({ chain: sepolia, account: from, transport: http(rpcUrl) });
      const hash = await wallet.sendTransaction({ to, data, value: opts.value, gas: opts.gas });
      const receipt = await client.waitForTransactionReceipt({ hash, timeout: 300_000 });
      return { ok: receipt.status === 'success', label, returnData: '0x', logs: receipt.logs as Log[], gasUsed: receipt.gasUsed, hash,
        revert: receipt.status === 'success' ? undefined : 'mined with status reverted' };
    },
    async now() { return (await client.getBlock()).timestamp; },
    async advance() { throw new Error('live mode cannot advance time: run the approve phase after the time lock'); },
  };
}

export async function makeChain(): Promise<Chain> {
  const live = process.argv.includes('--live');
  return live ? liveChain() : simChain();
}
