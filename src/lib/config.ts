// namevault.config.json: written by `npm run setup`, read by everything else. Addresses only, no keys.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { keccak256, toBytes, type Address, type Hex } from 'viem';
import { loadDotEnv } from './keys.ts';

export const ROOT = resolve(import.meta.dirname, '../..');
loadDotEnv();
// Everything that belongs to ONE protected name lives in the instance folder (default ./instance,
// override with NAMEVAULT_DIR). The code stays generic; the demo deployment lives in demo/instance.
export const INSTANCE_DIR = resolve(ROOT, process.env.NAMEVAULT_DIR?.trim() || 'instance');
export const CONFIG_PATH = resolve(INSTANCE_DIR, 'namevault.config.json');
export const RELEASES_PATH = resolve(INSTANCE_DIR, 'releases.json');
export const STATE_PATH = resolve(INSTANCE_DIR, 'guard-state.json');
export const IPFS_STORE = resolve(INSTANCE_DIR, 'ipfs');
export const ensureInstanceDir = () => mkdirSync(INSTANCE_DIR, { recursive: true });

export const sel = (sig: string) => keccak256(toBytes(sig)).slice(0, 10) as Hex;
export const FN = {
  setContenthash: { sig: 'setContenthash(bytes,bytes)', op: 'ENS_SET_CONTENTHASH' },
  setText: { sig: 'setText(bytes,string,string)', op: 'ENS_SET_TEXT' },
  setAddress: { sig: 'setAddress(bytes,uint256,bytes)', op: 'ENS_SET_ADDRESS' },
  setResolver: { sig: 'setResolver(uint256,address)', op: 'ENS_SET_RESOLVER' },
} as const;
export type FnName = keyof typeof FN;
export const fnBySelector = (s: string) => (Object.keys(FN) as FnName[]).find((k) => sel(FN[k].sig) === s.toLowerCase());

export interface SetupTx { step: string; hash: string }
export interface NVConfig {
  network: 'sepolia';
  name: string;
  label: string;
  vault?: Address;
  vaultIndex?: string;
  resolver?: Address;
  registry: Address;
  owner: Address;
  broadcaster: Address;
  recovery: Address;
  guard: Address;
  releaser: Address;
  timelockSec: number;
  initialCid?: string;
  done: Record<string, boolean>;
  txs: SetupTx[];
}

export function loadConfig(): NVConfig {
  loadDotEnv();
  if (!existsSync(CONFIG_PATH)) throw new Error(`${CONFIG_PATH} not found: run \`npm run setup\` first (or set NAMEVAULT_DIR)`);
  return JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
}
export function saveConfig(c: NVConfig) { ensureInstanceDir(); writeFileSync(CONFIG_PATH, JSON.stringify(c, null, 2) + '\n'); }

export interface Release { version: string; cid: string; commit: string; builtAt: string; allowedContracts: string[]; notes?: string }
export const loadReleases = (): Release[] => (existsSync(RELEASES_PATH) ? JSON.parse(readFileSync(RELEASES_PATH, 'utf8')) : []);
export function saveReleases(r: Release[]) { ensureInstanceDir(); writeFileSync(RELEASES_PATH, JSON.stringify(r, null, 2) + '\n'); }
