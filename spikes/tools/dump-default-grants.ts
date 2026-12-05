import { simChain } from '../../src/lib/chain.ts';
import { actors } from '../../src/lib/keys.ts';
import { cloneVault, ACCOUNT_ABI, CORE_ROLE_HASHES, GC_SEL } from '../../src/lib/blox.ts';
import { getActionsFromBitmap, txActionName } from '@bloxchain/sdk';
const chain = await simChain();
const A = actors(false);
const v = await cloneVault(chain, A.owner, A.broadcaster.address, A.recovery, 86400n, 7n);
const selName: Record<string, string> = Object.fromEntries(Object.entries(GC_SEL).map(([k, s]) => [String(s).toLowerCase(), k]));
for (const [name, h] of Object.entries(CORE_ROLE_HASHES)) {
  const perms = await chain.client.readContract({ address: v.vault, abi: ACCOUNT_ABI, functionName: 'getActiveRolePermissions', args: [h], account: A.owner.address } as any) as any[];
  console.log(`${name}: ${perms.length} grants`);
  for (const p of perms) {
    const acts = (getActionsFromBitmap as any)(Number(p.grantedActionsBitmap)).map((a: number) => (txActionName as any)(a)).join(',');
    console.log(`  ${p.functionSelector} ${selName[p.functionSelector.toLowerCase()] ?? ''} [${acts}] handlers ${p.handlerForSelectors.join(',')}`);
  }
}
