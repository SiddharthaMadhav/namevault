# NameVault: an AI guard for your ENS name

> It proposes, it cancels, it explains. **It can never say yes.**

NameVault puts the records of your ENS name (website, addresses, links) behind a time-locked, guarded vault, so a single leaked key can no longer redirect your users. **Status: experimental, Sepolia testnet only.**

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
| **Recovery** | offline | Bloxchain recovery | (not used yet) |
| **GUARD_AGENT** | guard service | **request + cancel** `setContenthash` / `setText` / `setAddress`; **cancel only** `setResolver` | **approve anything**, config, roles |
| **RELEASER** | CI / devs (the "leaked" key) | **request** `setContenthash` | approve, cancel |

| Protected function (target) | GUARD_AGENT | RELEASER | Owner |
|---|---|---|---|
| `setContenthash` (resolver) | request + cancel | request | approve + cancel |
| `setText`, `setAddress` (resolver) | request + cancel | — | approve + cancel |
| `setResolver` (ENSv2 registry) | cancel only | — | request + approve + cancel |
| `multicall` hotfix (resolver, opt-in) | — | — | **sign only**; the Broadcaster **submits only** |


## Quick start

Requires Node.js 20.11 or later. NameVault is self-hosted: you run it with your own keys. Work in an empty folder for the name you want to protect:

```bash
npm install namevault
npx namevault init           # writes .env (template) + instance/, adds .env to .gitignore
npx namevault --help         # lists every command
```

The package contains no keys: it reads `.env` from the folder you run it in (or the file named by `NAMEVAULT_ENV`). Everything that belongs to **one protected name** lives in one **instance folder**, `./instance` by default (or `NAMEVAULT_DIR`):

```
instance/
├─ namevault.config.json   # your vault, resolver, roles, every setup tx (written by setup)
├─ releases.json           # your official releases: {version, cid, commit, allowedContracts}
├─ ipfs/                   # verified CAR copies of your release bundles (<cid>.car)
└─ guard-state.json        # guard memory: seen requests, verdicts, reports (gitignored)
```

**1. Configure `.env`:**
- `PROTECTED_NAME`: your ENS name, e.g. `yourprotocol.eth`. It can be **new** (setup registers it) or one you **already own** (see step 4).
- `SEPOLIA_RPC_URL`.
- Four **different** throwaway keys (Owner, Broadcaster, Guard, Releaser) and a Recovery address.
- Recommended: `PINATA_JWT`, so releases are pinned and public gateways serve your site.
- Optional: `OPENAI_API_KEY` / `OPENAI_MODEL` for AI reports (a template report is used without them).
- Optional: `GITHUB_REPO` (+ `GITHUB_TOKEN`, `GITHUB_RELEASE_AUTHORS`) to take official releases from GitHub (see below).
- Leave `NAMEVAULT_DIR` empty to use `./instance`.

**2. Fund the keys:** `npx namevault balances`. Only the Owner and Broadcaster need Sepolia ETH; setup tops up the Guard and Releaser from the Owner.

**3. Add your site as the first official release.** For a new name it becomes the initial website. An adopted name keeps its current site.
```bash
npx namevault add-release ./dist --version v1.0.0 --allow 0xYourContract1,0xYourContract2
```
`./dist` can be a whole build folder (HTML, JS, CSS, images) or a single HTML file. `add-release`:
- builds the IPFS DAG locally and pins it to Pinata, **refusing if Pinata's CID differs from the local build**;
- caches a verified copy;
- scans **every file** for `0x…` addresses.

`--allow` lists every contract address your site may contain. Any other address is flagged, and the guard refuses releases containing one.

**4. Create the vault, resolver and roles, and register or adopt the name. Then check the result.**
```bash
npx namevault setup              # NEW name: registers it, pointed at the vault-only resolver
npx namevault setup --adopt      # EXISTING name you hold with the Owner key
npx namevault verify             # ✅/❌ per security invariant
```
Setup runs on live Sepolia, is resumable, and prints every tx hash.

`--adopt` refuses unless the Owner key holds the name with `SET_RESOLVER` + admin and is the **only** account with roles on it. It then:
1. copies the current records into the new resolver: contenthash, common text keys (`--copy-text k1,k2` adds more) and the ETH address;
2. switches the name over in one transaction, and checks through the Universal Resolver that nothing users see changed;
3. hands `SET_RESOLVER` to the vault for good.

Other coin types, ABI and pubkey records are not copied. **This is one-way**: afterwards only the vault (time-locked, Owner-approved) can change the resolver.

**5. Run the guard** (on a server, 24/7). The dashboard is at http://localhost:8787, where the Owner connects a wallet to approve or cancel.
```bash
npx namevault guard
```

**6. Ship updates:** either `npx namevault add-release ./dist --version v1.1.0 --allow ...`, or publish GitHub releases (below). The guard checks the newest release, proposes it, and the Owner approves after 24h.

To protect a second name, use a second instance folder (`NAMEVAULT_DIR=instances/other`).


## Official releases from GitHub

Copy [`examples/github/namevault-release.yml`](https://github.com/SiddharthaMadhav/namevault/blob/master/examples/github/namevault-release.yml) into your site's repo (a working example: [namevault-demo-site](https://github.com/SiddharthaMadhav/namevault-demo-site)) and add a `PINATA_JWT` secret. Each published GitHub release then:
1. builds your site and pins it;
2. attaches `namevault-manifest.json` (version = tag, CID, commit, allowed contracts) and `namevault-bundle.car` to the release (no chain key involved).

Set `GITHUB_REPO=<you>/<site-repo>` for the guard. It treats a published, non-prerelease GitHub release with a matching manifest as official. It verifies the CAR against the CID, so it doesn't depend on IPFS gateways. `GITHUB_RELEASE_AUTHORS` restricts which accounts may publish releases.

Trust note: anyone who can publish releases on that repo can create an "official" release. That only **proposes** a change: it still waits 24h for the Owner, and every file is still scanned.

## Emergency two-key hotfix (opt-in)

Every normal change waits 24h. For an urgent fix, `namevault enable-hotfix` (once per name) registers the resolver's `multicall(bytes[])` on the vault for the one-step meta-tx path **only**, with no time-lock actions. The Owner may only **sign** it, the Broadcaster may only **submit** it, and the guard and releaser get nothing.

```bash
namevault add-release ./dist --version v1.0.1 --hotfix --allow 0x...   # official, but never auto-proposed
namevault hotfix --version v1.0.1          # runs C2 + C3 first, dry run only
namevault hotfix --version v1.0.1 --yes    # Owner signs, Broadcaster submits: live immediately
```

Trade-off: anyone holding **both** the Owner and the Broadcaster key can change the site without the 24h notice. The guard can't block a hotfix (it executes in one transaction). It logs the change, and cancels any older request still pending (C6). `verify` proves neither key can do it alone.

## Limitations

- **Name custody.** The Owner key holds the name token, and the vault holds the only `ROLE_SET_RESOLVER`. A leaked Owner key could transfer the token (and its subregistry role) or let the name expire. It **cannot** redirect the resolver. NameHolder (below) fixes this.
- **Bundle verification.** Bundles are only accepted when every block hashes to the CID and the DAG is complete. Sources, in order: the instance's cached CAR, the GitHub release's CAR, then public trustless gateways (`?format=car`). If none can deliver a verifiable copy, C3 fails and the request is cancelled (fail-closed). Pinata dedicated gateways don't serve CARs, and public gateways rate-limit, so an attacker's CID is often cancelled as "unverifiable" (C2 fails anyway because it's not an official release).
- **Address scan limits.** The scan finds plain `0x…` addresses in text files. A determined attacker can obfuscate an address in minified JS. C2 (the CID must be an official release) is the strong check.
- **GitHub trust.** Anyone who can publish releases on the site repo can create an "official" release (narrow it with `GITHUB_RELEASE_AUTHORS`). It still only proposes: 24h public time lock, the bundle scan applies, and only the Owner approves. If GitHub is unreachable the guard keeps the last good release list; if it has never loaded one, it makes no decisions until it can.
- **Adopting** copies contenthash, common text keys and the ETH address. Other records must be re-added afterwards through a time-locked `setText`/`setAddress` request.
- **Hotfix bypasses the time lock by design**: Owner + Broadcaster together can change the site instantly. Keep the two keys on different devices and people. The `hotfix` command signs with both keys in one process; for real separation, the Owner should sign on one machine and the Broadcaster submit from another.
- **Testing.** There is no automated test suite yet. The security properties are checked on-chain by `namevault verify` and were exercised on Sepolia (see [the reference deployment](https://github.com/SiddharthaMadhav/namevault/blob/master/docs/DEMO.md)).

## Roadmap

- **NameHolder.** ENSv2 name tokens can't be held by a Bloxchain account (the receiver hook reverts `NotSupported()`, see [`spikes/RESULTS.md`](https://github.com/SiddharthaMadhav/namevault/blob/master/spikes/RESULTS.md)). The plan is a ~50-line immutable receiver contract with no owner, no admin and no upgrade path. It accepts ERC-1155 only from the registry and exposes only `setResolver` and `transferName`, callable only by the vault (time-locked; guard cancel-only). This closes the "leaked Owner key transfers the token" gap, and `verify` will pin its code hash.
- **Emergency path, rest of it.** The two-key hotfix is built (above). Still planned: a **Safe Mode** contract that can only set a pre-registered maintenance-page CID instantly, and an incident mode that auto-cancels everything and removes leaked keys from roles.
- **Protected badge.** A public page showing for any ENS name whether its records are vault-only, time-locked and guarded, based on the same checks as `verify`.
- Renewal relay, Telegram/Discord alerts, continuous permission audits.

## Develop from source

```bash
git clone https://github.com/SiddharthaMadhav/namevault.git && cd namevault
npm install
cp .env.example .env
npm run <command>             # same commands as the CLI, run from source, e.g. npm run verify
```

`npm run build` compiles to `dist/` (done automatically on `npm pack` / `npm publish`). [`docs/DEMO.md`](https://github.com/SiddharthaMadhav/namevault/blob/master/docs/DEMO.md) has the repository layout, the reference deployment with on-chain proof of every security property, and the demo scripts.

## License

MIT
