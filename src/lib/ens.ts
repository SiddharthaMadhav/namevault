// ENSv2 Sepolia helpers. Addresses: https://docs.ens.domains/learn/deployments (fetched 2026-12-06).
// Signatures checked against Sourcify-verified sources of the live contracts (ref/ens-live-src/),
// NOT the contracts-v2 main branch, which differs (e.g. main has no unsafeTransfer).
import {
  parseAbi, encodeFunctionData, encodeAbiParameters, keccak256, toBytes, toHex, bytesToHex, namehash, decodeFunctionResult,
  type Address, type Hex, type PrivateKeyAccount,
} from 'viem';
import * as contentHash from '@ensdomains/content-hash';
import { CID } from 'multiformats/cid';
import * as raw from 'multiformats/codecs/raw';
import { sha256 } from 'multiformats/hashes/sha2';
import type { Chain } from './chain.ts';

export const ENS = {
  ETHRegistry: '0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4',
  ETHRegistrar: '0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3',
  VerifiableFactory: '0xda70306c98e97ece36f997a21368e53298572991',
  PermissionedResolverImpl: '0x115eb53f0c60696633855f90b138178fb40b2b2c',
  UniversalResolver: '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe',
  MockUSDC: '0x240b0316df57887dbbe58b586508b19e633a14aa',
} as const satisfies Record<string, Address>;

// RegistryRolesLib (live source)
export const REG = {
  ROLE_SET_SUBREGISTRY: 1n << 20n,
  ROLE_SET_SUBREGISTRY_ADMIN: (1n << 20n) << 128n,
  ROLE_SET_RESOLVER: 1n << 24n,
  ROLE_SET_RESOLVER_ADMIN: (1n << 24n) << 128n,
  ROLE_CAN_TRANSFER_ADMIN: (1n << 28n) << 128n,
  ROLE_RENEW: 1n << 16n,
};
// PermissionedResolverLib (live source)
export const RES = {
  ROLE_SET_ADDRESS: 1n << 0n,
  ROLE_SET_TEXT: 1n << 4n,
  ROLE_SET_CONTENTHASH: 1n << 8n,
  ROLE_UPGRADE: 1n << 124n,
  admin: (r: bigint) => r << 128n,
};
export const ROOT_RESOURCE = 0n;

export const registrarAbi = parseAbi([
  'function commit(bytes32 commitment)',
  'function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)',
  'function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256 tokenId)',
  'function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)',
  'function isAvailable(string label) view returns (bool)',
]);
export const registryAbi = parseAbi([
  'function roles(uint256 anyId, address account) view returns (uint256)',
  'function getTokenId(uint256 anyId) view returns (uint256)',
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function getResolver(string label) view returns (address)',
  'function setResolver(uint256 anyId, address resolver)',
  'function grantRoles(uint256 anyId, uint256 roleBitmap, address account) returns (bool)',
  'function revokeRoles(uint256 anyId, uint256 roleBitmap, address account) returns (bool)',
  'function unsafeTransfer(address to, uint256 tokenId, bytes data)',
  'function safeTransferFrom(address from, address to, uint256 id, uint256 value, bytes data)',
  'function isApprovedForAll(address account, address operator) view returns (bool)',
  'function roleCount(uint256 anyId) view returns (uint256)',
  'function getState(uint256 anyId) view returns ((uint8 status, uint64 expiry, address latestOwner, uint256 tokenId, uint256 resource))',
]);
export const REG_STATUS = ['AVAILABLE', 'RESERVED', 'REGISTERED'] as const;
export const erc20Abi = parseAbi([
  'function mint(address to, uint256 amount)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function balanceOf(address) view returns (uint256)',
]);
export const factoryAbi = parseAbi([
  'function deployProxy(address implementation, uint256 salt, bytes data) returns (address proxy)',
  'function predictProxyAddress(address deployer, uint256 salt) view returns (address)',
  'function verifyContract(address proxy) view returns (address implementation)',
]);
export const resolverAbi = parseAbi([
  'struct Grant { address account; uint256 roleBitmap; }',
  'function initialize(Grant[] grants, bytes[] calls)',
  'function setContenthash(bytes name, bytes hash)',
  'function setText(bytes name, string key, string value)',
  'function setAddress(bytes name, uint256 coinType, bytes addressBytes)',
  'function roles(uint256 resource, address account) view returns (uint256)',
  'function hasRootRoles(uint256 roleBitmap, address account) view returns (bool)',
  'function roleCount(uint256 resource) view returns (uint256)',
  'function resolve(bytes name, bytes data) view returns (bytes)',
  'function grantRootRoles(uint256 roleBitmap, address account) returns (bool)',
]);
export const profileAbi = parseAbi([
  'function contenthash(bytes32 node) view returns (bytes)',
  'function text(bytes32 node, string key) view returns (string)',
  'function addr(bytes32 node, uint256 coinType) view returns (bytes)',
]);
export const universalResolverAbi = parseAbi([
  'function resolve(bytes name, bytes data) view returns (bytes, address)',
]);

/** DNS wire-format encoding (RFC 1035 §3.1), as PermissionedResolver setters expect. */
export function dnsEncode(name: string): Hex {
  const out: number[] = [];
  for (const label of name.split('.')) {
    const b = toBytes(label);
    if (b.length === 0 || b.length > 63) throw new Error(`bad label "${label}"`);
    out.push(b.length, ...b);
  }
  out.push(0);
  return bytesToHex(Uint8Array.from(out));
}

/** A real CIDv1 (raw codec, sha2-256) over some bytes: stands in for a pinned site build. */
export async function cidFor(content: string): Promise<string> {
  const digest = await sha256.digest(new TextEncoder().encode(content));
  return CID.create(1, raw.code, digest).toString();
}
export const encodeContenthash = (cid: string): Hex => `0x${contentHash.encode('ipfs', cid)}` as Hex;
export const decodeContenthash = (h: Hex): string => contentHash.decode(h.slice(2));

export async function read<T = any>(chain: Chain, address: Address, abi: any, functionName: string, args: any[] = [], account?: Address): Promise<T> {
  return chain.client.readContract({ address, abi, functionName, args, account } as any) as Promise<T>;
}

export const call = (abi: any, functionName: string, args: any[]) => encodeFunctionData({ abi, functionName, args } as any);

/**
 * Commit-reveal registration via ETHRegistrar, paid in MockUSDC (mint is public on Sepolia's mock).
 * Returns the register SendResult (tokenId in returnData when ok).
 */
export async function registerName(chain: Chain, payer: PrivateKeyAccount, label: string, owner: Address, resolver: Address, log: (s: string) => void) {
  const duration = 365n * 86400n;
  const secret = keccak256(toBytes(`nv-secret-${label}-${Date.now()}`));
  const zero = '0x0000000000000000000000000000000000000000' as Address;
  const zero32 = `0x${'00'.repeat(32)}` as Hex;
  const [base, premium] = await read<[bigint, bigint]>(chain, ENS.ETHRegistrar, registrarAbi, 'getRegisterPrice', [label, duration, ENS.MockUSDC]);
  const price = base + premium;
  const commitment = await read<Hex>(chain, ENS.ETHRegistrar, registrarAbi, 'makeCommitment', [label, owner, secret, zero, resolver, duration, zero32]);
  const bal = await read<bigint>(chain, ENS.MockUSDC, erc20Abi, 'balanceOf', [payer.address]);
  if (bal < price) {
    const m = await chain.send('MockUSDC.mint', payer, ENS.MockUSDC, call(erc20Abi, 'mint', [payer.address, price * 2n]));
    log(`  MockUSDC.mint(${price * 2n}) → ${m.ok ? 'ok' : m.revert}`);
    if (!m.ok) throw new Error('MockUSDC mint failed: ' + m.revert);
  }
  const a = await chain.send('MockUSDC.approve', payer, ENS.MockUSDC, call(erc20Abi, 'approve', [ENS.ETHRegistrar, price]));
  if (!a.ok) throw new Error('approve failed: ' + a.revert);
  const c = await chain.send('commit', payer, ENS.ETHRegistrar, call(registrarAbi, 'commit', [commitment]));
  if (!c.ok) throw new Error('commit failed: ' + c.revert);
  if (chain.mode === 'sim') await chain.advance(61n);
  else { log('  waiting 65s for MIN_COMMITMENT_AGE…'); await new Promise((r) => setTimeout(r, 65_000)); }
  const r = await chain.send(`register(${label}, owner=${owner})`, payer, ENS.ETHRegistrar,
    call(registrarAbi, 'register', [label, owner, secret, zero, resolver, duration, ENS.MockUSDC, zero32]), { gas: 1_500_000n });
  const tokenId = r.ok ? decodeFunctionResult({ abi: registrarAbi, functionName: 'register', data: r.returnData }) as bigint : undefined;
  return { ...r, tokenId, price };
}

/** Deploy a dedicated PermissionedResolver proxy via VerifiableFactory with roles + initial records. */
export async function deployResolver(chain: Chain, deployer: PrivateKeyAccount, salt: bigint, grants: { account: Address; roleBitmap: bigint }[], calls: Hex[]) {
  const predicted = await read<Address>(chain, ENS.VerifiableFactory, factoryAbi, 'predictProxyAddress', [deployer.address, salt]);
  const init = call(resolverAbi, 'initialize', [grants, calls]);
  const r = await chain.send('VerifiableFactory.deployProxy', deployer, ENS.VerifiableFactory,
    call(factoryAbi, 'deployProxy', [ENS.PermissionedResolverImpl, salt, init]), { gas: 6_000_000n }); // ~2M+ with grants + init records
  return { ...r, resolver: predicted };
}

export async function resolverContenthash(chain: Chain, resolver: Address, name: string): Promise<string | null> {
  const data = call(profileAbi, 'contenthash', [namehash(name)]);
  const out = await read<Hex>(chain, resolver, resolverAbi, 'resolve', [dnsEncode(name), data]);
  const h = decodeFunctionResult({ abi: profileAbi, functionName: 'contenthash', data: out }) as Hex;
  return h && h !== '0x' ? decodeContenthash(h) : null;
}

export async function universalContenthash(chain: Chain, name: string): Promise<{ cid: string | null; resolver: Address }> {
  const data = call(profileAbi, 'contenthash', [namehash(name)]);
  const [out, resolver] = await read<[Hex, Address]>(chain, ENS.UniversalResolver, universalResolverAbi, 'resolve', [dnsEncode(name), data]);
  const h = decodeFunctionResult({ abi: profileAbi, functionName: 'contenthash', data: out }) as Hex;
  return { cid: h && h !== '0x' ? decodeContenthash(h) : null, resolver };
}

export const fmtRoles = (bm: bigint, table: Record<string, bigint>) =>
  bm === 0n ? 'none' : Object.entries(table).filter(([, v]) => typeof v === 'bigint' && (bm & v) === v).map(([k]) => k).join('|') || `0x${bm.toString(16)}`;

export { namehash, toHex, encodeAbiParameters };

/** Text keys copied when adopting an existing name (plus any passed with --copy-text). */
export const COMMON_TEXT_KEYS = ['avatar', 'url', 'description', 'email', 'com.twitter', 'com.github', 'com.discord', 'org.telegram', 'header', 'notice', 'keywords', 'location'];

export interface NameRecords { resolver: Address | null; contenthash: Hex | null; cid: string | null; texts: Record<string, string>; ethAddr: Hex | null }

/** Read a name's current records through the Universal Resolver (what users actually see). */
export async function readRecords(chain: Chain, name: string, textKeys: string[]): Promise<NameRecords> {
  const node = namehash(name), dns = dnsEncode(name);
  const ur = async (data: Hex) => {
    try { return await read<[Hex, Address]>(chain, ENS.UniversalResolver, universalResolverAbi, 'resolve', [dns, data]); } catch { return null; }
  };
  const ch = await ur(call(profileAbi, 'contenthash', [node]));
  const resolver = ch?.[1] ?? null;
  const out: NameRecords = { resolver, contenthash: null, cid: null, texts: {}, ethAddr: null };
  if (!resolver) return out;
  const h = ch ? decodeFunctionResult({ abi: profileAbi, functionName: 'contenthash', data: ch[0] }) as Hex : '0x';
  if (h && h !== '0x') { out.contenthash = h; try { out.cid = decodeContenthash(h); } catch { /* non-IPFS contenthash: copied as raw bytes */ } }
  for (const k of textKeys) {
    const t = await ur(call(profileAbi, 'text', [node, k]));
    const v = t ? decodeFunctionResult({ abi: profileAbi, functionName: 'text', data: t[0] }) as string : '';
    if (v) out.texts[k] = v;
  }
  const a = await ur(call(profileAbi, 'addr', [node, 60n]));
  const av = a ? decodeFunctionResult({ abi: profileAbi, functionName: 'addr', data: a[0] }) as Hex : '0x';
  if (av && av !== '0x') out.ethAddr = av;
  return out;
}
