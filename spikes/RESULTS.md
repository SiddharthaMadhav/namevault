# Spike results (S1–S3)

> **Update 2026-12-06:** option (c) was chosen and the S1–S3 flow now runs **live** on Sepolia through `npm run setup` and the `demo/` scripts. The resolver gets **no** `ROLE_UPGRADE` and no admin roles. Tx links are in README.md. Still owed: the post-24h Owner approve (`npm run demo:approve`, S3b).

Status as of **2026-12-06**. Later build steps depend on this file (CLAUDE.md §6, §12).

| Spike | Simulated on Sepolia state | Live Sepolia txs | Answer |
|---|---|---|---|
| S1 name custody | ✅ 18/18 | ⏳ not yet run | The vault **cannot hold the token**. Fallback **(c)** works: the Owner EOA holds the token, the vault holds `ROLE_SET_RESOLVER`, and the Owner drops its resolver roles. **Decision needed** (below). |
| S2 dedicated resolver | ✅ 19/19 | ⏳ not yet run | **Yes.** The deployer ends with zero roles, the vault holds exactly the granted bitmap, and the initial records are set through `initialize` calls. |
| S3 time lock on ENSv2 call | ✅ 34/34 | ⏳ not yet run | **Yes.** The guard can request, cancel and read pending requests, and **cannot approve**. Only the Owner can approve, and only after the 24h lock. The record then changes and the Universal Resolver shows it. |
| S4 CID round-trip | partly covered (in S2/S3) | — | CIDv1 → ENSIP-7 → resolver → Universal Resolver → CID round-trips. Still to do: a real pinned `dag-pb` CID. |

Logs: `logs/s1-name-custody.sim.log`, `logs/s2-resolver.sim.log`, `logs/s3-timelock.sim.log`.

## How these were run, and what that means

- **Simulation.** All runs so far use `eth_simulateV1` against a pinned recent Sepolia block, over the public `publicnode` RPC.
  - The deployed contracts and their current state are real: official BasicFactory, ENSv2 registry, registrar, VerifiableFactory and Universal Resolver.
  - Throwaway keys are generated fresh on each run, and nothing is broadcast.
  - Block time is set per simulated block, which is how the 60s commit and the 24h time lock were crossed.
  - The harness is `lib/chain.ts`. Every SDK read re-simulates the full write history, so the SDK sees the state after each write.
- **Still owed: a live run with real transactions.** CLAUDE.md asks for "test on Sepolia". Every script also supports `--live`, which uses the keys in `.env` and the steps below.
  ```
  npx tsx s1-name-custody.ts --live
  npx tsx s2-resolver.ts --live
  npx tsx s3-timelock.ts --live            # setup + pre-lock checks; saves state/s3-live.json
  npx tsx s3-timelock.ts --live --approve  # ≥24h later
  ```
  At the current gas price (about 0.001 gwei), a full live pass of about 110M gas costs well under 0.001 ETH. The OWNER and BROADCASTER keys each need a little Sepolia ETH. The OWNER key mints the vault and pays for the ENS name: about 8 MockUSDC, and MockUSDC `mint` is open to anyone.
- **Sources.**
  - ENS: signatures come from the **Sourcify-verified sources of the live Sepolia contracts**, stored in `../ref/ens-live-src/`. The `ensdomains/contracts-v2` `main` branch differs from what is deployed (for example, `main` has no `unsafeTransfer`), and so do the artifacts in its `deployments/sepolia`, which sit at other addresses.
  - ENS addresses: https://docs.ens.domains/learn/deployments, fetched 2026-12-06.

## S1: can the vault hold the protected name?

**No. Neither direct route works, because Bloxchain accounts reject ERC-1155 receipt.**

- **Registering with `owner = vault`** reverts with `NotSupported()`. `PermissionedRegistry._register` mints through `_updateWithAcceptanceCheck`, which calls `onERC1155Received`. The `Account.fallback()` in BasicAccount reverts `NotSupported`.
- **Registering to an EOA, then `unsafeTransfer` to the vault,** also reverts `NotSupported()`. On the live registry, "unsafe" only skips two checks: emancipation and the only-assignee check. **It still runs the receiver callback** (`unsafeTransfer` → `_updateOneWithAcceptanceCheck`). `safeTransferFrom` reverts the same way.
- **Holding the token would be fragile anyway.** Every `grantRoles` or `revokeRoles` on a name runs `_regenerate`, which burns the token and re-mints it to its owner through the same receiver check. A vault-held token would fail all role changes. The token id also changes on every regeneration (+1 version). Use the label id or any id: functions take `anyId` and `getTokenId(anyId)` returns the current one.

**The registrar's role bitmap is fixed.** `ETHRegistrar.register` always grants `REGISTRATION_ROLE_BITMAP` to the registrant: `SET_SUBREGISTRY | SET_SUBREGISTRY_ADMIN | SET_RESOLVER | SET_RESOLVER_ADMIN | CAN_TRANSFER_ADMIN`. The registrant cannot choose it. Note that `ROLE_RENEW` is not included.

### Fallback (c), proven in sim

Fallback (c) is a new option, not in CLAUDE.md §6.

1. The Owner EOA registers the name to itself, with `resolver` set to the dedicated resolver.
2. The Owner EOA calls `grantRoles(id, ROLE_SET_RESOLVER, vault)`.
3. The Owner EOA calls `revokeRoles(id, ROLE_SET_RESOLVER | ROLE_SET_RESOLVER_ADMIN, owner)`.

This works because revocable roles include the caller's own admin roles (`EnhancedAccessControl._getRevokableRoles`), and the registry restricts only *granting* admin roles. The resulting state, all verified:

- The Owner has `SET_SUBREGISTRY | SET_SUBREGISTRY_ADMIN | CAN_TRANSFER_ADMIN`. The vault has `SET_RESOLVER`, with no admin.
- **Only the vault can call `setResolver`.** The Owner, the guard and anyone else revert `EACUnauthorizedAccountRoles`. Caveat: the sim sent this call *as* the vault address. The real path is a time-locked `setResolver(uint256,address)` executed by the vault, which still needs to be registered like `setContenthash` in S3 (setup step 4).
- **Nobody can ever grant `SET_RESOLVER` again**, because no one holds its admin. The Owner and the vault both revert `EACCannotGrantRoles`.
- **Transferring the token does not move the vault's role.** In the sim, after the Owner transferred the token to another EOA, the new holder could not `setResolver` and the vault still held `SET_RESOLVER`.

| Option | Guarantee kept | Guarantee lost |
|---|---|---|
| **(c) EOA holds the token; vault holds the only `SET_RESOLVER`; nobody holds its admin.** Recommended. | Nobody but the vault can ever redirect the name's resolver. This is CLAUDE.md §2.3 for `ROLE_SET_RESOLVER`. No extra contract. | 1) If the Owner key leaks, the attacker can **transfer the token**, which carries `SET_SUBREGISTRY` (subname control) and not the resolver. They could also **let it expire**, since there is no `ROLE_RENEW`. Renewal goes through the registrar, which anyone can pay (Part 2: renewal relay). 2) Irreversible: if the vault is ever lost, nobody can change the resolver, including the Owner. 3) Subnames are not protected unless the Owner also revokes `SET_SUBREGISTRY` and its admin, which is possible with the same mechanism. |
| (a) A tiny receiver-capable holder contract owned by the vault | The vault also controls transfer and subregistry. | An extra contract in the trust path: its code and immutability must be audited. Every role change regenerates the token through it. More setup. |
| (b) EOA keeps the token **and** its resolver roles | — | A leaked Owner key redirects the name **instantly**. This violates §2.3. Not acceptable. |

**Decision for you:** use **(c)**, optionally also revoking the Owner's `SET_SUBREGISTRY` and its admin? Or build **(a)**? CLAUDE.md §12 says to ask before choosing.

## S2: dedicated PermissionedResolver with vault-only roles

**Yes.**

1. **Deploy:** `VerifiableFactory.deployProxy(PermissionedResolverImpl, salt, initialize(grants, calls))`.
   - `grants = [{vault, CONTENTHASH|TEXT|ADDRESS + their admins + UPGRADE}]`
   - `calls = [setContenthash(dns(name), v1), setText(dns(name), "namevault", {vault, timelockSec, guard})]`
2. **Roles after deploy:** the deployer EOA and the factory hold **0** roles. The vault holds exactly the bitmap. `roleCount(ROOT) = 0x1111…0111`, one assignee per granted role.
3. **Factory proxy:** the proxy salt is `keccak256(abi.encode(msg.sender, salt))`. Predict the address with `predictProxyAddress(deployer, salt)`. `verifyContract(proxy)` returns the official implementation, which `verify` can use as a check.
4. **Records:** the initial records are written without role checks (`_checkRoles` is skipped while initializing). Re-calling `initialize` reverts `InvalidInitialization`.
5. **Writes by others revert:** the deployer and the guard calling `setContenthash`/`setText` revert `EACUnauthorizedAccountRoles`, and the deployer calling `grantRootRoles` reverts `EACCannotGrantRoles`.
6. **Pointing the name:** passing the resolver as the `resolver` argument of `register` is enough. `registry.getResolver(label)` and the **Universal Resolver** (`0xeEeE…EeEe`) both return the v1 CID.
7. **Gas:** about 1.92M with grants and two init records. The SDK-style 2M limit failed silently, out of gas with no revert data. Use about 6M.

**Notes for the build:**
- **Record reads.** There is no standalone getter. Use `resolve(dnsName, abi.encodeCall(contenthash, (namehash)))` on the resolver, or go through the Universal Resolver.
- **Record scoping.** A name with no record falls back to the default record (`_recordIds[0]`). `setText` and `setAddress` check `onlyRoles(resource(key|coinType))`, and root roles also satisfy them (`_effectiveRoles` = root | resource).
- **Upgrade risk.** `ROLE_UPGRADE` plus a new implementation whose `canUpgradeFrom` returns true replaces the resolver code. Only the vault holds it, so it is subject to the time lock once registered as a function. Better option, still open: **give `ROLE_UPGRADE` to nobody.**

## S3: Bloxchain time lock for an ENSv2 resolver call

**Yes. Every check in the CLAUDE.md §6 matrix and §10 required tests passed in sim.**

**Setup:**
- Mint the vault with `BasicFactory.cloneBloxDeterministic(owner, broadcaster, recovery, 86400, index, 0x0)`. `getTimeLockPeriodSec()` returns 86400.
- **Guard batch:** `REGISTER_FUNCTION("setContenthash(bytes,bytes)", "ENS_SET_CONTENTHASH", [REQUEST, APPROVE, CANCEL])` and `ADD_TARGET_TO_WHITELIST(0xc5d7badd, resolver)`.
- **Role batch 1:** `CREATE_ROLE GUARD_AGENT` and `RELEASER`, plus `ADD_WALLET`.
- **Role batch 2:**
  - GUARD_AGENT: `0xc5d7badd` [REQUEST, CANCEL], `executeWithTimeLock` [REQUEST], `cancelTimeLockExecution` [CANCEL]
  - RELEASER: `0xc5d7badd` [REQUEST], `executeWithTimeLock` [REQUEST]
  - OWNER_ROLE: `0xc5d7badd` [APPROVE, CANCEL]
  - Every grant uses `handlerForSelectors = [its own selector]`.

**Request parameters:**
- `executeWithTimeLock(resolver, 0, 0xc5d7badd, abi.encode(bytes dnsName, bytes contenthash), 500_000, keccak256("ENS_SET_CONTENTHASH"))`
- `params` holds the arguments only, without the selector.

**Results:**

| Check | Result |
|---|---|
| Guard requests (txId returned), then guard cancels | ✅ status CANCELLED |
| Guard `approveTimeLockExecution`, before **and after** the release time | ❌ `NoPermission(guard)` (§2.1 / §10) |
| Releaser approves / releaser cancels | ❌ `NoPermission(releaser)` |
| Broadcaster approves | ❌ `NoPermission` |
| Owner approves before the release time | ❌ `BeforeReleaseTime(release, now)` |
| Guard EOA calls `resolver.setContenthash` directly | ❌ `EACUnauthorizedAccountRoles` (§10) |
| Request targeting a non-whitelisted contract | ❌ `TargetNotWhitelisted` |
| Request for an unregistered selector (`setText`) | ❌ `ResourceNotFound` |
| Record before approval | unchanged (v1) |
| Owner approves after +86 401s | ✅ inner **COMPLETED**, checked through `readInnerOutcomes` and `getTransaction` |
| Record after approval | v2 on the resolver **and** through the Universal Resolver |
| Pending list after approval | empty |
| Owner approves twice | ❌ `TransactionStatusMismatch(1, 5)` |
| Attack: releaser requests the evil CID → guard cancels → Owner approves after the lock | ❌ `TransactionStatusMismatch(1, 4)`; site still v2 |

**How the guard reads pending requests:**
- `getPendingTransactions()` and `getTransaction(txId)` are permissioned views (`_validateAnyRole`). They work when called *from* the guard address. From an address with no role they revert.
- Decode a record as follows:
  - `rec.params`: `{requester, target, executionSelector, executionParams, operationType}`
  - `rec.releaseTime`, `rec.status`
  - `decodeAbiParameters([bytes, bytes], rec.params.executionParams)` gives `[dnsName, contenthash]`, then ENSIP-7 decode.

**Defaults on a fresh BasicAccount** (dump with `tools/dump-default-grants.ts`):
- **OWNER_ROLE** already holds `executeWithTimeLock` [REQUEST], `approveTimeLockExecution` [APPROVE] and `cancelTimeLockExecution` [CANCEL], plus meta-tx signing and config batches. **Re-adding** these grants reverts `ResourceAlreadyExists`. Only grant the ENS selector.
- **BROADCASTER_ROLE** holds only `EXECUTE_META_*` actions on the handlers.
- **RECOVERY_ROLE** holds only the recovery update functions.
- **For `verify`:** no role other than OWNER may hold an APPROVE action (time-delay or meta) on any ENS selector.

## Gas: the SDK's `GAS_ENVELOPE` is stale for this deployment

Measured in sim:

| Operation | gasUsed | Limit used | SDK envelope |
|---|---|---|---|
| `cloneBloxDeterministic` (BasicAccount) | **76 742 295** | 100M | `cloneSendGasLimit` 16.7M → fails as `OperationFailed()` |
| Guard config batch (1 register + 1 whitelist) | 5 317 091 outer | 30M outer / **20M signed inner** | 1M → inner **FAILED** with no revert data, while the outer tx succeeds |
| Role batch 1 (2 roles + 2 wallets) | 7 008 394 | 30M / 20M inner | 2M |
| Role batch 2 (6 grants) | 12 388 518 | 30M / 20M inner | 2M |
| `executeWithTimeLock` | 2 202 676 | 15M | — |
| `approveTimeLockExecution` (incl. resolver call) | 201 439 | 15M | — |
| `deployProxy` resolver + 2 records | 1 918 136 | 6M | — |

Real BasicFactory clones on Sepolia confirm this: for example, tx `0x6a12eb12…3973` used 76 738 279 gas with a 100M limit. The Sepolia block gas limit is 200M. Inner failures caused by out-of-gas appear only as `TxStatus FAILED`, which is CLAUDE.md §2.4 in practice.

## RPC caveat (affects the guard, not just spikes)

`ethereum-sepolia-rpc.publicnode.com` load-balances across nodes that disagree:
- some lag behind (`header not found`)
- some cap `eth_simulateV1`/`eth_call` gas around 50M and **fake a revert** for the 76.7M clone, always with exactly 6 870 756 gas used
- it rate-limits (`Client adjustable limit reached`)

The harness retries, checks that every earlier call still succeeds, and treats any success as real, since a capped node can fake a revert but not a success. **For the guard and the dashboard, use a dedicated RPC** (`SEPOLIA_RPC_URL`). drpc.org and 1rpc.io free tiers do not serve Sepolia.

## Corrections to CLAUDE.md §5

- §5.2 "Name-level admin roles can only be assigned at registration": true for granting. **They can be revoked**, which is what fallback (c) relies on.
- §5.2 "`unsafeTransfer` skips those two checks. *Docs don't say whether the ERC1155 receiver callback runs*": **it does run**, in the live source.
- §5.2 "ETHRegistrar … choosing the initial role bitmap": **not possible**. The bitmap is the fixed `REGISTRATION_ROLE_BITMAP`.
- §5.2 PermissionedResolver "No per-name scoping": still true for root grants. `grantSetterRoles` can scope a role to one text key or one coin type, but not to one name.
- §5.1 gas: see the table above. Don't use `GAS_ENVELOPE` as-is.
- **New:** a fresh BasicAccount's OWNER_ROLE already holds the time-lock handler grants.

## Open items before step 1

1. **Decision:** S1 option (c), and whether to also revoke the Owner's subregistry roles, or option (a)?
2. **Decision:** resolver `ROLE_UPGRADE` to the vault (time-locked) or to nobody?
3. **Live run** of S1–S3 with funded throwaway keys plus a dedicated RPC, including the overnight approve.
4. S4 with a real pinned `dag-pb` CID through a gateway.
