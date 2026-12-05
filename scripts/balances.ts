// Print every actor address and its Sepolia ETH balance (never prints keys).
import { createPublicClient, http, formatEther } from 'viem';
import { sepolia } from 'viem/chains';
import { actors } from '../src/lib/keys.ts';
import { ENS, registrarAbi } from '../src/lib/ens.ts';

const A = actors(true);
const client = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL) });
const need: Record<string, string> = { owner: '0.02', broadcaster: '0.01', guard: '0.01', releaser: '0.005' };
for (const [k, a] of Object.entries({ owner: A.owner.address, broadcaster: A.broadcaster.address, guard: A.guard.address, releaser: A.releaser.address, recovery: A.recovery })) {
  const b = await client.getBalance({ address: a as `0x${string}` });
  const ok = !need[k] || b >= BigInt(Math.round(Number(need[k]) * 1e18));
  console.log(`${ok ? '✅' : '❌'} ${k.padEnd(12)} ${a}  ${formatEther(b)} ETH${need[k] ? ` (want ≥ ${need[k]})` : ' (address only, no gas needed)'}`);
}
const label = (process.env.PROTECTED_NAME ?? '').replace(/\.eth$/, '');
const avail = await client.readContract({ address: ENS.ETHRegistrar, abi: registrarAbi, functionName: 'isAvailable', args: [label] });
console.log(`name ${label}.eth available on ENSv2 Sepolia: ${avail}`);
const gp = await client.getGasPrice();
console.log(`gas price: ${Number(gp) / 1e9} gwei`);
