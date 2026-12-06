// Publish an official release of YOUR site into the instance: computes the CID, stores the bytes in the
// content-addressed store, and appends {version, cid, commit, builtAt, allowedContracts} to releases.json.
// The running guard proposes the newest release automatically (24h time lock, Owner approves).
//
//   npm run add-release -- <site.html | site-dir> --version v1.0.0 [--allow 0xabc..,0xdef..] [--commit <sha>] [--notes "..."]
//
// The first release you add is the initial website that `npm run setup` writes into the resolver.
// Current limitation: one HTML file per release (a raw CIDv1). Multi-file sites need a UnixFS/dag-pb
// build + pinning service (roadmap: GitHub Action).
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { execSync } from 'node:child_process';
import { putLocal } from '../src/lib/ipfs.ts';
import { loadReleases, saveReleases, INSTANCE_DIR, RELEASES_PATH } from '../src/lib/config.ts';
import { scanAddresses } from '../src/guard/checks.ts';

const args = process.argv.slice(2);
const opt = (k: string) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const path = args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
const version = opt('version');
if (!path || !version) {
  console.log('usage: npm run add-release -- <site.html | site-dir> --version v1.0.0 [--allow 0x..,0x..] [--commit sha] [--notes text]');
  process.exit(1);
}
let file = resolve(path);
if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
if (!existsSync(file)) { console.error(`not found: ${file}`); process.exit(1); }

const bytes = readFileSync(file);
const cid = await putLocal(bytes);
const allow = (opt('allow') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
for (const a of allow) if (!/^0x[0-9a-fA-F]{40}$/.test(a)) { console.error(`not an address: ${a}`); process.exit(1); }
let commit = opt('commit');
if (!commit) { try { commit = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { commit = 'unknown'; } }

const found = scanAddresses(bytes.toString('utf8'));
const allowSet = new Set(allow.map((a) => a.toLowerCase()));
const unknown = found.filter((a) => !allowSet.has(a));

const releases = loadReleases();
if (releases.some((r) => r.cid === cid)) { console.log(`already released: ${cid}`); process.exit(0); }
if (releases.some((r) => r.version === version)) { console.error(`version ${version} already exists in ${RELEASES_PATH}`); process.exit(1); }
releases.push({ version, cid, commit, builtAt: new Date().toISOString(), allowedContracts: allow, ...(opt('notes') ? { notes: opt('notes') } : {}) });
saveReleases(releases);

console.log(`✅ release ${version} → ${cid}`);
console.log(`   instance: ${INSTANCE_DIR}`);
console.log(`   addresses in the site: ${found.length ? found.join(', ') : 'none'}`);
if (unknown.length) console.log(`⚠️  not in --allow (the guard's bundle scan will REFUSE to propose/accept this release): ${unknown.join(', ')}`);
