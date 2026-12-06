// Official releases = local releases.json (npm run add-release) ∪ GitHub releases of GITHUB_REPO.
//
// A GitHub release counts as official only if it is published (not draft, not prerelease), carries a
// `namevault-manifest.json` asset whose `version` equals the release tag, and (optionally) was published
// by an account in GITHUB_RELEASE_AUTHORS. Its `namevault-bundle.car` asset, if present, lets the guard
// verify the site against the CID without any IPFS gateway.
//
// Trust note: anyone who can publish releases on the repo can create an "official" release. That still
// only PROPOSES a change: it waits 24h for the Owner, and the bundle scan (C3) still applies.
import { CID } from 'multiformats/cid';
import { loadReleases, type Release } from './config.ts';
import { addCarSource } from './ipfs.ts';

export interface OfficialRelease extends Release { source: 'local' | 'github'; url?: string; author?: string; carUrl?: string }

const MANIFEST = 'namevault-manifest.json';
const CAR_ASSET = 'namevault-bundle.car';
const ADDR = /^0x[0-9a-fA-F]{40}$/;

export function githubRepo(): string | undefined {
  const r = process.env.GITHUB_REPO?.trim();
  return r && /^[\w.-]+\/[\w.-]+$/.test(r) && r !== 'owner/repo' ? r : undefined;
}
const headers = (accept = 'application/vnd.github+json') => ({
  accept, 'user-agent': 'namevault-guard', 'x-github-api-version': '2022-11-28',
  ...(process.env.GITHUB_TOKEN?.trim() ? { authorization: `Bearer ${process.env.GITHUB_TOKEN.trim()}` } : {}),
});

async function asset(a: any): Promise<Response> {
  // The API asset URL works for private repos with a token; browser_download_url for public ones.
  return fetch(a.url, { headers: headers('application/octet-stream'), redirect: 'follow', signal: AbortSignal.timeout(20_000) });
}

let cache: { at: number; releases: OfficialRelease[]; errors: string[] } | null = null;
// Manifests by asset id + updated_at: an unchanged asset is never downloaded twice. Without a token GitHub
// allows 60 API requests/hour, so the release list is refreshed every 5 minutes instead of every minute.
const manifests = new Map<string, any>();
const ttl = () => (process.env.GITHUB_TOKEN?.trim() ? 60_000 : 300_000);

export async function githubReleases(): Promise<{ releases: OfficialRelease[]; errors: string[] }> {
  const repo = githubRepo();
  if (!repo) return { releases: [], errors: [] };
  if (cache && Date.now() - cache.at < ttl()) return cache;
  const errors: string[] = [];
  const out: OfficialRelease[] = [];
  const authors = (process.env.GITHUB_RELEASE_AUTHORS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=30`, { headers: headers(), signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`GitHub ${repo}: HTTP ${res.status}`);
    const list: any[] = await res.json();
    for (const r of list) {
      if (r.draft || r.prerelease) continue;
      const login = String(r.author?.login ?? '').toLowerCase();
      if (authors.length && !authors.includes(login)) { errors.push(`${r.tag_name}: published by ${login}, not in GITHUB_RELEASE_AUTHORS`); continue; }
      const m = (r.assets ?? []).find((a: any) => a.name === MANIFEST);
      if (!m) continue;
      try {
        const key = `${m.id}:${m.updated_at}`;
        let j: any = manifests.get(key);
        if (!j) {
          const mr = await asset(m);
          if (!mr.ok) throw new Error(`manifest download HTTP ${mr.status}`);
          j = await mr.json();
          manifests.set(key, j);
        }
        if (j.version !== r.tag_name) throw new Error(`manifest version ${j.version} != tag ${r.tag_name}`);
        const cid = CID.parse(String(j.cid)).toV1().toString();
        const allowed = Array.isArray(j.allowedContracts) ? j.allowedContracts.map(String) : [];
        if (!allowed.every((a: string) => ADDR.test(a))) throw new Error('allowedContracts has a non-address');
        const car = (r.assets ?? []).find((a: any) => a.name === CAR_ASSET);
        out.push({ version: j.version, cid, commit: String(j.commit ?? ''), builtAt: String(j.builtAt ?? r.published_at), allowedContracts: allowed,
          notes: typeof j.notes === 'string' ? j.notes.slice(0, 500) : undefined, ...(j.hotfix === true ? { hotfix: true } : {}), source: 'github', url: r.html_url, author: login, carUrl: car?.url });
      } catch (e: any) { errors.push(`${r.tag_name}: ${e.message}`); }
    }
    // GitHub lists newest first; we want oldest → newest so "latest" is last.
    out.sort((a, b) => a.builtAt.localeCompare(b.builtAt));
  } catch (e: any) {
    // GitHub unreachable or rate-limited: keep the last good list. Dropping it would make the guard treat
    // pending requests for official releases as unofficial and cancel them.
    errors.push(e.message);
    if (cache) { cache = { at: Date.now(), releases: cache.releases, errors }; return cache; }
    // Never fetched successfully: no decision can be made yet (the caller's tick fails and retries).
    throw new Error(`official releases unknown: ${e.message}`);
  }
  cache = { at: Date.now(), releases: out, errors };
  return cache;
}

/** All official releases, oldest first. Local entries come first; GitHub entries are appended by date. */
export async function getReleases(): Promise<OfficialRelease[]> {
  const local: OfficialRelease[] = loadReleases().map((r) => ({ ...r, source: 'local' as const }));
  const gh = (await githubReleases()).releases.filter((g) => !local.some((l) => l.cid === g.cid));
  return [...local, ...gh];
}

// Let fetchBundle pull an official release's CAR straight from its GitHub release (verified against the CID).
addCarSource(async (cid) => {
  const rel = (await githubReleases()).releases.find((r) => r.cid === cid && r.carUrl);
  if (!rel) return undefined;
  const res = await fetch(rel.carUrl!, { headers: headers('application/octet-stream'), redirect: 'follow', signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`GitHub CAR for ${rel.version}: HTTP ${res.status}`);
  return { car: new Uint8Array(await res.arrayBuffer()), source: `GitHub release ${rel.version}` };
});
