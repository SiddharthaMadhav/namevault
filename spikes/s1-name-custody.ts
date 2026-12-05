// S1: can the vault hold the protected name in ENSv2?
//   npx tsx s1-name-custody.ts          # simulate on pinned Sepolia state (default)
//   npx tsx s1-name-custody.ts --live   # real Sepolia txs from .env keys
//
// Tries, in order:
//   1. register with owner = vault                  (mint runs ERC-1155 receiver check)
//   2. register to EOA, unsafeTransfer to the vault (does "unsafe" skip the receiver check?)
//   3. fallback (c): EOA keeps the token; grant ROLE_SET_RESOLVER to the vault; EOA revokes its own
//      ROLE_SET_RESOLVER + ROLE_SET_RESOLVER_ADMIN. Then prove only the vault can setResolver and
//      nobody can re-grant it.
import { makeChain } from '../src/lib/chain.ts';
import { actors } from '../src/lib/keys.ts';
import { cloneVault } from '../src/lib/blox.ts';
import { ENS, REG, registryAbi, registerName, read, call, fmtRoles } from '../src/lib/ens.ts';
import type { Address } from 'viem';

const results: { step: string; expect: 'ok' | 'revert'; ok: boolean; detail: string }[] = [];
const check = (step: string, expect: 'ok' | 'revert', r: { ok: boolean; revert?: string }, extra = '') => {
  const pass = expect === 'ok' ? r.ok : !r.ok;
  results.push({ step, expect, ok: pass, detail: (r.ok ? 'succeeded' : r.revert ? `reverted: ${r.revert}` : 'false') + (extra ? ` ${extra}` : '') });
  console.log(`${pass ? '✅' : '❌'} ${step} — expected ${expect}; ${r.ok ? 'succeeded' : r.revert ? 'reverted: ' + r.revert : 'false'}${extra ? ' ' + extra : ''}`);
};
const log = (s: string) => console.log(s);

async function main() {
  const chain = await makeChain();
  const live = chain.mode === 'live';
  const A = actors(live);
  const stamp = Date.now().toString(36);
  const ZERO = '0x0000000000000000000000000000000000000000' as Address;

  console.log('\n— vault —');
  const v = await cloneVault(chain, A.owner, A.broadcaster.address, A.recovery, 86400n, BigInt(process.env.VAULT_INDEX ?? (live ? 0 : 7)));
  check('mint BasicAccount vault', 'ok', v, `→ ${v.vault} (gas ${v.gasUsed})`);
  if (!v.ok) throw new Error('vault mint failed: every later check would run against an empty address');
  const vault = v.vault;

  console.log('\n— S1.1 register with owner = vault —');
  const r1 = await registerName(chain, A.owner, `nvs1a${stamp}`, vault, ZERO, log);
  check('register(owner=vault)', 'revert', r1);

  console.log('\n— S1.2 register to EOA, then unsafeTransfer to vault —');
  const label = `nvs1b${stamp}`;
  const r2 = await registerName(chain, A.owner, label, A.owner.address, ZERO, log);
  check('register(owner=EOA)', 'ok', r2, `price ${r2.price} MockUSDC units, tokenId ${r2.tokenId}`);
  if (!r2.tokenId) throw new Error('cannot continue without a registered name');
  const tokenId = r2.tokenId;
  const eoaRoles = await read<bigint>(chain, ENS.ETHRegistry, registryAbi, 'roles', [tokenId, A.owner.address]);
  console.log(`   registrant roles after register: ${fmtRoles(eoaRoles, REG)}`);
  check('unsafeTransfer(EOA → vault)', 'revert',
    await chain.send('unsafeTransfer', A.owner, ENS.ETHRegistry, call(registryAbi, 'unsafeTransfer', [vault, tokenId, '0x'])));
  check('safeTransferFrom(EOA → vault)', 'revert',
    await chain.send('safeTransferFrom', A.owner, ENS.ETHRegistry, call(registryAbi, 'safeTransferFrom', [A.owner.address, vault, tokenId, 1n, '0x'])));

  console.log('\n— S1.3 fallback (c): EOA keeps token, vault gets ROLE_SET_RESOLVER, EOA drops resolver roles —');
  check('EOA grantRoles(SET_RESOLVER → vault)', 'ok',
    await chain.send('grantRoles', A.owner, ENS.ETHRegistry, call(registryAbi, 'grantRoles', [tokenId, REG.ROLE_SET_RESOLVER, vault])));
  // grantRoles regenerates the token (burn + _mint to the *owner*, an EOA), so the token id changes.
  const tokenId2 = await read<bigint>(chain, ENS.ETHRegistry, registryAbi, 'getTokenId', [tokenId]);
  console.log(`   token regenerated: ${tokenId} → ${tokenId2}`);
  check('EOA revokeRoles(SET_RESOLVER | SET_RESOLVER_ADMIN from self)', 'ok',
    await chain.send('revokeRoles', A.owner, ENS.ETHRegistry, call(registryAbi, 'revokeRoles', [tokenId2, REG.ROLE_SET_RESOLVER | REG.ROLE_SET_RESOLVER_ADMIN, A.owner.address])));
  const tokenId3 = await read<bigint>(chain, ENS.ETHRegistry, registryAbi, 'getTokenId', [tokenId2]);
  const [eoaAfter, vaultAfter, ownerOf] = await Promise.all([
    read<bigint>(chain, ENS.ETHRegistry, registryAbi, 'roles', [tokenId3, A.owner.address]),
    read<bigint>(chain, ENS.ETHRegistry, registryAbi, 'roles', [tokenId3, vault]),
    read<Address>(chain, ENS.ETHRegistry, registryAbi, 'ownerOf', [tokenId3]),
  ]);
  console.log(`   owner of token: ${ownerOf}`);
  console.log(`   EOA roles:   ${fmtRoles(eoaAfter, REG)}`);
  console.log(`   vault roles: ${fmtRoles(vaultAfter, REG)}`);
  check('EOA holds no SET_RESOLVER / SET_RESOLVER_ADMIN', 'ok', { ok: (eoaAfter & (REG.ROLE_SET_RESOLVER | REG.ROLE_SET_RESOLVER_ADMIN)) === 0n });
  check('vault holds SET_RESOLVER (no admin)', 'ok', { ok: (vaultAfter & REG.ROLE_SET_RESOLVER) !== 0n && (vaultAfter & REG.ROLE_SET_RESOLVER_ADMIN) === 0n });

  const someResolver = '0x000000000000000000000000000000000000dEaD' as Address;
  check('EOA setResolver', 'revert', await chain.send('setResolver(EOA)', A.owner, ENS.ETHRegistry, call(registryAbi, 'setResolver', [tokenId3, someResolver])));
  check('EOA re-grants itself SET_RESOLVER', 'revert', await chain.send('grantRoles(self)', A.owner, ENS.ETHRegistry, call(registryAbi, 'grantRoles', [tokenId3, REG.ROLE_SET_RESOLVER, A.owner.address])));
  check('guard EOA setResolver', 'revert', await chain.send('setResolver(guard)', A.guard, ENS.ETHRegistry, call(registryAbi, 'setResolver', [tokenId3, someResolver])));
  if (!live) {
    // In sim we can send *as* the vault contract: equivalent to the vault executing this call after
    // an approved time-locked request (S3 covers the Bloxchain path). Live: done in setup step 2.
    const asVault = { address: vault } as any;
    check('vault (as msg.sender) setResolver', 'ok', await chain.send('setResolver(vault)', asVault, ENS.ETHRegistry, call(registryAbi, 'setResolver', [tokenId3, someResolver])));
    const got = await read<Address>(chain, ENS.ETHRegistry, registryAbi, 'getResolver', [label]);
    check('getResolver(label) == new resolver', 'ok', { ok: got.toLowerCase() === someResolver.toLowerCase() }, `(${got})`);
    check('vault grants SET_RESOLVER to an EOA', 'revert', await chain.send('grantRoles(vault→guard)', asVault, ENS.ETHRegistry, call(registryAbi, 'grantRoles', [tokenId3, REG.ROLE_SET_RESOLVER, A.guard.address])));
  }

  // Token transfer still possible (ROLE_CAN_TRANSFER_ADMIN): what does a new holder get?
  check('EOA unsafeTransfer token → guard EOA', 'ok', await chain.send('unsafeTransfer(→guard)', A.owner, ENS.ETHRegistry, call(registryAbi, 'unsafeTransfer', [A.guard.address, tokenId3, '0x'])));
  const newHolderRoles = await read<bigint>(chain, ENS.ETHRegistry, registryAbi, 'roles', [tokenId3, A.guard.address]);
  const vaultStill = await read<bigint>(chain, ENS.ETHRegistry, registryAbi, 'roles', [tokenId3, vault]);
  console.log(`   new holder roles: ${fmtRoles(newHolderRoles, REG)}; vault roles: ${fmtRoles(vaultStill, REG)}`);
  check('new holder cannot setResolver', 'revert', await chain.send('setResolver(new holder)', A.guard, ENS.ETHRegistry, call(registryAbi, 'setResolver', [tokenId3, A.guard.address])));
  check('vault keeps SET_RESOLVER after token transfer', 'ok', { ok: (vaultStill & REG.ROLE_SET_RESOLVER) !== 0n });

  const failed = results.filter((r) => !r.ok);
  console.log(`\nS1 (${chain.mode}): ${results.length - failed.length}/${results.length} checks as expected`);
  if (failed.length) process.exitCode = 1;
}
main().catch((e) => { console.error(e); process.exit(1); });
