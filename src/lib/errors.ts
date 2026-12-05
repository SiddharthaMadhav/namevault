import { ALL_ERROR_ABI } from '@bloxchain/sdk';
import ensErrors from './ens-errors.json' with { type: 'json' };
// ERC-1155 / OZ errors are included in the ENS registry ABI (from Sourcify-verified sources).
const seen = new Set<string>();
export const ERROR_ABI = [...(ALL_ERROR_ABI as any[]), ...(ensErrors as any[]),
  { type: 'error', name: 'Error', inputs: [{ name: 'message', type: 'string' }] },
].filter((e: any) => {
  const k = `${e.name}(${(e.inputs ?? []).map((i: any) => i.type).join(',')})`;
  if (seen.has(k)) return false; seen.add(k); return true;
});
