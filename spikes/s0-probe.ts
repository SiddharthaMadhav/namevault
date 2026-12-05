// S0 (read-only): check the deployed Sepolia bytecode against the ENSv2 source in ref/.
// No keys needed. Usage: npx tsx s0-probe.ts
import { createPublicClient, http, toFunctionSelector, getAddress, parseAbi, type Hex, type Address } from 'viem';
import { sepolia } from 'viem/chains';

const RPC = process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com';
const c = createPublicClient({ chain: sepolia, transport: http(RPC) });

// From https://docs.ens.domains/learn/deployments (ENSv2 Sepolia), fetched 2026-12-06
const ENS = {
  ETHRegistry: '0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4',
  ETHRegistrar: '0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3',
  VerifiableFactory: '0xda70306c98e97ece36f997a21368e53298572991',
  PermissionedResolverImpl: '0x115eb53f0c60696633855f90b138178fb40b2b2c',
  MockUSDC: '0x240b0316df57887dbbe58b586508b19e633a14aa',
  MockDAI: '0xf6fac8a58a0be13b9197f27c41b73162fe32572b',
  StandardRentPriceOracle: '0x8196665d4ca7488b6474a9ec8e7d2719fb42263a',
} as const;
const BLOX = { BasicFactory: '0xd0b7fb73518a6f02a06213c909ecb9f410c48da8', BasicAccount: '0xcd82b509a099b69e612ebc8c20bbe9f900b17402' } as const;

const IMPL_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';

async function codeOf(addr: string): Promise<{ addr: Address; code: Hex; impl?: Address }> {
  const a = getAddress(addr);
  const code = (await c.getCode({ address: a })) ?? '0x';
  const slot = await c.getStorageAt({ address: a, slot: IMPL_SLOT });
  if (slot && BigInt(slot) !== 0n) {
    const impl = getAddress('0x' + slot.slice(-40));
    return { addr: a, code: (await c.getCode({ address: impl })) ?? '0x', impl };
  }
  return { addr: a, code };
}
const has = (code: Hex, sig: string) => code.toLowerCase().includes(toFunctionSelector(sig).slice(2).toLowerCase());

async function main() {
  console.log('chain', await c.getChainId(), 'block', await c.getBlockNumber());

  const reg = await codeOf(ENS.ETHRegistry);
  console.log(`\nETHRegistry ${reg.addr} codeLen=${(reg.code.length - 2) / 2}${reg.impl ? ' impl=' + reg.impl : ''}`);
  for (const s of [
    'unsafeTransfer(address,uint256,bytes)',
    'unsafeBatchTransfer(address,uint256[],bytes)',
    'safeTransferFrom(address,address,uint256,uint256,bytes)',
    'setResolver(uint256,address)',
    'getResolver(string)',
    'roles(uint256,address)',
    'hasRoles(uint256,uint256,address)',
    'grantRoles(uint256,uint256,address)',
    'revokeRoles(uint256,uint256,address)',
    'getState(uint256)',
    'getTokenId(uint256)',
    'setApprovalForAll(address,bool)',
    'renew(uint256,uint64)',
  ]) console.log(`  ${has(reg.code, s) ? '✅' : '❌'} ${s}`);

  const rr = await codeOf(ENS.ETHRegistrar);
  console.log(`\nETHRegistrar ${rr.addr} codeLen=${(rr.code.length - 2) / 2}${rr.impl ? ' impl=' + rr.impl : ''}`);
  for (const s of [
    'register(string,address,bytes32,address,address,uint64,address,bytes32)',
    'commit(bytes32)',
    'makeCommitment(string,address,bytes32,address,address,uint64,bytes32)',
    'getRegisterPrice(string,uint64,address)',
    'isAvailable(string)',
    'MIN_COMMITMENT_AGE()',
    'MAX_COMMITMENT_AGE()',
    'MIN_REGISTER_DURATION()',
  ]) console.log(`  ${has(rr.code, s) ? '✅' : '❌'} ${s}`);

  const regAbi = parseAbi([
    'function MIN_COMMITMENT_AGE() view returns (uint64)',
    'function MAX_COMMITMENT_AGE() view returns (uint64)',
    'function MIN_REGISTER_DURATION() view returns (uint64)',
    'function isAvailable(string) view returns (bool)',
    'function getRegisterPrice(string,uint64,address) view returns (uint256,uint256)',
  ]);
  for (const fn of ['MIN_COMMITMENT_AGE', 'MAX_COMMITMENT_AGE', 'MIN_REGISTER_DURATION'] as const) {
    try { console.log(`  ${fn} =`, await c.readContract({ address: rr.addr, abi: regAbi, functionName: fn })); }
    catch (e) { console.log(`  ${fn} read failed: ${(e as Error).message.split('\n')[0]}`); }
  }
  const label = `nvspike${Date.now().toString(36)}`;
  for (const [name, tok] of [['MockUSDC', ENS.MockUSDC], ['MockDAI', ENS.MockDAI]] as const) {
    try {
      const p = await c.readContract({ address: rr.addr, abi: regAbi, functionName: 'getRegisterPrice', args: [label, 31_536_000n, getAddress(tok)] });
      console.log(`  price(1y, ${name}) for ${label}:`, p);
    } catch (e) { console.log(`  price(${name}) failed: ${(e as Error).message.split('\n')[0]}`); }
  }

  for (const [name, tok] of [['MockUSDC', ENS.MockUSDC], ['MockDAI', ENS.MockDAI]] as const) {
    const t = await codeOf(tok);
    console.log(`\n${name} ${t.addr} codeLen=${(t.code.length - 2) / 2}`);
    for (const s of ['mint(address,uint256)', 'faucet()', 'faucet(address)', 'faucet(address,uint256)', 'decimals()', 'approve(address,uint256)'])
      console.log(`  ${has(t.code, s) ? '✅' : '❌'} ${s}`);
  }

  const vf = await codeOf(ENS.VerifiableFactory);
  console.log(`\nVerifiableFactory ${vf.addr} codeLen=${(vf.code.length - 2) / 2}${vf.impl ? ' impl=' + vf.impl : ''}`);
  for (const s of ['deployProxy(address,uint256,bytes)', 'computeAddress(address,uint256)'])
    console.log(`  ${has(vf.code, s) ? '✅' : '❌'} ${s}`);

  const pr = await codeOf(ENS.PermissionedResolverImpl);
  console.log(`\nPermissionedResolverImpl ${pr.addr} codeLen=${(pr.code.length - 2) / 2}`);
  for (const s of [
    'initialize((address,uint256)[],bytes[])',
    'initialize(address,uint256)',
    'setContenthash(bytes,bytes)',
    'setText(bytes,string,string)',
    'setAddress(bytes,uint256,bytes)',
    'grantRootRoles(uint256,address)',
    'grantSetterRoles(bytes,address)',
    'revokeRootRoles(uint256,address)',
    'roles(uint256,address)',
    'hasRootRoles(uint256,address)',
    'resolve(bytes,bytes)',
    'upgradeToAndCall(address,bytes)',
  ]) console.log(`  ${has(pr.code, s) ? '✅' : '❌'} ${s}`);

  const acct = await codeOf(BLOX.BasicAccount);
  console.log(`\nBloxchain BasicAccount template ${acct.addr} codeLen=${(acct.code.length - 2) / 2}`);
  for (const s of [
    'onERC1155Received(address,address,uint256,uint256,bytes)',
    'onERC1155BatchReceived(address,address,uint256[],uint256[],bytes)',
    'onERC721Received(address,address,uint256,bytes)',
  ]) console.log(`  ${has(acct.code, s) ? '✅' : '❌'} ${s}`);
  const ifaceAbi = parseAbi(['function supportsInterface(bytes4) view returns (bool)']);
  try {
    console.log('  supportsInterface(IERC1155Receiver 0x4e2312e0) =', await c.readContract({ address: acct.addr, abi: ifaceAbi, functionName: 'supportsInterface', args: ['0x4e2312e0'] }));
  } catch (e) { console.log('  supportsInterface failed:', (e as Error).message.split('\n')[0]); }
}
main().catch((e) => { console.error(e); process.exit(1); });
