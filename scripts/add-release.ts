// Publish an official release of YOUR site (a single HTML file or a whole build folder).
//   1. builds the IPFS DAG locally (CIDv1, raw leaves) → CID + CAR
//   2. pins it to Pinata (if PINATA_JWT is set) and checks Pinata returned the SAME CID
//   3. caches the verified CAR in the instance, scans every file for addresses
//   4. records {version, cid, commit, builtAt, allowedContracts} in the instance's releases.json,
//      or, with --manifest, writes namevault-manifest.json (+ --car bundle.car) for a GitHub release instead.
// The running guard proposes the newest release automatically (24h time lock, Owner approves).
// --hotfix marks it for the two-key path instead (npm run hotfix): official, but never auto-proposed.
//
//   npm run add-release -- <site.html | build-dir> --version v1.0.0 [--allow 0xabc..,0xdef..]
//                          [--commit <sha>] [--notes "..."] [--manifest out.json --car out.car] [--no-pin] [--hotfix]
import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execSync } from 'node:child_process';
import { buildCar, cacheCar, pinToPinata, fetchBundle } from '../src/lib/ipfs.ts';
import { loadReleases, saveReleases, cmd, INSTANCE_DIR, RELEASES_PATH, type Release } from '../src/lib/config.ts';
import { scanAddresses } from '../src/guard/checks.ts';

const args = process.argv.slice(2);
const flags = new Set(['--no-pin', '--hotfix']);
const opt = (k: string) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const path = args.find((a, i) => !a.startsWith('--') && !(args[i - 1]?.startsWith('--') && !flags.has(args[i - 1])));
const version = opt('version');
if (!path || !version) {
  console.log(`usage: ${cmd('add-release', '<site.html | build-dir> --version v1.0.0 [--allow 0x..,0x..] [--commit sha] [--notes text] [--manifest out.json --car out.car] [--no-pin] [--hotfix]')}`);
  process.exit(1);
}
const site = resolve(path);
if (!existsSync(site)) { console.error(`not found: ${site}`); process.exit(1); }
const allow = (opt('allow') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
for (const a of allow) if (!/^0x[0-9a-fA-F]{40}$/.test(a)) { console.error(`not an address: ${a}`); process.exit(1); }
let commit = opt('commit') ?? process.env.GITHUB_SHA?.slice(0, 7);
if (!commit) { try { commit = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { commit = 'unknown'; } }
const manifestOut = opt('manifest');

// 1. local build
const { cid, car } = await buildCar(site);
console.log(`built ${site}\n  → ${cid} (${car.length} B CAR)`);

// 2. pin + cross-check
if (!args.includes('--no-pin') && process.env.PINATA_JWT?.trim()) {
  const pinned = await pinToPinata(site, `namevault-${version}`);
  if (pinned !== cid) {
    console.error(`❌ Pinata returned ${pinned}, local build is ${cid}: refusing (the pinned content is not this build)`);
    process.exit(1);
  }
  console.log('✅ pinned to Pinata, same CID as the local build');
} else console.log('⚠️  not pinned (no PINATA_JWT or --no-pin): only this machine and the CAR file can serve it');

// 3. cache + scan every file
await cacheCar(cid, car);
const bundle = await fetchBundle(cid);
if (!bundle.ok) { console.error(`❌ ${bundle.error}`); process.exit(1); }
const allowSet = new Set(allow.map((a) => a.toLowerCase()));
const unknown: string[] = [];
console.log(`files: ${bundle.files.length} (${bundle.bytes} B)`);
for (const f of bundle.files) {
  const found = f.text ? scanAddresses(f.text) : [];
  const bad = found.filter((a) => !allowSet.has(a));
  unknown.push(...bad);
  if (found.length) console.log(`  ${f.path}: ${found.map((a) => (allowSet.has(a) ? a : `${a} ⚠️`)).join(', ')}`);
}
if (unknown.length) console.log(`⚠️  addresses not in --allow (the guard will REFUSE this release): ${[...new Set(unknown)].join(', ')}`);

// 4. record
const release: Release = { version, cid, commit: commit!, builtAt: new Date().toISOString(), allowedContracts: allow, ...(opt('notes') ? { notes: opt('notes') } : {}), ...(args.includes('--hotfix') ? { hotfix: true } : {}) };
if (manifestOut) {
  writeFileSync(manifestOut, JSON.stringify(release, null, 2) + '\n');
  const carOut = opt('car');
  if (carOut) writeFileSync(carOut, car);
  console.log(`✅ wrote ${manifestOut}${carOut ? ` and ${carOut}` : ''} (attach both to the GitHub release ${version})`);
} else {
  const releases = loadReleases();
  if (releases.some((r) => r.cid === cid)) { console.log(`already released: ${cid}`); process.exit(0); }
  if (releases.some((r) => r.version === version)) { console.error(`version ${version} already exists in ${RELEASES_PATH}`); process.exit(1); }
  saveReleases([...releases, release]);
  console.log(`✅ release ${version} → ${cid}\n   instance: ${INSTANCE_DIR}`);
}
