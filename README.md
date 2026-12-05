# NameVault: an AI guard for your ENS name

> It proposes, it cancels, it explains. **It can never say yes.**

Live on Sepolia: **`myprotocol.eth`** (ENSv2), protected by vault [`0x43e1…Ed83`](https://sepolia.etherscan.io/address/0x43e17825c8e4b209ED185905b10DD9FA08CEed83).

## The problem

A protocol's ENS name holds records the world trusts: `contenthash` (where the website lives), address records (where to send funds) and text records. Whoever holds the right key can change them **instantly**. One leaked CI or deployer key, and every visitor lands on a phishing site within the next block.

## How it works

1. **The name's records are only writable by a [Bloxchain](https://github.com/PracticalParticle/Bloxchain-Protocol) vault.** The name points at a *dedicated* ENSv2 `PermissionedResolver` where the vault is the only role holder. Nobody holds admin roles or `ROLE_UPGRADE`, so roles can never be granted again and the resolver proxy can't be swapped. The vault also holds the **only** `ROLE_SET_RESOLVER` on the name, and nobody holds its admin.
2. **Every change is a time-locked request.** It is public, pending for 24 hours, and only the human **Owner** can approve it.
3. **The guard agent** polls the vault, decodes every pending request and runs **deterministic checks**:
   - **C1:** the target is our resolver and the name is ours.
   - **C2:** the CID must be in an official release (`releases.json`).
   - **C3:** the bundle is fetched and verified against its CID, then scanned for `0x…` addresses. Any address not in the release's `allowedContracts` fails the check.
   - **C4:** text and address changes are only allowed from the guard itself.
   - **C5:** prompt-injection markers are flagged (report-only).

   Any failure → the guard **cancels the request on-chain**. A new official release that passes the checks → the guard **proposes** it.
4. **AI report.** For each request, an LLM (OpenAI; set `OPENAI_MODEL`) gets only a **structured facts JSON** and writes a short report for the Owner. **Code decides, the LLM explains.** All bundle text is treated as untrusted data, and the model output never triggers anything.
5. **The guard's on-chain role can request and cancel only.** The vault itself rejects any approval from the guard.

```
official release ──▶ guard checks ──▶ executeWithTimeLock(setContenthash)  [PENDING 24h] ──▶ Owner approves ──▶ site updated
leaked key ──▶ executeWithTimeLock(evil CID) ──▶ guard: C2 ❌ C3 ❌ 🚩 ──▶ cancelTimeLockExecution ──▶ site unchanged
```

## Roles

| Actor | Key | Can | Cannot |
|---|---|---|---|
| **Owner** | human, cold wallet | approve after the 24h lock; cancel; config via signed batches; holds the name token | change the resolver except through a time-locked vault request |
| **Broadcaster** | different human key | submit Owner-signed config meta-txs | anything alone |
| **Recovery** | offline | Bloxchain recovery | (unused in Part 1) |
| **GUARD_AGENT** | guard service | **request + cancel** `setContenthash` / `setText` / `setAddress`; **cancel only** `setResolver` | **approve anything**, config, roles |
| **RELEASER** | CI / devs (the "leaked" key) | **request** `setContenthash` | approve, cancel |

| Protected function (target) | GUARD_AGENT | RELEASER | Owner |
|---|---|---|---|
| `setContenthash` (resolver) | request + cancel | request | approve + cancel |
| `setText`, `setAddress` (resolver) | request + cancel | — | approve + cancel |
| `setResolver` (ENSv2 registry) | cancel only | — | request + approve + cancel |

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

`npm run verify` reports ✅ for all 22 invariants.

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
| ⏳ | Owner approves v2 after the lock ends (2026-12-06 21:02 UTC): `npm run demo:approve` | — |

## Run it

```bash
npm install
cp .env.example .env              # throwaway Sepolia keys; Owner, Broadcaster, Guard, Releaser must all differ
npm run balances                  # which addresses need Sepolia ETH
npx tsx scripts/build-sites.ts    # demo sites → CIDs, seeds releases.json with v1
npm run setup                     # live setup; resumable; prints every tx hash
npm run verify                    # ✅/❌ per invariant
npm run guard                     # guard loop + dashboard at http://localhost:8787
```

Demo (with the guard running in another terminal):

```bash
npm run demo:release-v2       # publish v2 → guard checks and proposes it (pending 24h)
npm run demo:attack           # leaked RELEASER key requests the evil CID → guard cancels on-chain
npm run demo:guard-approve    # forbidden actions broadcast on purpose → on-chain reverts
npm run demo:approve          # ≥24h later: Owner approves v2 → site changes (or use the dashboard button)
```

The dashboard shows each pending request with a countdown, the requester role, the verdict and failing checks, and the AI report, with Etherscan links. The Owner can approve or cancel from an injected wallet (MetaMask on Sepolia).

## Layout

```
src/lib/        chain (live Sepolia, decoded reverts), Bloxchain + ENSv2 helpers, config, content-addressed IPFS fetch
src/setup.ts    live setup CLI          src/verify.ts   invariant checks
src/guard/      watcher (decode), checks (verdict), report (LLM), index (loop, actions, HTTP API)
dashboard/      single-page dashboard served by the guard
demo/           demo sites (v1, v2, evil), content-addressed store, demo scripts
spikes/         S0–S3 research scripts + RESULTS.md (what the design is based on)
```

## Honest limitations (hackathon scope)

- **Name custody is option (c)**: the Owner EOA holds the name token, and the vault holds the only `ROLE_SET_RESOLVER`. A leaked Owner key could transfer the token (and its subregistry role) or let the name expire. It **cannot** redirect the resolver. NameHolder (below) fixes this.
- **No pinning service was configured.** CIDs are real CIDv1 (raw, sha2-256). The guard tries the public gateway first, then a local content-addressed store (`demo/ipfs/`), and accepts bytes **only if they hash to the CID**.
- The release manifest is a local `releases.json`. The GitHub Action that builds, pins and publishes the manifest is not built yet.
- The automated test suites were skipped for time. The live on-chain results above are the checks.

## Roadmap

- **NameHolder.** ENSv2 name tokens can't be held by a Bloxchain account (the receiver hook reverts `NotSupported()`, see `spikes/RESULTS.md`). The plan is a ~50-line immutable receiver contract with no owner, no admin and no upgrade path. It accepts ERC-1155 only from the registry and exposes only `setResolver` and `transferName`, callable only by the vault (time-locked; guard cancel-only). This closes the "leaked Owner key transfers the token" gap, and `verify` will pin its code hash.
- **Emergency path.** A two-key hotfix: the guard verifies a CI-tagged hotfix, the Owner signs and the Broadcaster submits `requestAndApproveExecution`, with no time lock. Plus a **Safe Mode** contract that can only set a pre-registered maintenance-page CID instantly, and an incident mode that auto-cancels everything and removes leaked keys from roles.
- **Protected badge.** A public page showing for any ENS name whether its records are vault-only, time-locked and guarded, based on the same checks as `verify`.
- GitHub Action release pipeline (build → CID → pin → manifest), renewal relay, Telegram/Discord alerts, continuous permission audits.
