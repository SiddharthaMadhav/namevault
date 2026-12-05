// "Release pipeline" stand-in (the GitHub Action is out of scope for this submission):
// builds the demo sites into content-addressed CIDs, stores the bytes in demo/ipfs/<cid>, writes
// demo/cids.json, and seeds releases.json with the official v1 release if it does not exist yet.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { putLocal } from '../src/lib/ipfs.ts';
import { ROOT, RELEASES_PATH, saveReleases, type Release } from '../src/lib/config.ts';

export const ROUTER = '0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D';
export const ORDERBOOK = '0x1F98431c8aD98523631AE4a59f267346ea31F984';
const cids: Record<string, string> = {};
for (const v of ['v1', 'v2', 'evil']) cids[v] = await putLocal(readFileSync(resolve(ROOT, `demo/site/${v}/index.html`)));
writeFileSync(resolve(ROOT, 'demo/cids.json'), JSON.stringify(cids, null, 2) + '\n');
console.log(cids);
if (!existsSync(RELEASES_PATH)) {
  const v1: Release = { version: 'v1.0.0', cid: cids.v1, commit: 'a1b2c3d', builtAt: new Date().toISOString(), allowedContracts: [ROUTER] };
  saveReleases([v1]);
  console.log('seeded releases.json with v1.0.0');
}
