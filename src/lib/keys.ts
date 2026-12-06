// Actors. Sim mode: fresh random throwaway keys every run (never funded, never broadcast).
// Live mode: keys from .env (throwaway Sepolia keys only). Private keys are attached as a
// non-enumerable property so console.log / JSON.stringify of an actor never prints them.
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import type { Hex } from 'viem';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// .env is read from the folder the command runs in (or NAMEVAULT_ENV), never from the package itself.
export function loadDotEnv(path = resolve(process.cwd(), process.env.NAMEVAULT_ENV?.trim() || '.env')) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/(^|\s+)#.*$/, '').replace(/^["']|["']$/g, '');
  }
}

export type Actor = PrivateKeyAccount;
function actor(pk: Hex): Actor {
  const a = privateKeyToAccount(pk);
  Object.defineProperty(a, '__pk', { value: pk, enumerable: false });
  return a;
}

export function actors(live: boolean) {
  loadDotEnv();
  const need = (k: string) => {
    const v = process.env[k];
    if (!v) throw new Error(`live mode needs ${k} in .env`);
    return (/^[0-9a-fA-F]{64}$/.test(v) ? `0x${v}` : v) as Hex;
  };
  const get = (k: string) => (live ? actor(need(k)) : actor(generatePrivateKey()));
  const a = {
    owner: get('OWNER_PRIVATE_KEY'),
    broadcaster: get('BROADCASTER_PRIVATE_KEY'),
    guard: get('GUARD_PRIVATE_KEY'),
    releaser: get('RELEASER_PRIVATE_KEY'),
    // Recovery is an address only in .env; sim uses a random one.
    recovery: live ? (need('RECOVERY_ADDRESS') as `0x${string}`) : privateKeyToAccount(generatePrivateKey()).address,
  };
  const addrs = [a.owner.address, a.broadcaster.address, a.guard.address, a.releaser.address, a.recovery].map((x) => x.toLowerCase());
  if (new Set(addrs).size !== addrs.length) throw new Error('owner, broadcaster, guard, releaser and recovery must all be different addresses');
  return a;
}
