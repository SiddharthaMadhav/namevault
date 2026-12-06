// `npm run verify`: checks the security invariants on-chain and prints ✅/❌ per check.
// Exported as runVerify() so the guard API / dashboard can show the same result.
import { keccak256, toBytes, type Address, type Hex, type PublicClient } from 'viem';
import { CORE_ROLE_HASHES, TxAction } from '@bloxchain/sdk';
import { ENS, REG, RES, registryAbi, resolverAbi, factoryAbi, universalContenthash } from './lib/ens.ts';
import { ACCOUNT_ABI, roleHash } from './lib/blox.ts';
import { FN, HOTFIX_FN, sel, loadConfig, type NVConfig } from './lib/config.ts';
import { addrLink } from './lib/chain.ts';

export interface Check { ok: boolean; label: string; detail?: string }

const APPROVE_ACTIONS = [TxAction.EXECUTE_TIME_DELAY_APPROVE, TxAction.SIGN_META_APPROVE, TxAction.EXECUTE_META_APPROVE,
  TxAction.SIGN_META_REQUEST_AND_APPROVE, TxAction.EXECUTE_META_REQUEST_AND_APPROVE];
const hasAction = (bitmap: number | bigint, a: TxAction) => ((BigInt(bitmap) >> BigInt(a)) & 1n) === 1n;

export async function runVerify(client: PublicClient, cfg: NVConfig): Promise<Check[]> {
  const out: Check[] = [];
  const add = (ok: boolean, label: string, detail?: string) => out.push({ ok, label, detail });
  const vault = cfg.vault!, resolver = cfg.resolver!;
  const rd = (address: Address, abi: any, functionName: string, args: any[] = [], account?: Address) =>
    client.readContract({ address, abi, functionName, args, account } as any) as Promise<any>;
  const labelId = BigInt(keccak256(toBytes(cfg.label)));

  // Registry: who can redirect the name.
  const tokenId = await rd(ENS.ETHRegistry, registryAbi, 'getTokenId', [labelId]);
  const holder = await rd(ENS.ETHRegistry, registryAbi, 'ownerOf', [tokenId]) as Address;
  add(holder.toLowerCase() === cfg.owner.toLowerCase(), 'name token held by the Owner (option c; NameHolder is roadmap)', holder);
  const regRoles = async (a: Address) => (await rd(ENS.ETHRegistry, registryAbi, 'roles', [tokenId, a])) as bigint;
  const vaultReg = await regRoles(vault);
  add((vaultReg & REG.ROLE_SET_RESOLVER) !== 0n && (vaultReg & REG.ROLE_SET_RESOLVER_ADMIN) === 0n, 'vault holds ROLE_SET_RESOLVER (no admin)');
  for (const [who, a] of [['Owner', cfg.owner], ['Guard', cfg.guard], ['Releaser', cfg.releaser], ['Broadcaster', cfg.broadcaster]] as const) {
    const r = await regRoles(a);
    add((r & (REG.ROLE_SET_RESOLVER | REG.ROLE_SET_RESOLVER_ADMIN)) === 0n, `${who} holds no ROLE_SET_RESOLVER / admin on the name`);
  }
  // roleCount packs one holder count per role at the role's bit: if Owner and vault hold disjoint roles and
  // roleCount == ownerRoles | vaultRoles, nobody else holds ANY role on the name.
  const ownerReg = await regRoles(cfg.owner);
  const nameCounts = await rd(ENS.ETHRegistry, registryAbi, 'roleCount', [labelId]) as bigint;
  add((ownerReg & vaultReg) === 0n && nameCounts === (ownerReg | vaultReg), 'nobody but the Owner and the vault holds any role on the name', `roleCount 0x${nameCounts.toString(16)}`);
  const currentResolver = await rd(ENS.ETHRegistry, registryAbi, 'getResolver', [cfg.label]) as Address;
  add(currentResolver.toLowerCase() === resolver.toLowerCase(), 'name points at the dedicated resolver', currentResolver);
  const approvals: string[] = [];
  for (const [who, a] of [['Owner', cfg.owner], ['vault', vault]] as const)
    for (const [opn, op] of [['Guard', cfg.guard], ['Releaser', cfg.releaser], ['Broadcaster', cfg.broadcaster]] as const)
      if (await rd(ENS.ETHRegistry, registryAbi, 'isApprovedForAll', [a, op])) approvals.push(`${who}→${opn}`);
  add(approvals.length === 0, 'no operator approvals from Owner/vault to Guard, Releaser or Broadcaster', approvals.join(', ') || undefined);

  // Resolver: only the vault holds roles. roleCount packs one nybble per role, at the role's own bit,
  // so roleCount == vault bitmap proves no other account holds any root role (incl. UPGRADE / admins).
  const VAULT_BITS = RES.ROLE_SET_CONTENTHASH | RES.ROLE_SET_TEXT | RES.ROLE_SET_ADDRESS;
  const vaultRes = await rd(resolver, resolverAbi, 'roles', [0n, vault]) as bigint;
  add(vaultRes === VAULT_BITS, 'vault holds exactly SET_CONTENTHASH|SET_TEXT|SET_ADDRESS on the resolver', `0x${vaultRes.toString(16)}`);
  const count = await rd(resolver, resolverAbi, 'roleCount', [0n]) as bigint;
  add(count === VAULT_BITS, 'nobody else holds any resolver role (no admin, no ROLE_UPGRADE)', `roleCount 0x${count.toString(16)}`);
  for (const [who, a] of [['Owner', cfg.owner], ['Guard', cfg.guard], ['Releaser', cfg.releaser]] as const)
    add((await rd(resolver, resolverAbi, 'roles', [0n, a])) === 0n, `${who} holds no resolver role`);
  const impl = await rd(ENS.VerifiableFactory, factoryAbi, 'verifyContract', [resolver]) as Address;
  add(impl.toLowerCase() === ENS.PermissionedResolverImpl.toLowerCase(), 'resolver is the official PermissionedResolver implementation', impl);

  // Vault: time lock and role grants.
  const lock = await rd(vault, ACCOUNT_ABI, 'getTimeLockPeriodSec', [], cfg.owner) as bigint;
  add(lock === 86400n, 'vault time lock is 86400s', String(lock));
  const perms = async (role: Hex) => (await rd(vault, ACCOUNT_ABI, 'getActiveRolePermissions', [role], cfg.owner)) as any[];
  const guardPerms = await perms(roleHash('GUARD_AGENT'));
  const guardApprove = guardPerms.filter((p) => APPROVE_ACTIONS.some((a) => hasAction(p.grantedActionsBitmap, a)));
  add(guardApprove.length === 0, 'GUARD_AGENT has no APPROVE action on any function', guardApprove.map((p) => p.functionSelector).join(',') || undefined);
  const gSetRes = guardPerms.find((p) => p.functionSelector.toLowerCase() === sel(FN.setResolver.sig));
  add(!!gSetRes && !hasAction(gSetRes.grantedActionsBitmap, TxAction.EXECUTE_TIME_DELAY_REQUEST) && hasAction(gSetRes.grantedActionsBitmap, TxAction.EXECUTE_TIME_DELAY_CANCEL),
    'GUARD_AGENT may only CANCEL setResolver (not request)');
  const relPerms = await perms(roleHash('RELEASER'));
  const relBad = relPerms.filter((p) => APPROVE_ACTIONS.some((a) => hasAction(p.grantedActionsBitmap, a)) || hasAction(p.grantedActionsBitmap, TxAction.EXECUTE_TIME_DELAY_CANCEL));
  add(relBad.length === 0, 'RELEASER has no APPROVE or CANCEL action');
  const guardRoles = await rd(vault, ACCOUNT_ABI, 'getWalletRoles', [cfg.guard], cfg.owner) as Hex[];
  add(guardRoles.length === 1 && guardRoles[0] === roleHash('GUARD_AGENT'), 'guard wallet holds only GUARD_AGENT', guardRoles.join(','));
  add(!(await rd(vault, ACCOUNT_ABI, 'hasRole', [CORE_ROLE_HASHES.OWNER_ROLE, cfg.guard], cfg.owner)), 'guard is not OWNER');
  const distinct = new Set([cfg.owner, cfg.broadcaster, cfg.recovery, cfg.guard].map((x) => x.toLowerCase())).size === 4;
  add(distinct, 'Owner, Broadcaster, Recovery and Guard are four different addresses');

  // Two-key hotfix (opt-in, npm run enable-hotfix): neither the Owner nor the Broadcaster can use it alone,
  // and nobody else can use it at all. (GUARD/RELEASER "no APPROVE" checks above already cover its actions.)
  const hs = sel(HOTFIX_FN.sig);
  const permOn = (ps: any[]) => ps.find((p) => p.functionSelector.toLowerCase() === hs);
  if (cfg.done?.hotfixRoles) {
    const o = permOn(await perms(CORE_ROLE_HASHES.OWNER_ROLE as Hex)), b = permOn(await perms(CORE_ROLE_HASHES.BROADCASTER_ROLE as Hex));
    const only = (p: any, a: TxAction) => !!p && BigInt(p.grantedActionsBitmap) === 1n << BigInt(a);
    add(only(o, TxAction.SIGN_META_REQUEST_AND_APPROVE), 'hotfix: Owner may only SIGN it (cannot submit)');
    add(only(b, TxAction.EXECUTE_META_REQUEST_AND_APPROVE), 'hotfix: Broadcaster may only SUBMIT it (cannot sign)');
    add(!permOn(guardPerms) && !permOn(relPerms), 'hotfix: Guard and Releaser have no permission on it');
  } else add(!permOn(guardPerms) && !permOn(relPerms), 'hotfix path not enabled; Guard and Releaser have no permission on multicall');

  const ur = await universalContenthash({ client } as any, cfg.name);
  add(!!ur.cid, 'Universal Resolver resolves the contenthash', ur.cid ?? undefined);
  return out;
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('verify.ts')) {
  const { liveChain } = await import('./lib/chain.ts');
  const cfg = loadConfig();
  const chain = await liveChain();
  console.log(`namevault verify: ${cfg.name}\n  vault    ${addrLink(cfg.vault!)}\n  resolver ${addrLink(cfg.resolver!)}\n`);
  const checks = await runVerify(chain.client, cfg);
  for (const c of checks) console.log(`${c.ok ? '✅' : '❌'} ${c.label}${c.detail ? `  (${c.detail})` : ''}`);
  const bad = checks.filter((c) => !c.ok).length;
  console.log(`\n${bad ? `❌ ${bad} check(s) failed` : `✅ all ${checks.length} checks passed`}`);
  process.exitCode = bad ? 1 : 0;
}
