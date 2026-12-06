// IPFS for NameVault: pin release bundles (single file or whole site folder) and fetch them back
// VERIFIED, file by file, so the guard can scan every file of a site.
//
// Fetch = trustless: ask gateways for a CAR (`?format=car`), check that every block hashes to its CID,
// then walk the UnixFS DAG from the root CID. A gateway can refuse to answer but cannot lie. Verified
// CARs are cached in <instance>/ipfs/<cid>.car; single raw files (the original demo releases) may also
// sit there as <instance>/ipfs/<cid> and are verified the same way.
import { CID } from 'multiformats/cid';
import * as raw from 'multiformats/codecs/raw';
import { sha256 } from 'multiformats/hashes/sha2';
import { CarReader } from '@ipld/car';
import { UnixFS } from 'ipfs-unixfs';
import { importer } from 'ipfs-unixfs-importer';
import { CarWriter } from '@ipld/car/writer';
import * as dagPb from '@ipld/dag-pb';
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { resolve, join, relative, basename } from 'node:path';
import { IPFS_STORE as LOCAL_STORE } from './config.ts';
export { LOCAL_STORE };

export interface BundleFile { path: string; bytes: number; text?: string }
export type Bundle = { ok: true; source: string; files: BundleFile[]; bytes: number } | { ok: false; error: string };

const MAX_FILES = 2000, MAX_BYTES = 50 * 1024 * 1024;
const TEXT_EXT = /\.(html?|js|mjs|cjs|jsx|ts|tsx|css|json|map|txt|md|svg|xml|webmanifest|wasm\.js)$/i;

export async function cidOfBytes(bytes: Uint8Array): Promise<string> {
  return CID.create(1, raw.code, await sha256.digest(bytes)).toString();
}

/** Store one file in the local content-addressed store under its raw CIDv1 (no pinning service). */
export async function putLocal(bytes: Uint8Array): Promise<string> {
  const cid = await cidOfBytes(bytes);
  mkdirSync(LOCAL_STORE, { recursive: true });
  writeFileSync(resolve(LOCAL_STORE, cid), bytes);
  return cid;
}

export function gateways(): string[] {
  const list = [process.env.IPFS_GATEWAY || 'https://ipfs.io', 'https://trustless-gateway.link', 'https://gateway.pinata.cloud', 'https://dweb.link'];
  return [...new Set(list.map((g) => g.replace(/\/$/, '')))];
}

// ---------- pinning (Pinata) ----------

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listFiles(p)); else out.push(p);
  }
  return out;
}

/**
 * Pin a file or a whole folder to Pinata as CIDv1 and return the root CID.
 * A folder becomes a UnixFS directory whose root is the folder itself (served as /ipfs/<cid>/index.html).
 */
export async function pinToPinata(path: string, name: string): Promise<string> {
  const jwt = process.env.PINATA_JWT?.trim();
  if (!jwt) throw new Error('PINATA_JWT is not set');
  const form = new FormData();
  const isDir = statSync(path).isDirectory();
  const files = isDir ? listFiles(path) : [path];
  if (!files.length) throw new Error(`nothing to pin in ${path}`);
  const root = basename(path);
  for (const f of files) {
    // Pinata derives the directory tree from the filepath: "<root>/<relative path>".
    const filepath = isDir ? `${root}/${relative(path, f).split('\\').join('/')}` : basename(f);
    form.append('file', new Blob([readFileSync(f)]), filepath);
  }
  form.append('pinataMetadata', JSON.stringify({ name }));
  form.append('pinataOptions', JSON.stringify({ cidVersion: 1, wrapWithDirectory: false }));
  const res = await fetch('https://api.pinata.cloud/pinning/pinFileToIPFS', { method: 'POST', headers: { authorization: `Bearer ${jwt}` }, body: form });
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok || !j.IpfsHash) throw new Error(`Pinata pin failed: HTTP ${res.status} ${JSON.stringify(j).slice(0, 200)}`);
  return CID.parse(j.IpfsHash).toV1().toString();
}

// ---------- local build (CAR) ----------

/**
 * Build the UnixFS DAG for a file or folder locally (CIDv1, raw leaves, 256 KiB chunks: the IPFS
 * defaults Pinata uses) and return its root CID plus a CAR of every block. Comparing this root with the
 * CID the pinning service returned proves the pinned content is exactly the local build.
 */
export async function buildCar(path: string): Promise<{ cid: string; car: Uint8Array }> {
  const blocks: { cid: CID; bytes: Uint8Array }[] = [];
  const store = {
    async put(cid: CID, val: Uint8Array | Iterable<Uint8Array> | AsyncIterable<Uint8Array>) {
      let bytes: Uint8Array;
      if (val instanceof Uint8Array) bytes = val;
      else { const parts: Uint8Array[] = []; for await (const p of val as AsyncIterable<Uint8Array>) parts.push(p); bytes = Buffer.concat(parts); }
      blocks.push({ cid, bytes });
      return cid;
    },
  };
  const isDir = statSync(path).isDirectory();
  const root = basename(path);
  const source = (isDir ? listFiles(path) : [path]).map((f) => ({
    path: isDir ? `${root}/${relative(path, f).split('\\').join('/')}` : undefined,
    content: readFileSync(f),
  }));
  let rootCid: CID | undefined;
  for await (const e of importer(source as any, store as any, { cidVersion: 1, rawLeaves: true })) {
    if (!isDir || e.path === root) rootCid = e.cid;
  }
  if (!rootCid) throw new Error('import produced no root');
  const { writer, out } = CarWriter.create([rootCid]);
  const chunks: Uint8Array[] = [];
  const collect = (async () => { for await (const c of out) chunks.push(c); })();
  const seen = new Set<string>();
  for (const b of blocks) { const k = b.cid.toString(); if (!seen.has(k)) { seen.add(k); await writer.put(b); } }
  await writer.close();
  await collect;
  return { cid: rootCid.toString(), car: Buffer.concat(chunks) };
}

/** Cache a CAR in the instance store, after verifying it against its CID. */
export async function cacheCar(cid: string, car: Uint8Array): Promise<void> {
  const r = await fromCar(CID.parse(cid), car);
  if (typeof r === 'string') throw new Error(`CAR does not verify against ${cid}: ${r}`);
  mkdirSync(LOCAL_STORE, { recursive: true });
  writeFileSync(resolve(LOCAL_STORE, `${CID.parse(cid).toV1()}.car`), car);
}

// ---------- verified fetch ----------

async function verifyCar(cid: CID, car: Uint8Array): Promise<Map<string, Uint8Array> | string> {
  let reader: CarReader;
  try { reader = await CarReader.fromBytes(car); } catch (e: any) { return `not a CAR: ${e.message}`; }
  const blocks = new Map<string, Uint8Array>();
  for await (const b of reader.blocks()) {
    if (b.cid.multihash.code !== sha256.code) return `unsupported hash in block ${b.cid}`;
    const digest = await sha256.digest(b.bytes);
    if (!equalBytes(digest.digest, b.cid.multihash.digest)) return `block ${b.cid} does not match its hash`;
    blocks.set(mhKey(b.cid), b.bytes);
  }
  if (!blocks.has(mhKey(cid))) return 'root block missing from CAR';
  // Completeness: every block reachable from the root must be present (checked before any walking).
  const queue = [cid], seen = new Set<string>();
  while (queue.length) {
    const c = queue.pop()!;
    const k = mhKey(c);
    if (seen.has(k)) continue;
    seen.add(k);
    const bytes = blocks.get(k);
    if (!bytes) return `block ${c} missing from CAR (incomplete bundle)`;
    if (c.code === dagPb.code) { try { for (const l of dagPb.decode(bytes).Links) queue.push(l.Hash as CID); } catch (e: any) { return `bad dag-pb block ${c}: ${e.message}`; } }
    else if (c.code !== raw.code) return `unsupported codec in ${c}`;
    if (seen.size > MAX_FILES * 4) return 'bundle too large to scan';
  }
  return blocks;
}
/** Block key: the multihash bytes (CIDv0/v1 and codec-independent). */
const mhKey = (c: CID) => Buffer.from(c.multihash.bytes).toString('hex');
const equalBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

function isText(path: string, b: Uint8Array): boolean {
  if (TEXT_EXT.test(path)) return true;
  const head = b.subarray(0, 1024);
  return !head.includes(0) && head.length > 0 && !/\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|mp4|webm|pdf|zip)$/i.test(path);
}

/**
 * Walk a (complete, hash-verified) UnixFS DAG and return every file. Handles raw leaves, dag-pb files
 * split into chunks, and plain directories. HAMT-sharded directories (thousands of entries) are refused.
 */
function walk(root: CID, blocks: Map<string, Uint8Array>): BundleFile[] | string {
  const files: BundleFile[] = [];
  let total = 0;
  const block = (c: CID) => { const b = blocks.get(mhKey(c)); if (!b) throw new Error(`block ${c} missing`); return b; };
  function fileBytes(c: CID, depth = 0): Uint8Array[] {
    if (depth > 64) throw new Error('file DAG too deep');
    if (c.code === raw.code) return [block(c)];
    const node = dagPb.decode(block(c));
    const fs = UnixFS.unmarshal(node.Data ?? new Uint8Array());
    if (fs.type !== 'file' && fs.type !== 'raw') throw new Error(`expected a file at ${c}, got ${fs.type}`);
    const parts: Uint8Array[] = fs.data?.length ? [fs.data] : [];
    for (const l of node.Links) parts.push(...fileBytes(l.Hash as CID, depth + 1));
    return parts;
  }
  function visit(c: CID, path: string, depth: number) {
    if (depth > 32) throw new Error('directory tree too deep');
    if (files.length > MAX_FILES || total > MAX_BYTES) throw new Error('bundle too large to scan');
    if (c.code === dagPb.code) {
      const node = dagPb.decode(block(c));
      const fs = UnixFS.unmarshal(node.Data ?? new Uint8Array());
      if (fs.type === 'directory') {
        for (const l of node.Links) {
          const name = l.Name ?? '';
          if (!name || name.includes('/') || name === '.' || name === '..') throw new Error(`bad entry name "${name}"`);
          visit(l.Hash as CID, path ? `${path}/${name}` : name, depth + 1);
        }
        return;
      }
      if (fs.type === 'hamt-sharded-directory') throw new Error('sharded directories are not supported');
    }
    const bytes = Buffer.concat(fileBytes(c));
    total += bytes.length;
    const name = path || 'index.html';
    files.push({ path: name, bytes: bytes.length, ...(isText(name, bytes) ? { text: bytes.toString('utf8') } : {}) });
  }
  try { visit(root, '', 0); } catch (e: any) { return e.message; }
  return files;
}

async function fromCar(cid: CID, car: Uint8Array) {
  const blocks = await verifyCar(cid, car);
  if (typeof blocks === 'string') return blocks;
  return walk(cid, blocks);
}

/** Fetch a bundle by CID and return every file (text decoded for text files), verified against the CID. */
export type CarSource = (cid: string) => Promise<{ car: Uint8Array; source: string } | undefined>;
const carSources: CarSource[] = [];
/** Register an extra place to get CARs from (tried after the local cache, before public gateways). */
export const addCarSource = (s: CarSource) => carSources.push(s);

export async function fetchBundle(cidStr: string): Promise<Bundle> {
  let cid: CID;
  try { cid = CID.parse(cidStr); } catch { return { ok: false, error: `invalid CID ${cidStr}` }; }
  const v1 = cid.toV1().toString();
  const summary = (files: BundleFile[], source: string): Bundle => ({ ok: true, source, files, bytes: files.reduce((s, f) => s + f.bytes, 0) });

  // 1. local cache: verified CAR, or a single raw block
  const carPath = resolve(LOCAL_STORE, `${v1}.car`), rawPath = resolve(LOCAL_STORE, v1);
  if (existsSync(carPath)) {
    const r = await fromCar(cid, new Uint8Array(readFileSync(carPath)));
    if (typeof r !== 'string') return summary(r, 'local verified CAR cache');
  }
  if (existsSync(rawPath) && cid.code === raw.code) {
    const b = new Uint8Array(readFileSync(rawPath));
    if ((await cidOfBytes(b)) === v1) return summary([{ path: 'index.html', bytes: b.length, text: Buffer.from(b).toString('utf8') }], 'local content-addressed store');
  }
  const errors: string[] = [];
  // 2. registered CAR sources (GitHub release assets for official releases)
  for (const src of carSources) {
    try {
      const got = await src(v1);
      if (!got) continue;
      const r = await fromCar(cid, got.car);
      if (typeof r === 'string') { errors.push(`${got.source}: ${r}`); continue; }
      mkdirSync(LOCAL_STORE, { recursive: true });
      writeFileSync(carPath, got.car);
      return summary(r, `${got.source} (CAR verified)`);
    } catch (e: any) { errors.push(e.message); }
  }
  // 3. trustless gateways
  for (const gw of gateways()) {
    try {
      const res = await fetch(`${gw}/ipfs/${v1}?format=car&dag-scope=all`, { headers: { accept: 'application/vnd.ipld.car' }, signal: AbortSignal.timeout(15_000) });
      if (!res.ok) { errors.push(`${new URL(gw).host}: HTTP ${res.status}`); continue; }
      const car = new Uint8Array(await res.arrayBuffer());
      const r = await fromCar(cid, car);
      if (typeof r === 'string') { errors.push(`${new URL(gw).host}: ${r}`); continue; }
      mkdirSync(LOCAL_STORE, { recursive: true });
      writeFileSync(carPath, car);
      return summary(r, `gateway ${new URL(gw).host} (CAR verified)`);
    } catch (e: any) { errors.push(`${new URL(gw).host}: ${e.name === 'TimeoutError' ? 'timeout' : e.message}`); }
  }
  return { ok: false, error: `bundle not retrievable/verifiable: ${errors.join('; ')}` };
}
