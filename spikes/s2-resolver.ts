// S2: can the vault get its own PermissionedResolver where only the vault holds roles?
//   npx tsx s2-resolver.ts          # simulate on pinned Sepolia state (default)
//   npx tsx s2-resolver.ts --live   # real Sepolia txs from .env keys
//
// Deploys via VerifiableFactory with grants = [{vault: CONTENTHASH|TEXT|ADDRESS + admins + UPGRADE}]
// and calls = initial records (contenthash v1 + `namevault` text). Confirms the deployer has zero
// roles, then registers a name pointing at the resolver and reads it back through the Universal Resolver.
import { makeChain } from '../src/lib/chain.ts';
import { actors } from '../src/lib/keys.ts';
import { cloneVault } from '../src/lib/blox.ts';
import {
  ENS, RES, ROOT_RESOURCE, resolverAbi, factoryAbi, registryAbi, profileAbi, universalResolverAbi,
  registerName, deployResolver, resolverContenthash, universalContenthash, dnsEncode, cidFor, encodeContenthash,
  read, call, fmtRoles, namehash,
} from '../src/lib/ens.ts';
import { decodeFunctionResult, type Address, type Hex } from 'viem';

const results: { step: string; ok: boolean }[] = [];
const check = (step: string, expect: 'ok' | 'revert', r: { ok: boolean; revert?: string }, extra = '') => {
  const pass = expect === 'ok' ? r.ok : !r.ok;
  results.push({ step, ok: pass });
  console.log(`${pass ? '✅' : '❌'} ${step} — expected ${expect}; ${r.ok ? 'succeeded' : r.revert ? 'reverted: ' + r.revert : 'false'}${extra ? ' ' + extra : ''}`);
};
const RES_TABLE = {
  ROLE_SET_ADDRESS: RES.ROLE_SET_ADDRESS, ROLE_SET_TEXT: RES.ROLE_SET_TEXT, ROLE_SET_CONTENTHASH: RES.ROLE_SET_CONTENTHASH, ROLE_UPGRADE: RES.ROLE_UPGRADE,
  ROLE_SET_ADDRESS_ADMIN: RES.admin(RES.ROLE_SET_ADDRESS), ROLE_SET_TEXT_ADMIN: RES.admin(RES.ROLE_SET_TEXT),
  ROLE_SET_CONTENTHASH_ADMIN: RES.admin(RES.ROLE_SET_CONTENTHASH), ROLE_UPGRADE_ADMIN: RES.admin(RES.ROLE_UPGRADE),
};

async function main() {
  const chain = await makeChain();
  const live = chain.mode === 'live';
  const A = actors(live);
  const label = `nvs2${Date.now().toString(36)}`;
  const name = `${label}.eth`;
  const dns = dnsEncode(name);

  const v = await cloneVault(chain, A.owner, A.broadcaster.address, A.recovery, 86400n, BigInt(process.env.VAULT_INDEX ?? (live ? 0 : 7)));
  check('mint vault', 'ok', v, `→ ${v.vault}`);
  if (!v.ok) throw new Error('vault mint failed');
  const vault = v.vault;

  const cidV1 = await cidFor('namevault demo site v1');
  const vaultBits = RES.ROLE_SET_CONTENTHASH | RES.ROLE_SET_TEXT | RES.ROLE_SET_ADDRESS
    | RES.admin(RES.ROLE_SET_CONTENTHASH) | RES.admin(RES.ROLE_SET_TEXT) | RES.admin(RES.ROLE_SET_ADDRESS)
    | RES.ROLE_UPGRADE;
  const nvText = JSON.stringify({ vault, timelockSec: 86400, guard: A.guard.address });
  const initCalls: Hex[] = [
    call(resolverAbi, 'setContenthash', [dns, encodeContenthash(cidV1)]),
    call(resolverAbi, 'setText', [dns, 'namevault', nvText]),
  ];

  console.log('\n— deploy dedicated resolver (deployer = owner EOA) —');
  const d = await deployResolver(chain, A.owner, BigInt(Date.now()), [{ account: vault, roleBitmap: vaultBits }], initCalls);
  check('VerifiableFactory.deployProxy', 'ok', d, `→ ${d.resolver} (gas ${d.gasUsed})`);
  const resolver = d.resolver;
  const impl = await read<Address>(chain, ENS.VerifiableFactory, factoryAbi, 'verifyContract', [resolver]);
  check('verifyContract → official PermissionedResolverImpl', 'ok', { ok: impl.toLowerCase() === ENS.PermissionedResolverImpl.toLowerCase() }, `(${impl})`);

  const [deployerRoles, vaultRoles, guardRoles, factoryRoles] = await Promise.all([A.owner.address, vault, A.guard.address, ENS.VerifiableFactory]
    .map((who) => read<bigint>(chain, resolver, resolverAbi, 'roles', [ROOT_RESOURCE, who])));
  console.log(`   deployer roles: ${fmtRoles(deployerRoles, RES_TABLE)}`);
  console.log(`   factory  roles: ${fmtRoles(factoryRoles, RES_TABLE)}`);
  console.log(`   vault    roles: ${fmtRoles(vaultRoles, RES_TABLE)}`);
  check('deployer EOA holds zero roles', 'ok', { ok: deployerRoles === 0n });
  check('factory holds zero roles', 'ok', { ok: factoryRoles === 0n });
  check('vault holds exactly the granted bitmap', 'ok', { ok: vaultRoles === vaultBits });
  check('guard holds zero roles', 'ok', { ok: guardRoles === 0n });
  // roleCount is packed per-role assignee counts; each granted role should have exactly one assignee.
  const counts = await read<bigint>(chain, resolver, resolverAbi, 'roleCount', [ROOT_RESOURCE]);
  console.log(`   roleCount(ROOT) = 0x${counts.toString(16)}`);

  check('initial contenthash set via init calls', 'ok', { ok: (await resolverContenthash(chain, resolver, name)) === cidV1 }, `(${cidV1})`);
  const t = await read<Hex>(chain, resolver, resolverAbi, 'resolve', [dns, call(profileAbi, 'text', [namehash(name), 'namevault'])]);
  const tv = decodeFunctionResult({ abi: profileAbi, functionName: 'text', data: t }) as string;
  check('initial namevault text record set', 'ok', { ok: tv === nvText }, `(${tv})`);

  const evil = encodeContenthash(await cidFor('evil'));
  check('deployer EOA setContenthash', 'revert', await chain.send('setContenthash(deployer)', A.owner, resolver, call(resolverAbi, 'setContenthash', [dns, evil])));
  check('guard EOA setContenthash', 'revert', await chain.send('setContenthash(guard)', A.guard, resolver, call(resolverAbi, 'setContenthash', [dns, evil])));
  check('guard EOA setText', 'revert', await chain.send('setText(guard)', A.guard, resolver, call(resolverAbi, 'setText', [dns, 'url', 'https://evil'])));
  check('deployer grantRootRoles(CONTENTHASH → self)', 'revert', await chain.send('grantRootRoles(deployer)', A.owner, resolver, call(resolverAbi, 'grantRootRoles', [RES.ROLE_SET_CONTENTHASH, A.owner.address])));
  check('re-initialize by deployer', 'revert', await chain.send('initialize(again)', A.owner, resolver, call(resolverAbi, 'initialize', [[{ account: A.owner.address, roleBitmap: vaultBits }], []])));

  console.log('\n— point a name at the resolver (registered with resolver = dedicated resolver) —');
  const reg = await registerName(chain, A.owner, label, A.owner.address, resolver, console.log);
  check(`register ${name} with resolver`, 'ok', reg);
  const got = await read<Address>(chain, ENS.ETHRegistry, registryAbi, 'getResolver', [label]);
  check('registry.getResolver == dedicated resolver', 'ok', { ok: got.toLowerCase() === resolver.toLowerCase() });
  try {
    const ur = await universalContenthash(chain, name);
    check('Universal Resolver contenthash == v1 CID', 'ok', { ok: ur.cid === cidV1 && ur.resolver.toLowerCase() === resolver.toLowerCase() }, `(cid ${ur.cid}, resolver ${ur.resolver})`);
  } catch (e: any) {
    check('Universal Resolver contenthash == v1 CID', 'ok', { ok: false, revert: (e.shortMessage ?? e.message).split('\n')[0] });
  }

  if (!live) {
    // Sim shortcut: send *as* the vault (what the vault does after an approved time-locked request; S3 does it for real).
    const asVault = { address: vault } as any;
    const cidV2 = await cidFor('namevault demo site v2');
    check('vault (as msg.sender) setContenthash', 'ok', await chain.send('setContenthash(vault)', asVault, resolver, call(resolverAbi, 'setContenthash', [dns, encodeContenthash(cidV2)])));
    check('contenthash now v2', 'ok', { ok: (await resolverContenthash(chain, resolver, name)) === cidV2 });
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\nS2 (${chain.mode}): ${results.length - failed.length}/${results.length} checks as expected`);
  if (failed.length) process.exitCode = 1;
}
main().catch((e) => { console.error(e); process.exit(1); });
