// Demo step: "we ship v2". Adds the official v2 release to releases.json (what the release pipeline
// would publish), then waits for the running guard to check it and propose it (24h time lock).
//   npm run demo:release-v2
import { loadReleases, saveReleases } from '../src/lib/config.ts';
import { cfg, chain, check, done, cids, guardState, sleep, readRecord, versionOf, currentCid } from './common.ts';

const ROUTER = '0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D';
const ORDERBOOK = '0x1F98431c8aD98523631AE4a59f267346ea31F984';
const releases = loadReleases();
if (!releases.some((r) => r.cid === cids.v2)) {
  releases.push({ version: 'v2.0.0', cid: cids.v2, commit: 'e4f5a6b', builtAt: new Date().toISOString(), allowedContracts: [ROUTER, ORDERBOOK], notes: 'limit orders' });
  saveReleases(releases);
  console.log(`published official release v2.0.0 → ${cids.v2}`);
} else console.log('v2.0.0 already in releases.json');

console.log(`site now: ${versionOf(await currentCid())}. Waiting for the guard (npm run guard) to propose v2…`);
let p: any;
for (let i = 0; i < 40 && !(p = guardState().proposed?.[cids.v2])?.hash; i++) await sleep(3000);
if (!p?.hash) { check(false, 'guard proposed v2', undefined, 'guard did not propose within 2 min: is `npm run guard` running?'); done(); process.exit(); }
const rec = await readRecord(chain.client, cfg, BigInt(p.txId));
check(rec.status === 'PENDING' && rec.newCid === cids.v2 && rec.requesterRole === 'GUARD_AGENT',
  `guard proposed v2 as time-locked tx ${p.txId} (status ${rec.status})`, p.hash,
  `releases at ${new Date(rec.releaseTime * 1000).toISOString()}: only the Owner can approve, after that`);
check(versionOf(await currentCid()) === 'v1', 'site unchanged while pending (still v1)');
done();
