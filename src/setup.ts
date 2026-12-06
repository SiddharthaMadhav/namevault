// `npm run setup`: live Sepolia setup of a NameVault-protected ENSv2 name (S1 option (c), see README).
//   1. fund guard + releaser with a little gas from the Owner (if needed)
//   2. mint the vault (Bloxchain BasicAccount, 1-day time lock)
//   3. deploy the dedicated PermissionedResolver: only the vault holds SET_CONTENTHASH|SET_TEXT|SET_ADDRESS,
//      nobody holds any admin or UPGRADE; initial records = v1 contenthash + `namevault` text
//   4. NEW name: register it to the Owner with resolver = dedicated resolver
//      EXISTING name (--adopt): the Owner must hold it with SET_RESOLVER + admin and be the only role holder;
//      its current records (contenthash, common text keys, ETH address) are copied into the new resolver,
//      then the Owner points the name at it (atomic switch, no downtime)
//   5. Owner grants the vault ROLE_SET_RESOLVER, then revokes its own SET_RESOLVER + SET_RESOLVER_ADMIN
//   6. guard config batches: register setContenthash/setText/setAddress (target resolver) and
//      setResolver (target registry); whitelist each target
//   7. role batches per CLAUDE.md §3
// Resumable: each finished step is recorded in namevault.config.json and skipped on re-run.
import { encodeFunctionData, formatEther, parseEther, keccak256, toBytes, type Address, type Hex } from 'viem';
import { ABIS } from '@bloxchain/sdk';
import { liveChain, txLink, addrLink, type SendResult } from './lib/chain.ts';
import { actors } from './lib/keys.ts';
import { cloneVault, guardBatch, roleBatch, roleHash, TxAction, GC_SEL, CORE_ROLE_HASHES, ACCOUNT_ABI } from './lib/blox.ts';
import { ENS, REG, RES, REG_STATUS, COMMON_TEXT_KEYS, registryAbi, resolverAbi, registerName, deployResolver, dnsEncode, encodeContenthash, call, read, readRecords, universalContenthash, fmtRoles, type NameRecords } from './lib/ens.ts';
import { CONFIG_PATH, INSTANCE_DIR, FN, sel, cmd, saveConfig, type NVConfig } from './lib/config.ts';
import { getReleases } from './lib/releases.ts';
import { existsSync, readFileSync } from 'node:fs';

const A = actors(true);
const chain = await liveChain();
const name = (process.env.PROTECTED_NAME ?? '').trim();
if (!name) throw new Error('set PROTECTED_NAME in .env to the .eth name to protect');
const label = name.replace(/\.eth$/, '');
if (label.includes('.')) throw new Error('PROTECTED_NAME must be a second-level .eth name');

const ADOPT = process.argv.includes('--adopt');
const copyTextArg = (() => { const i = process.argv.indexOf('--copy-text'); return i >= 0 ? process.argv[i + 1].split(',').map((s) => s.trim()).filter(Boolean) : []; })();
const labelId = BigInt(keccak256(toBytes(label)));

const cfg: NVConfig & { mode?: 'register' | 'adopt'; adopted?: NameRecords & { textKeys: string[] } } = existsSync(CONFIG_PATH) ? JSON.parse(readFileSync(CONFIG_PATH, 'utf8')) : {
  network: 'sepolia', name, label, registry: ENS.ETHRegistry,
  owner: A.owner.address, broadcaster: A.broadcaster.address, recovery: A.recovery, guard: A.guard.address, releaser: A.releaser.address,
  timelockSec: 86400, done: {}, txs: [],
};
if (cfg.name !== name) throw new Error(`namevault.config.json is for ${cfg.name}, PROTECTED_NAME is ${name}; move the config away to start over`);

function record(step: string, r: SendResult & { inner?: string }) {
  const ok = r.ok;
  console.log(`${ok ? '✅' : '❌'} ${step}${r.hash ? `\n     ${txLink(r.hash)}` : ''}${r.inner ? ` (inner ${r.inner})` : ''}${ok ? '' : `\n     ${r.revert}`}`);
  if (r.hash) cfg.txs.push({ step, hash: r.hash });
  saveConfig(cfg);
  if (!ok) throw new Error(`setup step failed: ${step}`);
}
async function step(key: string, fn: () => Promise<void>) {
  if (cfg.done[key]) { console.log(`⏭  ${key} (already done)`); return; }
  await fn();
  cfg.done[key] = true;
  saveConfig(cfg);
}

console.log(`NameVault setup for ${name} on Sepolia (instance: ${INSTANCE_DIR})\n`);

// ---------- preflight: new name, or adopt an existing one ----------
const REG_ROLES = { ROLE_SET_SUBREGISTRY: REG.ROLE_SET_SUBREGISTRY, ROLE_SET_SUBREGISTRY_ADMIN: REG.ROLE_SET_SUBREGISTRY_ADMIN,
  ROLE_SET_RESOLVER: REG.ROLE_SET_RESOLVER, ROLE_SET_RESOLVER_ADMIN: REG.ROLE_SET_RESOLVER_ADMIN, ROLE_CAN_TRANSFER_ADMIN: REG.ROLE_CAN_TRANSFER_ADMIN, ROLE_RENEW: REG.ROLE_RENEW };
// Configs from before the adopt path existed were always registrations.
if (cfg.done.register && !cfg.mode) { cfg.mode = 'register'; cfg.done.preflight = true; saveConfig(cfg); }
await step('preflight', async () => {
  const st = await read<any>(chain, ENS.ETHRegistry, registryAbi, 'getState', [labelId]);
  const status = REG_STATUS[Number(st.status)] ?? String(st.status);
  console.log(`${name}: ${status}${status === 'REGISTERED' ? `, owner ${st.latestOwner}, expires ${new Date(Number(st.expiry) * 1000).toISOString().slice(0, 10)}` : ''}`);
  if (status === 'AVAILABLE') {
    if (ADOPT) throw new Error(`${name} is not registered: drop --adopt to register it`);
    cfg.mode = 'register';
    return;
  }
  if (status !== 'REGISTERED') throw new Error(`${name} is ${status}: cannot be registered or adopted`);
  if (!ADOPT) throw new Error(`${name} is already registered. To put an existing name under NameVault run: ${cmd('setup', '--adopt [--copy-text key1,key2]')}`);
  // The Owner must hold the name, with SET_RESOLVER + admin, and be the ONLY account with roles on it.
  const holder = await read<Address>(chain, ENS.ETHRegistry, registryAbi, 'ownerOf', [st.tokenId]);
  if (holder.toLowerCase() !== A.owner.address.toLowerCase()) throw new Error(`${name} is held by ${holder}, not the Owner key ${A.owner.address}`);
  const ownerRoles = await read<bigint>(chain, ENS.ETHRegistry, registryAbi, 'roles', [labelId, A.owner.address]);
  const counts = await read<bigint>(chain, ENS.ETHRegistry, registryAbi, 'roleCount', [labelId]);
  console.log(`   Owner roles: ${fmtRoles(ownerRoles, REG_ROLES)}`);
  const need = REG.ROLE_SET_RESOLVER | REG.ROLE_SET_RESOLVER_ADMIN;
  if ((ownerRoles & need) !== need) throw new Error('the Owner no longer holds ROLE_SET_RESOLVER + its admin on this name, so it cannot hand them to the vault');
  // roleCount packs one 4-bit holder count per role, at the role's own bit: == ownerRoles ⇔ nobody else holds any role.
  if (counts !== ownerRoles) throw new Error(`other accounts hold roles on ${name} (roleCount 0x${counts.toString(16)} vs Owner 0x${ownerRoles.toString(16)}): revoke them first`);
  console.log('   ✅ Owner is the only role holder on the name');
  for (const [who, a] of [['Guard', A.guard.address], ['Releaser', A.releaser.address], ['Broadcaster', A.broadcaster.address]] as const)
    if (await read<boolean>(chain, ENS.ETHRegistry, registryAbi, 'isApprovedForAll', [A.owner.address, a])) throw new Error(`the Owner has an operator approval for the ${who}: revoke it first`);
  // Copy what users see today.
  const textKeys = [...new Set([...COMMON_TEXT_KEYS, ...copyTextArg])];
  const rec = await readRecords(chain, name, textKeys);
  cfg.mode = 'adopt';
  cfg.adopted = { ...rec, textKeys };
  console.log(`   current resolver: ${rec.resolver ?? 'none'}`);
  console.log(`   records to copy:  contenthash ${rec.cid ?? rec.contenthash ?? '—'} | ETH ${rec.ethAddr ?? '—'} | text ${Object.keys(rec.texts).join(', ') || '—'}`);
  console.log('   (not copied: other coin types, ABI, pubkey, interfaces, and text keys not listed; pass --copy-text to add keys)');
});
const MODE = cfg.mode!;

await step('fund', async () => {
  for (const [who, addr, want] of [['guard', A.guard.address, '0.004'], ['releaser', A.releaser.address, '0.002']] as const) {
    const bal = await chain.client.getBalance({ address: addr });
    if (bal >= parseEther(want) / 2n) { console.log(`✅ ${who} has ${formatEther(bal)} ETH`); continue; }
    const r = await chain.send(`fund ${who}`, A.owner, addr, '0x', { value: parseEther(want) });
    record(`fund ${who} with ${want} ETH from Owner`, r);
  }
});

await step('vault', async () => {
  // Pick the first unused deterministic clone index for this owner.
  let index = BigInt(process.env.VAULT_INDEX ?? Math.floor(Date.now() / 1000));
  const v = await cloneVault(chain, A.owner, A.broadcaster.address, A.recovery, 86400n, index);
  cfg.vault = v.vault; cfg.vaultIndex = index.toString();
  record(`mint vault (BasicFactory.cloneBloxDeterministic, 1-day lock) → ${v.vault}`, v);
  const code = await chain.client.getCode({ address: v.vault });
  if (!code || code === '0x') throw new Error('vault has no code after mint');
});
const vault = cfg.vault!;

// Initial website: an adopted name keeps its current contenthash; a new name starts at the first release.
const firstRelease = (await getReleases())[0];
const keepHash = MODE === 'adopt' ? cfg.adopted?.contenthash ?? null : null;
if (!cfg.done.resolver && !keepHash && !firstRelease) throw new Error(`no release in ${INSTANCE_DIR}/releases.json: run "${cmd('add-release', '<site> --version v1.0.0')}" first`);
const v1 = cfg.initialCid ?? (keepHash ? (cfg.adopted?.cid ?? keepHash) : firstRelease.cid);
const dns = dnsEncode(name);
// Vault-only setter roles. No admin roles and no ROLE_UPGRADE for anyone: nobody can ever grant
// resolver roles or upgrade the proxy (CLAUDE.md §5.2 hijack vectors closed, not just guarded).
const VAULT_RES_BITS = RES.ROLE_SET_CONTENTHASH | RES.ROLE_SET_TEXT | RES.ROLE_SET_ADDRESS;

await step('resolver', async () => {
  const nvText = JSON.stringify({ vault, timelockSec: 86400, guard: A.guard.address });
  const calls = [
    call(resolverAbi, 'setContenthash', [dns, keepHash ?? encodeContenthash(v1)]),
    call(resolverAbi, 'setText', [dns, 'namevault', nvText]),
  ];
  if (MODE === 'adopt') {
    for (const [k, v] of Object.entries(cfg.adopted!.texts)) if (k !== 'namevault') calls.push(call(resolverAbi, 'setText', [dns, k, v]));
    if (cfg.adopted!.ethAddr) calls.push(call(resolverAbi, 'setAddress', [dns, 60n, cfg.adopted!.ethAddr]));
  }
  const d = await deployResolver(chain, A.owner, BigInt(keccak256(toBytes(`namevault:${name}:${vault}`))), [{ account: vault, roleBitmap: VAULT_RES_BITS }], calls);
  cfg.resolver = d.resolver; cfg.initialCid = v1;
  record(`deploy dedicated PermissionedResolver (vault-only roles, ${MODE === 'adopt' ? `${calls.length - 1} copied record(s)` : 'contenthash = v1'}) → ${d.resolver}`, d);
});
const resolver = cfg.resolver!;

if (MODE === 'register') await step('register', async () => {
  const r = await registerName(chain, A.owner, label, A.owner.address, resolver, console.log);
  record(`register ${name} (owner = Owner EOA, resolver = dedicated resolver, 1 year, MockUSDC)`, r);
});
if (MODE === 'adopt') await step('pointResolver', async () => {
  // The Owner still holds SET_RESOLVER at this point; this is its last use of it.
  const r = await chain.send('setResolver', A.owner, ENS.ETHRegistry, call(registryAbi, 'setResolver', [labelId, resolver]), { gas: 500_000n });
  record(`Owner points the existing name at the dedicated resolver (was ${cfg.adopted!.resolver ?? 'none'})`, r);
  // Nothing users see may change: compare before/after through the Universal Resolver.
  const after = await readRecords(chain, name, cfg.adopted!.textKeys);
  const before = cfg.adopted!;
  const diffs: string[] = [];
  if ((after.contenthash ?? null) !== (before.contenthash ?? null)) diffs.push(`contenthash ${before.contenthash} → ${after.contenthash}`);
  if ((after.ethAddr ?? null)?.toLowerCase() !== (before.ethAddr ?? null)?.toLowerCase()) diffs.push(`ETH ${before.ethAddr} → ${after.ethAddr}`);
  for (const k of before.textKeys) if ((before.texts[k] ?? '') !== (after.texts[k] ?? '')) diffs.push(`text ${k}`);
  console.log(diffs.length ? `⚠️  records differ after the switch: ${diffs.join('; ')}` : '✅ records unchanged after the switch (Universal Resolver)');
});

await step('grantVaultSetResolver', async () => {
  const r = await chain.send('grantRoles', A.owner, ENS.ETHRegistry, call(registryAbi, 'grantRoles', [labelId, REG.ROLE_SET_RESOLVER, vault]), { gas: 1_000_000n });
  record('Owner grants the vault ROLE_SET_RESOLVER on the name', r);
});
await step('ownerRevokesResolver', async () => {
  const r = await chain.send('revokeRoles', A.owner, ENS.ETHRegistry, call(registryAbi, 'revokeRoles', [labelId, REG.ROLE_SET_RESOLVER | REG.ROLE_SET_RESOLVER_ADMIN, A.owner.address]), { gas: 1_000_000n });
  record('Owner revokes its own ROLE_SET_RESOLVER + ROLE_SET_RESOLVER_ADMIN (nobody can re-grant it)', r);
});

const ALL3 = [TxAction.EXECUTE_TIME_DELAY_REQUEST, TxAction.EXECUTE_TIME_DELAY_APPROVE, TxAction.EXECUTE_TIME_DELAY_CANCEL];
await step('guardBatchA', async () => {
  const r = await guardBatch(chain, vault, A.owner, A.broadcaster, [
    { signature: FN.setContenthash.sig, operationName: FN.setContenthash.op, actions: ALL3, target: resolver },
    { signature: FN.setText.sig, operationName: FN.setText.op, actions: ALL3, target: resolver },
  ]);
  record('guard config batch A: register setContenthash + setText, whitelist the resolver', r);
});
await step('guardBatchB', async () => {
  const r = await guardBatch(chain, vault, A.owner, A.broadcaster, [
    { signature: FN.setAddress.sig, operationName: FN.setAddress.op, actions: ALL3, target: resolver },
    { signature: FN.setResolver.sig, operationName: FN.setResolver.op, actions: ALL3, target: ENS.ETHRegistry },
  ]);
  record('guard config batch B: register setAddress (resolver) + setResolver (registry), whitelist targets', r);
});

const GUARD = roleHash('GUARD_AGENT'), RELEASER = roleHash('RELEASER'), OWNER = CORE_ROLE_HASHES.OWNER_ROLE as Hex;
const RQ = TxAction.EXECUTE_TIME_DELAY_REQUEST, AP = TxAction.EXECUTE_TIME_DELAY_APPROVE, CA = TxAction.EXECUTE_TIME_DELAY_CANCEL;
await step('roles1', async () => {
  const r = await roleBatch(chain, vault, A.owner, A.broadcaster, [
    { kind: 'create', name: 'GUARD_AGENT', maxWallets: 3n }, { kind: 'wallet', role: GUARD, wallet: A.guard.address },
    { kind: 'create', name: 'RELEASER', maxWallets: 5n }, { kind: 'wallet', role: RELEASER, wallet: A.releaser.address },
  ], 'role batch 1');
  record('role batch 1: create GUARD_AGENT + RELEASER, add their wallets', r);
});
await step('roles2', async () => {
  const r = await roleBatch(chain, vault, A.owner, A.broadcaster, [
    // GUARD_AGENT: request + cancel on resolver setters, cancel only on setResolver. Never approve.
    { kind: 'grant', role: GUARD, selector: sel(FN.setContenthash.sig), actions: [RQ, CA] },
    { kind: 'grant', role: GUARD, selector: sel(FN.setText.sig), actions: [RQ, CA] },
    { kind: 'grant', role: GUARD, selector: sel(FN.setAddress.sig), actions: [RQ, CA] },
    { kind: 'grant', role: GUARD, selector: sel(FN.setResolver.sig), actions: [CA] },
    { kind: 'grant', role: GUARD, selector: GC_SEL.EXECUTE_WITH_TIMELOCK_SELECTOR as Hex, actions: [RQ] },
    { kind: 'grant', role: GUARD, selector: GC_SEL.CANCEL_TIMELOCK_EXECUTION_SELECTOR as Hex, actions: [CA] },
  ], 'role batch 2');
  record('role batch 2: GUARD_AGENT grants (request+cancel; cancel-only on setResolver; no approve)', r);
});
await step('roles3', async () => {
  const r = await roleBatch(chain, vault, A.owner, A.broadcaster, [
    // RELEASER: request setContenthash only.
    { kind: 'grant', role: RELEASER, selector: sel(FN.setContenthash.sig), actions: [RQ] },
    { kind: 'grant', role: RELEASER, selector: GC_SEL.EXECUTE_WITH_TIMELOCK_SELECTOR as Hex, actions: [RQ] },
    // OWNER: approve + cancel everything (handler grants are built into a fresh BasicAccount).
    { kind: 'grant', role: OWNER, selector: sel(FN.setContenthash.sig), actions: [AP, CA] },
    { kind: 'grant', role: OWNER, selector: sel(FN.setText.sig), actions: [AP, CA] },
    { kind: 'grant', role: OWNER, selector: sel(FN.setAddress.sig), actions: [AP, CA] },
    { kind: 'grant', role: OWNER, selector: sel(FN.setResolver.sig), actions: [RQ, AP, CA] },
  ], 'role batch 3');
  record('role batch 3: RELEASER (request contenthash) + OWNER (approve/cancel all)', r);
});

console.log('\n— result —');
const ur = await universalContenthash(chain, name).catch((e) => ({ cid: `error: ${e.shortMessage ?? e.message}`, resolver: '?' }));
console.log(`name:      ${name}`);
console.log(`vault:     ${vault}  ${addrLink(vault)}`);
console.log(`resolver:  ${resolver}  ${addrLink(resolver)}`);
console.log(`contenthash via Universal Resolver: ${ur.cid} (resolver ${ur.resolver})`);
console.log(`\nAll setup txs:`);
for (const t of cfg.txs) console.log(`  ${t.step}\n    ${txLink(t.hash)}`);
console.log(`\nNext: ${cmd('verify')}`);
