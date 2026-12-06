// Demo only: builds the three demo sites (v1, v2, evil) into the DEMO instance's content-addressed store,
// writes demo/cids.json, and seeds releases.json with the official v1. (evil is stored too: it stands in
// for the attacker pinning their lookalike on IPFS.) Real teams use `npm run add-release` instead.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { putLocal } from '../src/lib/ipfs.ts';
import { loadReleases, saveReleases } from '../src/lib/config.ts';
import { assertDemoInstance } from './instance.ts';

assertDemoInstance();
const ROUTER = '0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D';
const cids: Record<string, string> = {};
for (const v of ['v1', 'v2', 'evil']) cids[v] = await putLocal(readFileSync(resolve(import.meta.dirname, `site/${v}/index.html`)));
writeFileSync(resolve(import.meta.dirname, 'cids.json'), JSON.stringify(cids, null, 2) + '\n');
console.log(cids);
if (!loadReleases().length) {
  saveReleases([{ version: 'v1.0.0', cid: cids.v1, commit: 'a1b2c3d', builtAt: new Date().toISOString(), allowedContracts: [ROUTER] }]);
  console.log('seeded releases.json with v1.0.0');
}
