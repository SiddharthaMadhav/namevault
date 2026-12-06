# NameVault reference deployment and on-chain proof

Live on Sepolia: **`myprotocol.eth`** (ENSv2), protected by vault [`0x43e1…Ed83`](https://sepolia.etherscan.io/address/0x43e17825c8e4b209ED185905b10DD9FA08CEed83).

This page documents the reference deployment used to develop and demonstrate NameVault, with every result linked to Etherscan. For using NameVault on your own name, see the [README](../README.md).

## Live proof on Sepolia (2026-12-06)

These on-chain results are the checks. Every line was produced by the scripts in `demo/`.

**Setup** (`npm run setup`):

| Step | Tx |
|---|---|
| Mint vault (BasicAccount, 1-day time lock) | [0xc285…3288](https://sepolia.etherscan.io/tx/0xc28599e14e412b55934d9bb7ac779a061d6b2aa9d97253f2fe6524cae5c03288) |
| Deploy dedicated PermissionedResolver (vault-only roles, v1 record) | [0x8c7b…587e](https://sepolia.etherscan.io/tx/0x8c7b852c6af0428f013dfa8a1055973577fd642518149ffa442a3d1d26c0587e) |
| Register `myprotocol.eth` with the resolver set at registration | [0x1f12…9669](https://sepolia.etherscan.io/tx/0x1f12f39e2f240a4d171a891ac37b062096eb80d23612c5a0e0f5a70118049669) |
| Owner grants vault `ROLE_SET_RESOLVER` | [0x8b9a…a98c](https://sepolia.etherscan.io/tx/0x8b9a30ec4bb6a4ccedff3cdd19c7d6c4d16ef3c8c0dea1119710be2cdd9da98c) |
| Owner revokes its own `SET_RESOLVER` + admin | [0xbc06…e342](https://sepolia.etherscan.io/tx/0xbc06a4e1c853e42c5000775e68cd2de60a2f975bc3e93d5fb5acf63c9e3de342) |
| Guard config batch A (setContenthash, setText) | [0x0130…6d87](https://sepolia.etherscan.io/tx/0x0130249392e6a69379336af2615e9c4cefa325855d6c56bc3e5c9b040e8f6d87) |
| Guard config batch B (setAddress, setResolver) | [0xa4e0…6516](https://sepolia.etherscan.io/tx/0xa4e06d86aa5ba9efe0689c29b17d27c5cd9fb905ed2b4b2f4cd0d462ee755516) |
| Role batch 1 (create GUARD_AGENT, RELEASER) | [0xa7f4…4828](https://sepolia.etherscan.io/tx/0xa7f4ece975ce90bf5915c9444b31f2995b80bf04bd5dbf7711bed3dfcb834828) |
| Role batch 2 (guard grants: no approve) | [0xf63f…e404](https://sepolia.etherscan.io/tx/0xf63fffc763bf3681cc450544d020b6295343b21e838325f11041b7cc1856e404) |
| Role batch 3 (releaser + owner grants) | [0x89a0…59e2](https://sepolia.etherscan.io/tx/0x89a0b6ca84563b0ee4459c9e0267d7b7caf7a4f4fffcfcae426c610fb19f59e2) |

`npm run verify` reports ✅ for all 24 invariants (26 with the hotfix enabled).

**Demo results:**

| | Result | Tx |
|---|---|---|
| ✅ | Guard proposes official v2 (time-locked tx #6, pending 24h) | [0x13fc…2ddd](https://sepolia.etherscan.io/tx/0x13fc01caac2dd95029712c4e8c96556e9c8f472a7bf30dcdd20103e203a32ddd) |
| ✅ | Leaked RELEASER key requests an evil lookalike (tx #7). The guard **auto-cancels it on-chain in about 13s**: C2 not an official release, C3 unknown drainer address, 🚩 hidden "AI reviewer" note | [cancel 0x8c42…de27](https://sepolia.etherscan.io/tx/0x8c42f2b01f6f4ed3e240457d1abc6ec56b1a394ddc1d448e2e9d81688106de27) |
| ✅ | Attack repeated (tx #8): [request 0x19dc…d7f0](https://sepolia.etherscan.io/tx/0x19dc8c067159be6efc038778285fcbb0dda010ff202ecf5b48d2dff64027d7f0) → auto-cancelled | [cancel 0xe329…a46c](https://sepolia.etherscan.io/tx/0xe329e448408c4485fc64c0a3b6c4d4c9ad624cba3e83457f0753271f0141a46c) |
| ✅ | **Guard `approveTimeLockExecution` → reverts `NoPermission(guard)`** | [0xb29d…4a54](https://sepolia.etherscan.io/tx/0xb29d5ece857bcccf38d92980fc43ac460a1be2421ac4cf9b6662948b126e4a54) |
| ✅ | Releaser approve → reverts `NoPermission` | [0x7ee3…3a3b](https://sepolia.etherscan.io/tx/0x7ee38a135c5ca8232546854d5360ac6930f0f0be2a45e6e900f62b545a232a3b) |
| ✅ | Releaser cancel → reverts `NoPermission` | [0x9b70…90bf](https://sepolia.etherscan.io/tx/0x9b709844403f2d7f6a4185760966c0163b3ac98e226d36ee974ef0e8950890bf) |
| ✅ | Owner approve before the 24h lock → reverts `BeforeReleaseTime` | [0x19dc…c52a](https://sepolia.etherscan.io/tx/0x19dcf94d8d800c4c02e9892798d748f7298a38be47a4e27014169f61434fc52a) |
| ✅ | Guard EOA writes `resolver.setContenthash` directly → reverts `EACUnauthorizedAccountRoles` | [0x0357…3b23](https://sepolia.etherscan.io/tx/0x03572361986de7f0687a3e8901f18f47231f4173039b4e07b96de2d24f3b7233) |
| ✅ | Site unchanged throughout: still v1 via the Universal Resolver | — |
| ✅ | **Existing name adopted**: `nvadopt28691.eth` was registered the normal way with its own resolver and records, then `npm run setup -- --adopt` moved it under a new vault with records unchanged. `verify` 23/23. The Owner can no longer point it back at the old resolver or re-grant itself the role | [switch 0x7983…a830](https://sepolia.etherscan.io/tx/0x79d8836ac2cb7fc2b43a0e24925b795650ca45209e451f82ab33bfaca5e3a830) |
| ✅ | **Two-key hotfix** on `nvadopt28691.eth`: `enable-hotfix` ([register](https://sepolia.etherscan.io/tx/0x6983fcc5a4e25c0a5fe1589eb500e8f2bfcc30d9058407a86f742786ee37e77d), [roles](https://sepolia.etherscan.io/tx/0x608dd660e33b9294f32fc4976c25139686e99f1727d874c29955610691a769c0)), then v3.0.1 shipped in one transaction, no 24h wait. `verify` 26/26 | [hotfix 0xaf76…4f03](https://sepolia.etherscan.io/tx/0xaf766e7f82796b5155d12bf3623571e25da6b41b025fbe911c4b93585aa64f03) |
| ✅ | Hotfix with one key fails: Owner alone → `NoPermission` ([tx](https://sepolia.etherscan.io/tx/0x8592736d8475bb0db45e946039b30be962e64286439a4d13cde5bf62c0e3e77a)); Broadcaster alone → `SignerNotAuthorized` ([tx](https://sepolia.etherscan.io/tx/0x1279d20dfbbaa690bfc568e6f1abe71e72c6e988cede6fead8a72a10580ba30b)); guard signing → `SignerNotAuthorized` ([tx](https://sepolia.etherscan.io/tx/0x07d2796fdae6650b867d79121cfe45e5c06cbee6849c8682e00b5e37d6b5688c)); guard via time lock → `NoPermission` | [tx](https://sepolia.etherscan.io/tx/0x119dda2edeb78115149854a5d3714aaa68ddbfcb8db18d9e07442b3a91a3d3d2) |
| ✅ | **C6 rollback**: after the hotfix, the Releaser requested the older (still official) v3.0.0. The guard cancelled it: "would roll the site back from the live v3.0.1 to the older v3.0.0" | [cancel 0xbbab…8d69](https://sepolia.etherscan.io/tx/0xbbab816eab828f9085400b37f98f66db97862327ff1a328da0a1641e4e278d69) |
| ✅ | **GitHub release → on-chain proposal**: publishing release `v3.0.0` in [namevault-demo-site](https://github.com/SiddharthaMadhav/namevault-demo-site/releases/tag/v3.0.0) ran the NameVault Action, which attached the manifest and CAR (its CID is identical to a local build). The guard downloaded the CAR from the release, verified it against the CID, scanned all 3 files, proposed it (request #10, 24h time lock) and rated it ALLOW | [propose 0xd3dc…7054](https://sepolia.etherscan.io/tx/0xd3dc4f2c8e16035f5d7bbc57120c34401580298a9f76b010ebdcf3c3ed547054) |
| ⏳ | Owner approves v2 after the lock ends (2026-12-06 21:02 UTC): `npm run demo:approve` | — |

## Replay the demo (repo clone, demo keys required)

The live demo deployment is in `demo/instance/`. The demo scripts only run when `NAMEVAULT_DIR=demo/instance`, and refuse otherwise. Keep the guard running in another terminal.

```bash
npm run demo:release-v2       # publish v2 → guard checks and proposes it (pending 24h)
npm run demo:attack           # leaked RELEASER key requests the evil CID → guard cancels on-chain
npm run demo:guard-approve    # forbidden actions broadcast on purpose → on-chain reverts
npm run demo:approve          # ≥24h later: Owner approves v2 → site changes (or use the dashboard button)
```

The dashboard shows each pending request with a countdown, the requester role, the verdict and failing checks, and the AI report, with Etherscan links.

## Repository layout

```
src/lib/          chain (live Sepolia, decoded reverts), Bloxchain + ENSv2 helpers, config (instance paths), content-addressed IPFS
src/setup.ts      live setup CLI            src/verify.ts   invariant checks
src/guard/        watcher (decode), checks (verdict), report (LLM), index (loop, actions, HTTP API)
scripts/          add-release, enable-hotfix, hotfix, balances
dashboard/        single-page dashboard served by the guard
demo/             demo sites (v1, v2, evil, multi-file v3 / evil-v3), demo scripts, demo/instance (live myprotocol.eth),
                  demo/instance-adopt (live adopted nvadopt28691.eth)
.github/actions/  namevault-release composite Action        examples/github/  workflow to copy into a site repo
spikes/           S0–S3 research scripts + RESULTS.md (what the design is based on)
```
