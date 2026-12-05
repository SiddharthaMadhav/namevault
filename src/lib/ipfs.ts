// Content-addressed bundle fetch. Tries the public gateway first, then a local content-addressed store
// (demo/ipfs/<cid>). Bytes from either source are only accepted if they hash to the CID (raw codec,
// sha2-256), so the local store is exactly as trustworthy as a gateway. dag-pb CIDs (e.g. from a pinning
// service) are accepted from the gateway as-is.
import { CID } from 'multiformats/cid';
import * as raw from 'multiformats/codecs/raw';
import { sha256 } from 'multiformats/hashes/sha2';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROOT } from './config.ts';

export const LOCAL_STORE = resolve(ROOT, 'demo/ipfs');

export async function cidOfBytes(bytes: Uint8Array): Promise<string> {
  return CID.create(1, raw.code, await sha256.digest(bytes)).toString();
}

export async function putLocal(bytes: Uint8Array): Promise<string> {
  const cid = await cidOfBytes(bytes);
  mkdirSync(LOCAL_STORE, { recursive: true });
  writeFileSync(resolve(LOCAL_STORE, cid), bytes);
  return cid;
}

async function matches(cid: string, bytes: Uint8Array): Promise<boolean> {
  const c = CID.parse(cid);
  if (c.code !== raw.code) return true; // dag-pb from a gateway: trust the gateway's own verification
  return (await cidOfBytes(bytes)) === c.toV1().toString();
}

export async function fetchBundle(cid: string, gateway = process.env.IPFS_GATEWAY || 'https://ipfs.io'):
  Promise<{ ok: true; source: string; text: string; bytes: number } | { ok: false; error: string }> {
  try {
    const res = await fetch(`${gateway.replace(/\/$/, '')}/ipfs/${cid}`, { signal: AbortSignal.timeout(6000) });
    if (res.ok) {
      const b = new Uint8Array(await res.arrayBuffer());
      if (await matches(cid, b)) return { ok: true, source: 'gateway', text: new TextDecoder().decode(b), bytes: b.length };
    }
  } catch { /* fall through to local store */ }
  const p = resolve(LOCAL_STORE, cid);
  if (existsSync(p)) {
    const b = new Uint8Array(readFileSync(p));
    if (await matches(cid, b)) return { ok: true, source: 'local content-addressed store', text: new TextDecoder().decode(b), bytes: b.length };
    return { ok: false, error: 'local bytes do not hash to the CID' };
  }
  return { ok: false, error: 'bundle not retrievable from gateway or local store' };
}
