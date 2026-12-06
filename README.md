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
   - **C6:** no rollback: a request for an older release than the one live now is cancelled (e.g. a stale request left pending after a hotfix).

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
| **Broadcaster** | different human key | submit Owner-signed config meta-txs and (if enabled) Owner-signed hotfixes | anything alone |
| **Recovery** | offline | Bloxchain recovery | (unused in Part 1) |
| **GUARD_AGENT** | guard service | **request + cancel** `setContenthash` / `setText` / `setAddress`; **cancel only** `setResolver` | **approve anything**, config, roles |
| **RELEASER** | CI / devs (the "leaked" key) | **request** `setContenthash` | approve, cancel |

| Protected function (target) | GUARD_AGENT | RELEASER | Owner |
|---|---|---|---|
| `setContenthash` (resolver) | request + cancel | request | approve + cancel |
| `setText`, `setAddress` (resolver) | request + cancel | — | approve + cancel |
| `setResolver` (ENSv2 registry) | cancel only | — | request + approve + cancel |
| `multicall` hotfix (resolver, opt-in) | — | — | **sign only**; the Broadcaster **submits only** |

### Emergency two-key hotfix (opt-in)

Every normal change waits 24h. For an urgent fix, `npm run enable-hotfix` (once per name) registers the resolver's `multicall(bytes[])` on the vault for the one-step meta-tx path **only**, with no time-lock actions. The Owner may only **sign** it, the Broadcaster may only **submit** it, and the guard and releaser get nothing.

```bash
npm run add-release -- ./dist --version v1.0.1 --hotfix --allow 0x...   # official, but never auto-proposed
npm run hotfix -- --version v1.0.1          # runs C2 + C3 first, dry run only
npm run hotfix -- --version v1.0.1 --yes    # Owner signs, Broadcaster submits: live immediately
```

Trade-off: anyone holding **both** the Owner and the Broadcaster key can change the site without the 24h notice. The guard can't block a hotfix (it executes in one transaction). It logs the change, and cancels any older request still pending (C6). `verify` proves neither key can do it alone.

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

## Use NameVault for your own ENS name

NameVault is self-hosted: you run it with your own keys. Everything that belongs to **one protected name** lives in one **instance folder**: `./instance/` by default, or `NAMEVAULT_DIR` in `.env`. The code stays generic.

```
instance/
├─ namevault.config.json   # your vault, resolver, roles, every setup tx (written by setup)
├─ releases.json           # your official releases: {version, cid, commit, allowedContracts}
├─ ipfs/                   # verified CAR copies of your release bundles (<cid>.car)
└─ guard-state.json        # guard memory: seen requests, verdicts, reports (gitignored)
```

**1. Install and configure**

From npm (recommended), in an empty folder for your name:
```bash
npm install namevault        # or run each command with npx namevault <command>
npx namevault init           # writes .env (template) + instance/, adds .env to .gitignore
```
Every `npm run <cmd>` below is `npx namevault <cmd>` when installed this way (`npx namevault --help` lists them).
The package contains no keys: it reads `.env` from the folder you run it in (or the file named by `NAMEVAULT_ENV`)
and keeps all per-name data in `./instance` (or `NAMEVAULT_DIR`).

Or from a clone of this repo:
```bash
npm install
cp .env.example .env
```
In `.env`, set:
- `PROTECTED_NAME`: your ENS name, e.g. `theirprotocol.eth`. It can be **new** (setup registers it) or one you **already own** (see step 4).
- `SEPOLIA_RPC_URL`.
- Four **different** throwaway keys (Owner, Broadcaster, Guard, Releaser) and a Recovery address.
- Recommended: `PINATA_JWT`, so releases are pinned and public gateways serve your site.
- Optional: `OPENAI_API_KEY` / `OPENAI_MODEL` for AI reports (a template report is used without them).
- Optional: `GITHUB_REPO` (+ `GITHUB_TOKEN`, `GITHUB_RELEASE_AUTHORS`) to take official releases from GitHub (see below).
- Leave `NAMEVAULT_DIR` empty to use `./instance`.

**2. Fund the keys:** `npm run balances`. Only the Owner and Broadcaster need Sepolia ETH; setup tops up the Guard and Releaser from the Owner.

**3. Add your site as the first official release.** For a new name it becomes the initial website. An adopted name keeps its current site.
```bash
npm run add-release -- ./dist --version v1.0.0 --allow 0xYourContract1,0xYourContract2
```
`./dist` can be a whole build folder (HTML, JS, CSS, images) or a single HTML file. `add-release`:
- builds the IPFS DAG locally and pins it to Pinata, **refusing if Pinata's CID differs from the local build**;
- caches a verified copy;
- scans **every file** for `0x…` addresses.

`--allow` lists every contract address your site may contain. Any other address is flagged, and the guard refuses releases containing one.

**4. Create the vault, resolver and roles, and register or adopt the name. Then check the result.**
```bash
npm run setup                 # NEW name: registers it, pointed at the vault-only resolver
npm run setup -- --adopt      # EXISTING name you hold with the Owner key
npm run verify                # ✅/❌ per security invariant
```
Setup runs on live Sepolia, is resumable, and prints every tx hash.

`--adopt` refuses unless the Owner key holds the name with `SET_RESOLVER` + admin and is the **only** account with roles on it. It then:
1. copies the current records into the new resolver: contenthash, common text keys (`--copy-text k1,k2` adds more) and the ETH address;
2. switches the name over in one transaction, and checks through the Universal Resolver that nothing users see changed;
3. hands `SET_RESOLVER` to the vault for good.

Other coin types, ABI and pubkey records are not copied. **This is one-way**: afterwards only the vault (time-locked, Owner-approved) can change the resolver.

**5. Run the guard** (on a server, 24/7). The dashboard is at http://localhost:8787, where the Owner connects a wallet to approve or cancel.
```bash
npm run guard
```

**6. Ship updates:** either `npm run add-release -- ./dist --version v1.1.0 --allow ...`, or publish GitHub releases (below). The guard checks the newest release, proposes it, and the Owner approves after 24h.

### Official releases from GitHub

Copy `examples/github/namevault-release.yml` into your site's repo (a working example: [namevault-demo-site](https://github.com/SiddharthaMadhav/namevault-demo-site)) and add a `PINATA_JWT` secret. Each published GitHub release then:
1. builds your site and pins it;
2. attaches `namevault-manifest.json` (version = tag, CID, commit, allowed contracts) and `namevault-bundle.car` to the release (no chain key involved).

Set `GITHUB_REPO=<you>/<site-repo>` for the guard. It treats a published, non-prerelease GitHub release with a matching manifest as official. It verifies the CAR against the CID, so it doesn't depend on IPFS gateways. `GITHUB_RELEASE_AUTHORS` restricts which accounts may publish releases.

Trust note: anyone who can publish releases on that repo can create an "official" release. That only **proposes** a change: it still waits 24h for the Owner, and every file is still scanned.

To protect a second name, use a second instance folder (`NAMEVAULT_DIR=instances/other`).

## Run the demo (myprotocol.eth)

The live demo deployment is in `demo/instance/`. The demo scripts only run when `NAMEVAULT_DIR=demo/instance`, and refuse otherwise. Keep the guard running in another terminal.

```bash
npm run demo:release-v2       # publish v2 → guard checks and proposes it (pending 24h)
npm run demo:attack           # leaked RELEASER key requests the evil CID → guard cancels on-chain
npm run demo:guard-approve    # forbidden actions broadcast on purpose → on-chain reverts
npm run demo:approve          # ≥24h later: Owner approves v2 → site changes (or use the dashboard button)
```

The dashboard shows each pending request with a countdown, the requester role, the verdict and failing checks, and the AI report, with Etherscan links.

## Layout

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

## Honest limitations (hackathon scope)

- **Name custody is option (c)**: the Owner EOA holds the name token, and the vault holds the only `ROLE_SET_RESOLVER`. A leaked Owner key could transfer the token (and its subregistry role) or let the name expire. It **cannot** redirect the resolver. NameHolder (below) fixes this.
- **Bundle verification.** Bundles are only accepted when every block hashes to the CID and the DAG is complete. Sources, in order: the instance's cached CAR, the GitHub release's CAR, then public trustless gateways (`?format=car`). If none can deliver a verifiable copy, C3 fails and the request is cancelled (fail-closed). Pinata dedicated gateways don't serve CARs, and public gateways rate-limit, so an attacker's CID is often cancelled as "unverifiable" (C2 fails anyway because it's not an official release).
- **Address scan limits.** The scan finds plain `0x…` addresses in text files. A determined attacker can obfuscate an address in minified JS. C2 (the CID must be an official release) is the strong check.
- **GitHub trust.** Anyone who can publish releases on the site repo can create an "official" release (narrow it with `GITHUB_RELEASE_AUTHORS`). It still only proposes: 24h public time lock, the bundle scan applies, and only the Owner approves. If GitHub is unreachable the guard keeps the last good release list; if it has never loaded one, it makes no decisions until it can.
- **Adopting** copies contenthash, common text keys and the ETH address. Other records must be re-added afterwards through a time-locked `setText`/`setAddress` request.
- **Hotfix bypasses the time lock by design**: Owner + Broadcaster together can change the site instantly. Keep the two keys on different devices and people. In this repo's CLI both keys sign in one process for the demo; a real setup would have the Owner sign on one machine and the Broadcaster submit from another.
- The automated test suites were skipped for time. The live on-chain results above are the checks.

## Roadmap

- **NameHolder.** ENSv2 name tokens can't be held by a Bloxchain account (the receiver hook reverts `NotSupported()`, see `spikes/RESULTS.md`). The plan is a ~50-line immutable receiver contract with no owner, no admin and no upgrade path. It accepts ERC-1155 only from the registry and exposes only `setResolver` and `transferName`, callable only by the vault (time-locked; guard cancel-only). This closes the "leaked Owner key transfers the token" gap, and `verify` will pin its code hash.
- **Emergency path, rest of it.** The two-key hotfix is built (above). Still planned: a **Safe Mode** contract that can only set a pre-registered maintenance-page CID instantly, and an incident mode that auto-cancels everything and removes leaked keys from roles.
- **Protected badge.** A public page showing for any ENS name whether its records are vault-only, time-locked and guarded, based on the same checks as `verify`.
- Renewal relay, Telegram/Discord alerts, continuous permission audits.
