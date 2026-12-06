// Shared helpers for the demo scripts: ✅/❌ lines with Etherscan links, and waiting on the guard.
import { existsSync, readFileSync } from 'node:fs';
import { liveChain, txLink } from '../src/lib/chain.ts';
import { actors } from '../src/lib/keys.ts';
import { loadConfig, STATE_PATH } from '../src/lib/config.ts';
import { universalContenthash } from '../src/lib/ens.ts';
import { readPending, readRecord } from '../src/guard/watcher.ts';
import { assertDemoInstance } from './instance.ts';

assertDemoInstance();

export const cfg = loadConfig();
export const A = actors(true);
export const chain = await liveChain();
export { txLink, readPending, readRecord };

let failures = 0;
export function check(ok: boolean, label: string, hash?: string, detail?: string) {
  if (!ok) failures++;
  console.log(`${ok ? '✅' : '❌'} ${label}${detail ? `\n     ${detail}` : ''}${hash ? `\n     ${txLink(hash)}` : ''}`);
}
export function done() {
  console.log(failures ? `\n❌ ${failures} check(s) failed` : '\n✅ all checks passed');
  process.exitCode = failures ? 1 : 0;
}
export const currentCid = async () => (await universalContenthash(chain, cfg.name)).cid;
export const guardState = () => (existsSync(STATE_PATH) ? JSON.parse(readFileSync(STATE_PATH, 'utf8')) : { records: {}, proposed: {} });
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const cids = JSON.parse(readFileSync(new URL('./cids.json', import.meta.url), 'utf8')) as { v1: string; v2: string; evil: string };
export function versionOf(cid: string | null) {
  return cid === cids.v1 ? 'v1' : cid === cids.v2 ? 'v2' : cid === cids.evil ? 'EVIL' : cid ?? 'none';
}
