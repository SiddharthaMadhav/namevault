// Test helper for the adopt path: registers a throwaway name the "normal" way (Owner holds it, its own
// resolver where the Owner holds the roles, a few records), i.e. a name that existed before NameVault.
//   npx tsx demo/make-existing-name.ts <label>
import { keccak256, toBytes, type Hex } from 'viem';
import { liveChain, txLink } from '../src/lib/chain.ts';
import { actors } from '../src/lib/keys.ts';
import { RES, resolverAbi, registerName, deployResolver, dnsEncode, encodeContenthash, call, readRecords, COMMON_TEXT_KEYS } from '../src/lib/ens.ts';

const label = process.argv[2];
if (!label || label.includes('.')) { console.log('usage: npx tsx demo/make-existing-name.ts <label>'); process.exit(1); }
const name = `${label}.eth`, dns = dnsEncode(name);
const A = actors(true);
const chain = await liveChain();
const OWNER_BITS = RES.ROLE_SET_CONTENTHASH | RES.ROLE_SET_TEXT | RES.ROLE_SET_ADDRESS
  | RES.admin(RES.ROLE_SET_CONTENTHASH) | RES.admin(RES.ROLE_SET_TEXT) | RES.admin(RES.ROLE_SET_ADDRESS);
const d = await deployResolver(chain, A.owner, BigInt(keccak256(toBytes(`plain:${name}`))), [{ account: A.owner.address, roleBitmap: OWNER_BITS }], [
  call(resolverAbi, 'setContenthash', [dns, encodeContenthash('bafybeiaj33q5kklo3pnspsxvknrcff7mau6ga7ut7rh3xynl22cv4ys5vi')]),
  call(resolverAbi, 'setText', [dns, 'url', 'https://example.org']),
  call(resolverAbi, 'setText', [dns, 'com.twitter', 'example']),
  call(resolverAbi, 'setText', [dns, 'description', 'a name that existed before NameVault']),
  call(resolverAbi, 'setAddress', [dns, 60n, A.owner.address.toLowerCase() as Hex]),
]);
console.log(`${d.ok ? '✅' : '❌'} plain resolver (Owner-controlled) ${d.resolver}\n   ${txLink(d.hash)}${d.ok ? '' : ' ' + d.revert}`);
if (!d.ok) process.exit(1);
const r = await registerName(chain, A.owner, label, A.owner.address, d.resolver, console.log);
console.log(`${r.ok ? '✅' : '❌'} registered ${name} to the Owner\n   ${txLink(r.hash)}${r.ok ? '' : ' ' + r.revert}`);
const rec = await readRecords(chain, name, COMMON_TEXT_KEYS);
console.log('records now:', JSON.stringify({ resolver: rec.resolver, cid: rec.cid, eth: rec.ethAddr, texts: rec.texts }));
