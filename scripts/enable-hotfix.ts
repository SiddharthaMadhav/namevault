// Opt in to the emergency two-key hotfix path for the instance's name.
//   npm run enable-hotfix
//
// Registers the resolver's multicall(bytes[]) on the vault for the one-step meta-tx path ONLY
// (no time-lock actions), whitelists the dedicated resolver for it, and grants:
//   OWNER        SIGN_META_REQUEST_AND_APPROVE      (can sign a hotfix, cannot submit it)
//   BROADCASTER  EXECUTE_META_REQUEST_AND_APPROVE   (can submit a signed hotfix, cannot create one)
// The guard and the releaser get nothing on it. Trade-off: with BOTH the Owner and the Broadcaster key,
// the site can change without the 24h notice. The guard can't block that; it reports it afterwards.
import { liveChain, txLink, type SendResult } from '../src/lib/chain.ts';
import { actors } from '../src/lib/keys.ts';
import { guardBatch, roleBatch, TxAction, CORE_ROLE_HASHES } from '../src/lib/blox.ts';
import { loadConfig, saveConfig, sel, cmd, HOTFIX_FN, INSTANCE_DIR } from '../src/lib/config.ts';
import type { Hex } from 'viem';

const cfg = loadConfig();
const A = actors(true);
if (!cfg.vault || !cfg.resolver || !cfg.done?.roles3) throw new Error(`run ${cmd('setup')} first (vault, resolver and roles must exist)`);
if (A.owner.address.toLowerCase() !== cfg.owner.toLowerCase()) throw new Error('OWNER_PRIVATE_KEY does not match the Owner in namevault.config.json');
if (A.broadcaster.address.toLowerCase() !== cfg.broadcaster.toLowerCase()) throw new Error('BROADCASTER_PRIVATE_KEY does not match the Broadcaster in namevault.config.json');
const chain = await liveChain();
console.log(`enable two-key hotfix for ${cfg.name} (instance: ${INSTANCE_DIR})\n`);

function record(step: string, r: SendResult & { inner?: string }) {
  console.log(`${r.ok ? '✅' : '❌'} ${step}${r.hash ? `\n     ${txLink(r.hash)}` : ''}${r.inner ? ` (inner ${r.inner})` : ''}${r.ok ? '' : `\n     ${r.revert}`}`);
  if (r.hash) cfg.txs.push({ step, hash: r.hash });
  saveConfig(cfg);
  if (!r.ok) throw new Error(`failed: ${step}`);
}
async function step(key: string, fn: () => Promise<void>) {
  if (cfg.done[key]) { console.log(`⏭  ${key} (already done)`); return; }
  await fn();
  cfg.done[key] = true;
  saveConfig(cfg);
}

const SIGN = TxAction.SIGN_META_REQUEST_AND_APPROVE, EXEC = TxAction.EXECUTE_META_REQUEST_AND_APPROVE;
await step('hotfixGuard', async () => {
  const r = await guardBatch(chain, cfg.vault!, A.owner, A.broadcaster, [
    { signature: HOTFIX_FN.sig, operationName: HOTFIX_FN.op, actions: [SIGN, EXEC], target: cfg.resolver! },
  ]);
  record('hotfix: register resolver multicall for the one-step path only, whitelist the resolver', r);
});
await step('hotfixRoles', async () => {
  const s = sel(HOTFIX_FN.sig) as Hex;
  const r = await roleBatch(chain, cfg.vault!, A.owner, A.broadcaster, [
    { kind: 'grant', role: CORE_ROLE_HASHES.OWNER_ROLE as Hex, selector: s, actions: [SIGN] },
    { kind: 'grant', role: CORE_ROLE_HASHES.BROADCASTER_ROLE as Hex, selector: s, actions: [EXEC] },
  ], 'hotfix role batch');
  record('hotfix: OWNER may sign, BROADCASTER may submit (neither alone is enough)', r);
});
console.log(`\n✅ two-key hotfix enabled. Ship one with: ${cmd('hotfix', '--version <official release>')}`);
