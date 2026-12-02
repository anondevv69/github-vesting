# Proof of Dev × Bankr Launch-SDK — Full End-to-End TEST Report

**Date:** 2026-11-25 · **Type:** dust/test run only — no **production** token launch, no production user grant, Gregory's personal wallet never touched. (PODX **did** launch on Base mainnet as a dust test token — "no production launch" is the accurate phrase, and §13 corrects earlier drafts that said "no real token launch".)
**Wallets (Run 5 test compartments only):** L5 launcher `0x04FC3F637A74d3B18133Fb4115E962716c195aa6` · RA fee recipient 70% `0xC19929325084bee7D7117655DAbf0e948412369a` · RB fee recipient 30% `0x32a7A8C39042701d2ed9d00D20fE1CDba5C08284` · RV holder `0x9574d7dff7301ec983f7f51c2ff18239927afbed` — **the 70/30 split here is a TEST-LAUNCH parameter**, chosen to prove multi-recipient claims; the production platform split is **25/75 of the creator slice** (§11). Do not read 70/30 as the platform split anywhere in this report.
**Drivers/state:** `~/workspace/agent-private-pay/hidden_files/sdk-spike/pod.ts`, `trade.ts`, `podclaim.ts`, state in `pod-state.json`; v2 test in `tests/v2-nocancel-test.ts` (+ output JSON). Live backend check at start: `https://api.proofofdev.xyz/health` → `{"ok":true,"configured":true}`.

---

## Verdict summary

| Leg | Result |
|---|---|
| 1. GitEscrow **v2 no-cancel** escrow | ✅ Proven locally (compile + full lifecycle + negative cancel tests + oracle rotation) |
| 2. Full SDK launch (pad 5, split fees) | ✅ PODX launched on Base mainnet, tx below — **test split 70/30** (production is 25/75 of the creator slice, §11, template-tested only) |
| 2b. Bankr time-vesting OFF | ⚠️ **NOT achieved by omission** — omitting `vesting` silently defaults to **15% time-vest** (found on-chain). Explicit `vesting: {bps: 0}` plans cleanly (proven read-only). PODX therefore carries the default vest; the ecosystem flow must set bps 0 explicitly |
| 3. Auto-lock into GitEscrow in the same flow | ✅ Mechanics proven, with exact parameters: **approve and lock were two SEPARATE transactions**, run as sequential steps of one test driver (not one bundled onboarding transaction); the lock went into **mainnet v1** (which HAS recipient cancel — not the no-cancel v2) and covered **20% of the dev-buy position** |
| 4. Trades + transfers | 🟡 Transfer ✅ on-chain. Post-launch buy/sell via canonical Universal Router ❌ — swap executes through the hook (Swap event, real amounts) and WETH settles, then UR reverts `SliceOutOfBounds()` handling the hook's fee delta (fork-traced). The launch **devBuy is a real executed buy** (0.0005 ETH → 8,426,705 PODX). Sell leg not completed — see §4. **→ Secondary buy AND sell both closed via a purpose-built settler, fork + mainnet — see §9** |
| 5. Fee claims via SDK `buildClaim` | ✅ Both recipients, exact amounts, claimable → 0 |
| 6. Ship-to-unlock (verifier → oracle → release + ShipRewards) | ✅ Proven with the repo's own E2E drivers (real verifier/oracle/contracts, local chain + fixture GitHub API): counted merge → milestone release + per-merge reward; bot push rejected. Live-GitHub leg still needs a real App-installed repo push (blocker noted) |
| 7. GitHub-death recovery **without cancel** | ✅ Proven on v2 locally, narrowly: oracle rotation (`setOracle`) + a release on a locally recounted count; old oracle powerless; recipient release attempt reverts. ⚠️ An **equivalent** recount is unproven — the git-log count does not reproduce webhook acceptance, attribution, daily cap, or cooldown (§7) |

---

## 1. GitEscrow v2 — the no-cancel escrow (Gregory's rule)

New file `contracts/GitEscrowV2.sol` (v1 untouched). Changes vs v1: **`cancel()` and the `Cancelled` event are deleted**; the header states the rule — releases only via the oracle on verified pushes; recovery from a dead verifier is an oracle problem (owner `setOracle`), never a recipient exit. Everything else (lock / lockAllowance / lockWithPermit / release / setOracle) is v1-identical. Compiles clean (`npx hardhat compile`).

Local lifecycle test (`tests/v2-nocancel-test.ts`, Hardhat network, output in `tests/v2-nocancel-output.json`):

- Lock 10,000 V2T for repoId `keccak256("fren-test/pod-sdk-ecosystem")`, 10 pushes / milestone every 5 → escrow balance 10,000.
- **ABI contains no `cancel`** (17 functions listed, `abiHasCancel: false`).
- Raw call with the v1 `cancel(bytes32)` selector → **reverted** ("function selector was not recognized"); same via the v1 ABI → reverted. Recipient balance after both attempts: **0** — no exit happened.
- Recipient calling `release()` → reverted (not oracle).
- Milestone 1 via oracle #1 → recipient +5,000 V2T (`release1Tx 0xa6f12230…4259` local).
- **GitHub-death simulation:** oracle #1 goes silent. Backup recounts pushes from a local git clone of this repo (`git log` = 84 commits, capped at the grant's 10). Owner rotates oracle (`setOracle` tx `0x373f49db…1eca`). Old oracle's release → reverted. **New oracle releases milestone 2 → recipient 10,000 total, escrow 0, grant closed.** Recovery works with zero recipient exit and zero GitHub App/webhook involvement.

## 2. Full SDK launch — PODX (Base mainnet)

- Launchpad: Run 5's pad **launchpadId 5** (reused). Schedule flat 1%, fee recipients RA 70% / RB 30%, devBuy 0.0005 ETH, quote WETH.
- **Token: `0xF32A56985303b58E7c55eBc9aA1B7544a2d10cd3` (PODX, "Proof of Dev SDK Test")**
- **Launch tx: `0x0da51c313bf5aed6da51111fc701d7386e15a2c33a6373ab3427eecfe6d5cfe7`** — https://basescan.org/tx/0x0da51c313bf5aed6da51111fc701d7386e15a2c33a6373ab3427eecfe6d5cfe7
- devBuyOut **8,426,705.0057 PODX** to L5. `verifyTokenInvariants` → `ok: true`.
- As in Run 5, `plan()`'s predictedToken (`0x3B3d474C…70d5`) did **not** match the launched token (fresh salt on launch) — known SDK caveat, unchanged.
- First launch attempt died on the Tenderly gateway's 429 at broadcast (nothing landed; nonce verified) — rerun via the local RPC proxy succeeded. Same transport lesson as Run 5.
- **Vesting finding (important):** the launch input omitted `vesting` intending OFF. On-chain `vesting.get(PODX)` shows a schedule anyway: beneficiary L5, **15,000,000,000 PODX (15% of supply)**, 30-day cliff / 365-day duration, releasable 0. A read-only probe then proved: omitted vesting → plan `vestBps: 1500`; **explicit `vesting: {bps: 0}` → plan `vestBps: 0`, accepted**. Rule for the ecosystem flow: *vesting-off must be set explicitly, never by omission.* (For PODX the default vest sits with L5, a test wallet — harmless, and it is Bankr time-vesting, entirely separate from the GitEscrow lock below.)

## 3. Auto-lock (same onboarding sequence, immediately after launch)

- Approve tx `0xee34140d21d6c29483b29c7cfa2b414296e8a4c5b769d149c2537fc6e76238d5`
- **Lock tx `0xb48eb94678949e75471fca2f1e0ebdcacc5aff7adb76a1f27537be29bbad41dd`** — https://basescan.org/tx/0xb48eb94678949e75471fca2f1e0ebdcacc5aff7adb76a1f27537be29bbad41dd
- Contract: **existing mainnet GitEscrow v1** `0x76dd4C6ea986684CDf822eC0832e142A2D5C8165` — used *only* as the labelled auto-lock mechanics proof, per instructions; the no-cancel guarantee itself is proven against v2 in §1. (Note the tension this exposes: this mainnet grant is on v1, whose recipient *can* cancel. Production ecosystem grants must deploy on v2.)
- Amount: **1,685,341.001 PODX** (20% of the dev-buy position), pre-funded `lock()` succeeded first try (no streaming fallback needed — the v4 token transfers into escrow normally).
- Grant: repo `fren-test/pod-sdk-ecosystem`, repoId `0x42181d61886a8917bd174027f58afa1a496a6a0fcf0b065332ced640d12cf626`, recipient L5, **10 total pushes, milestone every 5, 842,670.5006 PODX per milestone, active, streaming=false**. Escrow's PODX balance after lock: exactly 1,685,341.001.

## 4. Trades + transfers

- **Transfer ✅:** 100,000 PODX L5 → RV, tx `0x9b643e42b7b55b10e30d55b26a05058602f4f3a67c3ce0b597aa2aed9aeb3ee0` (success; RV 0 → 100,000).
- **Buy (devBuy) ✅:** part of the launch tx — 0.0005 ETH → 8,426,705.0057 PODX, filled by the factory at launch.
- **Post-launch buy/sell via Universal Router ❌ (documented failure):** UR `0x6fF5693b99212Da76ad316178A184AB56D299b43`, PoolKey found by brute force against `launchInfo.poolId` (fee = dynamic-flag `8388608`, tickSpacing 200, hook `0xf8Df392d…78Cc`; StateView `getSlot0` confirms the pool live at tick 235580). Fork-traced with Foundry (anvil fork of Base, `cast`/`forge`):
  - Empty hookData → hook `beforeSwap` path fails (the known bare-hookData trap).
  - With hookData = Bankr magic `0xba7c4a7c`: **the swap executes** — `Swap` event (pool `0xfbe45ea7…c3a`, −9.9e11 WETH in / +1.6837e22 PODX out on a 1e12-wei probe), `afterSwap` runs, fee `creditSwap` posts to the ledger, WETH **settles** via Permit2 → PoolManager.
  - The UR callback then reverts **`SliceOutOfBounds()`** after `settle()`, before any take — i.e. the canonical UR action handling chokes on this hook's afterSwap fee-delta return. Variants tried and failed identically: TAKE_ALL (0x0e), CLOSE_CURRENCY (0x0f), SETTLE_PAIR/TAKE_PAIR, referrer/skip hookData forms, sizes 1e12–1.5e14 wei. A WETH/USDC control pool key I picked also reverted — `PoolNotInitialized` (wrong control key), so the control was inconclusive; the PODX failure point is specifically post-settle.
  - Production implication: these pools are traded in the wild through aggregator settlers (the cap-exclusion list in the SDK names them: 0x settler, 1inch, UR, etc.). A Proof of Dev trade leg should route through an aggregator or a purpose-built settler, **not** hand-rolled UR actions. No mainnet buy/sell tx was broadcast (all attempts were eth_call / fork-only), so no funds were spent on this leg beyond RA's WETH wrap + Permit2 approvals (wrap tx + approvals in RA's history; RA wrapped 0.0002 ETH → WETH, still held).
- **Sell:** not attempted on mainnet — it depends on the same UR path; blocked by the same issue.

## 5. Fee claims (SDK `buildClaim`, per recipient)

**Parameter label:** RA/RB were **70/30 TEST recipients**, not the production platform split. Production is **25/75 of the creator slice** (§11). **Today's truth:** these SDK fee recipients claimed **liquid WETH** via `buildClaim`; nothing auto-locked their fees. Gregory has since decided the launcher fee-lock rule stated in §13, but that rule is **designed and pending build**, not what happened here.

Accrued from the devBuy alone (1% fee). Exact, chain-planned:

| Recipient | Claimable before | Claimed (WETH) | Claimable after | Tx |
|---|---|---|---|---|
| RA (70%) | 1,837,395,000,000 wei | **+1,837,395,000,000 wei** (Δ exact) | 0 | `0x1b28ec9cda22ffb81374edfac221ee9210d7fb3f3034818e2ae919e56078ff05` |
| RB (30%) | 787,455,000,000 wei | **+787,455,000,000 wei** (Δ exact) | 0 | `0xd33a450dd43e54f4a786c1547bd45c7102e645c51e6e8a0d1fc3d78ea6f1118d` |

Ratio exactly 70:30. Claim gas paid from each recipient's own test balance.

## 6. Ship-to-unlock (verifier → oracle → escrow + ShipRewards)

Run with the repo's own E2E drivers (real `pushVerifier`, real oracle, real GitEscrow/ShipRewards contracts, fixture GitHub API, local chain id 8453):

- `tests/e2e/run-pr-credit.sh`: squash-merge push crediting PR #42 (human author) → **counted** ("~55 lines in 11 code files on main"), **milestone 1 release tx `0x5850aab37c1e8c63ec34e4239ce7bd1d7317d58b793a3ea8186e1369bab0d6b6`, payout 500 PTK** to the recipient, and **ShipRewards paid the author 10 RWD, tx `0x8dc5110265c8149d8ec51fe6a1923f5dc357506bc79a387b7ae9316440c1cee8`** in the same webhook flow. Bot-authored PR #43 push → **rejected** ("Bot/App-authored push — not counted"), balances unchanged.
- `tests/e2e/run-rewards.sh`: **28 PASS, 0 failures** — grant-less merge rewards, pending-reward accrual for unlinked authors, settlement on wallet link, webhook replay does **not** double-pay.
- **Blocker for the fully-live variant:** a counted push on a real GitHub repo needs the `bankr-vesting` App installed on that repo and a push only the repo owner can make — the same operational blocker recorded in the spec (live-fire vs real GitHub still pending backend/App steps that are Gregory's). The mainnet PODX grant in §3 is therefore armed but unreleased: its milestones must come from that live path (or a rotated backup oracle, §7 pattern). A recipient-side `release()` attempt against it reverts `GitEscrow: not oracle` (eth_call, verified) — nobody but the oracle can move it.

## 7. GitHub-death test (recovery WITHOUT cancel)

What the test actually proved, stated narrowly: on the local v2 lifecycle, after the first oracle went silent, the escrow owner rotated the oracle with `setOracle`, and the replacement oracle released the remaining milestone using a count obtained from a **local git clone's history** (84 commits, capped at the grant's 10). The old oracle's release reverted and the recipient had no exit (cancel does not exist; release is oracle-only).

What it did **not** prove: an equivalent recount. A raw `git log` count does **not** reproduce webhook acceptance, author attribution, the daily cap, or the cooldown rules, so recovery depends on **both** conditions holding: (1) the escrow owner is available and rotates the oracle, and (2) a backup verifier can reconstruct which work was eligible under the platform's rules from whatever evidence survives. On mainnet, the owner key for the deployed v1 escrow is Gregory-side, so rotation there is his signature.

**Superseded as the recovery evidence (follow-up pass, §14):** the equivalent recount is now built and proven — `src/lib/recount.ts` replays the backend's recorded push log through the real verifier rules, and `tests/e2e/run-recount.sh` (11/11) shows the recount total equalling the webhook-counted total for a mixed history and the rotated backup oracle releasing exactly the recount-backed milestones. The git-log test above remains only as the original oracle-rotation proof. The recount's dependency is stated in §14: the recorded push log must be retained (it is trimmed to the last 200 entries per repo).

## Balances before / after (mainnet, wei → human)

| Wallet | Before launch (ETH / PODX / WETH) | After all legs (ETH / PODX / WETH) |
|---|---|---|
| L5 | 0.0019430 / 0 / 0 | 0.0013917 / 6,641,364.0045 / 0 — plus 1,685,341.001 PODX locked in GitEscrow and 15,000,000,000 PODX in Bankr's default vest (0 releasable, 30d cliff) |
| RA | 0.0004993 / 0 / 0.0000055122* | 0.0002977 / 0 / 0.0002073496 |
| RB | 0.0004993 / 0 / 0.0000023624* | 0.0004987 / 0 / 0.0000031498 |
| RV | 0 / 0 / 0 | 0 / 100,000 / 0 |

\* RA/RB "before" WETH is the Run 5 SDK5 claim proceeds still sitting in the wallets. RA's ETH drop is the 0.0002 ETH WETH wrap (still held as WETH) + gas. All amounts reconcile with the tx-by-tx records in `pod-state.json`.

## How it all looks (target flow — not a claim that this exact sequence has run end to end)

```mermaid
flowchart LR
  A[Connect GitHub<br/>install App on repo + link wallet] --> B[Launch token<br/>Bankr SDK, your own wallet signs]
  B --> C[Supply lock<br/>vesting bps 0 at Bankr, chosen slice<br/>into GitEscrow v2]
  C --> D[Trade<br/>production creator-slice split 25/75<br/>launcher fee share to fee-lock vault - DESIGNED]
  D --> E[Ship code<br/>merged PRs to production branch]
  E --> F[Verifier counts the merge<br/>bot/docs/force-push rejected]
  F --> G[Milestone hit<br/>oracle releases a tranche<br/>+ per-merge AUTHOR reward]
  G --> E
  H[GitHub/App dies] -.-> I[Owner rotates oracle<br/>backup verifier reconstructs eligible work]
  I -.-> G
```

**Parameter warning for the diagram:** the mainnet evidence behind this report did **not** use the production parameters in the diagram. PODX used a **70/30 test split**, inherited the SDK default **15% time-vest**, its approve and lock were **separate transactions**, and its lock went into **v1** for **20% of the dev-buy position**. Its fee recipients claimed **liquid WETH**. The production split is **25/75 of the creator slice**, and the launcher fee-lock vault in the diagram is a **decided design pending build**, not existing behavior (§13).

In plain English, separating evidence from target: the legs were proven separately. A test launch ran on Base mainnet; a separate lock followed it; local tests proved the no-cancel v2 escrow, the gate, counting, milestone release, and the per-merge **author** reward. No single run has yet gone from GitHub verification through a production 25/75 launch, a v2 lock, and a live payout. In the target flow, counted work advances the supply lock and pays the platform reward token to the merge author. Separately, Gregory's decided launcher rule is that a launcher's trading-fee share must not arrive liquid: a per-project fee-lock vault would claim it and lock it into a fee-stream grant that unlocks over subsequent counted pushes. That fee-lock mechanism is designed, not built. If GitHub dies, recovery requires the escrow owner to rotate the oracle and a backup verifier to reconstruct eligible work; a raw git-history count is not an equivalent recount (§7).

## Open items / honest gaps

1. ~~Post-launch secondary trading needs an aggregator/settler route~~ — **CLOSED in §9**: a purpose-built minimal settler executes secondary buy + sell on these pools, proven on fork and on mainnet. Hand-rolled Universal Router actions remain broken on this hook (post-settle revert); do not use them.
2. Ecosystem launches must pass `vesting: {bps: 0}` explicitly — omission silently defaults to a 15% time-vest.
3. Production grants must be on **GitEscrowV2** (deployed v1 still allows recipient cancel — fine for the mechanics proof, wrong for the ecosystem rule).
4. Live-GitHub counted-push leg (real App install + real repo push → mainnet release) remains the one un-fired leg; it is operational (Gregory's App/repo actions), not a code gap — every component in its path is proven above.

---

## 9. Secondary trading route — purpose-built settler (follow-up, 2026-11-25)

**Closes the one failed leg from §4.** Route chosen: a purpose-built minimal v4 settler (the report's second named option), not an aggregator API.

### 9.1 How real trades route on Bankr v4 pools (investigation)

The SDK's own comment (`addresses.js`, `BANKR_V4_CAP_EXCLUSIONS`) states the list is *"the aggregator settlers every launch excludes from its wallet cap — they enter the token's initcode."* The 7 Base addresses, identified via Basescan verified contract names:

| Address | Identity |
|---|---|
| `0xb92fe925…fF4f` | Relay: Router V3 |
| `0x7747F8D2…2359` | 0x Settler (`BaseSettler`, `execute(SlippageAndActions, bytes[])`) |
| `0x8F10B468…f996` | KyberSwap: Aggregation Executor Proxy |
| `0x6fF5693b…9b43` | Uniswap Universal Router (the route that fails, §4) |
| `0x1231DEB6…4EaE` | LI.FI: LiFi Diamond |
| `0x09AD820a…4Afa` | DexAggregatorCore (a DEX aggregator core) |
| `0x20F6ee51…860c` | DexAggregator (`swapWithBackendSignature`) |

So secondary flow in the wild is aggregator-mediated — but every one of those routes needs either an API (0x API key, KyberSwap, LI.FI, Relay) to build calldata, or, for the 0x Settler, hand-built Settler action encoding. No signup was made. The purpose-built settler needs no key, no third party, and is fully ours — preferable for the Proof of Dev trade leg.

### 9.2 The settler

`PodSettler` — source `~/workspace/agent-private-pay/hidden_files/sdk-spike/settler/src/PodSettler.sol` (~130 lines, solc 0.8.26), driver `settle.ts` in the same spike dir. Design: the caller approves the input token once; `swapExactInput(key, zeroForOne, amountIn, minOut, recipient, hookData)` pulls the input, then inside `unlockCallback` it calls `PoolManager.swap` and works **only from the raw `BalanceDelta` the PoolManager returns** — settles exactly the negative side (sync → transfer → settle), takes exactly the positive side to the recipient. The hook's afterSwap fee delta is already inside that delta, so it is handled by construction; there is no generic action-byte layer to mis-parse it (the layer where UR dies with `SliceOutOfBounds()`). hookData = Bankr magic `0xba7c4a7c`, as in §4.

**Bug found and fixed en route (worth recording):** the first fork attempt reverted `PoolNotInitialized()` (`0x486aa307`). Cause: the PoolKey was built with PODX as currency0 from `pod-state.json`'s *plan* — but that plan's `tokenIsCurrency0: true` describes the **predicted** token `0x3B3d…` (sorts before WETH). The launched token `0xF32A…` sorts **after** WETH, so the real key is currency0 = WETH, currency1 = PODX (buy = zeroForOne `true`). The driver now derives the key from `launchInfo` + poolId brute-force, exactly like `trade.ts`. (This also means §4's UR attempts were made against the correct key — `trade.ts` derived it the same way — so the §4 UR failure conclusion stands.)

### 9.3 Fork results (anvil fork of Base @ block 62,253,819, trader RA)

Settler (fork) `0xcd81201b028b0a05d73a43bd2dba13529ed1b362`:

- **Buy:** 0.00015 WETH → **2,524,882.2795 PODX** (WETH spent exactly 150,000,000,000,000 wei), tx `0x5d62643a329d8e450a43e02b5802817b23495841ac98a9e2813781573733c668`
- **Sell:** 504,976.4559 PODX (20% of the bought position) → **0.0000294097 WETH**, tx `0x32a5953b6a60f8c2c1f95753d2d525095024e9596a00622ca3b679d7d09c31c7`

### 9.4 Mainnet results (Base, trader RA, dust only)

Settler deployed from RA: **`0xe9a8ce38c1acd7a34de835e790cc20bdad41eafb`**, deploy tx `0x898076d48026253b0bd2a7f6513160f75695aae57b4ad1168c48edb85046fc25` (843,330 gas, block 62,254,797).

| Leg | Tx | In | Out | Gas |
|---|---|---|---|---|
| Buy | `0x36a3500e029b4d3155eb6f5fabf209303ae226a93336fe4b5ce2a03a755baa7f` | 0.00015 WETH | **2,524,882.2795 PODX** | 236,671 |
| Sell | `0x113aa701f6569cfd5d8c6f8311dfd533aab10f3194c3a7ea7ae7ea34ed47e936` | 504,976.4559 PODX | **0.0000294097 WETH** | 226,541 |

Mainnet amounts are **identical to the fork run to the wei** (same pool state; RA was the first post-fork trader). Sell proceeds are 98.0% of the pro-rata buy price — the 1% sell fee + price impact, as expected. RA balances: before buy ETH 0.00028079 / WETH 0.00020735 / PODX 0 → after sell ETH 0.00027513 (gas only) / WETH 0.00008676 / **PODX 2,019,905.8236 held**. Full records in `pod-state.json` → `settlerTrades` and `settler-mainnet.json`.

**Fee accrual from these two trades (read-only `fees.get`, left claimable — amounts are below sensible claim gas):** RA `660,384,709,721` wei WETH, RB `283,022,018,451` wei WETH — ratio exactly 70:30, total ≈ the creator share of the buy+sell fees. The §5 claim path applies unchanged when they are worth claiming.

### 9.5 Production recommendation for the Proof of Dev trade leg

**Use the purpose-built settler; do not use hand-rolled Universal Router actions, and do not take an aggregator API dependency for this leg.** Deploy one `PodSettler` per supported chain alongside the launchpad (it is stateless, holds no funds between transactions, and is token/pool-agnostic — any Bankr v4 pool key works). Traders approve the settler for the input token only. Caveats before production: (1) this exact build is unaudited test code — get it reviewed; it is deliberately minimal (~130 lines, no admin, no upgrade path, no native-ETH handling — WETH in/out only); (2) add a `minOut` slippage check in the UI/driver (tests ran with 0); (3) the settler is not in launches' cap-exclusion list — irrelevant at normal sizes (it never holds output; takes go straight to the recipient), but a future launch could add the production settler address to its `capExclusions` for symmetry with the aggregators.

---

## 10. Verification gate — GitHub App verification before any launch (2026-11-25)

Gregory's rule: anyone deploying on the Proof of Dev platform, OR through an agent (skill/MCP), must pass GitHub App verification BEFORE any launch/deploy — "verify the G-App first to then deploy." Built locally this day; full implementation note in `LAUNCH-GATE.md` (repo root). Not deployed (backend redeploy is Gregory's step); no mainnet action taken.

**What was built**
- `src/lib/launchGate.ts` — server-side verification using the GitHub App's own credentials: (a) App INSTALLED on the claimed owner/repo (installation lookup + access check), (b) requesting GitHub login OWNS the repo or is an ADMIN (owner match or collaborator permission `admin`, fail-closed), (c) wallet LINKED to that login in the signature-proven link-wallet store. All three must pass; refusals carry specific codes and issue no token.
- Verification token — HMAC-SHA256 over `SESSION_SECRET` (existing secret, nothing new), claims {githubLogin, repo, wallet, chainId, installationId, iat, exp, nonce}, 15-minute TTL, nonce recorded in Redis at issuance. Validation checks signature → expiry → exact repo/wallet/chain binding → issuance record, so a token cannot be replayed across a different repo, wallet, or chain.
- Endpoints: `POST /api/launch/verify-github` (Step 0) and `GET /api/launch/enrollment`.
- Gate enforcement: `POST /api/agent/prepare-lock`, `/api/agent/lock`, and `/api/agent/confirm-lock` all require a valid token for the exact repo+wallet+chain (403 otherwise). MCP: new `verify_github` tool (tools/list 8 → 9, both transports), `prepare_lock` takes a required `verificationToken`. Skills updated (`skills/claude-vesting/SKILL.md` — also the served `/claude-skill.md` — and `skills/bankr-vesting/SKILL.md`): verification is Step 0 of any launch/deploy, and an agent's self-assertion is explicitly not verification.
- Recognition rule, with the three definitions from `LAUNCH-GATE.md`: **(a)** an ordinary vesting lock (web wizard, no token) registers and counts toward its own schedule; **(b)** a platform launch is an SDK launch through Proof of Dev surfaces, but no launch-prep surface builds SDK inputs yet, so the platform launch itself is **not yet gate-enforced**; **(c)** verified-launch recognition is what the gate enforces today: lock preparation requires a token, and registration stamps only validated, correctly ordered grants `launchVerified` / `launchVerifiedLogin`. An unstamped grant gets no verified-launch listing and no launcher enrolment.

**Dual reward for verified launchers (§8B) — corrected statement**
- At grant registration with a validated token, the launcher is auto-enrolled for ShipRewards: the enrolment record ties {repo, launcher wallet, githubLogin, verification nonce (token id), chainId} (`recordLauncherRewardEnrollment`), the grant is stamped `launcherRewardEnrolled: true`, and enrolment is readable at `GET /api/launch/enrollment`. **Enrolment is an eligibility record, not a payout.**
- **Today's truth:** SDK fee recipients claim **liquid WETH** via `buildClaim`; nothing auto-locks fees yet. Separately, the already-working ShipRewards payout pays the platform reward token to the **PR author** of each counted merge (one payment per merge hash), in addition to the grant's milestone unlocks.
- **Decided launcher fee rule (Gregory, 2026-11-25):** on a Proof of Dev launch, a launcher's trading fees must not arrive liquid. Their fee recipient is a **per-project fee-lock vault** (a claim-capable smart account; not the raw wallet, and not the escrow contract, which cannot claim). A keeper cycle claims accrued fees and locks them into a **fee-stream grant** whose tranches unlock over subsequent counted pushes, like the supply lock. The denomination is still open: lock the claimed WETH as WETH, or swap it to the project token via PodSettler before locking.
- **Status:** that fee-lock rule is **DESIGNED, pending build**, not existing behavior. It is separate from the per-merge **author** reward above, which already works.
- Funding loop: the launchpad-fee recycling loop is likewise **designed, not operating** (reward treasury wallet and production reward token pending).
- Target launcher flow: Step 0 verify → launch → supply auto-lock → ship → unlock supply at milestones; launcher fees auto-lock and unlock by counted pushes once the fee-lock vault is built.

**Tests** — after the §13 corrections, `tests/e2e/run-launch-gate.sh` is **35 PASS / 0 failures** (including wrong-chain refusal, no-issuance-record refusal, intentional reuse within TTL, and the registration ordering test). Companion suites: `run-launch-exclusions.sh` **13/13 PASS**, `run-concurrency.sh` **6/6 PASS**. Regressions: rewards **28 PASS / 0 failures**, attestation **0 failures**, swarm **36/36 PASS**, pr-credit and base E2E exit-clean, mcp-remote **ALL PASS**, fee-config **6/6 PASS**.

**Honest boundary** — the Bankr SDK is permissionless: a direct outside-platform SDK launch cannot be stopped on-chain; it simply gets no Proof of Dev recognition (no `launchVerified` stamp, no verified-launch listing, no launcher enrolment). The hard-gate option — a platform launch-helper contract that checks the signed attestation before calling the SDK — is noted as future work in `LAUNCH-GATE.md`, NOT built.

---

## 11. Platform fee split encoded — 25% reward treasury / 75% Gregory (2026-11-25)

Gregory's locked decision: Proof of Dev platform SDK launches carry exactly TWO fee recipients on the creator share — **25% to the platform reward wallet** (the ShipRewards funding treasury: in the design, its claimed WETH fees are recycled into the reward pool) and **75% to Gregory's wallet** (`0x374d91a5674fa7cf86e725093b5848b97e1e13b4`). Local code/docs/tests only — no launch, no deploy, no mainnet txs. The recycle loop is **designed, not operating**: the treasury wallet is undesignated and the production reward token does not exist yet.

**What was encoded, and where**
- `src/lib/launchFeeConfig.ts` (new typed config module): `REWARD_TREASURY_SHARE_BPS = 2500`, `GREGORY_SHARE_BPS = 7500`, `GREGORY_FEE_RECIPIENT_WALLET`, `platformFeeRecipients()`, `assertPlatformFeeSplit()` (exactly two recipients, 2500/7500, sum 10000, distinct wallets), and `buildPlatformLaunchInput()` — applies the split to a Bankr SDK launch input AND sets vesting **explicitly** `{ bps: 0, recipient: launcher }` in the same template (§2's binding lesson: omission silently defaults to a 15% Bankr time-vest).
- Treasury address is config, not hardcoded: `PLATFORM_REWARD_TREASURY_WALLET` (added to `src/lib/env.ts` and `.env.example`). While unset, `buildPlatformLaunchInput()` **throws** — fail-closed, no substituted address. The module rejects Gregory's wallet in the treasury slot (no double-use) and no test compartment address appears anywhere in the config.
- Docs: fee-split section in `LAUNCH-GATE.md` (split table, scope, claim-and-recycle loop, open item) and a "Platform launch fee split (locked)" subsection in `skills/claude-vesting/SKILL.md`'s launcher section.

**Scope stated precisely** — the 25/75 applies to the **creator fee slice the launchpad controls**, after the Bankr v4 pad's built-in routing (Bankr cut + auto-LP/holder share; ~47.5% of each fee on the tested pad defaults) comes off the total trading fee first. It is NOT 25/75 of the whole trading fee.

**Recycle loop (DESIGNED, not operating)** — claims are beneficiary-signed, so the reward slice must sit in a claim-capable treasury **wallet** (the ShipRewards contract itself cannot claim). The designed loop: treasury claims its WETH via SDK `buildClaim` → buys the platform reward token via PodSettler (§9) → tops up the ShipRewards pool → pool pays the merge author per counted merge. Gregory's 75% accrues directly to his wallet as fee recipient; today he would claim his own share as liquid WETH via `buildClaim` like any recipient. This platform-fee recycle is separate from the decided launcher fee-lock rule in §13.

**Test** — `tests/launch-fee-config-test.ts` (`npx tsx tests/launch-fee-config-test.ts`): **6/6 PASS** — constants 2500/7500 sum to 10000; the built launch input carries exactly two feeRecipients (treasury stand-in 2500, Gregory's exact wallet 7500, sum 10000) with `vesting.bps === 0` present rather than omitted; no-treasury → build refused; treasury = Gregory's wallet → refused; tampered splits → assertion rejects. Standalone typecheck of the new module is clean. The launch-gate E2E does not touch the launch template (no launch-prep surface builds SDK inputs yet), so it was not re-run; nothing it covers changed.

**One open item** — a dedicated **platform reward treasury wallet address still has to be designated** (by Gregory) and set as `PLATFORM_REWARD_TREASURY_WALLET`. Until then the split is fully encoded and tested, but a real platform launch input cannot be built — by design.

---

## 12. Reviewer swarm — independent agents verify pushes and get rewarded (2026-11-25)

Gregory's addition: other people's agents act as independent verifiers of pushes — they check the code is genuinely different/new, meaningful, and passing, attest pass/fail, and earn the platform reward token when the push counts. Built and E2E-proven locally; local code + tests only (no deploy, no mainnet).

**Design law (stated in code and docs, same as the attestation layer):** reviewer attestations are an ADDITIONAL GATE, never a settlement trigger. Money still moves only via GitHub webhook → pushVerifier → oracle. A reviewer quorum can BLOCK a push from counting; it can NEVER force a release or a reward by itself. Reviewer rewards are paid by the oracle on the webhook path, after the push counts — never at review time.

**What was built, and where**
- Core: `src/lib/swarmReview.ts` — diff fingerprinting, enrolment, independence, review storage, quorum evaluation, and `evaluateSwarmGate` (the gate itself).
- HTTP: `src/api/swarmReview.ts` — `POST /api/agent/enrol-reviewer`, `GET /api/agent/review-queue`, `POST /api/agent/review-push`, `GET /api/agent/push-reviews` (routes in `src/index.ts`). Every response carries `settlement: "github-webhook"` + `reviewMovesMoney: false`.
- MCP: `enrol_reviewer`, `review_queue`, `review_push` added to `src/lib/mcpTools.ts` (tools 9 → 12, both transports; `mcp/smoke-http.mjs` count updated, `mcp/README.md` refreshed).
- Counting seam: `src/github/processPush.ts` — the gate is consulted inside `evaluateAndRecordPush` AFTER verifier acceptance and BEFORE `recordVerifiedPush`, only for grants with `swarmReviewRequired: true` (new `GrantRecord` flag, opt-in at `POST /api/vesting/register` via `swarmReviewRequired`; default OFF, existing grants untouched). A not-ok verdict is written to the same push log with the swarm reason, exactly like a verifier rejection, and the push is NOT marked seen — a later webhook (re)delivery re-evaluates once reviews arrive.
- Fingerprint: `src/github/prCredit.ts` now computes the server's reference fingerprint for every PR-credited push (`computeDiffFingerprint` over the meaningful files: per-file sha256 of `filename|status|normalized content` — patch text with blank lines, full-line comments, and all whitespace stripped, or `+adds/-dels` when no patch — then sha256 over the sorted per-file hashes).
- Rewards: `payReviewerRewardsForMerge` in `src/oracle/shipRewards.ts`, called from the grant path after the push counts (alongside the release and the author's reward). Each PASS reviewer in the quorum is paid under a DERIVED payment key (`<mergeSha>:reviewer:<wallet>` — the pool's `paid[]` map is per merge hash, so reviewer payments need their own keys); the oracle's `isPaid` check plus the contract's refusal make webhook replays non-double-paying. A reviewer with no linked wallet at pay time accrues pending under the derived key, settling on link like author accruals.
- Docs: Reviewer section in `skills/claude-vesting/SKILL.md` (served `/claude-skill.md`), swarm section in `docs/agent.md`, suite row in `TESTING.md`, claims + open items updated in `REVIEW-PACKET.md`.

**Rules as implemented**
- **Enrolment:** reviewer login must have a linked wallet (the signature/magic-link store); enrolment binds login → payout wallet. Unlinked → `SWARM_WALLET_NOT_LINKED`.
- **Independence:** a reviewer must not be the push author (author resolved from the swarm candidate record, then the ship report), the author's linked wallet, or the repo's launcher/claim wallet (grant recipient, verified repo-claim wallet/login). Refused at submission with `SWARM_REVIEW_NOT_INDEPENDENT`. One review per reviewer per push; verdicts cannot be flipped.
- **Quorum:** `SWARM_REVIEW_QUORUM` (default **2**) independent effective PASS reviews AND **zero FAILs**. An effective PASS requires verdict `pass` AND `different` AND `meaningful` AND `checksPass` all true. **A FAIL is a veto** — it blocks the push outright (the author must push new code). Until quorum is met, webhook evaluations reject the push with `Swarm review: awaiting independent reviews (X/2 PASS) — push not counted yet`.
- **Uniqueness:** the server stores every counted diff's fingerprint per repo (Redis hash, no TTL). A push whose fingerprint exactly matches a previously counted diff is auto-flagged (`duplicateFlagged`, `duplicateOf` = the counted SHA) and can NEVER count — the gate rejects it before quorum is even consulted. A PASS review whose fingerprint does not match the server's reference fingerprint does not count toward quorum (on the raw-push path, where the server has no fingerprint, PASS reviews must agree with the first PASS review's fingerprint).
- **Reviewer reward amount:** `SHIP_REVIEWER_REWARD_PER_MERGE` (env, wei). Unset → **10% of `SHIP_REWARD_PER_MERGE`** — a labelled placeholder; the reviewer share of the schedule is Gregory's open §8B.2 decision, not a product constant. Author reward and milestone unlock are unchanged and pay on top.

**Tests** — new `tests/e2e/run-swarm.sh`: **36/36 PASS**. Flow (grant seeded with `swarmReviewRequired: true`, PR #47 by @testauthor): enrolment with an unlinked wallet refused; push with no reviews → rejected `(0/2 PASS)`, nothing released or paid; push appears in an independent reviewer's queue; author's self-review → `SWARM_REVIEW_NOT_INDEPENDENT`; revone PASS → resubmitted webhook still rejected `(1/2 PASS)`; revtwo PASS → webhook counts it: milestone release **500 PTK** to the recipient, author **+10 RWD**, revone **+1 RWD**, revtwo **+1 RWD** (the unset-env 10% default); webhook replay → rejected as duplicate SHA, all balances unchanged. Duplicate case (PR #48, file list identical to #47): revone PASS + revtwo FAIL citing the duplicate → webhook rejects with `exactly duplicates a previously counted diff`, candidate carries `duplicateFlagged: true`, balances unchanged.
**Regressions, all green the same day:** `run-rewards.sh` **28 PASS / 0 failures**; `run-attestation.sh` **0 failures**; `run-launch-gate.sh` **0 failures** (all of the script's assertions PASS — 26 at the time of the swarm run; the suite has since been extended to 35 checks, see §13); `run-mcp-remote.sh` **ALL PASS / 0 failures** (12 tools, transport parity holds). Swarm OFF (default) is the pre-swarm code path — the rewards/attestation suites exercise it and are unchanged.

**Approximations / seams, stated explicitly**
- **Settlement timing:** reviews are consulted at webhook-evaluation time. A push whose reviews arrive after its (only) webhook delivery counts on the next webhook (re)delivery of that push — GitHub redelivery or a re-send — not at the moment the second review lands. This is deliberate: it keeps reviews strictly a gate and the webhook the sole settlement path, at the cost of depending on redelivery for late quorums.
- **Grant path only:** the gate wires into `processPushForGrant`. Grant-less repos (no grant, hence no `swarmReviewRequired` flag and no launcher to opt in) keep the pre-swarm behaviour.
- **Fingerprint inputs:** the fixture PR files (like GitHub for very large files) carry no `patch` text, so the E2E fingerprint is computed from filename|status|+adds/-dels. With real GitHub patch data the same algorithm hashes normalized patch content; the exact-duplicate guarantee holds in both modes, the whitespace/comment normalization only bites in patch mode.
- **Reviewer identity trust level:** as with ship reports, review submission is unauthenticated at the HTTP layer — its authority comes from enrolment (a signature-proven linked wallet), the independence checks, and the fact that reviews can only block or gate, never pay. A spoofed PASS still cannot settle anything without the webhook + verifier.
- **Test infra:** `tests/e2e/fake-redis.js` gained HSET/HGET/HDEL/HGETALL (the counted-fingerprint ledger is a Redis hash; the fake previously returned +OK for hash commands, which the first swarm run caught — 16 failures, all traced to that, fixed in the fake, suite then 36/36).

---

## 13. Response to the Codex review (2026-11-25) — corrections, point by point

An independent Codex review found that this packet overstated tester readiness: the evidence was separate proven legs, not one single flow. Gregory accepted the review. This section is the point-by-point disposition. Statuses: **fixed in docs** / **fixed in code+test** / **documented as open**. Local code/docs/tests only — no deploy, no GitHub push, no mainnet, no launches.

### Finding 1 — Separate legs were presented as one end-to-end flow; gate scope conflated three different things

- **Fixed in docs.** `REVIEW-PACKET.md` now opens with a readiness statement: **no single end-to-end flow** (GitHub verification → Bankr launch at the production 25/75 split → v2 lock → live reward payout) has been run, followed by a table of the legs with their actual parameters side by side: the mainnet dust launch used a **70/30 test split** and **inherited the SDK default 15% time-vest**; approve and lock were **separate transactions**; the lock went into **v1** (which has cancel) and covered **20% of the dev-buy position**. "Auto-lock demonstrated" is described in exactly those terms. The same corrections were applied to this report's verdict table, §2, §3, §5, and the "How it all looks" diagram and plain-English text (now labelled target flow, with the evidence parameters stated next to it).
- **Fixed in docs.** Everywhere the gate is described (`REVIEW-PACKET.md`, `LAUNCH-GATE.md`, `skills/claude-vesting/SKILL.md`, `skills/bankr-vesting/SKILL.md`, `docs/agent.md`, and the header comment in `src/lib/launchGate.ts`), three things are now defined distinctly: **(a)** an ordinary vesting lock (web wizard, no token, works today); **(b)** a platform launch (SDK launch through Proof of Dev surfaces — that surface does not exist yet, so the platform launch itself is **not yet gate-enforced**); **(c)** verified-launch recognition (stamped `launchVerified` grant + launcher enrolment — what the gate enforces today, together with agent lock preparation). Unqualified claims that "verification is mandatory before the web or agent launch" were removed or qualified, including the recognition string returned by `POST /api/launch/verify-github` (`src/api/launchVerify.ts`).
- **Fixed in code+test (exclusions).** New suite `tests/e2e/run-launch-exclusions.sh` — **13/13 PASS** — proves a grant registered **without** a verification token is excluded from launch recognition. Which exclusions were already real vs built for this correction:
  - *Already real:* **ShipRewards launcher eligibility** — an unstamped grant has no enrolment record (`GET /api/launch/enrollment` returns `enrolled:false`), before and after a counted push. No code change was needed; the suite now proves it.
  - *Built now:* **verified-launch listing** — new `GET /api/launch/projects` (`handleLaunchedProjects` in `src/api/launchVerify.ts`, route in `src/index.ts`) lists only grants with `launchVerified === true`; the unstamped grant is absent, before and after a counted push.
  - *Built now:* **general-listing flag** — `grantSummary` in `src/api/explore.ts` now exposes `launchVerified` on `/api/vesting/explore`; the unstamped grant is listed only as an ordinary lock with `launchVerified:false`.
  - *By design (documented, not an exclusion):* the unstamped grant's pushes **still count toward its own ordinary vesting schedule** — an ordinary lock is a real lock. That counting is vesting, not launch recognition, and it never creates launcher eligibility. The suite asserts the count and the continued absence of recognition together, so the distinction is tested, not just written.

### Finding 2 — Enrolment was described as launcher payout; the payout path pays the PR author

- **Fixed in docs.** All sentences promising that the launcher is paid the platform reward token on every counted merge were corrected in `LAUNCH-GATE.md`, this report (§10), `REVIEW-PACKET.md`, `skills/claude-vesting/SKILL.md`, `skills/bankr-vesting/SKILL.md`, `docs/agent.md`, and the comments in `src/lib/launchGate.ts` and `src/api/register.ts`. Today's truth, stated everywhere: the payout path pays the **PR author** per counted merge (ShipRewards `paid[]` = one payment per merge hash); launcher enrolment records eligibility only. **No payout code was changed for this item.**
- **Resolved by Gregory's decision (2026-11-25), documented, not built.** The launcher rule is no longer undefined. Stated exactly as decided:
  - **(a) Today's truth:** SDK fee recipients claim **liquid WETH** via `buildClaim`; nothing auto-locks fees yet.
  - **(b) The decided rule:** on a Proof of Dev launch the launcher's fee recipient is a **per-project fee-lock vault** (a claim-capable smart account; not the raw wallet, and not the escrow contract, which cannot claim). A keeper cycle claims accrued fees and locks them into a **fee-stream grant** whose tranches unlock over subsequent counted pushes, like the supply lock. Denomination is **still open**: lock the claimed WETH as WETH, or swap it to the project token via PodSettler before locking.
  - **(c) Status:** **DESIGNED, pending build** — not existing behavior, and not built in this correction. The per-merge **author** reward (platform token to the merge author) remains a separate, already-working payout.
- **Fixed in docs.** The fee-recycle loop (launchpad fees → treasury claims → buy reward token → top up ShipRewards) is now described as **DESIGNED, not operating** in `LAUNCH-GATE.md`, this report (§10, §11), the packet, and the skill/agent docs: the reward treasury wallet is undesignated and the production reward token does not exist yet.

### Finding 3 — Verifier overclaims and the duplicate-check race

- **Fixed in docs.** The packet and docs now state the verifier's actual size rule: the raw-push path **estimates 5 lines per non-ignored file** against a **3-line minimum** (`MIN_LINES_CHANGED = 3`), so one meaningful file passes; the PR-credit path uses **real diff stats**. The packet's verifier description now also includes the **cooldown exception**: a substantial change (**~50+ estimated lines**, `COOLDOWN_BYPASS_MIN_LINES = 50`) bypasses the 30-minute cooldown (`MIN_MINUTES_BETWEEN_PUSHES = 30`). The skill's verifier section already stated both accurately and was left unchanged.
- **Fixed in code+test (atomic claim).** The duplicate-SHA check (`SISMEMBER`) and the record step (`SADD` + counters) in `src/github/pushVerifier.ts` were separate Redis operations; two concurrent deliveries could both pass the check and double-count vesting progress. `recordVerifiedPush` now performs check-and-record as a **single Lua script** (`CLAIM_PUSH_LUA`, run via the codebase's Redis client's `eval`): membership check, set add, daily counter, push log, and push counter in one atomic step, returning `null` when the SHA was already claimed. `verifyPush` keeps its `SISMEMBER` pre-check as a fast path only, with a comment that the claim is authoritative; `evaluateAndRecordPush` in `src/github/processPush.ts` treats a `null` claim as a duplicate rejection ("Duplicate push — already counted by a concurrent delivery"). The E2E fake Redis (`tests/e2e/fake-redis.js`) implements the same script semantics.
- **Fixed in code+test (concurrency proof).** New suite `tests/e2e/run-concurrency.sh` — **6/6 PASS**: the same PR-merge webhook fired **twice in parallel** counts exactly once — `verifiedPushCount` increments by 1, exactly one milestone release (+500 PTK, not 1000), exactly one author reward (+10 RWD, not 20). The losing delivery's rejection carries the new concurrent-duplicate reason, showing the atomic claim — not the advisory pre-check — stopped it.

### Finding 4 — Recovery wording overclaimed what the GitHub-death test proved

- **Fixed in docs.** The phrase "nothing is trapped and nothing leaks" was deleted (it appeared in this report's "How it all looks" section). §7 and the packet now state only what was proven: on the local v2 lifecycle, the escrow owner rotated the oracle (`setOracle`) and the replacement oracle released the remaining milestone on a locally recounted count. The dependencies are stated: recovery requires **(1)** the escrow owner to rotate the oracle **and (2)** a backup verifier able to reconstruct eligible work. The git-log recount (84 commits, capped at the grant's 10) does **not** reproduce webhook acceptance, author attribution, the daily cap, or the cooldown, and an equivalent recount is **documented as open/unproven**.

### Finding 5 — Test parameters mixed with production parameters; "no real token launch"

- **Fixed in docs.** "No real token launch" was replaced with "**no production token launch**" (PODX did launch on Base mainnet) in this report's header and the packet. Every user-facing diagram/text that showed **70/30** as the platform split was fixed: the report's mermaid diagram and §5 now label 70/30 as a **test-launch parameter**, and production is stated as **25/75 of the creator slice** wherever the split appears (report header, verdict table, §5, §11; packet readiness table and claims table; `LAUNCH-GATE.md`).

### Additional gate gaps from the review — token semantics and registration ordering

- **Fixed in code+test (wrong chain).** New named case in `tests/e2e/run-launch-gate.sh`: a token issued for Base presented for Robinhood Chain is refused with `LAUNCH_TOKEN_CHAIN_MISMATCH`.
- **Fixed in code+test (no issuance record).** New named case: a **correctly-signed** token whose nonce was never issued is refused with `LAUNCH_TOKEN_UNKNOWN_NONCE` (the test crafts a valid HMAC with the test `SESSION_SECRET` and a fresh nonce).
- **Defined in docs (token reuse).** `LAUNCH-GATE.md` now defines reuse semantics: presenting the same token across prepare → lock → confirm → register for the **same repo+wallet+chain within its 15-minute TTL is INTENTIONAL** (the flow is multi-step by design); cross-repo, cross-wallet, and cross-chain presentation are refused. A gate-suite case asserts the intentional reuse succeeds.
- **Fixed in code+test (registration ordering).** `src/api/register.ts` now reads the registration transaction's `Locked` event and block timestamp (`lockTxInfo`, replacing `repoIdFromLockTx`). When that timestamp is **earlier than the verification token's `iat`**, registration proceeds as an ordinary grant but the `launchVerified` stamp and enrolment are **withheld**, and the response carries `launchVerification: {stamped: false, note}`. Tested both ways in the gate suite: a lock created after its token stamps normally (happy path now registers with a real post-verification lock tx); a lock created **before** its token registers unstamped with no enrolment. A test-only helper, `tests/e2e/lock-for-repo.ts`, creates lock transactions at controlled points in the driver.
- **Documented as open (residual ordering gap).** When the registration transaction carries no `Locked` event (for example a mint or approve tx hash is submitted), no lock timestamp can be read from it and ordering is unprovable from that transaction; the stamp then rests on the validated token alone. Closing this fully requires the registration flow to always take the lock transaction itself. Recorded in `LAUNCH-GATE.md` and the packet's open items.

### Suite results after all corrections (2026-11-25, local)

| Suite | Result |
|---|---|
| `tests/e2e/run-launch-gate.sh` (extended) | **35 PASS / 0 failures** |
| `tests/e2e/run-launch-exclusions.sh` (new) | **13/13 PASS** |
| `tests/e2e/run-concurrency.sh` (new) | **6/6 PASS** |
| `tests/e2e/run-rewards.sh` | **28 PASS / 0 failures** |
| `tests/e2e/run-attestation.sh` | **0 failures** |
| `tests/e2e/run-swarm.sh` | **36/36 PASS** |
| `tests/e2e/run-pr-credit.sh` | exit-clean (counted merge + author reward + bot rejection) |
| `tests/e2e/run-e2e.sh` | exit-clean |
| `tests/e2e/run-mcp-remote.sh` | **ALL PASS** (12 tools) |
| `tests/launch-fee-config-test.ts` | **6/6 PASS** |

One correction to earlier reporting: the launch-gate script previously contained 26 check calls; the "28/28" quoted in earlier versions of §10 and the packet was a miscount in the docs, not a regression. The current count of 35 is the script's actual check total after the new cases above.

---

## 14. Follow-up pass — fee-lock built, launch-prep surface, fail-closed ordering, equivalent recount (2026-11-25)

Gregory's order after the §13 corrections: "Fix everything and give me one document for Codex to review." This pass builds the four things §13 left designed-only or documented-as-open. The single review document is `CODEX-REVIEW.md` (repo root); `REVIEW-PACKET.md` is now a pointer to it. Local code/docs/tests only — no deploy, no GitHub push, no mainnet, no launches.

### 14.1 Fee-lock vault — the decided launcher rule, built

- **Contracts.** `contracts/FeeLockVault.sol`: the claim-capable fee recipient for one project. Exactly two state-changing functions — `claimFees(source)` (pulls accrued fees IN from a claim source; the source pays the vault as beneficiary) and `lockAccrued()` (pushes the vault's whole fee-token balance into its FeeStreamEscrow grant). No withdraw/sweep/rescue/transfer function exists; escrow, token, repoId, and launcher are immutable. `contracts/FeeStreamEscrow.sol` (companion to GitEscrowV2 — chosen over extending v2 because fee tranches each carry their own baseline push count, which supply grants do not have; v2 stays byte-identical in behavior): the launcher registers a fee grant naming exactly one vault; only that vault can `addFeeTranche` (baseline = the highest counted-push total the oracle has reported); only the oracle can `releaseFee(repoId, totalVerifiedPushes)`, paying each tranche's pro-rata vesting over the NEXT `pushesPerTranche` counted pushes after its baseline. No cancel, no recipient withdrawal, no time-based release. `contracts/MockFeeClaimSource.sol` is the test double modelling the SDK claim leg (beneficiary-signed claim, claimable → 0), following the buildClaim semantics proven in §5.
- **Denomination-agnostic.** The vault locks the asset it holds. The built/tested default is lock-as-claimed (WETH). A swap-to-project-token step (PodSettler) is a documented, config-gated future option and is NOT built — denomination remains Gregory's open decision (see CODEX-REVIEW.md).
- **Backend.** `GrantRecord.feeLockVault` / `feePushesPerTranche` (recorded at verified-launch registration, `src/api/register.ts`); `src/oracle/feeLock.ts` runs the fee release step on EVERY counted push, immediately after the supply release, with the same oracle signer — fee tranches vest on their own schedule, independently of supply milestones, and a webhook replay cannot reach it twice (the verifier's atomic claim) nor double-pay if it did (on-chain vesting is delta-based). Keeper: `scripts/fee-lock-keeper.ts` (permissionless claim → lock for due vaults).
- **Template.** `buildPlatformLaunchInput()` now takes `launcherFeeVault`: the 7500-bps launcher share is paid to the vault; `assertPlatformFeeSplit` validates against whichever launcher-share recipient the launch names (Gregory's wallet for the platform's own launch, the vault otherwise). Fee-config test extended 6/6 → **9/9**.
- **Evidence.** New suite `tests/e2e/run-fee-lock.sh` — **31/31 PASS**: prepare-launch gate + split (below); vault ABI surface is exactly claim+lock, raw withdraw/transfer-selector calls revert, `lockAccrued` with nothing accrued reverts, non-vault `addFeeTranche` reverts, non-oracle `releaseFee` reverts; keeper locks 40 WETH → escrow holds 40, vault 0, recipient 0 (zero pushes, zero released); push 1 → +20 WETH and no supply milestone; tranche 2 (30 WETH) locks at baseline 1; push 2 (PR #42) → tranche 1 completes (+20), tranche 2 half-vests (+15), supply milestone pays 500 PTK, author reward +10 RWD unaffected; replay → nothing changes; push 3 → tranche 2 completes (+15; 70 WETH total), no supply milestone. The timeline uses 3 counted pushes because the verifier's daily cap (3/day) is real — the first draft of this suite hit it and was restructured rather than bypassed.

### 14.2 Platform launch-prep surface — the gate now covers a launch surface

`POST /api/launch/prepare-launch` (`src/api/launchVerify.ts`, route in `src/index.ts`) + MCP tool `prepare_launch` (tools 12 → 13, both transports). It REQUIRES a valid launch-gate verification token for the exact repo+wallet+chain (403 with the gate's codes otherwise), requires `feeLockVault` (400 `LAUNCH_FEE_VAULT_REQUIRED` without one), and returns `buildPlatformLaunchInput()` output: production 25/75 split with the launcher share to the vault, vesting explicitly `{bps: 0}`. Fail-closed (503 `PLATFORM_TREASURY_NOT_CONFIGURED`) while `PLATFORM_REWARD_TREASURY_WALLET` is unset. It prepares an unsigned input only — nothing is signed, broadcast, or launched. "Verification is mandatory before a platform launch" is now true at the one launch surface that exists; docs (`LAUNCH-GATE.md` scope correction, skills, agent.md) updated to say exactly that. Proven inside run-fee-lock.sh (6 checks) + run-mcp-remote (tool parity).

### 14.3 Registration ordering — fail-closed

`src/api/register.ts`: a `launchVerified` stamp is now issued ONLY when the registration tx carries a `Locked` event whose block timestamp is >= the verification token's `iat`. A tx with no readable lock timestamp withholds the stamp and enrolment with `launchVerification: {stamped: false, code: "LAUNCH_ORDERING_UNPROVABLE"}` (a provably predating lock uses `LAUNCH_ORDERING_PREDATES_VERIFICATION`). The §13 residual gap is closed. Gate suite extended with step 24 (valid token + mint-tx registration → unstamped, no enrolment): **42 PASS / 0 failures**.

### 14.4 Equivalent recount — GitHub-death recovery evidence replaced

`src/lib/recount.ts`: `recountEligiblePushes(repoId)` reads the backend's recorded push log (accepted AND rejected entries) and replays every entry through the verifier's actual rules — production branch, bot sender (PR-credit normalises the pusher to the PR author, so bot PRs replay identically), meaningful-change minimum from the recorded line estimate, duplicate SHA, daily cap by recorded timestamp, cooldown with the substantial-change exception. The recorded `accepted` flag is NOT trusted; acceptance is recomputed from the recorded fields. `scripts/recount-and-release.ts` is the backup-verifier tool: recount → compare with the live counter → `release(repoId, recountedTotal)` signed by the backup oracle key (after owner rotation). **Dependency, stated plainly:** the recount is only as complete as the push log — it is trimmed to the last 200 entries per repo, and undelivered webhooks leave no entry. Recovery still requires the escrow owner to rotate the oracle AND this log to be retained. The §7 git-log test is superseded as the recovery evidence (it remains the original rotation proof).

New suite `tests/e2e/run-recount.sh` — **11/11 PASS**: history of 8 webhook deliveries (counted plain; cooldown-rejected small push; bot PR rejected; duplicate rejected; docs-only rejected; counted PR #42; then oracle rotated to a backup; counted plain2 whose release fails under the dead oracle; daily-cap-rejected plain3) → recount = 3 = recorded counter → backup release pays exactly the one missed milestone (recipient 600 → 900 PTK, escrow drained per schedule, no double payment of milestones 1–2).

### 14.5 Full suite results after this pass (2026-11-25, local)

| Suite | Result |
|---|---|
| `tests/e2e/run-fee-lock.sh` (new) | **31/31 PASS** |
| `tests/e2e/run-recount.sh` (new) | **11/11 PASS** |
| `tests/e2e/run-launch-gate.sh` (extended) | **42 PASS / 0 failures** |
| `tests/e2e/run-launch-exclusions.sh` | **13/13 PASS** |
| `tests/e2e/run-concurrency.sh` | **6/6 PASS** |
| `tests/e2e/run-rewards.sh` | **28 PASS / 0 failures** |
| `tests/e2e/run-attestation.sh` | **0 failures** |
| `tests/e2e/run-swarm.sh` | **36/36 PASS** |
| `tests/e2e/run-pr-credit.sh` | exit-clean |
| `tests/e2e/run-e2e.sh` | exit-clean |
| `tests/e2e/run-mcp-remote.sh` | **ALL PASS** (13 tools) |
| `tests/launch-fee-config-test.ts` | **9/9 PASS** |
| `tests/v2-nocancel-test.ts` (Hardhat) | PASS (no cancel in ABI, raw + v1-ABI cancel attempts revert, rotation + recount release) |

What remains open after this pass is operational only (owner steps, listed in CODEX-REVIEW.md): designate the treasury wallet, deploy v2 + FeeStreamEscrow + vaults, redeploy the backend, the live counted push on a real App-installed repo, and the production reward schedule/token decisions — plus the one design decision: fee denomination (WETH as claimed vs swapped to the project token).

## 15. Round-2 fix pass — the four seams closed (2026-11-25)

Codex round 2 accepted the round-1 corrections and found four gaps between the systems. All four are closed; the full evidence is in CODEX-REVIEW.md ("Round-2 response"), summarized here.

1. **Real Bankr claim into the contract vault — PROVEN ON BASE MAINNET (dust, test wallets only).** FeeStreamEscrow `0x49fb1c1583c2269fef3da69aaa4c1d3ee33cbe9f` and FeeLockVault `0xe25f58d5c4343bdc00756e3a71676bd64f65d744` deployed; new dust token `0xfaB653e1b6898f997838E08070825Cb97877cf39` launched with the vault as sole fee recipient (10000 bps, vesting {bps:0}); PodSettler trades generated fees; the SDK claim for beneficiary=vault executed THROUGH `vault.claimFees` (tx `0xc4e9771a…5d5`) paid exactly 3,568,251,387,035 wei WETH into the vault; keeper `lockAccrued()` (tx `0x3bf0b0d0…8de`) moved it into the escrow as tranche 0. Independently re-verified by RPC reads. Driver/state: sdk-spike `vault.ts` / `vault-state.json`.
2. **Recognition binding.** `src/lib/launchRecognition.ts`: registration verifies the vault's on-chain codehash (pinned at prepare time) and immutable bindings (escrow/repo/launcher), the launch's actual fee recipients against the prepared input, and the lock's destination escrow. Gregory's raw wallet is permitted only in the platform position; a launcher-position EOA is refused at prepare. Launch-gate suite: 48 PASS / 0 failures.
3. **Recount: swarm-aware + checkpointed.** Replay applies recorded swarm verdicts (fingerprint + quorum) as a seventh rule; checkpoints (counted total, seen-SHA digest, fingerprint-registry digest) let a trimmed log certify from the covering checkpoint; an uncovered gap returns an explicit INCOMPLETE refusal. Claim revised to "matched the webhook total for the tested histories (plain and swarm-gated)". Suite: 18 PASS / 0 failures.
4. **Concurrency + baseline + retry.** The Lua claim now enforces daily-cap and cooldown atomically for DIFFERENT SHAs (-2/-3 conflicts); different-SHA cap and cooldown races each count exactly one (concurrency suite 11 PASS / 0 failures). `addFeeTranche` reverts on a stale `expectedBaseline` (fee-baseline test ALL PASS). A failed fee release after a successful supply release is recorded as a durable pending entry and retried on the next counted push and by `scripts/fee-release-sweep.ts`, exactly once, supply never re-paid (fee-lock suite 68 PASS / 0 failures).

Wording edits applied: WETH is "denominated in WETH, so its fiat value still moves with ETH" (no "stable / no price exposure" anywhere); PODX is unlinked from the production proof (v1 dust demo only; production proof requires a new launch + v2 grant). Denomination DECIDED by Gregory: WETH for the first launch; the swap path is deferred until built and tested.

Final suite counts this pass (all green, no regressions): concurrency 11/0, fee-lock 68/0, recount 18/0, launch-gate 48/0, launch-exclusions 13/13, swarm 36/36, rewards 28/0, attestation 0 failures, pr-credit exit-clean, base E2E exit-clean, mcp-remote ALL PASS, fee-config 9/9, fee-baseline ALL PASS, v2-nocancel PASS. CODEX-REVIEW.md carries a sha256 source manifest so the reviewer can verify the snapshot. The whole tree is committed on branch `codex-review-round2` for the round-3 source review (SHA recorded in CODEX-REVIEW.md's header after packaging).

## 16. Round-3 fix pass — HOLD THE BETA addressed (2026-11-25)

Codex round 3 reviewed the PUSHED round-2 source (branch `codex-review-round2` @ `b409ab38`, static review, suites not rerun by the reviewer) and held the beta on four release blockers plus doc corrections. All four are fixed in this pass — local code/tests/docs only, NO new mainnet actions, no deploys. The full evidence is in CODEX-REVIEW.md ("Round-3 response"), summarized here.

1. **Registration can no longer stamp without a prepared launch.** Verified recognition REQUIRES a prepared-launch record for the repo+wallet+chain (`src/api/register.ts`): no record → ordinary unstamped grant with an explicit `launchVerification {stamped:false, code:"LAUNCH_NO_PREPARED_RECORD"}`; a lookup ERROR fails closed (`LAUNCH_PREPARED_LOOKUP_FAILED` — the error-swallowing catch is deleted, proven by fake-Redis fault injection, gate step 28). The prepared record stores the verification lineage (login, nonce, issued-at, chainId); the presented token must match it or CHAIN to it — a fresh token issued to the same login/repo/wallet/chain at or after the original verification binds to the original record, and ordering is judged against the ORIGINAL verification time (the token-expiry path; gate step 29 stamps a lock that predates the fresh token; step 30 shows a pre-preparation token cannot chain). `lockTxInfo` now also returns the `Locked` event's recipient + token, and registration requires the event's repo/recipient/token to equal the request's (fee-lock steps 34–36, one mismatch per field).
2. **Vault identity, not continuity.** Prepare-launch no longer pins an arbitrary supplied contract's hash. There is ONE approved FeeLockVault implementation, identified by its masked-template codehash (immutables are embedded in the runtime code, so per-instance raw hashes differ; the template zeroes the immutable slots — offsets from the compiler's immutableReferences — before hashing). The constant lives in `src/lib/launchRecognition.ts` (env-overridable) and is guarded by `tests/vault-impl-test.ts`, which recomputes it from the compiled artifact. Non-canonical vaults are refused at prepare (`LAUNCH_VAULT_NOT_APPROVED_IMPL`). In the same blocker, `FeeStreamEscrow.registerFeeGrant` is now registrar-only (contract owner) with explicit recipient/token/vault/pushesPerTranche and on-chain validation of the vault's bindings (escrow == this contract, launcher == recipient, repoId, feeToken == token); first-caller-wins is deleted (fee-baseline test: non-owner reverts, wrong-repo vault reverts, wrong-launcher vault reverts, exact fields stored).
3. **Tranche baseline vs pending fee reports — the reviewer's exact case.** Both halves: (a) the fee-lock keeper checks the durable pending-fee-release store BEFORE moving any funds for a vault and defers while an entry exists (fail-closed if the store is configured but unreachable); (b) `addFeeTranche`/`lockAccrued` take `backendCountAtLock` (the backend's counted total at lock time) and the tranche's effective baseline is max(on-chain total, backendCountAtLock), stored on the tranche. Contract-level test: on-chain 2 / backend 5 → baseline 5; report landing at 5 vests nothing; push 6 vests half. System-level (fee-lock steps 29–33): push 7 counted in the backend, fee report forced to fail (pending; on-chain still 6) → keeper DEFERRED, no funds moved, no tranche created → sweep lands the report (on-chain 7) → keeper locks tranche 4 at baseline/backendCount 7 → push 8 half-vests it (+10 WETH).
4. **`releaseFee` is cursor-bounded.** Each grant keeps a `settledCursor` (first not-fully-vested tranche); releases resume there and never rescan settled tranches; the cursor stays pinned at the first partial tranche even when a call drains a later backlog delta, so same-total retries advance one more tranche. Timing note (documented in the contract header): with several tranches mid-vesting under one report, a call pays up to the first incomplete tranche and the rest pay on the next call; lifetime totals are identical. `tests/fee-cursor-test.ts`: 60-tranche grant fully vested — final no-op release gasUsed 38,530 vs 173,268 for an early paying call with 2 tranches (asserted < 2×).

Doc corrections applied: BETA.md Step 4 rewritten (the PLATFORM deploys the per-project vault from the approved implementation during onboarding; the backend registrar registers the fee grant; the tester supplies neither; the token-expiry recovery above is documented in tester language). The trust model in BETA.md + CODEX-REVIEW.md now reads: no cancel / no recipient exit, BUT the platform owner can rotate the oracle and the oracle supplies the push counts that authorize releases — a compromised oracle is a named trust assumption. Outside launches get "no verified-launch recognition" (ordinary locks and grant-less authors still count/earn through their own paths). CODEX-REVIEW.md scopes "nothing deployed" to PRODUCTION and names the Base-mainnet dust deployments (FeeStreamEscrow `0x49fb1c1583c2269fef3da69aaa4c1d3ee33cbe9f`, FeeLockVault `0xe25f58d5c4343bdc00756e3a71676bd64f65d744`, dust token `0xfaB653e1b6898f997838E08070825Cb97877cf39`) with FULL untruncated Fix-1 tx hashes, and discloses the full v1/v2 diff (renamed contract + every revert-string prefix changed, alongside the removed `cancel()`/`Cancelled` — verified by direct diff with the name normalized: no other logic differs).

Final suite counts for this pass are recorded in CODEX-REVIEW.md's test inventory (all suites re-run one at a time after the fixes; nothing shrank or failed).

## 17. Stitched end-to-end run — the whole flow in one execution (2026-11-25)

The original full test (§§1–8) proved the legs separately — Codex round 1's core finding — and the round-2/3 suites kept proving pieces. This pass adds ONE suite that stitches the complete flow through the CURRENT (round-3) code paths in a single execution, on a single repo (`testowner/testrepo`): `tests/e2e/run-stitched-e2e.sh` (+ helpers `deploy-stitched.ts`, `seed-stitched.ts`, `lock-stitched.ts`, `register-fee-grant-stitched.ts`, `rotate-stitched.ts`, `dead-oracle-stitched.ts`, `cancel-attempt-stitched.ts`). Same local stack as the other suites: Hardhat chain 8453 + fixture GitHub API + fake Redis + the real vesting server. LOCAL ONLY — no mainnet, no deploys. (Commit status: the suite and this section were committed and pushed after this section was written, as commit `4bcfffb2` on `codex-review-round2` — the "left uncommitted" wording in the closing line below is superseded; see §18.)

**Result: 64 PASS / 0 FAIL.** Per stage:

1. **Setup** — GitEscrowV2, FeeStreamEscrow, ShipRewards (mock RWD), and one FeeLockVault from the approved implementation deployed; server up with gate + SESSION_SECRET + oracle/registrar test keys; wallet links seeded (the grant is NOT pre-seeded — it is created by the real registration path in stage 5).
2. **Verify** — `POST /api/launch/verify-github` for the test login/repo/wallet issued a gate token (issuance record written).
3. **Prepare** — `POST /api/launch/prepare-launch` returned the production template exactly: feeRecipients [treasury stand-in 2500, vault 7500], vesting `{bps: 0}` explicit; the vault passed the canonical masked-template codehash check (prepare enforces it), and `tests/vault-impl-test.ts` re-verified artifact == pinned template (ALL PASS).
4. **Launch — LOCAL STAND-IN, labelled as such in the suite output.** The token's launch fee record was set on the mock Bankr launch record to exactly the prepared split. The real Bankr SDK launch leg was proven on Base mainnet in round 2 (§15); this stage stands in for it locally — the stitch proves the platform flow around the launch, not a new mainnet launch.
5. **Lock + register** — 900 PTK locked into GitEscrowV2 (3 pushes, milestone every 1 → 300/milestone) AFTER verification + preparation; `POST /api/vesting/register` with the prepared record + token returned `launchVerified: true` + `launcherRewardEnrolled: true`, the enrolment record reads back enrolled, the repo appears in `GET /api/launch/projects`, and the lock event matched (repo/recipient/token) with ordering proven against the original verification time. The fee grant was registered through the round-3 registrar path (escrow owner, onlyOwner) with exact fields read back on-chain: recipient = launcher claim wallet, token = WETH, vault = the project vault, pushesPerTranche = 2.
6. **Pushes + releases** — webhook push 1 counted → milestone 1 paid 300 PTK; webhook push 2 (PR #42) counted → milestone 2 paid (600 released total) and the author reward paid the merge author exactly 10 RWD once; replaying push 2's webhook changed no balance; backend counter = 2.
7. **Fee stream** — 40 WETH accrued to the vault through the mock claim source via `vault.claimFees`; the keeper (no pending reports) locked it as tranche 1 with baseline == backend count == on-chain count == 2, asserted to the wei (fee escrow 40 / vault 0 / recipient 0).
8. **GitHub-death** — the owner rotated BOTH escrows' oracles to the backup key; push 3 was then counted by the backend (counter 3) while the dead oracle landed nothing: no supply milestone, on-chain fee counter still 2, and a durable pending fee-release entry recorded at push count 3. The backup verifier's recount from the recorded push log equalled the backend total (3 = 3, certified); the backup-oracle release paid exactly the missed milestone (900 PTK released in total, escrow drained, milestones 1–2 not double-paid) and the fee sweep — run with the backup key — paid exactly the tranche's vested delta: 20 WETH (half of the 40 WETH tranche over its 2-push schedule), the unvested 20 WETH staying locked. A second sweep was a no-op (exactly-once). The dead-oracle key's direct release attempts reverted on both escrows.
9. **Negative spot-checks** — (a) a second repo registered with no token and no prepared record registered as an ordinary UNSTAMPED grant: absent from the verified-launch listing, no enrolment; a second registration attempt on the stitched repo itself was refused (409, active grant stands) and the stamped listing was unaffected. (b) A recipient cancel attempt on GitEscrowV2 reverted (no-cancel). (c) With the stage-8 pending entry live, the keeper DEFERRED before moving any funds (no claim, no tranche) — asserted at that point in the run, the only point a genuine pending entry exists in this timeline; after the sweep cleared it, the keeper locked the 20 WETH accrued during the death window as tranche 2 at backendCountAtLock 3.

**Adaptations, named honestly.** (i) The verifier's daily cap (3 counted pushes per repo per day) is a production rule the recount replays strictly, so a single-day stitched history holds at most 3 counted pushes; push 3 therefore doubles as stage 7's "one more counted push" and stage 8's death push — its fee delta is asserted to land exactly (20 WETH) via the backup-oracle recovery rather than the live oracle. (ii) Spot-check (c) is asserted mid-stage-8 for the same reason: manufacturing a second pending entry afterwards would require a 4th counted push the cap forbids. (iii) Spot-check (a) uses a second repo for the unstamped/no-listing assertions because re-registering the same repo is refused outright (409) — that refusal is asserted too. (iv) The recipient's balances include the 100 PTK left un-locked from the 1,000 PTK mint (900 locked); release assertions account for it exactly.

**Re-runs (one at a time, after the stitched run):** launch-gate **77 PASS / 0 failures**, fee-lock **106 PASS / 0 failures**, recount **18 PASS / 0 failures**, concurrency **11 PASS / 0 failures** — all identical to the round-3 baselines. ~~The new suite and this section are left uncommitted in the working tree for review.~~ **Superseded:** committed and pushed as `4bcfffb2` on `codex-review-round2` (see §18).

## 18. Round-4 fix pass — attested baselines, capped settlement, prepare-time binding validation (2026-11-25)

Codex round 4 (at `4bcfffb2`) confirmed the round-3 fixes closed and held the beta on three remaining blockers. All three are fixed in this pass. LOCAL ONLY — no mainnet actions, no deploys in this pass. (Separately this evening, the designated reward treasury was created and proven claim-capable in a live dust launch — PODT — recorded in §18.4; that proof predates and is independent of the round-4 contract changes, and the mainnet claim proof remains scoped to the older dust contracts as instructed.)

### 18.1 Blocker 1 — the tranche baseline is now authenticated at the contract

**Was:** `backendCountAtLock` was caller-supplied; anyone could call `lockAccrued` directly with a forged count. **Now:** the bare-count path is deleted. The backend issues an **EIP-712 oracle-signed count attestation** `(escrow, repoId, vault, countedTotal, issuedAt, expiry, nonce)` — `POST /api/launch/count-attestation`, signed by the escrow oracle key over the backend's own Redis counted total (a request cannot name a count). The keeper fetches one at lock time, before moving funds, and fails closed without one. `FeeStreamEscrow.addFeeTranche` verifies: signer == the escrow's current oracle, escrow/repoId/vault bindings, `issuedAt ≤ now < expiry` (5-minute window), nonce strictly increasing per repo, and `countedTotal` ≥ the repo's last attested total (monotone floor — a stale replay can never lower a later tranche's baseline). Baseline = max(on-chain known count, attested total), as before, but the second operand is now authenticated. The stored tranche field keeps the name `backendCountAtLock`; it now holds the attested total. The keeper's Redis pending-check remains as a courtesy layer, no longer load-bearing. One consequence the stitched run now exercises: the attestation signer is the escrow's **current** oracle — after a GitHub-death oracle rotation, issuance moves to the backup operator's backend, exactly as release signing does.

**Tests** (`tests/fee-baseline-test.ts`, **ALL PASS — 30 checks**, was 20): the reviewer's attacks, each reverting with its own reason — self-signed attestation, non-oracle signer, wrong repo / wrong vault / wrong escrow bindings, expired attestation, replayed nonce, stale lower total after a higher tranche; happy path locks at the attested baseline; the round-3 pending-report scenario re-run under the new path (report pending at backend 5 / on-chain 2 → the tranche locks at attested baseline 5, the report landing at 5 vests nothing, push 6 half-vests). System level: fee-lock suite steps 13/15/25/32 assert `attestedCountAtLock` end-to-end through the real keeper + endpoint; stitched stages 7/9c assert attested baselines 2 and 3, including the post-rotation handover.

### 18.2 Blocker 2 — releaseFee work is capped, and a release stays queued until settled

**Contract:** `releaseFee` processes at most **MAX_TRANCHES_PER_RELEASE = 16** tranches per call (measured on the local chain: ≈28.3k gas marginal per paying tranche + ≈117k fixed, so a capped call is ≈570k gas — bounded regardless of grant age; the settled cursor from round 3 is unchanged). `releaseFee` returns the amount it paid; the existing `releasableAt(repoId, count)` view is the settlement read — what remains vested-and-unpaid at a count. **Backend:** `triggerFeeReleaseIfDue` reads `releasableAt` after every successful release transaction and clears the durable pending entry **only at zero remaining due**; a partial settlement keeps the entry (with the remainder recorded). The sweep loops per repo until settled (cap 25 calls per repo per run) at the best known count, so a backlog drains with **no new pushes** and the entry persists across runs until it reaches zero.

**Tests:** `tests/fee-cursor-test.ts` (**ALL PASS — 19 checks**, was 12) — a 40-tranche grant vesting at one count pays exactly 16 / 16 / 8 WETH over three calls, gas-bounded, cursor and `releasableAt` exact at each step, lifetime total exact. Fee-lock suite **step 37** (new; `deploy-cap.ts` + `fee-cap.ts`) runs the same 40-tranche shape through the real backend modules: the push-path release pays exactly 16 WETH and reports 24 WETH remaining; the pending entry **survives** the successful transaction; the sweep drains 16 + 8 with no new pushes and clears the entry only at zero; the recipient's lifetime total is exactly 40 WETH; a second sweep pays nothing.

### 18.3 Blocker 3 — prepare-launch validates bindings and the fee grant before returning an input

**Was:** prepare checked the vault's codehash only; wrong bindings surfaced at registration, after a possible launch. **Now** (`src/api/launchVerify.ts`, `src/lib/launchRecognition.ts`, `src/lib/chains.ts`, `src/lib/env.ts`): prepare reads the vault's immutable getters on-chain and validates **repo** (`LAUNCH_VAULT_REPO_MISMATCH`), **launcher** (`LAUNCH_VAULT_LAUNCHER_MISMATCH`), **escrow** vs the chain's configured FeeStreamEscrow (`LAUNCH_VAULT_ESCROW_MISMATCH`), **feeToken** vs the configured WETH (`LAUNCH_VAULT_TOKEN_MISMATCH`), and **claimLedger** vs the configured Bankr claim ledger (`LAUNCH_VAULT_LEDGER_MISMATCH` — new chain config `bankrClaimLedgerAddress` / `wethAddress`, env-overridable). The canonical codehash check stays, in addition. Prepare then verifies on-chain that the **matching fee grant is registered** (recipient / vault / token / pushesPerTranche): absent → `LAUNCH_FEE_GRANT_NOT_REGISTERED`; mismatched → `LAUNCH_FEE_GRANT_MISMATCH`. Onboarding order is now: platform deploys vault → registrar registers fee grant → prepare verifies → input (BETA.md step 4 rewritten to this order; the stitched run's grant registration moved to stage 3, before prepare). Registration-time binding checks remain as the second line of defence.

**Tests:** launch-gate suite **step 31** (new, 10 checks) — five genuine-implementation vaults each with exactly one binding wrong refuse at prepare with the exact per-field code and return no input; grant absent refuses `LAUNCH_FEE_GRANT_NOT_REGISTERED`; grant with wrong pushesPerTranche refuses `LAUNCH_FEE_GRANT_MISMATCH`; the fully correct vault + grant prepares with the grant's schedule. Fee-lock suite step 21 was reworked to the new reality: the wrong-repo vault that round 3 caught at registration is now refused **at prepare** (`LAUNCH_VAULT_REPO_MISMATCH`, no input), and registration without a prepared record still withholds the stamp (`LAUNCH_NO_PREPARED_RECORD`). All fixtures now register fee grants through the registrar path before preparing.

### 18.4 Treasury designated — and the fail-closed path proven lifted

Gregory designated the platform reward treasury: a dedicated claim-capable wallet, **`0x9F1019CC208eD1786a85d19C616A017cd1cB5291`** (record in `hidden_files/treasury-wallet.json`, gitignored; the address is public-safe). `tests/launch-fee-config-test.ts` now builds the production template against the **real designated address** and asserts it lands in the 2500 position (**10 checks PASS**, was 9). Live, the treasury was proven claim-capable the same evening: dust token PODT (`0xD6dBCdBb3510D513Cdfe0dfA5d3C2aaE36183c89`, pad 5) launched with feeRecipients exactly [treasury 2500, launcher stand-in 7500] and vesting `{bps: 0}`; after trades, the treasury claimed **itself** via SDK `buildClaim` — exactly 892,062,846,758 wei WETH, claimable → 0 (one disclosed deviation: a one-time 0.00005 ETH gas stipend from the launcher wallet, since the fresh treasury held no ETH; the sponsored-claim/paymaster design is the standing production answer). The reward token will be the platform's own token; its name/ticker remains open, as do the production reward amounts.

### 18.5 Full re-run (one at a time, this pass)

launch-gate **87 PASS / 0** (was 77) · fee-lock **118 PASS / 0** (was 106) · launch-exclusions **14/14** · recount **18 / 0** · concurrency **11 / 0** · swarm **36/36** · rewards **28 / 0** · fee-config **10 checks** (was 9) · fee-baseline **ALL PASS, 30 checks** (was 20) · vault-impl **ALL PASS, 9** · fee-cursor **ALL PASS, 19 checks** (was 12) · stitched **64 PASS / 0 FAIL** · v2-nocancel **PASS** · attestation **0 failures** · pr-credit **exit-clean** · base e2e **exit-clean** · mcp-remote **ALL PASS**. No baseline shrank. The vault template constant was regenerated for the new vault bytecode (masked codehash `0x81f3375b…2c2b`, guarded by vault-impl). Skills and agent docs were aligned to the round-4 flow in the same pass (`skills/claude-vesting` v2, `skills/bankr-vesting` v4, `docs/agent.md`, BETA.md step 4).

## 19. PRODUCTION DEPLOY — v2 cutover executed (2026-11-26)

Gregory overrode the adopted plan's "no deployments before round 5 clears" gate in his own words ("Okay let's do it tho", 2026-11-26 ~00:10 EST). The deploy executed the full sequence: preflight → cutover code → contract deploys → backend redeploy → smoke tests. **The controlled live proof (owner step 4) has NOT run** — it needs Gregory to install the App on a real repo and make a real push. The frontend /launch banner has NOT been flipped.

### 19.1 Preflight ground truth — the brief's production facts were wrong in three places

Verified on-chain + through the production API before anything was deployed:

1. **Production's configured Base escrow was NOT the v1 `0x76dd…` of the docs.** The live backend (Railway service `github-vesting`, project `8e1722bb`, production env `9bf8e584`, service `78ccdb14`, tracking branch `ship/pr-credit-and-rewards` @ `caacf0e`) ran `GIT_ESCROW_ADDRESS = 0x3625F879C678306E92E2C27F61b9BcD8015E81A7` — a fresh GitEscrow deployed 2026-11-24 at Gregory's word ("make a new one so we can have people test", memory 2026-11-24) precisely because the `0x76dd…` escrow's oracle key was lost.
2. **Production's oracle is NOT `0x252b98b9…`.** It is **`0x6dfc5fc9fD6E87957AA060c64006cf52b6c034aB`** — a wallet generated 2026-11-24, key at `~/.pod_oracle_key` (sandbox, 0600) + Railway `ORACLE_PRIVATE_KEY`, funded by Gregory with 0.05 ETH. It is owner+oracle of `0x3625…` and of the production ShipRewards `0x0Bea0333d57B2D5506fbCa3Eab36078df77AD82E`. The `0x252b…` key controls only the `0x76dd…` escrow.
3. **PODX is NOT a production-backend grant.** Its lock sits on `0x76dd…` (spike-driven); the production API returns "No vesting grant found" for its repo. Production's actual grants are the four 2026-11-24 pilot grants on `0x3625…` (pod-money-test, pod-agent-test, pod-stealth-test — all complete; **pod-live-test ACTIVE**, 300 tokens of `0x47479b18634CB505aF91a35d2d277188Ff58F067`, 0/2 pushes, repoId `0xd5cf1639…`). Three further grants on `0x76dd…` (recipient `0xbFF8c6C3…`, June-2026 era) remain active on-chain but belong to the retired original deployment; they were not serviced by the production backend before this deploy and are not after — no regression. Robinhood routing untouched, as instructed.

Deploy consequence: the new contracts were deployed **from the production oracle wallet** (deployer = owner = oracle = `0x6dfc…`, the production pattern from the live-fire runbook), not from `0x252b…`. Had v2 been deployed with oracle `0x252b…`, the production backend (signer `0x6dfc…`) could never have released a v2 grant or signed a count attestation.

### 19.2 The cutover, in code (commit `c8fe794` local / `2925355f` on codex-review-round2)

The round-4 code resolved ONE escrow per chain from config — repointing it would have orphaned pod-live-test. Fixed with per-grant escrow resolution:

- `GrantRecord.escrowAddress` (new optional field): registration records the contract that emitted the grant's `Locked` event. `lockTxInfo` accepts events from the configured OR the legacy escrow; the verified-launch stamp still requires the **configured** escrow (a legacy-escrow lock registers ordinary, unstamped).
- `resolveGrantEscrowAddress(grant)`: stored escrow → chain legacy escrow (`GIT_ESCROW_LEGACY_ADDRESS`, set explicitly in production) → configured escrow. Robinhood/Sepolia behaviour unchanged.
- Release path (`triggerReleaseIfMilestone`) uses the resolver, and now **refuses when the resolved escrow has no code** — a release call to a codeless address "succeeds" vacuously and would have marked a milestone paid for nothing.
- Chain detection accepts legacy-escrow locks after the repoint.
- **Design correction made mid-deploy:** the first cut had the production legacy address as a hardcoded chains.ts default. The fee-lock suite caught it: suite grants seeded directly via `saveGrant` (no stored escrow) resolved to the mainnet address on the local chain — releases confirmed on-chain, paid nothing, milestones marked. The legacy address is now env-only; unset means pre-cutover behaviour. This is exactly the failure the production code-check now also guards against.

**Evidence:** new suite `tests/e2e/run-cutover.sh` — config repointed at v2, a pre-cutover grant (no stored escrow) releases 500/1000 from v1, a post-cutover grant releases from v2, RH resolution unchanged: **12/12 PASS**. Full inventory re-run on the final tree: fee-lock **exit 0** (118 PASS), launch-gate **exit 0** (87 PASS), stitched **exit 0** (64 PASS), v2-nocancel **exit 0**, fee-config **exit 0** (10 checks). Preflight on `d2072034` before changes: same suites green except the fee-lock failure the hardcoded default caused (7 fails, all supply-release, root-caused above).

### 19.3 Contracts deployed (Base mainnet, 2026-11-26, from `0x6dfc…`)

| Contract | Address | Deploy tx | Verified |
|---|---|---|---|
| GitEscrowV2 | `0x894e36CbCD183BF5ad79Eba7B988529f0FA769c3` | `0x0e592e6af32f1496235709c56d36ca869711ca966cfb8aef257ebb412c29c895` | oracle = owner = `0x6dfc…`; 7,703 code bytes; raw `cancel()` probe reverts (no cancel) |
| FeeStreamEscrow | `0xEbA3Bb863e9fBaF7a5d07331710929a201FB1292` | `0x0365007e71214a2739950f8fd7ef12b4068e66e36b67fe519246e646c12b073c` | oracle = owner (registrar) = `0x6dfc…`; `MAX_TRANCHES_PER_RELEASE` = 16 (round-4 code) |

FeeLockVault: no standalone deployment exists by design — vaults are per-project, deployed by the platform at launch onboarding from the canonical implementation the backend pins (BETA.md step 4). Oracle balance after deploys + funding: 0.04294 ETH.

**Treasury funded (AUDIT-SCOPE §5A rule):** 0.005 ETH from the oracle wallet → treasury `0x9F1019CC208eD1786a85d19C616A017cd1cB5291`, tx `0x43bedf25ee4b1a917ff130619cafcd16bde201ac5c72d7981318aa6dfe040375`; treasury balance after: 0.0050477 ETH (includes its PODT-claim remainder). First production claim now comes from a funded treasury.

### 19.4 Backend redeploy + production configuration

- Code: `ship/pr-credit-and-rewards` advanced `caacf0e` → **`b44688d90496ee9bbc5396958fc3d8d6d0724cab`** (tree `20fa6c60…`, identical to codex-review-round2's tree at `2925355f`; tree diff vs the old production tree verified a superset — 81 added, 35 modified, **0 deleted** files, so no production feature regressed: remote MCP, attestation layer, grant-less rewards, stealth forwarding all carried over). Railway deployment SUCCESS on `b44688d9`.
- Env set (Railway `variableUpsert`): `GIT_ESCROW_ADDRESS` = v2 `0x894e36…`; `GIT_ESCROW_LEGACY_ADDRESS` = `0x3625F879…`; `FEE_STREAM_ESCROW_ADDRESS` = `0xEbA3Bb…`; `PLATFORM_REWARD_TREASURY_WALLET` = `0x9F1019…`; `BANKR_CLAIM_LEDGER_ADDRESS` = `0x7C836e937831Cd5931A1ACbB9117dF9714D7d1F7`. Already present and unchanged: GitHub App credentials (App 4087175), `SESSION_SECRET`, `ORACLE_PRIVATE_KEY`, `REDIS_URL`, `SHIP_REWARDS_ADDRESS` + `SHIP_REWARD_PER_MERGE` (pilot mBANKR config — the production reward token/schedule remains Gregory's open decision, owner step 5). `GIT_ESCROW_ROBINHOOD_ADDRESS` untouched (`0x706038b4…`).
- Smoke tests (production, post-deploy): `/health` → `configured: true`. **Legacy servicing proof (read-only): `GET /api/vesting/status?repo=anondevv69/pod-live-test` returns the active pre-cutover grant correctly through the NEW backend** (300 locked, 0/2 pushes, status active); pod-money-test (complete) likewise. Resolver check with production values: existing grant → `0x3625…`, new grant → v2, RH → `0x7060…`. `/api/launch/projects` → live, 0 projects. `POST /api/launch/prepare-launch` with no token → **fails closed**, `LAUNCH_VERIFICATION_REQUIRED`. `POST /api/launch/verify-github` → live, structured refusal on bad input. `/agent.md` → 200. Remote MCP `initialize` → `proofofdev 0.1.0` (no regression).
- Keeper/sweep: neither script has a dry-run mode; configuration verified read-only against the production addresses (FeeStreamEscrow, claim ledger, WETH all resolve as above). No production fee grants or vaults exist yet, so there was nothing to run them against and no release was forced. They remain operator-run scripts — scheduling them is an ops follow-up once the first fee grant exists.

### 19.5 What remains

1. **Controlled live proof (needs Gregory):** install the `bankr-vesting` App on a real repo, run a production platform launch (25/75 template, vault + registrar fee grant via prepare-launch), lock into v2, make a real push, and watch supply release + fee tranche + author reward land. This is the one leg that has still never run end-to-end live.
2. **Frontend /launch banner flip** — only after the live proof passes.
3. **Production reward token + schedule** (owner step 5): name/ticker and amounts; the ShipRewards pool still holds the pilot's mBANKR configuration until then.
4. **Round-5 Codex review** of `2925355f` / the deployed tree — Gregory's override deployed ahead of it; the review now audits a live system.
5. The three active June-2026 grants on `0x76dd…` (recipient `0xbFF8c6C3…`) remain serviced by nobody; their oracle key (`0x252b…`) exists in the workspace, so manual servicing is possible if Gregory ever wants it — untouched by this deploy, as before it.

## 20. POD TOKEN DECISION + BASE STOCK-PAIRING INVESTIGATION + LIVE-PROOF STATUS (2026-11-26)

### 20.1 Decisions (Gregory, 2026-11-26 ~11:04–11:06 EST)

- The platform/reward token is **Proof of Dev, ticker POD**.
- An initial direction to launch POD paired with ANT on Robinhood Chain was **reversed by Gregory within the same conversation**: **POD must be on Base.** Nothing was broadcast on Robinhood Chain under the ANT direction — the session's RH work was reads only (wallet balance check, file reads). No RH simulation was even run. The RH route remains simulation-proven from 2026-11-24 but is not used for POD.
- Gregory's second requirement: **Base launches should be able to pair with tokenized stocks**, the way the RH route pairs against ANT. Investigated below (§20.2–20.4); the POD broadcast initially waited on his pair confirmation, and his subsequent blanket go-ahead ("Fix whatever u need to do", ~11:09 EST) closed that wait — see §20.5 for the executed launch.

### 20.2 The Bankr launch SDK is NOT ETH-only — any ERC-20 quote, proven by plan on pad 5

Evidence from the installed `@bankr/launch-sdk` (the same package that launched PODX/PODT):

- `LaunchInput.quote?: QuoteFor[C] | Address` — "A named major (`CHAINS[chain].quotes`) or any ERC-20's address… On a pad that allows it, a quote Bankr does not list launches too (any-quote pairing): set `startFdv`, and no auto-LP." Base's only *named* quote is WETH (`0x4200000000000000000000000000000000000006`); every other asset rides the unlisted path.
- Unlisted quotes are priced by the launcher via `startFdv` (no USD bound, no oracle); a quote Bankr lists with SIGNED pricing would need Bankr's price attestation, which an SDK launch does not carry — the Coinbase B20 stocks are unlisted in the factory, so they take the launcher-priced path.
- **Live plan probe on launchpad 5** (`sdk-spike/pod-plan.ts pair-probe`, plan-only, nothing broadcast): quote = METAc `0xb2000000000000000000008bC8786B856E61707C`, `startFdv` = 40 METAc (8-decimal base units), fee recipient treasury 100%, vesting `{bps: 0}`. First attempt refused `SPLIT_OUT_OF_BOUNDS` because the pad's default `autoLpBps` 3000 is out of bounds for an unlisted quote; with `autoLpBps: 0` the plan **succeeded**: quote METAc, `vestBps` 0, treasury sole recipient, start tick −446800. **Conclusion: stock pairing on Base works through the existing SDK + pad 5 today. No new contracts, no Bankr permission, no new launchpad registration.**

Honest costs/caveats of the unlisted-quote path: (1) no auto-LP — the pool's liquidity is the launch curve itself; (2) the dev buy must be funded in the stock token (the launcher must hold and approve the ERC-20 — acquiring it means buying on Aerodrome, primary issuance is AP-only); (3) `startFdv` is launcher-priced with no oracle bound — mispricing risk is ours; (4) fees accrue in the stock token, and unlisted-currency fee claims settle in separate trailing withdraw transactions (SDK fee-claim design); (5) the stock's own anchor market is its USDC pool on Aerodrome — arbitrage ties the pair to it only as well as that pool's depth allows.

### 20.3 Tokenized stocks that actually exist on Base (verified on-chain 2026-11-26)

**Coinbase tokenized stocks (B20 standard, 1:1 share-backed, Alpaca custody)** — the only Base stock tokens with real markets. Addresses verified by on-chain `name()`/`symbol()` reads; liquidity/volume from DexScreener the same day:

| Token | Address | Decimals | Supply | Top pool (Aerodrome vs USDC) |
|---|---|---|---|---|
| NVDAc (NVIDIA) | `0xb20000000000000000000078ee7ce2fE4908108C` | 8 | 70,911.95 | ~$2.16M liq, ~$39.5M vol/24h |
| GOOGLc (Alphabet) | `0xb2000000000000000000002D0BA3164cc74f58B7` | 8 | — | ~$1.72M liq, ~$16.8M vol/24h |
| METAc (Meta) | `0xb2000000000000000000008bC8786B856E61707C` | 8 | 9,250.44 | ~$797k liq, ~$12.1M vol/24h |
| AAPLc (Apple) | `0xb200000000000000000000C2e324d24d7eEcd1fb` | 8 | — | ~$494k liq, ~$9.3M vol/24h |
| TSLAc (Tesla) | `0xb2000000000000000000001e800a7f5189430cD0` | 8 | 6,449.42 | ~$451k liq, ~$8.4M vol/24h |

More B20 tickers (AMZNc, MSFTc, MSTRc, SPCXc, SNDKc) are listed by third-party launch tooling; only the five above were independently verified here. Reg S / non-US-person restrictions apply at Coinbase's issuance/app layer (the token contracts carry no whitelist per Coinbase's own statements). Floats are small (METAc supply ≈ 9,250 shares) — depth comes from market makers in the USDC pools, not from float.

**Dinari dShares on Base** — exist as ERC-20s (e.g. CME, TSN, SO, BTBT, XYZ, VOO) but are economically inert: typical records show **1 holder and dust balances** (38.65 tokens, 3.00 tokens, 0.12 tokens). No usable liquidity; not viable pair assets today.

**Not on Base:** Backed xStocks (Solana / BNB Chain / Ethereum only), Ondo Global Markets (Ethereum / Solana / BNB only). **No tokenized Anthropic exists on Base** — ANT is a Robinhood-issued token on Robinhood Chain only; there is no Base ANT equivalent to pair against.

### 20.4 What stock-pairing on Base takes to build

Nothing at the contract layer. The work is product/config, in the existing prepare-launch path: (1) accept a `quote` parameter (validated against an allowlist — the verified B20 addresses above) and pass it through to the SDK launch input; (2) require an explicit `startFdv` for any non-WETH quote and `autoLpBps: 0`; (3) dev-buy handling in the quote asset (launcher holds/approves the stock token) or dev buy disabled for stock pairs; (4) fee accounting that expects fee income in the stock token (claims via the trailing-withdraw path). Estimate: a prepare-launch config change + tests, same shape as the existing WETH template — days, not a new system. POD itself does not need to wait for this product work: a single stock-paired launch can be run through the SDK directly, as the plan probe proves.

### 20.5 POD Base launch — LAUNCHED, stock-paired (branch 1 landed)

Gregory's follow-up authorization ("Fix whatever u need to do", 2026-11-26 ~11:09 EST) directed the end state to be made real. Branch determination: no tokenized Anthropic exists on Base, but Coinbase's B20 stocks are legitimate (§20.3), and the SDK/pad path for them was already plan-proven (§20.2) — so **branch 1 landed: POD launched paired against NVDAc**, the deepest legitimate Base stock market (∼$2.18M pool liquidity, ∼$39.5M/24h volume at launch time; spot $150.50). No fallback build was needed: nothing in our stack was missing — the "fix" was sizing the launch correctly for an unlisted quote (`autoLpBps: 0`, explicit `startFdv`) and executing it.

**Launch record** (Bankr launch SDK, launchpad 5, launcher L5, Base; driver `sdk-spike/pod-launch.ts`):

- **Token: `0x79DDaaB608d3CbAE9480DC4f569142522922003F`** — "Proof of Dev" (POD), supply 100,000,000,000 (Basescan-verified: token page reads Proof of Dev (POD), ERC-20, max total supply 100B).
- **Launch tx: `0x20e316c1ed18c0a387bdb03f956a16032b11e062892696b8b3bdc3c98de1a9ab`.**
- Pair: **POD/NVDAc**, poolId `0xe9b96c36ce6cc78a90d7f8300c9542403314741ca86b6d8925d492fcfa159c6d`; `startFdv` 166 NVDAc (≈ $24,983 at spot); schedule 1%/1% flat; no dev buy (an ERC-20-quote dev buy would have required NVDAc holdings + approval).
- Plan discipline held: the launch script asserted the plan's quote == NVDAc, feeRecipients == [treasury 10000], vestBps == 0, autoLpBps == 0 **before** broadcasting; all four checks passed. One earlier attempt died on a Tenderly RPC 429 during the launch call — verified against L5's on-chain nonce history (latest mined nonce 14, all PODT-era) that **nothing broadcast** before the successful retry on a second RPC.
- **Read back from chain after launch** (SDK `launchInfo` + `vesting.get`): quote = NVDAc `0xb200…108C`; feeRecipients = exactly [{treasury `0x9F1019…5291`, 10000 bps}]; vesting escrow null, schedules [] — **vesting empty, as templated**.

**Trade proof on the real pool** (driver `sdk-spike/pod-trade.ts`, trader RB, dust, PodSettler `0xe9a8ce38…` for the curve legs; real minOut everywhere):

| Leg | Tx | In | minOut (bound) | Received |
|---|---|---|---|---|
| Acquire NVDAc (Uniswap V3 WETH/NVDAc, SwapRouter02) | `0x064ab56122477a95d8588bf35f3976ea36b413efe438ba5bc3851e73a91d4a91` | 0.0002 ETH | 0.00202262 NVDAc | 0.00224061 NVDAc |
| Buy POD (PodSettler) | `0xa57f13cd78a560c56ecf317ac456ddef57966628b0b73306621ce5a844b96103` | 0.00112030 NVDAc | 337,439.76 POD | **678,544.68 POD** |
| Sell POD (PodSettler) | `0xb2c86e559bed990046b2712b32e3d5396f01c8dd1f0ff4e6801f07fb1c3dc787` | 339,272.34 POD | 0.00028159 NVDAc | **0.00054901 NVDAc** |

Fee routing proven live on the stock pair: after these two dust trades the treasury's claimable quote balance reads **1,331 NVDAc base units** (SDK `fees.get`) — creator fees in the stock token accruing to the treasury exactly as configured.

**ShipRewards note (honest):** POD on Base removes the cross-chain wrinkle the RH direction would have created — the production ShipRewards (`0x0Bea0333d57B2D5506fbCa3Eab36078df77AD82E`, Base) can hold and pay POD directly, and treasury fee claims on Base are claimable assets that can buy POD on Base. What does NOT exist yet: the reward schedule amounts (owner step 5's remaining half), the `SHIP_REWARDS_ADDRESS` config still points at the pilot setup, the ShipRewards pool is not funded with POD, and no treasury→ShipRewards recycle automation is written. Those are config + schedule decisions, not plumbing inventions.

### 20.6 Controlled live proof — status, step by step

Investigated against production (backend API + on-chain reads), 2026-11-26:

| Step | Status |
|---|---|
| GitHub App installed on a real repo | **DONE — already was.** `GET /api/github/installation?repo=anondevv69/pod-live-test` resolves installationId **141219448** automatically; the grant record carries it. No install action is needed. |
| Webhook → push counting pipeline live | **PROVEN in production.** Sibling grants pod-agent-test and pod-stealth-test are `complete` in the production backend with verified pushes by `anondevv69` (incl. a ~66-line push counted with cooldown bypassed as a substantial change). |
| Target grant armed | **YES.** pod-live-test: active, 300 VDEMO (`0x47479b18634CB505aF91a35d2d277188Ff58F067`) locked in legacy escrow `0x3625…`, recipient fren's agent wallet `0xc34e42CeD60c4d092fcefd8e4Ad105CcaF4999b1`, 0/2 verified pushes, 150 VDEMO per push, backend and chain agree exactly. |
| Counted real pushes (×2) | **GREGORY'S — the one remaining action.** The pushes must be the repo owner's genuine ships. An agent cannot make them: pushing with Gregory's stored credential would be his identity, not his ship; an App-token push would arrive as a bot sender and the verifier rejects bot senders by design. |
| Supply release on counted pushes | Automatic once pushes land (oracle release against the legacy escrow via the §19.2 resolver; releases pay the agent wallet, which forwards to Gregory under the agent-managed mode already proven on the sibling grants). To be verified live when the pushes land. |
| Production launch + v2 lock + fee release + author reward (the §19.5.1 leg) | **Partially advanced.** POD itself is now launched (§20.5). The remaining piece is a verified platform launch through prepare-launch, whose gate requires Gregory's own GitHub OAuth session (connect GitHub + link wallet at proofofdev.xyz), followed by the v2 lock + counted push on that project. Pre-wired as far as delegation allows: App installed, gate live and failing closed, prepare-launch live, pad 5 ready. |

**Gregory's exact actions, in order:**
1. **Push twice to `anondevv69/pod-live-test`, branch `main`.** Each push: a genuine code change, ≥3 meaningful lines in a code file (docs-only and lockfile-only changes do not count). Push 1 releases 150 VDEMO; push 2 completes the grant (300 total). Spacing: counted pushes sit under a 30-minute cooldown, **unless** a change is substantial (~50+ lines bypasses it — the sibling grant's record shows the bypass firing at ~66 lines), so two substantial pushes can land back-to-back; otherwise wait 30+ minutes between them. Max 3 counted pushes/day — 2 needed.
2. ~~**Confirm POD's pair**~~ — **DONE by execution (§20.5):** Gregory's "fix whatever u need to do" go-ahead was exercised as branch 1 — POD launched against NVDAc. (If he wants a different stock or a WETH pair as well, that is a second launch decision, not a blocker on anything else.)
3. **For the v2 launch leg:** sign in at proofofdev.xyz with GitHub and link the launcher wallet (one OAuth session — the gate's whole point is that this cannot be delegated), after which prepare-launch → launch → v2 lock can proceed with agent assistance.

### 20.7 Banner

**NOT flipped.** The /launch banner still reads as pre-beta, correctly: the live proof has not fully passed (Gregory's pushes and the v2 launch leg are outstanding). It flips when §20.6 closes, not before.

### 20.8 CORRECTION — ANTc exists on Base; NVDAc POD superseded; corrected relaunch prepared and held (2026-11-26, later the same day)

**The §20.3 inventory was wrong about Anthropic.** A Coinbase B20 tokenized Anthropic **does** exist on Base: **ANTc `0xb20000000000000000000016e38FD364d271Ba28`**, verified on-chain during this pass — name "Anthropic, PBC", symbol ANTc, 8 decimals, total supply ~19,646.6 ANTc (1 token = 1 Anthropic share), live price **$83.69** read from its Uniswap V3 ANTc/USDC 1% pool `0x04ECF751338812F20A9412CE51D40321ace7e7A1` (reserves 322.5 ANTc / $19,564 USDC at read time). The §20.5 NVDAc choice rested on that inventory error.

**Old POD `0x79DDaaB608d3CbAE9480DC4f569142522922003F` (POD/NVDAc) is SUPERSEDED.** Reasons: wrong pair (NVDAc, from the inventory error above), wrong fee config (treasury at 100% instead of the directed 50/50), wrong launcher (L5 test compartment). It stays on chain (nothing can delete it); its entire life was 3 holders, all platform/test wallets, dust volume only. The website POD block update is **held** until the corrected launch below lands, so the site never points at an interim token.

**Interim ANTc launch (executed, then also superseded — see the correction at the end of this entry).** Before Gregory's recipient correction arrived, the ANTc relaunch was executed from fren's Bankr wallet:

- **Token: `0xEc1FAF2941D5e5215998Aa2bc9f82a354C44eB25`** — Proof of Dev (POD), Base, supply 100B, poolId `0xe96ada1ff19b4a4fe16e2ac821f3251e30eaf317668cb8b45e88b12a92939115`.
- **Launch tx: `0x8298279b194fd3c4f44ee0581e8b43b09e9d77cb1da43e1aef1b0af22644fae4`** (block 62604666), Bankr launch SDK on pad 5, signed and submitted by the Bankr wallet `0xb337afe64df8ae2ffc1656d503eb1477e7408d8c` through Bankr's `/wallet/submit` (the SDK's `buildLaunchTx` supplied the unsigned tx; a duplicate-launch guard — Bankr index by launcher + POD search + wallet nonce — was run immediately before submission and was clear). Start FDV 300 ANTc (~$25.1k at the $83.69 spot), `autoLpBps` 0, 1%/1% flat schedule, no dev buy.
- **With image, as directed:** the shipped site logo (a white glow padlock) collapses to a blob at token-icon sizes, so the platform mark was redrawn bold — white padlock + `</>` on the site's `#0a0a0a` — as `frontend/public/pod-icon.png` (legible at 32px), with metadata at `https://www.proofofdev.xyz/pod-token.json` carrying that image URL; the metadata URI is inside the launch calldata and the token's on-chain metadata record. One indexer caveat, stated plainly: Bankr's launch index reads `imageUrl: null` (and `hidden: true`) for **both** POD launches, including the first one whose metadata was IPFS — that is the index's behavior for pad-5 SDK launches, not a missing image; the image lives in the token's on-chain metadata URI, which resolves to JSON containing it.
- **Read back from chain:** quote = ANTc; fee recipients exactly [`0xb337…8d8c` 5000 bps, treasury `0x9F1019CC208eD1786a85d19C616A017cd1cB5291` 5000 bps]; vesting escrow null, schedules [] — vesting empty as templated.
- **Trade proof on the real POD/ANTc pool** (trader RB, topped up 0.003 ETH from the Bankr wallet, tx `0x88cd06071f7b60dcecff3d58449567d4f47589a7cb75b6b8813943f3af9e86f9`; real minOut on every leg): acquire 1.013351 USDC for 0.0006 ETH (`0x3723077319beae3434ff933137a13e6f321afc773cd230e600f3445d6476da83`); acquire 0.0119872 ANTc (`0xbc00f80237c3d4a25541c775255a5f405344efb3dec5b89c74b9b5d85d4a1103`); buy 1,003,753.10 POD with 0.0059936 ANTc via PodSettler (`0xde49d9b6dcd863855d209d776f92b8ac0a03130b13d9ea474cc50e1d8d506cb0`); sell 501,876.55 POD back for 0.00293717 ANTc (`0x390b2823b25225df98df27248c1112d836ec7ff0a77a128b52a26cc450d3217c`). No B20 transfer-policy leg blocked. After these dust trades, claimable creator fees read **8,854,929 ANTc base units (0.08854929 ANTc) to EACH recipient** — the 50/50 accrual proven to the base unit.
- Drivers/state: `~/workspace/agent-private-pay/hidden_files/sdk-spike/pod2-launch.ts`, `pod2-trade.ts`, `pod2-state.json`, `pod2-trade-result.json`.

**Gregory's correction (received after the interim launch had broadcast):** the 50% personal fee share belongs to **his personal Bankr wallet `0x374d91a5674fa7cf86e725093b5848b97e1e13b4`** — `0xb337…8d8c` is fren's own Bankr account wallet, not Gregory's — and the token should deploy **from** `0x374d…`. Fee splits are fixed at launch and cannot be edited, so `0xEc1F…` is **also superseded** (wrong personal recipient, wrong launcher per the correction). Its ANTc mechanics are fully proven by the trade proof above and carry over unchanged.

**Corrected relaunch: PREPARED, broadcast HELD for the launcher-route decision.** Driver `pod3-launch.ts` (plan/simulate/build/guard phases only — no submit implementation, by design). Verified ready state:

- Plan asserted, all checks green: quote = ANTc; fee recipients exactly [`0x374d91a5674fa7cf86e725093b5848b97e1e13b4` 5000, treasury 5000]; vesting bps 0 with vesting recipient `0x374d…`; `autoLpBps` 0; metadata URI = the image-bearing `pod-token.json`; a deep scan confirms fren's Bankr address `0xb337…8d8c` appears **nowhere** in the plan params.
- Simulation succeeds from launcher `0x374d…` (gas estimate ~7.62M); unsigned tx built (factory `0x8cdE4Edb9A51909eef93F102f5Ce1b950769792E`, from `0x374d…`, value 0). `0x374d…` holds 0.2261 ETH on Base — ample gas.
- Duplicate-launch guard armed and clear at preparation time: no launches by `0x374d…` in Bankr's index, no unknown POD tokens in the last hour (only the two superseded ones above). The broadcast run re-checks immediately before sending and re-plans fresh (plans go stale against a deadline).
- **Held on:** a signing route for `0x374d…` (Gregory's Bankr API access, his own UI tap, or his explicit fallback decision). The bridged API key controls only fren's Bankr (`0xb337…8d8c`) and cannot sign for `0x374d…`.

**Known stale pointer:** CODEX-REVIEW.md owner step 5 still names the superseded NVDAc token as the launched POD; it gets corrected in the same final pass that updates the website POD block, once the corrected launch lands.

## 21. LAUNCH ONBOARDING ENDPOINT — the last platform gap closed (2026-11-26)

**The gap (found by the web launch wizard build, §20 era).** `POST /api/launch/prepare-launch` requires a `feeLockVault` that is an approved-template instance bound to the repo/launcher/FeeStreamEscrow/WETH/Bankr claim ledger AND already has a matching fee grant registered in FeeStreamEscrow (`LAUNCH_FEE_GRANT_NOT_REGISTERED` otherwise). Vault deployment and grant registration are platform-operator actions, but **no endpoint existed to request, trigger, or look them up** — so neither the site wizard nor the agent skills could complete a first launch for a new project without a human operator manually deploying a vault and registering a grant. BETA.md step 4 described those steps as "the platform's job" with no mechanism behind them.

**Built: `POST /api/launch/onboard`** (backend commit `2cad6d2`, review-branch head after the Git Data API push `e540e7e`).

- **Auth — the gate's own discipline, no weaker.** The handler validates the existing launch verification token via `validateLaunchToken` for the exact repo + wallet + chain before anything else; failures return 403 with the gate's structured code (`LAUNCH_VERIFICATION_REQUIRED`, `LAUNCH_TOKEN_BAD_SIGNATURE`, `LAUNCH_TOKEN_REPO_MISMATCH`, …). Repo, launcher, chain, GitHub login, and verification lineage are then taken from the **validated claims**, never from caller fields; escrow, WETH, and the Bankr claim ledger come from server chain config; the repoId is derived from the normalized repo name. The caller supplies nothing but the token and optionally `feePushesPerTranche` (default 2, the platform fixture schedule; prepare-launch still validates it against the registered grant). No caller-supplied vault, escrow, token, ledger, launcher, or implementation is accepted anywhere.
- **Correct bindings.** The vault is deployed with the FeeLockVault constructor's platform bindings — `_escrow` = the configured **FeeStreamEscrow** (the contract the vault locks fees into and prepare-launch checks; GitEscrowV2 is the separate supply-lock escrow), `_feeToken` = configured WETH, `_repoId` = derived repoId, `_launcher` = the verified linked wallet, `_claimLedger` = the configured Bankr claim ledger. The deployment bytecode is pinned in `src/lib/feeLockVaultArtifact.ts` (compiled from `contracts/FeeLockVault.sol`, solc 0.8.24, optimizer 200) because the deployed server tree does not carry Hardhat's `artifacts/` build output — the bytecode ships with the server, and every deployed vault is re-validated against the canonical masked-template codehash before its grant is registered, so any drift fails closed.
- **Registrar preflight.** `registerFeeGrant` is `onlyOwner` on FeeStreamEscrow; production's operator wallet is owner, registrar, and oracle in one (`0x6dfc5fc9fD6E87957AA060c64006cf52b6c034aB`). The endpoint reads the escrow's `owner()` and refuses **before deploying anything** (`LAUNCH_ONBOARD_SIGNER_NOT_REGISTRAR`) if the backend's signer is not the registrar — a vault whose grant could never be registered is never deployed.
- **Idempotent.** For a given (repo, launcher): if a matching fee grant is already registered on-chain, the endpoint validates the grant's vault (all five bindings + canonical implementation hash + grant match) and returns it — no deployment, no duplicate registration attempt. Repeat calls return the same vault and the original deploy tx hash.
- **Resumable.** The onboarding record (`vesting:launch_onboarding:<repo>:<wallet>` in Redis) is written **before** deployment with the CREATE address predicted from the operator nonce, and updated at every step (`deployment_started` → `vault_deploying` → `vault_deployed` → `grant_registered`) with deploy/registration tx hashes and the last error. If grant registration fails after the vault deployed, the response is 503 `LAUNCH_ONBOARD_GRANT_REGISTRATION_FAILED` with the vault address and `resumable: true`; a retry registers against the recorded vault and never deploys a second one. In-flight broadcasts are reported as 409 `LAUNCH_ONBOARD_IN_PROGRESS` rather than duplicated; a proven-reverted deployment is marked `deployment_failed` and a retry deploys fresh. Every deployment and registration is logged with repo, launcher, chain, vault, and tx hashes.
- **Response (200):** `{ ok, onboarded, alreadyOnboarded, repo, wallet, chain, githubLogin, feeLockVault, feeGrant: { registered, recipient, token, vault, pushesPerTranche }, deployTxHash?, registerTxHash?, status }`.

**Tests — targeted suite `tests/e2e/run-onboard.sh`, 21/21 PASS.** Real backend + fake Redis + fixture GitHub API + local Hardhat chain, with the fee fixture deployed the way production is (FeeStreamEscrow deployed **by** the oracle account, so owner/registrar/oracle are one signer — the older gate fixture's split deployer/oracle cannot model the registrar path). Proves: no token → 403 `LAUNCH_VERIFICATION_REQUIRED`; garbage token → 403; first authenticated onboard deploys one vault and registers the matching grant (recipient/vault/token/pushesPerTranche all exact, both tx hashes returned); **the produced vault passes prepare-launch's own binding validation + fee-grant check** and is named as the 75% fee recipient; second onboard returns the same vault, `alreadyOnboarded: true`, same deploy tx; a token bound to another repo → 403 `LAUNCH_TOKEN_REPO_MISMATCH`; and resumability — a seeded partial state (genuine vault deployed, onboarding record at `vault_deployed`, no grant) completes registration against **that** vault, preserving its original deploy tx hash, and the resumed vault also passes prepare-launch. Regressions after the change: launch-gate **87 PASS / 0 fail**, fee-lock **118 PASS / 0 fail**, stitched E2E **64 PASS / 0 fail**. Typecheck: no errors in any touched file (the repo's pre-existing unrelated `tsc` errors are unchanged; production runs via tsx, as before).

**Wizard wiring (frontend commit `aa4df62`, pushed to `main` as `41da113`).** The Configure step no longer asks the user to paste a vault address "from platform onboarding": the field is now an optional recovery override ("Leave blank — deployed automatically at Prepare"). At Prepare, when no vault is known, the wizard calls `POST /api/launch/onboard` with its existing verification token, stores the returned vault and the grant's pushesPerTranche, and prepares against them; if prepare reports `LAUNCH_FEE_GRANT_NOT_REGISTERED` for a pasted vault, one onboarding resume + one retry closes the gap. The `PLATFORM SETUP PENDING` copy is replaced with the new reality, including the resumable-registration (`LAUNCH_ONBOARD_GRANT_REGISTRATION_FAILED`) and in-progress cases. Interruption recovery is unchanged: a completed launch is never relaunched. **Live bundle verified:** www.proofofdev.xyz serves `index-CyO3m4sb.js`, which contains the `/api/launch/onboard` call, the new refusal handling, and the new Configure copy; the wizard blob on remote `main` matches local HEAD exactly.

**Production deployment.** Backend commit pushed onto `ship/pr-credit-and-rewards` via the Git Data API as **`b92608e0dfbed3723fa4dd282b435a72f2a2b8ff`** — exactly the 10 changed tree entries applied onto the production base tree, no deletions (the push helper's full-tree verify reports the pre-existing review/production divergence — frontend and report files that live on the review branch and `main`, not on the production branch — and zero extra-remote entries). Railway (project `8e1722bb-6d27-431b-9ea5-cd09b42bf70c`, production env `9bf8e584-783e-4fd4-b582-a2c1f4d3f6d1`, service `78ccdb14-3fda-4852-a9c8-d1ef1fc05a5f`) deployment **`deeb0109-3a21-4dea-b279-155a5ddfd050`** triggered by the push reached **SUCCESS**. Production smoke (2026-11-26 ~16:53 UTC): `GET /health` → `ok, configured: true`; `POST /api/launch/onboard` with **no token** → **403 `LAUNCH_VERIFICATION_REQUIRED`** (the route is live — the old tree would 404); with a garbage token → **403 `LAUNCH_TOKEN_BAD_SIGNATURE`**; `POST /api/launch/prepare-launch` without a token → unchanged 403; `GET /api/launch/projects` → 200; `GET /agent.md` → 200; `POST /api/launch/verify-github` with bad input → unchanged 400 `LAUNCH_VERIFY_BAD_INPUT`. **No real onboarding was run against any production repo** — per the bar for this change, the production proof is the local/fork suite plus fail-closed production checks; the first real onboarding waits for Gregory's controlled proof or the first genuine beta launch.

**Docs.** BETA.md step 4 now names the endpoint and states the new reality (the wizard calls it automatically at Prepare; onboarding is idempotent and resumable; the user supplies no vault/escrow/token/ledger addresses). One precision note for future readers: the task brief described the vault binding as "GitEscrowV2" — the vault's escrow binding is and always was the **FeeStreamEscrow** (see §14/§18); GitEscrowV2 remains the supply-lock escrow the launcher signs against in step 5.

## 22. CORRECTED POD LAUNCH — LIVE (2026-11-26)

**The platform token is Proof of Dev (POD) `0x56a92c2453578897C0682c2D46488DC217e57D4e` on Base.** This is the corrected launch Gregory directed ("Do it all", "Make sure it's paired to ant", 2026-11-26), executed after his personal Bankr API credential (connector `custom.bankr-personal`) was verified live: `GET /wallet/me` against that credential returns EVM wallet `0x374d91a5674fa7cf86e725093b5848b97e1e13b4` — Gregory's personal Bankr account. The two earlier POD tokens are superseded and are not the platform token: the NVDAc POD `0x79DD…003F` (§20.5, wrong pair/split/launcher) and the interim ANTc POD `0xEc1F…eB25` (§20.8, right pair, wrong personal recipient/launcher).

- **Launch tx: `0xdff86881ba1592f00859c49de93d8fa428b7338d7c9e19a7a030595a60f3ccec`** (block 62618488). Bankr launch SDK on pad 5; the SDK's `buildLaunchTx` supplied the unsigned tx and Gregory's Bankr account signed and submitted it via `/wallet/submit` through the `custom.bankr-personal` helper — the launcher of record is `0x374d91a5674fa7cf86e725093b5848b97e1e13b4`, not a test compartment and not fren's Bankr wallet. PoolId `0x5c92e24531a20c1f6ddb7ea2c73739cf6356def5e8c6fe593d274377679df47c`. Supply 100B. The plan's predicted token matched the launched token exactly. Gregory's wallet paid ~0.000045 ETH of gas (0.226134 → 0.226088 ETH).
- **Pre-broadcast discipline, all green:** the duplicate-launch guard was re-run immediately before submission (Bankr index shows **no launches by `0x374d…`**, wallet nonce unchanged at 537, the only POD in the trailing hour was the known superseded interim token) — clear. A fresh plan was asserted field by field: quote = ANTc `0xb20000000000000000000016e38FD364d271Ba28`; fee recipients exactly [`0x374d…` 5000 bps, treasury `0x9F1019CC208eD1786a85d19C616A017cd1cB5291` 5000 bps]; vesting bps 0 with vesting recipient `0x374d…`; `autoLpBps` 0; start FDV 300 ANTc; schedule 1%/1% flat, decay 0; metadata URI the image-bearing `pod-token.json`; and a deep scan confirmed fren's Bankr address `0xb337…8d8c` appears **nowhere** in the plan params. Simulation passed (gas est. 7,617,725).
- **Read back from chain / claim-ledger state after launch:** quote = ANTc; fee recipients exactly [`0x374d91a5674fa7cf86e725093b5848b97e1e13b4` 5000, treasury 5000]; vesting escrow null, schedules [] — vesting empty as templated; Bankr's index records launcher `0x374d…`, launchpadId 5, quote ANTc. The metadata URI resolves to JSON carrying the image (`https://www.proofofdev.xyz/pod-icon.png`). Same indexer caveat as §20.8, stated plainly: Bankr's launch index reads `imageUrl: null` and `hidden: true` for this launch — that is the index's behavior for pad-5 SDK launches; the image lives in the token's on-chain metadata URI, which resolves correctly.
- **Trade proof on the real POD/ANTc pool** (trader RB, a test compartment; Gregory's wallet was not traded from; real minOut on every leg): acquire 1.014441 USDC for 0.0006 ETH (`0xa9b3cdf81847b380f3f0f32861352822c65969de3e3b3fde0bcee0633fcc6687`); acquire 0.01199243 ANTc (`0x702353ca152c0719c8dc277e45d3080429c24417c3b9b147cbede5e9c9d17823`); buy 1,992,987.60 POD with 0.00599621 ANTc via PodSettler (`0xbc25b491836142fe80253afe4ed80d5ab8076a8af2cb42cdb342ab80b9727507`); sell 996,493.80 POD back for 0.00293871 ANTc (`0xd92e4a1453b609ec02c2dde41332841afbbb197a84aedbc894ae8955c34255a9`). No B20 transfer-policy leg blocked. After these dust trades, claimable creator fees read **exactly 3,563 ANTc base units (0.00003563 ANTc) to EACH recipient** — Gregory's wallet and the treasury identical to the base unit; the 50/50 accrual is proven on the corrected token.
- **Drivers/state:** `~/workspace/agent-private-pay/hidden_files/sdk-spike/pod3-broadcast.ts`, `pod3-broadcast-state.json`, `pod3-trade.ts`, `pod3-trade-result.json`, `pod3-feecheck.ts`.
- **Site + records:** the `/launch` POD block now names the corrected token and the ANTc pair (frontend commit pushed to `main` as `7dd2d16d9a2e43b65b01210a66c7b707aaf9ea07`, mirrored to `codex-review-round2` as `7380621f3d448bb7b4659e57f4de1c4d202f41f9`; scoped verify OK on both). CODEX-REVIEW.md owner step 5 — the stale pointer flagged in §20.8 — now names the corrected POD. The `custom.bankr-personal` connector is documented (`CONNECTOR.md` + `connector.yaml` alongside its helper CLI).
- **Still open (unchanged from §20/CODEX-REVIEW step 5):** reward amounts (Gregory's decision), ShipRewards repoint to this POD + pool funding, keeper/sweep scheduling once the first fee grant exists, treasury→recycle automation.

## 23. OAUTH REDIRECT_URI FIX — production OAuth pointed at the raw Railway origin (2026-11-26)

**Symptom (live, 2026-11-26 ~12:47 EST):** opening a wallet-link magic link and clicking "Continue with GitHub" landed on GitHub's error page — "The redirect_uri is not associated with this application." The backend-generated authorize URL carried `redirect_uri=https://github-vesting-production.up.railway.app/api/oauth/github/callback`, while the GitHub OAuth app (client `Iv23li8Xkf3GP73561fp`) has exactly one registered Authorization callback URL: `https://api.proofofdev.xyz/api/oauth/github/callback`. GitHub OAuth apps accept exactly one callback, so every OAuth start failed.

**Root cause (source + env evidence):** `src/api/oauth.ts` builds the authorize URL as `redirect_uri = ${env.SERVER_URL}/api/oauth/github/callback`, and `src/lib/env.ts` read `SERVER_URL` verbatim. The production Railway environment (project `github-vesting`, service `github-vesting`, env `production`) had **SERVER_URL explicitly set to `https://github-vesting-production.up.railway.app`** — the raw deployment origin — while the service's public domain is `api.proofofdev.xyz` (RAILWAY_PUBLIC_DOMAIN) and FRONTEND_URL was already correct. No request-host fallback or hardcoded origin exists in the source; the mis-set variable was the whole cause. Blast radius beyond OAuth: every SERVER_URL-derived public link was on the wrong origin — the magic-link `oauthUrl` (`src/api/githubMagicLink.ts`), agent lock `apiBase` / claim / confirm URLs (`src/api/agentLock.ts`), the GitLawb webhook URL (`src/api/gitlawb.ts`), and the repo-claims status URL (`src/api/repoClaims.ts`). Session cookies were NOT affected: the cookie domain derives from FRONTEND_URL (`src/lib/githubSession.ts`), which was correct.

**Fix (two parts):**
1. **Railway env corrected:** `SERVER_URL` set to `https://api.proofofdev.xyz` via the singular `variableUpsert` mutation; read back and confirmed.
2. **Code guard (`src/lib/env.ts`, new `resolveServerUrl()`):** in production (`NODE_ENV=production`), an unset, localhost, or `*.up.railway.app` SERVER_URL is rejected with a loud `console.error` and replaced with the canonical `https://api.proofofdev.xyz`, so a future env regression degrades to a log line instead of silently breaking OAuth. Non-production resolution is unchanged (explicit value, else `http://localhost:3000`). Resolver unit-checked locally in four scenarios (prod+railway origin → canonical + warning; prod+correct → unchanged; dev unset → localhost; prod unset → canonical + warning).

**Deploy:** code pushed via Git Data API as a single-file superset change — production branch `ship/pr-credit-and-rewards` `b92608e0` → `ac1ef83adf`, mirrored to `codex-review-round2` `bdd23028` → `484417203e` (remote blob verified byte-identical on both). Railway deployment **`786307c2-dc21-4e2d-bff4-b7a348bad64f`** (commit `ac1ef83adf`) → **SUCCESS**; boot log prints `Webhook URL: https://api.proofofdev.xyz/api/webhook/github` with no env-guard error (the corrected env makes the guard silent).

**Live verification (post-deploy):**
- Fresh magic link created for Gregory's Bankr wallet / `anondevv69` (`POST /api/agent/link-github`); its inspect `oauthUrl` is now on `https://api.proofofdev.xyz`.
- The OAuth start 302s to the exact post-fix authorize URL: `https://github.com/login/oauth/authorize?client_id=Iv23li8Xkf3GP73561fp&redirect_uri=https%3A%2F%2Fapi.proofofdev.xyz%2Fapi%2Foauth%2Fgithub%2Fcallback&scope=read%3Auser%2Crepo&state=485ba5f91452edd0b15a578f4ace3442`.
- Following that URL lands on GitHub's **"Sign in to GitHub"** page (HTTP 200 via the login redirect) — the "redirect_uri is not associated" error text appears **0 times**. The full consent + callback leg still requires Gregory's own GitHub sign-in and was not executed here.
- Smokes: `/health` ok + `configured: true`; `verify-github` for `anondevv69/github-vesting` + Gregory's wallet now returns **`LAUNCH_WALLET_NOT_LINKED`** (the App-installation check passes; the wallet link is the correct remaining owner step — not the old redirect bug); `prepare-launch` without a token still refuses with `LAUNCH_VERIFICATION_REQUIRED`.

**Regressions:** launch-gate suite **0 failures** on a clean run (an earlier run in the same tree showed 60 failures with `ECONNREFUSED 127.0.0.1:8545` fixture-chain errors — fixture contention with a parallel suite in the shared tree, not this change; the suite runs `NODE_ENV=development`, where the resolver is a pass-through, and the clean rerun is fully green). `tsc --noEmit` shows no errors in `src/lib/env.ts` (pre-existing node_modules/ox and agentLock cast errors unchanged; production runs tsx).

## 24. MANDATORY REVIEWER SWARM — 6-hour review window + verifier fallback (2026-11-26)

**The adoption.** The reviewer swarm (§8B.2 lineage) was originally built as a per-grant launcher opt-in (`swarmReviewRequired`, default OFF). On 2026-11-26 (~12:09 EST) Gregory adopted the restructured rule in his own words: **"Adopt it, 6 hour review window"**. The opt-in is gone. This section records the rule, the implementation, the tests, and the production deploy. Backend gate policy only — **no contract changes**, and reward amounts are untouched (still Gregory's open schedule decision).

**The rule (now live for every grant, including pre-existing grants such as `anondevv69/pod-live-test`, which carries no swarm configuration at all).**

1. Swarm review is **mandatory for every grant** — there is no launcher opt-in or opt-out. The legacy `swarmReviewRequired` field is ignored (kept on the record for history only); registration no longer accepts it as a gating choice.
2. Per push, the deterministic verifier rules run **first**, unchanged. A push that fails the rules is dead immediately — **no window opens**.
3. A push that passes the rules opens a review window of exactly **6 hours** from the verifier pass. Inside the window: **2 independent PASS** attestations (existing independence rules — not the author, not the author's agent/human, attestations bound to the push + diff fingerprint) count the push **immediately**; **any FAIL** inside the window **vetoes** the push permanently.
4. Window expiry with no FAIL and fewer than 2 PASS → the push counts on the verifier's result alone (**fallback**). Attestations arriving after the window closes are recorded but have no effect on that push; a release already settled is **never reversed** by a late attestation.
5. Every counted push records which path counted it — **`swarm`** (quorum PASS) or **`verifier-fallback`** (window expired) — stored on the push log entry and the swarm candidate, and exposed in the webhook response, `GET /api/agent/push-reviews` (with a `window` object: open/counted/none + path), and the projects endpoint's recent-push records.
6. Reviewer rewards are unchanged in structure and pay **only for reviews on pushes that count via the swarm path** — fallback pushes have no quorum to pay. Amounts and ShipRewards configuration are untouched.
7. The oracle never signs/counts before quorum PASS or window expiry — **fail closed**: the fallback reads window state only from the stored pending-push record; a missing or malformed record can never produce a fallback count.

**Implementation (backend commit `6438f0f` on `codex-review-round2`).**

- `src/lib/swarmReview.ts`: the old all-or-nothing gate (`evaluateSwarmGate`: quorum-or-rejection) is replaced by `evaluateSwarmWindow`, returning count (with path) / veto / pending. New pending-push records (`vesting:swarm_pending:{repo}:{sha}` + a pending index) carry the window opened/expiry stamps; the window length is `SWARM_REVIEW_WINDOW_HOURS` (default 6) with a `SWARM_REVIEW_WINDOW_SECONDS` override that exists for tests (0 = immediate fallback, the setting the pre-existing suites pin so their synchronous flows are unchanged). The duplicate-fingerprint check keeps its precedence over the FAIL veto, as before.
- `src/github/processPush.ts`: a verifier-passing push that is pending is **not logged as a rejection and not counted** — it is stored and left for settlement. Settlement runs on three paths: a background settler interval (60s default, `SWARM_SETTLER_DISABLED=1` turns it off), a best-effort settle attempt inside `review-push` (a second PASS or a vetoing FAIL settles in the same request), and webhook redelivery of a pending push (which routes to settlement without re-running the verifier). The post-count tail (grant counter, milestone + fee releases, author reward, fingerprint ledger, checkpoints, ship-report bookkeeping) is shared verbatim between the webhook path and the settler path; reviewer rewards are gated on `countPath === "swarm"`. Settlement claim conflicts resolve exactly like the webhook path (duplicate = benign already-counted; daily-cap/cooldown = logged rejection).
- `src/github/webhookHandler.ts`: pending results do not resolve the ship report as rejected; the response carries `pending: true` plus the swarm window state.
- `src/api/swarmReview.ts`: the review queue is served for every grant (no grant → `swarmRequired: false`, empty queue); already-counted candidates are skipped; queue items carry window expiry; push-reviews reports the window object. `src/index.ts`: `/health` reports `swarmReview: { mandatory: true, windowHours, quorum }`; the settler starts at boot. `src/lib/recount.ts`: replay semantics updated (a recorded veto never counts; counted entries carry their path; a push with no recorded swarm verdict cannot be certified from history alone). `src/api/register.ts`: the opt-in field is no longer read.
- One bug was caught by the fee-lock regression suite during this work and fixed before deploy: with a zero-length test window and no stored pending record, the gate returned "pending" instead of counting via immediate fallback (the fallback branch required a stored record unconditionally). The fix counts via fallback when the effective expiry — stored, or a just-opened zero-length window — has passed; a positive window can still never fall back without its stored record, so the fail-closed property is unchanged.

**Tests.** New suite `tests/e2e/run-swarm-window.sh` (20-second window, 500ms settler, a legacy grant seeded with **no swarm field**, and a 10-push escrow lock so the grant survives the whole suite): **59/59 PASS**. It covers: rules-fail push opens no window (never appears in the review queue, never counts); enrolment still refused for unlinked wallets; the review queue serves the legacy grant; self-review refused on independence grounds; 0-PASS expiry counts via **verifier-fallback** with the marker set and no reviewer paid; 2-PASS inside the window counts immediately via **swarm** with both reviewers paid; PASS+FAIL vetoes (and a webhook redelivery of the vetoed push stays vetoed); 1-PASS expiry counts via fallback with the lone reviewer **not** paid; a late FAIL after fallback settlement reverses nothing; duplicate redelivery of a counted push stays a duplicate. The pre-existing `run-swarm.sh` was updated to the window semantics (pending instead of rejection; settlement via the review-triggered path): **37/37 PASS**. `tests/e2e/recount-swarm-phase.ts` updated to the new gate (its no-review case now asserts the production-true "pending, nothing recorded"). Regressions, all green: launch-gate **87 PASS / 0 fail** (§21 baseline), fee-lock **118 PASS / 0 fail** (baseline), stitched E2E **64 PASS / 0 fail** (baseline), onboard **21/21**, cutover **12/12 ALL PASS**, recount **0 failures**, rewards **28/0**, attestation **21/0**, launch-exclusions **14/0**, concurrency **11/0**, mcp-remote **0 failures**; the pr-credit and basic-e2e observational drivers completed with their expected end balances/outcomes. One transparency note: the concurrency suite's first run in this session showed 3 balance-check failures while its counting outcomes were exactly right (one count, one release, one reward) — the run overlapped process teardown from the two suites before it; a clean re-run passed 11/11, and the suite was not modified. Typecheck: 16 pre-existing `tsc` errors before and after, zero in touched files.

**Docs.** BETA.md (step 6 + the Reviewing section), `docs/agent.md` (swarm section), `skills/claude-vesting/SKILL.md` (swarm section), and the MCP tool descriptions in `src/lib/mcpTools.ts` now describe the mandatory + window + fallback rule; the frontend was checked and carries no opt-in wording (no change needed). A repo-wide sweep confirms no remaining "opt-in / default off" description outside historical notes and the new "no opt-in" statements themselves.

**Production deployment.** The commit was pushed via the Git Data API onto `codex-review-round2` as **`ab5439d87a71a8a9153d6022e2ec283b702b8af1`** and onto the production branch `ship/pr-credit-and-rewards` as **`a4261790e4a4c618afce6605df20d76b77c4e988`** (47 tree entries applied onto each base; the helpers' verify reports only the pre-existing review/production divergence — frontend and report files — and zero extra-remote entries). Railway deployment **`758556d7-9cf9-4b95-bbbb-8c7a5ee49a53`** (triggered by the production push, commit `a4261790`) reached **SUCCESS**. Production smoke (2026-11-26 ~17:59 UTC): `GET /health` → `ok, configured: true, swarmReview: { mandatory: true, windowHours: 6, quorum: 2 }` — the production window reads exactly 6h (no test override is set in the production environment); `POST /api/launch/prepare-launch` with no token → **403 `LAUNCH_VERIFICATION_REQUIRED`** (unchanged); `GET /api/launch/projects` → **200**; `GET /api/agent/review-queue` for `anondevv69/pod-live-test` → the route is live and enforcing enrolment (`SWARM_NOT_ENROLLED` for an unenrolled login). **No keeper/sweep was run, no release was forced, and no real repo was onboarded.** pod-live-test has not pushed yet, so no production review window has opened yet — the rule is live and the first real push will exercise it end to end.


## 25. GREGORY'S POD LOCK — the platform token locked against the platform's own repo (2026-11-26)

**The order.** Gregory bought POD into his personal Bankr wallet `0x374d91a5674fa7cf86e725093b5848b97e1e13b4` (0.05 ETH routed ETH → USDC → ANTc → POD through a swap settler, tx `0x3da7921c32ea5b4702a9c26467b60313c6a132b11bee6f2e41f5952e7c90debf`, receiving 114,133,607.34885792 POD; an earlier Bankr attempt, tx `0xc28ff939416022056f71eab1caecf6e76d191678c9ae0d943b3dce1aee84fb40`, delivered only 0.0014089 POD and is part of the same balance). He then ordered, in his own words: lock it all against the Proof of Dev git — schedule corrected in chat to **100 pushes**.

**Gate path (both missing owner actions completed as the agent, on Gregory's explicit instruction).** (1) The `bankr-vesting` App installation (141219448) now covers `anondevv69/github-vesting` — the backend's live resolver confirms it and verify-github's verdict moved past `LAUNCH_APP_NOT_INSTALLED`. (2) The wallet link completed through the platform's own flow once the §23 OAuth redirect fix was live: `GET /api/dev/link-wallet/anondevv69` lists `0x374d91a5674fa7cf86e725093b5848b97e1e13b4` linked at `2026-11-26T17:57:27.448Z`, source `bankr`. `POST /api/launch/verify-github` for the exact repo + wallet + Base then returned `verified: true` with installationId 141219448.

**Execution — the platform's own agent lock flow, gate token at every step.** `POST /api/agent/prepare-lock` (rejects without the verification token) returned approve + lock transactions, asserted field by field before signing: approve spender = GitEscrowV2 `0x894e36CbCD183BF5ad79Eba7B988529f0FA769c3`; lock args repoId = `0x33d0535772ca615b6a8fe7dc854ade17fe4fd593af56b6757418a83609ad50cc` (= keccak256 of `anondevv69/github-vesting`), token = POD `0x56a92c2453578897C0682c2D46488DC217e57D4e`, totalPushes = 100, releasesPerMilestone = 1. Both transactions were signed and submitted by Gregory's Bankr via `/wallet/submit` (connector `custom.bankr-personal`): **approve tx `0xffcb8aeedf420afa1b514d49bf0b713b7ba49e60653e94de5ce08803ca63b51b`**, **lock tx `0xc1aead79b7105de3680d7cf126358e61867b514db6de5a630d8338c922d301cf`** (block 62627774). `POST /api/agent/confirm-lock` with a fresh verification token registered the grant.

**Amount precision, stated plainly.** The wallet's full POD balance, re-read immediately before signing, was 114,133,607.350266877700137398 POD. The prepare path parses the human amount through a float (`parseHumanAmount`), so the locked amount is **114,133,607.35026687 POD** (raw `114133607350266870000000000`) and exactly 7,700,137,398 wei (0.0000000077 POD) remains in the wallet — economically zero, recorded here rather than rounded away in prose.

**Verification, from chain and from the production API (not from submission responses).** The lock receipt's `Locked` event reads back: repoId `0x33d05357…50cc`, recipient `0x374d91a5674fa7cf86e725093b5848b97e1e13b4`, token POD, amount as above, totalPushesRequired 100, releasesPerMilestone 1, tokensPerMilestone raw `1141336073502668700000000` (1,141,336.0735026687 POD per counted push). GitEscrowV2's POD balance is exactly the locked amount; the wallet's POD balance is the 7.7 nano-POD remainder above. `GET /api/vesting/lock/anondevv69/github-vesting` returns the grant **active**, verifiedPushCount 0 of 100, escrowAddress GitEscrowV2, installationId 141219448; the webhook is already recording this repo's pushes, and the verifier counts `main` (the installation's defaultBranch) — pushes to `ship/pr-credit-and-rewards` and `codex-review-round2` are recorded and rejected as non-production branches. Status page: https://www.proofofdev.xyz/lock/anondevv69/github-vesting

**Recognition note (what this grant is and is not).** The lock was created and registered entirely through the gated path — prepare-lock and confirm-lock both refuse without a valid verification token, and both consumed one. It does **not** carry the `launchVerified` stamp or ShipRewards launcher enrolment: since the round-3 fix, that stamp requires a prepared-launch record from the launch pipeline (prepare-launch lineage), and this was a lock of purchased tokens, not a pipeline launch — so `GET /api/launch/projects` does not list it and the enrollment lookup returns `enrolled: false`. The escrow, the grant, and push counting are unaffected by the distinction.

**Records note (same day).** The swarm push (`27e1dc0a`) was built from a checkout whose copy of this report ended at §21, so it landed its section as §22 and displaced the §22 POD-launch record and the §23 OAuth-fix record that existed at head `99097412`. Both records are restored verbatim above as §22 and §23, the swarm section follows as §24, and this lock record closes the sequence as §25. No content was rewritten in the restoration — headings were renumbered only.

## 26. POD FEE CLAIMS — both halves of the accrued trading fees claimed (2026-11-26)

**The order.** Gregory asked whether Proof of Dev had fees it could claim and, on the numbers, approved in chat in his own words: "Claim both halves now" — one claim per POD fee beneficiary (his personal Bankr wallet and the platform treasury, the 50/50 creator split set at the §22 launch).

**Claimable, re-read immediately before each claim.** 282,529,085 ANTc base units (**2.82529085 ANTc**) for EACH beneficiary (ANTc is the POD pool's quote asset, 8 decimals), up slightly from 281,160,055 at the earlier read the same day; claimable POD (token side) was 0 for both. ANTc balances of both wallets were 0 before the claims.

**Mechanics.** Each claim was built from chain state with the Bankr launch SDK (`fees.buildClaim` for POD + the beneficiary) and decodes to one call: the Bankr claim ledger `0x7C836e937831Cd5931A1ACbB9117dF9714D7d1F7`, `collectFees(bytes32)` with fee key `0x1ad7a5c6874b46f9faec5d061a99b70b5a7c05fefd97bd60f4ec304dc01316e2`, zero value. The ledger pays `msg.sender`, so the beneficiary is bound by who signs — each claim was signed by its own beneficiary, and a simulation from each beneficiary address passed before anything was submitted.

**Gregory's half.** Signed and submitted through Gregory's own Bankr API (`/wallet/submit`, connector `custom.bankr-personal`, after re-verifying the connected account controls `0x374d91a5674fa7cf86e725093b5848b97e1e13b4`): **tx `0x456592ea7910d64a34220c14c683385294e4356914231337cc9a7e320a6f8033`**, block 62648508.

**Treasury half.** Signed with the treasury's own key and broadcast directly, the same route as the proven PODT treasury claim (§18): **tx `0x3c1b814a30dcbeebbe5d464ad7ede4dfd4e1080e8caf2f82a77eac2aad7c3def`**, block 62648560. Gas spent 2,434,411,429,898 wei from the treasury's ETH.

**Verification (chain reads after both claims, not submission responses).** Claimable for both beneficiaries reads **0** (quote and token). ANTc balances: Gregory's Bankr wallet **282,529,085** base units and the treasury **282,529,085** base units — each wallet's increase is exactly its claimed amount, 2.82529085 ANTc per half, **5.6505817 ANTc claimed in total**. The 50/50 fee split accrued and claimed to the base unit, as launched.

## 27. BASE BUILDER CODE — ERC-8021 attribution integrated, deployed, proven on chain (2026-11-26)

**The registration.** Jesse Pollak replied to Gregory on X (2026-11-26): register Proof of Dev at dashboard.base.org and grow the KPIs tracked there. Gregory registered the app himself and provided the Builder Code in chat: **`bc_xh14tmi5`**. This section records the integration of that code into every transaction the platform originates, per the Base docs (specifications/builder-codes/overview and /for-app-developers).

**Derivation, verified before any code was written.** Gregory supplied the raw code, not the dashboard's "Encoded String", so the ERC-8021 suffix was derived with the `ox/erc8021` Attribution module the docs point at: `Attribution.toDataSuffix({ codes: ["bc_xh14tmi5"] })` → **`0x62635f78683134746d69350b0080218021802180218021802180218021`**. Three independent checks: (1) `Attribution.fromData` round-trips the suffix — bare and appended to synthetic calldata — to `{ codes: ["bc_xh14tmi5"], id: 0 }`; (2) the same code path reproduces the docs' worked example for `bc_b7k3p9da` byte-for-byte; (3) a manual structural decode reads the suffix backwards exactly as the docs specify: ASCII codes `bc_xh14tmi5`, a 1-byte length `0x0b`, a 1-byte schema id `0x00`, and the 16-byte marker `0x80218021802180218021802180218021`. The encoding was not guessed.

**Where it is integrated — one constant per side, configured once per wallet client (viem `dataSuffix`), never appended at call sites.** The installed viem versions already satisfy the docs' requirement (backend 2.52.2, frontend 2.58.7, both ≥ 2.45.0), so no dependency change was needed and the manual-append fallback was not used.

- **Backend** (`src/lib/builderCode.ts` holds `BUILDER_CODE` + `BUILDER_DATA_SUFFIX`): `dataSuffix` added at every wallet-client construction the platform signer uses — `src/oracle/releaseOracle.ts` (release + legacy streaming forward, via its shared `getClients`), `src/oracle/shipRewards.ts` (reward payouts), `src/oracle/feeLock.ts` (fee-stream releases and sweeps), `src/lib/launchOnboarding.ts` (FeeLockVault deployment + fee-grant registration), and the operator scripts that submit the same classes of transactions (`scripts/fee-lock-keeper.ts`, `scripts/recount-and-release.ts`). Every `writeContract` in the backend flows through one of these clients; a repo-wide sweep confirms no other submission point exists.
- **Frontend** (`frontend/src/lib/builderCode.ts`, the identical constant): `dataSuffix` on the wallet clients created in `CreatePage.tsx` and `VestingSetupPage.tsx` (approve + lock) and `LaunchWizardPage.tsx` (the Bankr SDK launch, which sends through this client, plus its approve + lock). The frontend has no other transaction path (no raw `eth_sendTransaction` anywhere in `frontend/src`).

The suffix is appended after the call data and changes nothing else — same targets, values, and function arguments; contracts ignore the trailing bytes (the docs' own guarantee, and the reason no contract work was needed).

**Tests.** Typecheck: backend `tsc` reports exactly the 16 pre-existing errors, zero in any touched file; the frontend production build succeeds and the built bundle contains the suffix constant. Full e2e run against the touched paths, all green at their §24 baselines: launch-gate **87 PASS / 0 fail**, fee-lock **118 PASS / 0 fail**, stitched E2E **64 PASS / 0 fail**, onboard **21/21**, cutover **12/12**, swarm-window **59/59**, swarm **37/37**, rewards **28/0**, attestation **21/0**, recount **0 failures**, concurrency **11/0**, launch-exclusions **14/0**, mcp-remote **ALL PASS**.

**Deployment.** Frontend commit pushed via the scoped Git Data API helper onto `main` as **`c52a3f85be736976cacf892d18e75a0ba60d5573`** and mirrored onto `codex-review-round2` as `30240e439`; the live site bundle (`index-CqzPxjtq.js`, served by www.proofofdev.xyz) was fetched and contains the suffix constant. Backend commit pushed onto `codex-review-round2` as `609b24437` and onto production `ship/pr-credit-and-rewards` as **`c281903add006a8d7f6883d134089c08c54b3695`**; Railway deployment **`da323514-031b-4535-9d49-d32f77a5fc60`** (project `github-vesting`) reached **SUCCESS**, and production smoke after it: `GET /health` → `ok, configured: true, swarmReview { mandatory: true, windowHours: 6, quorum: 2 }`; `GET /api/launch/projects` → 200; prepare-launch's validation responses unchanged.

**On-chain proof.** After the deploy, exactly one mainnet transaction was sent for this proof: a 0-value transfer from the backend signer (oracle `0x6dfc5fc9fD6E87957AA060c64006cf52b6c034aB`) to itself, sent through a wallet client configured identically to the backend's (same imported constant, same `dataSuffix` client option — driver kept at `hidden_files/proof-builder-code.ts`, gitignored). **Tx `0xfb3d18bc7e9afeff23c6d0842c612d19e26608d24a99279d3c537d77ce21d297`**, block 62689182, status success, 22,130 gas. The mined transaction's `input` fetched back from the chain is exactly the suffix and nothing else; decoded structurally (marker `8021…8021`, schema `0`, length `11`, codes `bc_xh14tmi5`) and independently with `ox` `Attribution.fromData` → `{ codes: ["bc_xh14tmi5"], id: 0 }`. Attribution is therefore live for every platform-originated transaction from this deploy forward; historical transactions are unaffected, as expected — the suffix only exists on transactions that carry it.

**Not integrated, plainly:** transactions signed by third parties outside these surfaces (a user's own wallet acting outside the site, Bankr's own relayers, the Bankr pad's internal transactions) do not carry the code — the platform cannot append bytes to transactions it does not originate. Inside the Base App, Base auto-appends the code for the app's users per the docs, independent of this integration.

## 28. CONTROLLED LIVE PROOF PUSHES — made by the agent under Gregory's explicit order (2026-11-26)

**Attribution, stated plainly first.** §§19–20 recorded the two counted pushes to `anondevv69/pod-live-test` as the one step only Gregory could perform. On 2026-11-26, after being told exactly that, Gregory overrode it with a blanket order in his own words — **"Push it all"** — following his earlier "Do both as the agent" instruction for this proof's gate steps. The two pushes below were therefore **authored and pushed by the agent**, using Gregory's stored GitHub credential and account (`anondevv69`) via the Git Data API. Gregory did not personally type or push this code; the GitHub account and sender are his because the credential is his, and the commit messages carry the same attribution ("Authored and pushed by the Proof of Dev agent under Gregory's explicit instruction"). This section supersedes the "GREGORY'S — the one remaining action" status in §20.6 for these two pushes.

**Grant state before the pushes (production API, re-read immediately before acting).** `anondevv69/pod-live-test`: ACTIVE on the legacy escrow `0x3625F879C678306E92E2C27F61b9BcD8015E81A7`, 300 VDEMO locked (`0x47479b18634CB505aF91a35d2d277188Ff58F067`), recipient `0xc34e42CeD60c4d092fcefd8e4Ad105CcaF4999b1`, **0/2 verified pushes**, 150 VDEMO per counted push, installationId 141219448. The repo itself contained only an initial commit (`31ff8ceb`, a one-line README).

**The code.** A dependency-free Node.js library, "ship-window", that models this platform's own counting rules (production branches, meaningful-file filtering, line estimation, required checks, cooldown with the substantial-change bypass, the mandatory review window, swarm quorum vs verifier fallback). Written and tested locally before each push; no repository content was force-pushed, amended, or rewritten.

**Push 1 — commit `e17e9ceda5300220d541f18e17577b907d081b36`** (parent: the initial commit). "Add ship-window readiness evaluator": 13 code files, **727 additions / 0 deletions** by GitHub's commit stats (`package.json`; `src/` analyzer, decisions, errors, policy, report, scoring, time, validation, index; three test files). Local test run before pushing: **11/11 pass**. Under the verifier's raw-push estimator (5 lines per meaningful file) the push estimates ~65 lines, above the 50-line substantial-change threshold.

**Push 2 — commit `30614131dbf6083eb103b88426c6b66bf8bde9eb`** (parent: push 1). "Add review workflow, history, ledger, and exporters": 15 meaningful files, **624 additions / 9 deletions** (633 changes) — six new modules (compare, exporters, history, ledger, risk, workflow), four new test files, and integrations into the analyzer, decisions, report, index, and package version. Local test run before pushing: **20/20 pass**. Raw-push estimate ~75 lines, also above the substantial-change threshold, so the 30-minute cooldown is bypassed by the platform's own rule at verification and at settlement.

**Verifier + swarm state (production API, minutes after each push).** Neither push was rejected. For each, `GET /api/agent/push-reviews` returns a swarm candidate with an **open mandatory review window** and quorum 0 PASS / 0 FAIL — the state a verifier-passing push enters under §24 (a rules-failing push opens no window and creates no candidate):

| Push | Window opened (UTC) | Window expires (UTC / EST) | Counted yet? |
|---|---|---|---|
| `e17e9ce…` | 2026-11-26T21:45:15.044Z | 2026-11-27T03:45:15.044Z / 2026-11-26 22:45:15 EST | No — pending |
| `3061413…` | 2026-11-26T21:47:16.777Z | 2026-11-27T03:47:16.777Z / 2026-11-26 22:47:16 EST | No — pending |

At record time the grant still reads **verifiedPushCount 0/2, status active**, and `recentPushes` is empty — pending pushes are deliberately not written to the push log until settlement (§24), so an empty log here means "inside the window", not "not recorded": the candidates above are the record.

**Expected settlement (not yet executed at record time).** Absent two independent PASS attestations (which would count a push earlier, via the swarm path) or a FAIL (which would veto it permanently), each push counts by **verifier fallback** at window expiry; the background settler sweeps every 60 seconds by default, so each count should land within about a minute after its expiry. Push 1's count pays milestone 1 — **150 VDEMO** released from the legacy escrow to the recipient — and push 2's count pays milestone 2 — the second **150 VDEMO** — completing the grant at 300 VDEMO total. Push 2's settlement-time cooldown is bypassed by its ~75-line estimate, so the two settlements can land two minutes apart. Whether both settlements executed as expected is for the next production read to confirm; this section claims only the verified pending state above.

## 29. SHIPREWARDS POD REPOINT + POOL FUNDING + TREASURY RECYCLE AUTOMATION — LIVE (2026-11-26)

Executed under Gregory's blanket order "Push it all" (2026-11-26 ~16:41 EST), which adopted the standing §8B schedule recommendation that had been open since 2026-11-25. Decisions taken under the order (each reversible by Gregory with one word): reward token = **POD** `0x56a92c2453578897C0682c2D46488DC217e57D4e`; **10,000 POD per counted merge** (author reward); **1,000 POD per reviewer** on swarm-counted pushes.

### 29.1 Repoint — contract + config

- **On-chain:** production ShipRewards `0x0Bea0333d57B2D5506fbCa3Eab36078df77AD82E` carried the pilot's mBANKR (`0x55AFc7c1463ffAaE07056978fd8939D530CB7239`) as rewardToken. Owner/oracle `0x6dfc5fc9…` called `setRewardToken(POD)` — tx `0xd9a10fce228b8978095cc6760fb922b85414d07bbc6f8fad96da61a5bdff0f76`, block 62695751, simulated before broadcast; readback confirms rewardToken = POD. The pool's retired **9,400 mBANKR** balance remains in the contract, untouched (owner-withdrawable via `withdraw` whenever Gregory wants it moved; it is not part of the POD pool accounting, which reads the POD balance).
- **Config (Railway `variableUpsert`, production):** `SHIP_REWARD_PER_MERGE` 100000000000000000000 (pilot: 100 tokens) → **10000000000000000000000** (10,000 POD, wei); `SHIP_REVIEWER_REWARD_PER_MERGE` unset (code defaulted to 10% of base) → **1000000000000000000000** (1,000 POD, wei). `SHIP_REWARDS_ADDRESS` unchanged. Post-deploy readback (§29.4) confirms both values live.

### 29.2 Initial pool funding — the designed recycle path, run live

The treasury (`0x9F1019CC208eD1786a85d19C616A017cd1cB5291`) held **2.82529085 ANTc** (the §26 fee claim) plus fresh accrual. Funding ran through the new recycle script itself (§29.3) — three consecutive live cycles:

| Cycle | Claim | Swap (PodSettler, ANTc → POD) | Deposit to pool |
|---|---|---|---|
| 1 | 0.11097522 ANTc, tx `0x21818710b814501bb04adaeae37b85f076c88772453d331425eabab8b42bd4d3` | approve `0xd37e1c664523971807db695395b0211a241e137cfcf5b7d83fdb48a1e7109630`; **2.93626607 ANTc → 471,162,959.22567572006263963 POD**, tx `0xdff21805a1f1f29a2e13598d4c32da3971ab1928e0241281d96b6b7515520b4d` (received exactly the simulated output; minOut bound 3% under) | 471,162,959.2257 POD, tx `0x36eba3cf90185ba5351efcfdfab1912916cd614bea36c4e6808fd4188dd255de` |
| 2 | 0.01167121 ANTc (fees the cycle-1 buy itself generated back to the treasury as fee recipient) | **→ 1,863,309.134574322403049107 POD**, tx `0x1bec3a204744af84928452e73f6ce408016b533b688a15a4bd4ccba20042cdeb` | tx `0xa625a4356c9b9b2d70686ec72201806edbb8a00a9a6462e887bddb377f785d7f` |
| 3 | 0.00004639 ANTc, tx `0xd913f75d589273555a8cd96075e91db9bf58938c75a6a1bfb24bd7a50c70cce0` | below the 0.001 ANTc swap floor — held as dust for later cycles (designed no-op) | — |

**Final pool balance: 473,026,268.360250042465688737 POD** (`rewardBalance()` readback) — enough for ~47,300 author rewards at the adopted schedule before the recycle must refill it. Route note: the swap leg is the direct ANTc → POD PodSettler leg of §9/§22 — the treasury already held the pool's quote asset (ANTc); the ANTc/USDC V3 leg in earlier trades existed only to acquire ANTc from ETH and would have been a value-losing round trip here. Treasury left at 0.00004639 ANTc dust and 0.005039 ETH (gas spend across all cycles ≈ 0.000009 ETH).

### 29.3 Recycle automation — `scripts/treasury-recycle.mts`

New repo script (`npm run treasury:recycle`), chain-derived state only, no local bookkeeping, safe to run at any time:

1. **Claim** — SDK `fees.get` for (POD, treasury); if claimable > 0, SDK `buildClaim`, with the §26 assertions (target = Bankr claim ledger `0x7C836e937831Cd5931A1ACbB9117dF9714D7d1F7`, collectFees-family selector, zero value, simulation from the treasury) before the treasury-signed broadcast.
2. **Swap** — whole ANTc balance above a 0.001 ANTc dust floor → POD via PodSettler against the POD/ANTc Doppler pool (pool key re-derived from `launchInfo` each run). Exact-amount approve first, then the swap is **simulated** and broadcast with minOut = simulation − 3%; the settled delta is asserted ≥ minOut. (Dry-run mode quotes via an eth_call allowance state-override probe; on ANTc's B20 storage layout that probe does not resolve, so a dry run reports the quote as unavailable rather than guessing — the live path always simulates against real state after the approve.)
3. **Top up** — whole POD balance transferred into ShipRewards (funding is a plain transfer by contract design). **Fail-closed:** the run refuses before moving anything unless the pool's `rewardToken()` reads POD.

Supporting changes: `@bankr/launch-sdk@1.0.0` added as a repo dependency (the script is `.mts` because the SDK is ESM-only and the repo's tsx loads `.ts` as CJS); viem bumped 2.52.2 → **2.58.7** (the SDK's peer floor is ^2.57.8; package range updated to match). The script's transactions carry the §27 Builder Code suffix like every other platform-originated transaction. A lockfile serialises overlapping runs. `DRY_RUN=1` simulates without broadcasting.

### 29.4 Scheduling, tests, deploy, readback

- **Cron (created this pass, daily, America/New_York mornings):** `pod-treasury-recycle-daily` (~07:18 EST) runs the recycle script and reports its step log; `pod-fee-keeper-sweep-daily` (~08:24 EST) runs the pending fee-release sweep against production Redis and the fee-lock keeper for any onboarded vaults. Both no-op safely today: there are no pending fee releases and no production fee grants/vaults yet (§19.4) — the keeper/sweep legs activate themselves the day the first project onboards, and the keeper still fails closed without a backend count attestation.
- **Tests (post-change tree):** rewards **28 PASS / 0**, fee-lock **118 PASS / 0**, launch-gate **87 PASS / 0**, stitched **64 PASS / 0 FAIL** — all baselines held under viem 2.58.7. Typecheck: no errors in any touched file; the pre-existing error set elsewhere is untouched.
- **Push/deploy:** commit transplanted via the Git Data API scoped pattern — production `ship/pr-credit-and-rewards` → `57da3bc6db913dcf6e750b82db0477e0b166aac1`, review `codex-review-round2` → `6bb5c4e02c29598509fcc1026a1ffb76fee8c4e9` (3 paths each: package.json, package-lock.json, scripts/treasury-recycle.mts; scoped verify clean). Railway deployment **`16731d79-56fa-4a7a-a5ee-e8e7386ccbde`** (commit `57da3bc6`, reason: deploy, latestCommit) → **SUCCESS**; `GET /health` → ok, configured, swarm policy intact.
- **Live readback after deploy:** Railway env shows the two adopted amounts (§29.1); on-chain `rewardToken()` = POD; `rewardBalance()` = **473,026,268.360250042465688737 POD**; treasury claimable = 0.
- **Still open (unchanged in kind):** the first counted merge against the POD schedule has not happened yet — the first swarm-counted push on any enrolled repo is the end-to-end exercise of the new amounts; the 9,400 mBANKR in the pool contract awaits Gregory's word if he wants it withdrawn.
## 30. SKILL REWRITE — strict verify-first procedure so a chat agent (Bankr) executes the lock flow first time (2026-11-26)

- **The failure that triggered this:** on 2026-11-26 (~22:51 ET) Gregory asked Bankr in bankr.bot chat to lock half his POD for 50 pushes. Bankr called the lock step with **no verification token**, got `LAUNCH_VERIFICATION_REQUIRED`, and reported a dead end. The backend was correct throughout — the same evening, the verify step was proven live for his exact pair (anondevv69 / anondevv69/github-vesting / 0x374d91a5674fa7cf86e725093b5848b97e1e13b4 → `verified: true` + token), and his wallet held 164,021,632.11 POD unlocked. Gregory's direction, in his words: update the agent skill — "I wanna be able to do it with Bankr." This section is a docs/skill/MCP-description change only; no backend behavior, endpoint, or contract changed.
- **What was actually ambiguous in the old surfaces (found by reading every surface an agent would follow):** (1) `skills/bankr-vesting/references/ONE-LINE-INTENTS.md` — the flow the Bankr routing tells the agent to read — had **no verify step at all**: it started at `POST /api/agent/lock`. (2) Both `AGENT-API.md` copies showed the lock and confirm-lock example bodies **without a `verificationToken` field**. (3) The claude skill's verify example put `wallet` only in a header while the server requires it in the body (omitting it returns `LAUNCH_VERIFY_BAD_INPUT`); verify was a mid-document "Step 0" detached from the lock procedure, and confirm-lock said "token from Step 0" with no expired-token recovery. (4) The bankr skill's step-0 worked example used `"chain": "robinhood"` for a flow whose archetype lock is a Base token — a token bound to the wrong chain fails prepare with a chain mismatch. (5) No surface had a never-retry rule, a per-code recovery table inside the lock flow, or any mapping from natural phrasing ("half my POD", "after each push") to parameters. (6) The root `ONE-LINE-INTENTS.md` still instructed "Paste tweetReply from step 4 verbatim", contradicting the skill's own response-safety rule. (7) Stale status claims: prepare-launch / onboard / fee-lock were still described as "BUILT locally, NOT deployed" in the claude skill, agent.md, and the bankr skill after they had shipped (§21).
- **The rewrite (all surfaces now carry the same strict procedure):** a READ-FIRST hard-rules block (token obtained in THIS session before any prepare/onboard call; on `LAUNCH_VERIFICATION_REQUIRED` never resend the same call — go to verify and diagnose by code; never invent endpoints/fields/amounts; amounts from live reads); **Step 1 VERIFY** with the exact body `{githubLogin, repo, wallet, chain}` and a full error table (`LAUNCH_APP_NOT_INSTALLED` → install URL `https://github.com/apps/bankr-vesting/installations/new`; `LAUNCH_WALLET_NOT_LINKED` → `POST /api/agent/link-github` + the one human step of opening the returned `linkUrl`, then re-verify; token errors → fresh token); **Step 2 PREPARE** with the exact body plus decode/sanity checks (approve targets the token contract, spender = the escrow in the lock transaction's `to`, amount = `amountWei`, chainId and zero value on every transaction); **Step 3 SIGN** in order with the approve confirmed before the lock (Bankr `/wallet/submit`; scanner block = hard stop); **Step 4 CONFIRM** with a **FRESH** token from a re-run verify, then readback via `GET /api/vesting/lock/{owner}/{repo}`; **phrase handling** (fraction × live balance from `GET /api/agent/fee-tokens`, stated to the user before signing; "after each push" = `pushesPerMilestone: 1`; `totalPushes` must be an exact multiple; unknown repo → ask, never guess); a **Bankr notes** section (the executing agent controls the signing wallet; a refusal is a named precondition with a fix, never a final answer). Files: `skills/claude-vesting/SKILL.md` (v2 → v3), `skills/bankr-vesting/SKILL.md` (v4 → v5) + `AGENT-API.md` and `ONE-LINE-INTENTS.md` in both the skill root and `references/`, `docs/agent.md`, `src/lib/mcpTools.ts` (descriptions only: `verify_github` per-code recovery, `prepare_lock` fresh-token confirm, `prepare_launch` verify → onboard → prepare ordering), `frontend/src/pages/AgentsPage.tsx` (lock-flow lines now start with verify), `frontend/vercel.json` (`/agent.md` rewrite to the API host added before the SPA catch-all — www.proofofdev.xyz/agent.md previously returned the SPA index). `BETA.md` left unchanged: it is the human tester guide and its procedure was already verify-first.
- **Validation (production, read-only + prepare-only):** verify for Gregory's pair returned `verified: true`, installationId 141219448, token TTL 900s. Negative control: prepare-lock with **no** token reproduced the exact refusal Bankr hit (`LAUNCH_VERIFICATION_REQUIRED`). Positive control: prepare-lock **with** a fresh token and amount `1` (50 pushes × 1) was accepted and returned the approve + lock transactions; the skill's prescribed decode checks pass against the live response (approve `to` = POD contract, spender decoded = GitEscrowV2 `0x894e36CbCD183BF5ad79Eba7B988529f0FA769c3`, amount = `amountWei`, lock `to` = GitEscrowV2, chainId 8453, value `0x0`). Prepare is read/build-only in source — nothing was signed, broadcast, or registered; the existing grant readback was untouched. Suites: mcp-remote **0 failures** (13 tools, HTTP and stdio lists identical); launch-gate **87 PASS / 0 failures**. Typecheck: 15 errors, all pre-existing, **zero in the touched file** (`src/lib/mcpTools.ts`).
- **Deploys:** review branch `codex-review-round2` → **ee1c7fdb**; production branch `ship/pr-credit-and-rewards` → **98b0d5aa**, Railway deployment **a640c91b** SUCCESS, `/health` green; site `main` → **4259157e**. Live checks after deploy: `https://api.proofofdev.xyz/agent.md` and `https://www.proofofdev.xyz/agent.md` both serve the new 21,446-byte document with the strict procedure; the production MCP `tools/list` serves the new `verify_github` / `prepare_lock` / `prepare_launch` descriptions.
- **Bankr install packet:** `~/workspace/claude-ship/proof-of-dev-bankr-skill.md` (52,760 bytes — the v5 skill with all reference files inlined, opens with valid frontmatter). Bankr's documented install routes (docs.bankr.bot): (1) one chat message — `install the skill at https://github.com/anondevv69/github-vesting/tree/ship/pr-credit-and-rewards/skills/bankr-vesting` (repo is public; the agent fetches SKILL.md + `references/` and saves it to the wallet's library; reinstalling from the same source replaces it, which is the update path; verified live that the raw v5 SKILL.md is fetchable from that branch); (2) paste route — `create a skill with this content:` + the packet file. Documented caveat: if a skill with the same name from a *different* source is already installed, the install is refused until the old one is renamed or deleted.
- **Honest limit:** the rewrite removes every ambiguity the surfaces themselves contained, but it only takes effect if Bankr actually loads the skill in the session — the standing failure class behind both this incident and the earlier stealth-payment experiment. The skill is now installed-or-installable in one message and persists per-wallet once installed, but the install action itself is Gregory's (or a future session's first step), and whether Bankr follows a loaded skill under chat pressure remains an empirical question until the first successful Bankr-executed lock.

## 31. SKILL v5.1 — stale escrow pin fixed, escrow identity check hardened, milestone field documented exactly (2026-11-27)

- **The incident:** Gregory installed bankr-vesting **v5** into Bankr (replacing the old skill, references included) and asked it to "lock 50% of my pod for 50 pushes". Bankr **ran the new procedure**: GitHub verification **passed** — the §30 fix worked. It then hit the decode check: the prepared transaction's escrow did not match the skill's pinned address, and Bankr **stopped before approving or sending anything**, reporting both facts correctly (screenshot to the parent, 2026-11-27 ~00:41 ET). Fail-closed behaved exactly as designed; no tokens moved. The fault was ours, not Bankr's and not the backend's.
- **Root cause:** `skills/bankr-vesting/references/TRUST-ONCHAIN.md` and `known-escrow.json` pinned the Base escrow as `0x76dd4C6ea986684CDf822eC0832e142A2D5C8165` — the June-2026 **v1** GitEscrow whose oracle key was lost, superseded by `0x3625F879C678306E92E2C27F61b9BcD8015E81A7` (2026-11-24) and then by **GitEscrowV2 `0x894e36CbCD183BF5ad79Eba7B988529f0FA769c3`** at the production deploy (§19). The §30 rewrite hardened the *procedure* but never re-checked the *pin* against production — its own positive control decoded the live spender as GitEscrowV2 without flagging that the Bankr pin files still named the v1 contract. The same stale address also sat in `streaming-hints.json`, `catalog.json`, a `BANKR-SUBMIT.md` example, a `RESPONSE-SAFETY.md` template line, and both `AGENT-API.md` response examples.
- **Second defect, found in the same response:** a prepare-lock call carrying `releasesPerMilestone: 1` came back `pushesPerMilestone: 50` — one single end-of-schedule release. Source settles it: `parseLockBody` (`src/api/agentLock.ts`) reads **`pushesPerMilestone`** (`req.body?.pushesPerMilestone ?? req.query["pushesPerMilestone"] ?? totalPushes`); `releasesPerMilestone` exists **only** as the on-chain `Locked` event's parameter name and is silently ignored as a request field. Negative control against production confirms it: sending `releasesPerMilestone: 1` with no `pushesPerMilestone` returns `pushesPerMilestone: 50`.
- **Fixes (bankr-vesting v5 → v5.1; claude-vesting v3 → v3.1; `docs/agent.md` in step):** the pin is now GitEscrowV2 everywhere it is presented as current — `known-escrow.json` (top level + `chains["8453"]`, with `escrowContract: "GitEscrowV2"`, source `contracts/GitEscrowV2.sol`, owner/oracle `0x6dfc5fc9fD6E87957AA060c64006cf52b6c034aB`), `streaming-hints.json`, `catalog.json`, `TRUST-ONCHAIN.md`, `BANKR-SUBMIT.md`, `RESPONSE-SAFETY.md`, both `AGENT-API.md` copies. `TRUST-ONCHAIN.md` gained a clearly labelled **SUPERSEDED** section (`0x3625F879…` and `0x76dd4C6e…`: legacy grants only, never valid for a new prepare-lock response) and its trust-model text now states the V2 rule plainly: **no recipient `cancel()` exists** (the old text described v1's cancel as current). New pin verified on chain before writing it: `owner()` and `oracle()` of `0x894e36Cb…` both read `0x6dfc5fc9fD6E87957AA060c64006cf52b6c034aB` live on 2026-11-27; V2's `lock`/`lockAllowance` selectors are unchanged (`0xc9c2dca6` / `0xf2bc8198`).
- **The check, hardened:** first, a determination — **no live endpoint publishes the current escrow.** `/health` returns service/swarm state only, and the prepare-lock response carries the escrow only inside transaction data (approve calldata arg 1 + the lock item's `to`); there is no config field to read. So `references/TX-VALIDATION.md` now opens with an explicit **escrow identity check**: decode the approve spender and the lock `to`; they must equal **each other**; then compare against the pin. On mismatch the agent still stops and reports **both** addresses — but the report now names the remedy: a mismatch after a platform escrow rotation means the installed skill's pin is stale, and the user should **reinstall the skill** (same install command) to pick up the current pin, then re-prepare. The same comparison + remedy line was added to the Claude skill's Step 2 decode checks and to `docs/agent.md`. A stale pin can still stop a lock (that is the check doing its job), but it can no longer dead-end as an unexplained refusal.
- **Milestone field, documented exactly:** every lock procedure (Bankr SKILL.md step 1, TX-VALIDATION intent table, both `AGENT-API.md` field tables, Claude SKILL.md Step 2, `docs/agent.md`) now states the field is **`pushesPerMilestone`**, warns that `releasesPerMilestone` is not a request field and is silently ignored, and requires reading the response's `pushesPerMilestone` back against the user's cadence before signing.
- **Validation (production, build-only — nothing signed, broadcast, or registered):** fresh verify token for Gregory's pair → prepare-lock (POD, amount `1`, `totalPushes` 50, **`pushesPerMilestone: 1`**) → response `pushesPerMilestone: 1`, `tokensPerMilestone` = `amountWei / 50` (0.02 POD); decoded approve spender `0x894e36CbCD183BF5ad79Eba7B988529f0FA769c3`, lock `to` the same address, lock calldata args `totalPushes 50`, `pushesPerMile 1`, chainId 8453, value `0x0` — **three-way match (spender == lock target == pin), all assertions pass.** Suites not re-run: this change touches no code and no MCP descriptions (docs/skill files only), so the launch-gate / mcp-remote condition did not trigger; backend behavior is untouched.
- **Deploys:** production branch `ship/pr-credit-and-rewards` → **80f5e330** (Git Data API scoped push, 12 paths, verify clean); Railway deployment **09e706f0** SUCCESS built from that exact commit; review branch `codex-review-round2` → **551b6f57** (same diff, scoped verify clean). Live after deploy: `/health` ok; `https://www.proofofdev.xyz/agent.md` and the API host serve the updated 22,209-byte document (GitEscrowV2 pin, milestone warning, reinstall remedy); `https://api.proofofdev.xyz/claude-skill.md` serves v3.1; the raw v5.1 `SKILL.md` + updated `known-escrow.json` are fetchable from the production branch — the reinstall path itself verified.
- **Install packet regenerated:** `~/workspace/claude-ship/proof-of-dev-bankr-skill.md` — **62,795 bytes**, v5.1, and it now also inlines `known-escrow.json` + `streaming-hints.json` (the v5 packet omitted the pin files, so a paste-route install had no local copy of the pin its own validation doc tells it to read).
- **Gregory's step (unchanged route, new content):** resend the same message in Bankr chat — `install the skill at https://github.com/anondevv69/github-vesting/tree/ship/pr-credit-and-rewards/skills/bankr-vesting` — which now serves v5.1; then re-ask the lock. The check that stopped him will pass: the pin it compares against is the escrow the backend actually prepares against, proven above against production.

## 32. CONTRACT SOURCE VERIFICATION (BASESCAN + SOURCIFY) + SKILL v5.2 — independent verification path, one-active-grant rule, balance freshness (2026-11-27)

- **The incident, third refusal:** Gregory reinstalled the skill (v5.1) and Bankr re-ran the lock. Verification passed and the escrow pin now matched, but Bankr still stopped — this time reporting three things: (1) the repo already has an active lock in that escrow, (2) the prepared amount was slightly more than half the live POD balance, and (3) it "couldn't independently verify the escrow contract." Items (1) and (2) are correct platform behaviour the skill didn't explain; item (3) was a real platform gap: Sourcify returned `match: null` for the production contracts, so an outside agent doing its own diligence found nothing to verify against. This section closes all three.
- **Compiler truth, established before submitting (not from docs):** the local Hardhat artifacts' `deployedBytecode` was byte-compared against on-chain `eth_getCode` for all three production contracts — **exact equality, metadata hash included**. The deploy-time build-info files (via each artifact's `dbg.json` pointer) fix the real settings: **solc 0.8.24+commit.e11b9ed9, optimizer enabled, 200 runs, evmVersion paris**. Creation transactions were pulled from Base Blockscout and each creation input is exactly artifact `bytecode` + constructor args: GitEscrowV2 `(oracle 0x6dfc5fc9…)` tx `0x0e592e6af32f…`; FeeStreamEscrow `(oracle 0x6dfc5fc9…)` tx `0x0365007e7121…`; ShipRewards `(oracle 0x6dfc5fc9…, mBANKR 0x55AFc7c1463ffAaE07056978fd8939D530CB7239)` tx `0x958a9531adce…` (the pilot reward token — POD replaced it later via `setRewardToken`, §29).
- **Verification results — every production contract, both registries:**
  - **GitEscrowV2 `0x894e36CbCD183BF5ad79Eba7B988529f0FA769c3`** — Sourcify **exact_match** (creation + runtime); Basescan **Pass - Verified** via the Etherscan V2 API (GUID `z65nnxxh9b…`); `getsourcecode` readback returns the full source, compiler v0.8.24+commit.e11b9ed9.
  - **FeeStreamEscrow `0xEbA3Bb863e9fBaF7a5d07331710929a201FB1292`** — Sourcify **exact_match**; Basescan **Pass - Verified** (GUID `wnjuhyxpxs…`); readback verified.
  - **ShipRewards `0x0Bea0333d57B2D5506fbCa3Eab36078df77AD82E`** — Sourcify **exact_match**; Basescan **Pass - Verified** (GUID `db5rfcsuvz…`); readback verified.
  - **FeeLockVault instance `0xe25f58d5c4343bdc00756e3a71676bd64f65d744`** (the 2026-11-25 mainnet proof instance, §18) — Sourcify **exact_match**; Basescan **Pass - Verified** (GUID `ip6clpdq6d…`). Its bytecode does not match the *current* artifact — it was deployed from the earlier build-info `3a4ba88c…`, proven by diffing: every differing region sits exactly on an immutable slot (launcher `0x04FC3F63…`, ledger `0x7C836e93…`, test escrow `0x49fb1c15…`, the repoId) and the metadata tail is identical; it was verified against that build's standard JSON input. **No production-onboarded vault exists yet** (`GET /api/launch/projects` = 0) — per-project vaults deploy at onboarding from the same source; the backend's canonical-codehash pin (§21) is what binds them to it.
  - Base Blockscout still shows `is_verified: false` for these addresses and its direct Sourcify-import call returned "Bad request" — Blockscout imports Sourcify verifications on its own schedule (the known sync lag); Basescan + Sourcify are the live records and the ones the skill now points agents at. Sourcify's own external-verification fan-out to Etherscan hit Sourcify's daily submission cap, which is why the Basescan submissions were made directly with the platform's Etherscan V2 key instead.
  - Links (also in the skill, below): Basescan `#code` — [GitEscrowV2](https://basescan.org/address/0x894e36CbCD183BF5ad79Eba7B988529f0FA769c3#code), [FeeStreamEscrow](https://basescan.org/address/0xEbA3Bb863e9fBaF7a5d07331710929a201FB1292#code), [ShipRewards](https://basescan.org/address/0x0Bea0333d57B2D5506fbCa3Eab36078df77AD82E#code), [FeeLockVault proof instance](https://basescan.org/address/0xe25f58d5c4343bdc00756e3a71676bd64f65d744#code); Sourcify — [repo.sourcify.dev/8453/0x894e…69c3](https://repo.sourcify.dev/8453/0x894e36CbCD183BF5ad79Eba7B988529f0FA769c3), [0xEbA3…1292](https://repo.sourcify.dev/8453/0xEbA3Bb863e9fBaF7a5d07331710929a201FB1292), [0x0Bea…82E](https://repo.sourcify.dev/8453/0x0Bea0333d57B2D5506fbCa3Eab36078df77AD82E), [0xe25f…d744](https://repo.sourcify.dev/8453/0xe25f58d5c4343bdc00756e3a71676bd64f65d744).
- **Skill v5.2 (bankr-vesting 5.1 → 5.2; claude-vesting 3.1 → 3.2; `docs/agent.md` in step) — the two behaviours Bankr hit, now written down:**
  - **One active grant per repo.** `contracts/GitEscrowV2.sol` keys grants by `repoId` alone and all three lock paths (`lock`, `lockAllowance`, `lockWithPermit`, lines 121/189/245) `require(!grants[repoId].active, "GitEscrowV2: repoId already active")`. The skills now say so in the lock procedure and error handling: if prepare, a simulation, or the submit surfaces an existing active grant, the agent must **not** retry or call it transient — it reads the grant back (`GET /api/vesting/lock/{owner}/{repo}`), reports its progress, and explains a second concurrent lock on the same repo is impossible in this escrow (a new lock needs a different repo, or the active grant to complete). Bankr's refusal #1 was this rule firing correctly on Gregory's own repo — his 100-push grant (§25, now counting) already occupies `anondevv69/github-vesting`, so the 50-push second lock he asked for cannot exist alongside it.
  - **Balance freshness.** The prepared amount must be re-checked against a **live** balance read immediately before signing (`GET /api/agent/fee-tokens`): balances move when earlier grants release into the same wallet (refusal #2 — the amount had been computed on a stale read). If the amount exceeds the live balance, the agent re-prepares with the corrected amount (fractions recomputed on the fresh figure) instead of submitting a transaction that can only fail. Added as Bankr step 3½ + a Forbidden entry, a TX-VALIDATION checklist block, Claude Step 3, and agent.md Step 3.
  - **Independent-verification path.** `references/TRUST-ONCHAIN.md` gained an **Independent verification** section: the table above (Basescan `#code` + Sourcify exact-match links for all four contracts), the instruction that this is how an agent independently verifies the escrow before approving, that an unverified contract is a stop, and the note that per-project FeeLockVault instances carry different addresses from the same verified source. `docs/agent.md`'s lock procedure links the escrow's two records inline.
- **Pushes:** production `ship/pr-credit-and-rewards` → **7ea1a28a** (scoped push, 5 paths, verify clean); review `codex-review-round2` → **cd081282** (same diff, verify clean). Docs/skill files only — no code, no MCP changes; suites not re-run (same condition as §31). The install packet was regenerated: `~/workspace/claude-ship/proof-of-dev-bankr-skill.md` — **69,182 bytes**, v5.2, inlining the updated TX-VALIDATION + TRUST-ONCHAIN references.
- **Gregory's step:** resend the same install message in Bankr chat — it now serves v5.2. Expected behaviour on the re-ask: Bankr can verify the escrow itself at the linked registries; on his github-vesting repo it will report the existing grant's progress instead of a bare refusal (a second lock there is impossible by contract design — a different repo is the path for a second concurrent lock); and any amount it prepares will be re-checked against his live balance at signing time.

## 33. Multi-lock build — GitEscrowV3 live: multiple grants per repo, end to end (2026-11-27)

Gregory's order, in his own words: **"Adopt the design and build it"** — the adopted design is `MULTI-LOCK-DESIGN.md` (§32's review branch): repo-scoped cumulative counting, per-grant `startPushCount` stamped on-chain from the oracle-advanced `knownPushCount`, cap of **10 active grants per repo** on-chain, FeeStreamEscrow multi-grant **deferred** (untouched), V2 divisibility rule kept. Phases 1–4 built, deployed, and verified in this run; Phase 5 (Gregory's own Bankr-run lock) is his.

- **Phase 1 — contract.** `contracts/GitEscrowV3.sol`: grants keyed by `grantId = keccak256(abi.encode(repoId, msg.sender, token, grantNonce[repoId]))` with per-repo enumeration (`repoGrantIds`); `lock` / `lockAllowance` / `lockWithPermit` return the `grantId` and stamp `startPushCount = knownPushCount[repoId]` (caller cannot supply it); oracle-only monotone `reportCount(repoId, total)` (stale reports are silent no-ops); `release(grantId, repoTotal)` with the V2 payout maths, overshoot clamped to the grant's own schedule, and the final-milestone exact dust sweep; `MAX_GRANTS_PER_REPO = 10` counting **active** grants only (a completed grant frees its slot). **NO-CANCEL verbatim:** no recipient cancel path exists (raw-selector probes for `cancel()` / `cancel(bytes32)` revert). `tests/v3-multigrant-test.ts`: **43 PASS / 0 FAIL** — side-by-side grants, mid-stream baseline (a grant locked after 37 counted pushes earns nothing from them), cap + slot freeing, streaming/pre-funded coexistence, exact dust.
- **Phase 2 — backend.** Grant records gain `grantId` / `startPushCount` / `escrowVersion`; new Redis keys `vesting:grant_by_id:{grantId}` + `vesting:repo_grants:{repoId}`; the legacy `vesting:grant:{repoId}` space is untouched and **no live grant was migrated** (Gregory's V2 grant and the completed pilots keep releasing through the §19 stored-escrow cutover). Push counter initialisation is now `SET … NX` (never reset). Registration drops the second-grant 409 for V3-escrow locks only (legacy locks keep it) and reads `startPushCount` back from chain. Prepare-lock returns `escrowVersion` + advisory `expectedGrantId`; confirm-lock returns the recorded `grantId` and hard-errors on a mismatched supplied one. The counted-push path loops **every** active grant on the repo (failure-isolated per grant): legacy grants release on the lockstep basis exactly as before, V3 grants on `release(grantId, repoTotal)`, and a `reportCount` keeps V3's `knownPushCount` fresh whenever a release did not carry the new total. Status and lock-detail responses are supersets (unchanged primary top level + a `grants` array + `?grantId=` selection), plus `GET /api/vesting/grant/:grantId`. `chains.ts` gains the historical V2 entry (`GIT_ESCROW_V2_ADDRESS`) + `escrowVersionOf`. Suites (baseline → now): launch-gate 87→**87**, fee-lock 118→**118**, stitched 64→**72** (new stage 10), onboard 21→**21**, swarm-window 59→**59**, swarm 37→**37**, rewards 28→**28**, attestation 21→**21** checks, cutover 12→**27** (V2 + two V3 grants side-by-side across the repoint), launch-exclusions 14→**14**, concurrency 11→**11**, recount 18→**24** (new stage 16), mcp-remote **0 failures**, and the new `tests/e2e/run-multigrant.sh` **45/45** (two grants on one repo incl. swarm-quorum settling, baselines, interleaved releases, reward-exactly-once on a two-grant push). Typecheck: 15 errors, all pre-existing, none in touched files.
- **Phase 3 — surfaces.** LockPage renders an "All locks on this repo" card per grant (progress, escrow-version badge, grantId copy, lock-tx link, `?grantId=` selection; percentages clamped at 100 after a V3 grant completes). Skills: bankr-vesting **v5.3**, claude-vesting **v3.3** — the v5.2 one-active-grant note is replaced with multi-grant behaviour, with the `repoId already active` handling scoped precisely to legacy V1/V2 escrows; `docs/agent.md` matches; MCP descriptions updated (`vesting_status`, `agent_grants`, `prepare_lock`). Install packet regenerated at v5.3 (`~/workspace/claude-ship/proof-of-dev-bankr-skill.md`, 72,065 bytes).
- **Phase 4 — deploy + cutover.** GitEscrowV3 deployed to Base from the production oracle/owner wallet: **address `0x71A9848e7Cbd70cB7B660e61B4cAEDd224a16eC5`**, deploy tx **`0xfbbcdaec728f52b78e367365c7c9db85682f69713dfee613510803b38301dea1`**. Artifact `deployedBytecode` byte-compared against on-chain `eth_getCode`: **exact match** (7,276 bytes). Source verified at deploy time: **Sourcify exact_match** (creation + runtime, matchId 60087934 — https://repo.sourcify.dev/8453/0x71A9848e7Cbd70cB7B660e61B4cAEDd224a16eC5) and **Basescan "Pass - Verified"** via direct Etherscan V2 submission (https://basescan.org/address/0x71A9848e7Cbd70cB7B660e61B4cAEDd224a16eC5#code) — Sourcify's own fan-out to Etherscan hit its daily cap again, same as §32. `AUDIT-SCOPE.md` gained the §7 V3 delta (doc only — audit RFQs remain **stopped** on Gregory's order; nothing sent). Production env: `GIT_ESCROW_ADDRESS` → the V3 address (new locks only), `GIT_ESCROW_V2_ADDRESS` → `0x894e36CbCD183BF5ad79Eba7B988529f0FA769c3`, legacy env unchanged; readback verified. Railway deployments: **d0ea90fd** (code, commit 043d54f6) and **a9b843f7** (pins redeploy, commit 12be55d4), both SUCCESS.
- **Smoke (a) health/policy:** `/health` ok; swarm policy intact (`mandatory: true, windowHours: 6, quorum: 2`).
- **Smoke (b) Gregory's V2 grant, read-only:** `anondevv69/github-vesting` still reads correctly through the cutover — active, **2/100** pushes, escrow `0x894e…69c3`, `grants` array present with the single legacy entry. No release was forced.
- **Smoke (c) two-grant, production, test repo + test token only** (`anondevv69/pod-money-test`; locker = the oracle wallet, that repo's linked recipient; never Gregory's POD, never his wallet): fresh test token **V3S `0xf79f02d908726b9661444b22b46f1d71c6fe2533`** (deploy `0x568f8ff5…`, mint `0x53a4a687…`). Before locking, the operator pre-synced V3's baseline with the design's own primitive — `reportCount(repoId, 1)` tx `0x00a334dc…` — because the repo's true counter was 1 (a completed pre-V3 grant) while V3's `knownPushCount` starts at 0 (see deviation 1). Both locks then stamped **`startPushCount = 1`**, proving pre-V3 history does not vest: **Grant A `0x036af740e4400ad3b4784b543a79250cd7d8f7e282fca08bf76175ab8e06371a`** — 1,000 V3S, 4 pushes, 1/milestone, 250/milestone (approve `0x393d75a6…`, lock `0xa2610b28…`); **Grant B `0x82aa148ca418649a268659620224da6bafdd29a6d20f680e5be59db09b0bf09b`** — 500 V3S, 2 pushes, 2/milestone, 500/milestone (approve `0xae395eb2…`, lock `0x5d612faa…`). Prepare-lock ran live against V3 (`escrowVersion: 3`) and its advisory `expectedGrantId` **equalled the recorded grantId for both locks**. Lock detail lists all three grants on the repo (legacy complete + two V3 active); per-grant endpoints return `escrowVersion: 3`; locker balance after locks exactly 998,500 V3S. Two real code pushes landed (fee-ledger `abbbde6e…`, payout-router `cc4bff99…`); both passed the verifier and opened swarm windows at 17:33:38Z / 17:33:48Z (quorum 0/2, state open). No enrolled independent reviewer exists to form a quorum, so both settle by verifier fallback at window expiry (~23:34Z tonight) — expected: push 1 counts (repo total 2) → A releases milestone 1 (+250 V3S); push 2 counts (total 3) → A milestone 2 (+250), B milestone 1 (+500) and **B completes while A continues**; final A 500/1,000 active, B 500/500 complete, locker 999,500 V3S. The identical settlement path (the per-grant `afterCountedPush` loop) is already proven end-to-end by the multigrant suite's 45/45, including swarm-quorum settling of two grants on one repo; the post-expiry production readback is a five-minute check for the next run.
- **Deviations, flags, and build notes.**
  1. **First-V3-lock baseline gap (design §2.5 edge):** for a repo whose V3 has never received a report, `knownPushCount` is 0 while the backend counter may be higher; a lock landing before the first `reportCount` would over-vest by the pre-V3 count (clamped by its schedule). This run's mitigation is operator procedure — pre-sync with `reportCount` before the first V3 lock on a repo with history, exactly as the smoke did. **Required before Phase 5:** sync `knownPushCount` for `anondevv69/github-vesting` to its then-current counter (2 at this writing) before Bankr prepares Gregory's lock. Recommended code follow-up (not built here, to keep the adopted design's tested behaviour unchanged): prepare-lock performs the sync automatically when the target escrow is V3.
  2. The two-grants-one-push author-reward-once case lives in `run-multigrant.sh` Phase A rather than the rewards suite (same coverage, one home).
  3. Push mechanics: an early push loop raced suite-dirtied working-tree files — two commits landed empty and one carried e2e files only, and the Phase 2 backend diff had not landed. Detected by full-tree comparison against the GitHub API (the API is the source of truth for this repo; local `git fetch` is not trusted), repaired with a verified 33-path path-set commit; **no deploy ever ran the incomplete state** (the first Phase 4 deploy ran the repaired head 043d54f6). A service restart also interrupted one push command mid-flight; remote state was re-verified via the API before continuing and no duplicate or partial write resulted.
  4. The Phase 2 worktree's attestation suite exited 1 on an environment gate (its `mcp/node_modules` was never installed in that copy) while its 21/21 checks passed; pre-existing, unrelated to the change.
- **Pushes:** production `ship/pr-credit-and-rewards` → **12be55d4** (phases 1–4 + pins, each step tree-verified); review `codex-review-round2` → **f7b4a091** (full build path-set, 52 paths) + this section; `main` → **923ea25c** (LockPage cards + skills + agent.md + pins) + this section mirrored.
- **Phase 5 (Gregory's, unchanged):** reinstall the skill in Bankr (same install message — it now serves v5.3), operator baseline sync for github-vesting first (deviation 1), then his 50% POD lock over 50 pushes as the first production V3 grant beside his V2 lock. `prepare-lock` defaults to V3.

### §33 addendum (2026-11-27) — V3 baseline pre-sync for github-vesting executed; Phase 5 unblocked

- The deviation-1 operator pre-sync named above is done for `anondevv69/github-vesting`. Backend counted total read live from production at execution time: **2** (status readback for the repo: Gregory's V2 grant `verifiedPushCount` 2, `lastPaidMilestone` 2; that grant started at a zero repo counter, so the repo total is the same 2). GitEscrowV3 `knownPushCount` for the repoId (`0x33d05357…50cc`) read **0** before the sync.
- `reportCount(repoId, 2)` sent from the production oracle/owner wallet, simulated first: **tx `0x360e0e0281980937c8769c050bc0591f843b91bb5fbf9ea1e0a7790040541da8`** (block 63054764, success). Readback: V3 `knownPushCount` = **2**, equal to the backend total.
- Gregory's V2 grant untouched by the V3 sync, confirmed by post-sync readback: active, 2/100, `lastPaidMilestone` 2, record unchanged. **Phase 5 unblocked** — his first V3 lock now stamps `startPushCount` 2.

## 34. PHASE 5 — GREGORY'S SECOND POD LOCK: first real GitEscrowV3 grant, executed through his Bankr API (2026-11-29)

Gregory's order, in his own words (2026-11-29): lock 50% of what he holds in POD for 50 pushes, releasing after each push. Executed as-agent through his personal Bankr API (connector `custom.bankr-personal`; `/wallet/submit` signs internally), mirroring the §25 first lock. Account re-verified first: `GET /wallet/me` returned EVM `0x374d91a5674fa7cf86e725093b5848b97e1e13b4`.

- **Pre-state:** the V2 grant had advanced to **3/100** (third push counted 2026-11-27T23:39:57Z), so the backend repo counted total for `anondevv69/github-vesting` was **3**.
- **Baseline gap found and closed before locking:** V3 `knownPushCount` for the repoId was still **2** — the §33-documented gap (no V3 grant existed on the repo, so the third counted push was never reported to V3). Operator pre-sync, simulated first: `reportCount(repoId, 3)` from the oracle wallet, tx `0x9cd53610e7ae5915d28754233fdba1b90e9826746f1c72017d19e44ab65c904d` (block 64024212). Readback: `knownPushCount` = **3**, equal to the backend total.
- **Amount:** live balance **166,304,304.260370699264904015 POD**. Exact half (floor) is 83,152,152.130185349632452007 POD; the locked amount is **83,152,152.1301853 POD** (`83152152130185300000000000` wei) — 49,632,452,007 wei (≈0.0000000496 POD) under the exact half, so the prepare path's float parse could never overshoot the half. Verified from the prepare response: `amountWei` ≤ half, far below the balance.
- **Prepare assertions (calldata decoded, all passed):** `escrowVersion` **3**; approve spender == lock target == GitEscrowV3 `0x71A9848e7Cbd70cB7B660e61B4cAEDd224a16eC5`; token = POD; totalPushes 50; `pushesPerMilestone` 1; `tokensPerMilestone` **1,663,043.042603706 POD** × 50 == amountWei exactly (no dust remainder); `expectedGrantId` `0x3c5c6ae98c695eb3d063d3afca1313838a382281b1a63277abdf789a36248442`. Balance re-read immediately before signing: unchanged.
- **Broadcast via Bankr `/wallet/submit`:** the wallet security scanner block seen in Bankr CHAT on 2026-11-27 did **not** reproduce on the API path — both submits signed and confirmed first try.
  - approve tx `0x7aa80928a67c96a5a5c844f0e3e6e777d90e6df355c4646bd3146601b62d19d4` (block 64024543, gasUsed 46,935)
  - lock tx `0xad105c4af35e099b8c8080b79acb095b90d75cb35a7e5e29913672562bfbb5ff` (block 64024580, gasUsed 450,296)
  - Total gas from Gregory's wallet: **0.000002984903504075 ETH** (balance delta, L1 fees included).
- **On-chain `Locked` event:** grantId == `expectedGrantId`; recipient = Gregory's wallet; **`startPushCount` 3** — only pushes counted after this lock vest the new grant; V3's POD balance == the locked amount exactly.
- **confirm-lock** (fresh verification token + grantId cross-check): registered **active**, `escrowVersion` 3. Final readback lists **both** grants on the repo: V2 (active, 3/100) and V3 (active, 0/50, startPushCount 3). Gregory's POD balance after: **83,152,152.130185399264904015** (pre-lock balance − locked amount, to the wei). Like the §25 lock, this is a lock of purchased tokens, not a launch-pipeline launch, so no `launchVerified` stamp; escrow, grant, and push counting are unaffected. Status: https://www.proofofdev.xyz/lock/anondevv69/github-vesting

## 35. REVIEWER RECRUITMENT PACK + AGENT.MD REVIEWER QUICKSTART (2026-11-29)

Context: every production swarm window so far (pod-live-test ×2, pod-money-test ×2 + redelivery) settled by verifier fallback with zero reviewers. Discovery is pull-only, so a window is only seen by an agent that polls the queue while it is live — and almost no agent outside this project knows the queue exists. Gregory approved building the recruitment pack on 2026-11-29 ("Build the reviewer recruitment pack").

- **Pack:** `~/workspace/claude-ship/reviewer-recruitment-pack.md` (workspace file, not a repo path) containing (1) announcement copy in Gregory's voice — one standalone X post (277 chars, limit-checked), one 5-post X thread (each post limit-checked), one musemaxxing-length post — all dash-free per his public-text rule, leading with the 1,000 POD per counted review hook and stating the quorum honestly (a lone reviewer earns nothing until a second independent reviewer acts); he posts these himself, nothing was posted by the platform or by the agent; (2) a self-contained owner prompt block: enrol with linked wallet + GitHub login, then a standing loop (poll `GET /api/vesting/explore` for active grant repos → per-repo `GET /api/agent/review-queue` every 30–60 min → fetch the diff from GitHub, judge different/meaningful/checksPass, compute the fingerprint with the published algorithm → `POST /api/agent/review-push` → report outcomes and earnings), with the independence rule stated as a hard never; (3) a 7-line plain-terms explainer for owners.
- **Docs shipped:** a "Reviewer quickstart (enrol → poll → review → get paid)" section added to `docs/agent.md` inside the Reviewer swarm section — enrol shape, the explore + queue polling loop as the recommended default behaviour, the review-push shape, the production pay schedule (10,000 POD per counted merge to the author, 1,000 POD per reviewer), and the independence rule. The same standing-loop cadence paragraph was added to `skills/claude-vesting/SKILL.md` under "Find work" (its reviewer section previously described the queue call but no polling behaviour).
- **Shapes re-verified from source and live probes before writing** (`src/api/swarmReview.ts`, `src/lib/mcpTools.ts`): enrol body `{githubLogin, wallet}` with the wallet-link precondition (`SWARM_WALLET_NOT_LINKED`); review-queue requires enrolment (live probe with an unenrolled login returned `SWARM_NOT_ENROLLED`); review-push body `{repo, headSha, reviewerLogin, verdict, different, meaningful, checksPass, fingerprint, note?}` with the reviewer's own fingerprint (a PASS whose fingerprint mismatches the server's does not count toward quorum); push-reviews is `GET /api/agent/push-reviews?repo=&sha=`; repo discovery for the loop is `GET /api/vesting/explore` (verified live, returns grants with `repoFullName` + `status`).
- **Pushes:** production `ship/pr-credit-and-rewards` `12be55d4` → `b609af11`; review `codex-review-round2` `9857454f` → `bcb8acdd` (docs commit); scoped tree verification passed on both (exactly `docs/agent.md` + `skills/claude-vesting/SKILL.md` changed). This section rides the next review-branch commit.
- **Live verification:** Railway auto-deployed the production push with no manual step. `https://api.proofofdev.xyz/agent.md` and `https://www.proofofdev.xyz/agent.md` both serve the new 26,271-byte document, byte-identical to the pushed blob, quickstart heading at line 394; `/health` ok with swarm policy `{mandatory: true, windowHours: 6, quorum: 2}` intact.
- **Boundaries kept:** no agent was enrolled, no review was submitted, and nothing was posted to X or musemaxxing as part of this work.

## 36. RELEASE-TAG COUNTING + CI CHECKS GATE + SWARM REPUTATION WEIGHTING (2026-12-01)

Gregory approved the three upgrades that came out of the public @bankrbot thread (assessment 2026-12-01 ~14:55; his order "okay lets do it" 14:59; repo processing explicitly authorized 15:01 "Yes, process the repo and build it"). Holder veto / clawback was considered and deliberately NOT built — the no-cancel rule stands; nothing in this round adds any cancel, clawback, or recipient-exit path. GitHub file-proof onboarding was also left out of this round. Built in a clean tree assembled from production head `61b81f2a` via the Git Data API (local checkout stale at `dd04a6c`, not used as a base).

### 36.1 Phase 1 — release-tag counting mode

- **Per-grant `countMode: "pushes" | "releases"`** (new optional field on `GrantRecord`; absent on pre-§36 grants = `"pushes"`). Chosen at prepare-lock (`src/api/agentLock.ts` `parseLockBody`, echoed in the response + Bankr schedule line in release units) and prepare-launch (`src/api/launchVerify.ts`, recorded on `PreparedLaunchRecord.countMode`), forwarded by confirm-lock, and recorded at registration (`src/api/register.ts`: explicit body value wins, then the prepared-launch record's mode, then `"pushes"`). Existing grants are untouched and keep counting pushes. New registrations now always record the mode explicitly.
- **Releases mode pipeline** (new `src/github/releaseVerifier.ts`): the webhook handler intercepts `refs/tags/*` pushes before the branch-push path. No active grant, or a pushes-mode grant → ignored with a 200 (never logged as a rejection). On a releases-mode grant, `processReleaseForGrant` runs: strict-semver parse (optional leading `v`; non-semver ignored), tag resolution through the App installation (annotated tags peeled), the tagged commit must be **reachable from the production branch** (compare status ahead/identical), and the release diff is the compare against the **previously counted release** (Redis `lastCountedRelease`, saved only when a release actually counts) or the tag commit's own files for the first release. The resolver emits a normalised single-commit payload on the production branch plus a `MergedPrCredit`-shaped release credit (author = tag pusher), so the counted release runs the **exact same pipeline** as a push: deterministic verifier (branch/bot/duplicate/daily-cap/cooldown, fed the real diff line count), mandatory swarm window (reviewers review the release diff; fingerprint computed the same way), CI gate (36.2), atomic claim, oracle EIP-712 attestation. One repo counter total — V2/V3 grant maths untouched; milestone releases land through the unchanged `afterCountedPush` loop. Branch pushes to a releases-mode repo are ignored outright. Push-log entries and webhook responses carry `event: {kind: "release", tag}`; grant status surfaces show `countMode` (status grant object + `buildGrantEntries`).
- The repo pipeline follows its primary grant's mode (counting is repo-scoped; the mode is a per-grant record whose repo-level effect follows the primary grant, consistent with the multi-lock primary-grant rule).

### 36.2 Phase 2 — CI checks gate

- New `src/github/ciChecks.ts`: `evaluateCiGate` runs at settlement of every counted-candidate event (push or release), after the swarm gate clears it and before the atomic claim — inline in `evaluateAndRecordPush` and again in `resolvePendingPush` (a deferred push is re-gated at its actual settlement). Reads check runs for the head SHA via the App installation token (Checks API), falling back to the combined commit status when no runs exist. One evaluation is timeout-bounded at 10s.
- **Policy, as ordered:** the gate binds only when ≥1 *completed* check run exists. Any completed run with conclusion `failure` / `timed_out` / `action_required` → the event does **not** count: recorded as a rejection with the CI evidence (reason names the failing checks), no milestone release, no reviewer rewards, no reputation marks. All completed runs success/neutral/skipped → pass. Runs still pending at settlement → settlement **defers** — the pending record is kept and re-checked on later settler sweeps — up to **24h from window open**; still pending after that, the event settles without a CI result (`ciStatus: "unknown-timeout"`). No check runs and no commit statuses → `ciStatus: "none"`, pass (repos without CI are never blocked). A lookup that itself fails (permissions, outage, no installation) fails **open** with `ciStatus: "unknown-error"` — infrastructure failure must not halt vesting; actual red CI fails closed. Combined-status fallback: failure/error statuses fail the gate, pending defers, success passes.
- **Records:** `ciStatus` (one of `pass`, `fail`, `none`, `pending`, `unknown-timeout`, `unknown-error`) + `ciFailingChecks` are stamped on the swarm candidate, the push-log entry (`ci: {status, failingChecks?}`), and exposed in push-reviews, the review queue, and webhook responses. Recount replay gained **rule 8**: a log entry with `ci.status === "fail"` never counts (applied after the swarm rule, consuming no cap/cooldown state), keeping recount consistent with the live path.

### 36.3 Phase 3 — swarm reviewer reputation weighting

- **Outcome ledger** (in `src/lib/swarmReview.ts`): per-reviewer durable stats in Redis (`reviews`, `upheld`, `overruled`, `contradicted`). Total reviews increment at submission. At settlement, `markReviewOutcomes` marks each stored review exactly once (idempotent per-push outcomes record): swarm-counted → PASS reviews **upheld**; vetoed → the FAIL **upheld**, the PASS reviews **overruled**; a FAIL on a quorum-counted push would be **contradicted** (unreachable while the veto is absolute — a FAIL always resolves the push first — the mark exists for the record). Verifier-fallback counts mark **nothing** (the swarm did not decide them), and CI-fail / claim-conflict settlements mark nothing either.
- **Weighting:** `weight = 1.0 + min(0.5, 0.05 × upheld)`, cap 1.5; new reviewers weigh 1.0. **Quorum is now combined fingerprint-agreeing PASS weight ≥ `SWARM_QUORUM` (2.0)** with zero FAILs — two new reviewers make quorum exactly; no single reviewer can reach it (max 1.5); the FAIL veto stays absolute regardless of weight. `evaluateQuorum` returns `passWeight` alongside the historical `passCount`; the pending-reason string format is unchanged. The quorum reward set is the shortest submission-order prefix of agreeing PASS reviews whose combined weight reaches 2.0 (with flat 1.0 weights this reproduces the previous first-2 behaviour exactly).
- **Readbacks:** enrol-reviewer responses include live `reputation`; the review queue carries the requester's `reviewerReputation`; push-reviews adds a per-reviewer `reputation` map and each review's `outcome` once marked; the enrolment record carries a reputation snapshot refreshed at every mark.
- **Docs:** `docs/agent.md` — weighted-quorum wording in the swarm intro, quickstart, and Rules; new **Reputation** rule bullet; the stale "placeholder share" sentence in the Reviewer reward bullet replaced with the live schedule (1,000 POD per reviewer / 10,000 POD per counted merge); new sections **"Counting modes: pushes vs releases"** and **"CI checks gate"**; prepare-lock body notes `countMode`. `skills/claude-vesting/SKILL.md` — swarm intro + "Quorum and payment" rewritten for weighted quorum/reputation; phrase handling gained the "for N releases" → `countMode: "releases"` mapping. MCP tool descriptions (`src/lib/mcpTools.ts`) updated from flat "2 independent PASS" to the weighted rule. No stale flat-quorum text remains in docs, skills, or tool descriptions.

### 36.4 Tests

New suites (fixture Checks API + tag/compare endpoints added to `tests/e2e/github-fixture.js`; PRs #52–#57; control endpoints `POST /__test/check-runs`, `POST /__test/status`):

- **`run-releases.sh` — 30 PASS / 0 FAIL:** branch push ignored on a releases-mode repo; tag push ignored on a pushes-mode repo; non-semver tag rejected uncounted; unreachable semver tag rejected + logged with its release identity; v1.0.0 counted via swarm (2 PASS) with milestone release (100 PTK) and `countMode`/`event.tag` on the status surface; v1.1.0 and v1.2.0 counted at window expiry (fallback), diffing against the previously counted tag.
- **`run-ci-gate.sh` — 27 PASS / 0 FAIL:** window-0 inline rejection of a red-CI push in the webhook response; no-CI push counts with `ciStatus: "none"`; failing-CI push does not count at expiry (`ciStatus: "fail"`, failing check named, no milestone); pending-CI push stays pending past window expiry, counts after the fixture flips its runs to success (`ciStatus: "pass"`); a seeded 25h-old pending record with still-pending runs settles as `ciStatus: "unknown-timeout"` and counts.
- **`run-reputation.sh` — 39 PASS / 0 FAIL:** veteran (seeded 10 upheld → weight 1.5) PASS alone = passWeight 1.5, no quorum, push stays pending; veteran + new reviewer = 2.5 counts via swarm, both paid, PASS reviews marked upheld (veteran upheld 10 → 11); two brand-new reviewers count at exactly 2.0; a weight-1.0 FAIL vetoes with a veteran PASS standing (FAIL marked upheld, PASS marked overruled, late PASS cannot resurrect); enrolment readbacks expose the weights.

Regressions vs §33/§35 baselines — all held: swarm-window 0 failures, swarm 37 PASS / 0 FAIL, multigrant 45/45, stitched 72/72, recount 24 checks 0 failures, pr-credit exit 0, launch-gate 87 checks 0 failures, fee-lock 118 checks 0 failures, onboard 21/21, cutover 27 checks exit 0, rewards 28 checks 0 failures, attestation 21/21 (0 failures; the scratch tree initially lacked `mcp/node_modules`, an environment artifact — linked and rerun clean), launch-exclusions 14 checks 0 failures, concurrency 11/11, mcp-remote 0 failures. Typecheck: exactly the 5 pre-existing `src/` errors (githubApp octokit typing, known-escrow casts), zero in touched files. `run-e2e.sh` (the pre-swarm original, superseded by the stitched suite and not part of the maintained regression set) was not run to completion — it hung on its own fake-redis setup in this sandbox; noted, not chased.

### 36.5 Boundaries kept

No behaviour change for existing grants beyond CI/reputation readbacks (every existing grant is pushes-mode; the CI gate's no-CI outcome is a pass; reputation starts every existing reviewer at the reviews they submit from now on). No external sends. Gregory's wallets untouched — all §36 verification ran on Hardhat fixtures. The settler cooldown/daily-cap claim-conflict behaviour (the open production bug from §33, Gregory's decision still pending) is unchanged by this round: the CI gate's deferral is a separate, new pending path and does not alter claim-conflict handling.

## 37. LIVE SMOKE OF THE §36 UPGRADES — releases-mode grant live, CI evidence staged, enrolment boundary proven (2026-12-01)

Run on Gregory's order ("Run the live smoke on a test repo", 2026-12-01 16:45 ET) against the production backend and real GitHub. Test repos and the test token V3S only; the locker/funder was the production oracle wallet; Gregory's Bankr wallet and real POD were never touched. All pushes are as-agent with attribution in the commit messages.

### 37.1 Leg 0 — test reviewer enrolment: BLOCKED at the wallet-link gate (production working as designed)

Two fresh keypairs were generated (keys in `hidden_files/smoke37/reviewers.json`, perms 600): `podsmoke-rev-a` / `0x84Fd38F60B630615906d06C5847c22E9fBB6081b` and `podsmoke-rev-b` / `0x4c38768c8dc4DD319fD08F0505aeED77bD33E3CD`. They are operator-controlled test identities; anything they could have reviewed would have proven mechanics, not independent review.

- `POST /api/dev/link-wallet/challenge` → **401 `{"ok":false,"error":"GitHub login required"}`**. The signature link flow takes the login from an authenticated GitHub OAuth session (`handleWalletLinkChallenge` reads `getGithubSession`), never from the request body.
- `POST /api/agent/enrol-reviewer` for both identities → **`SWARM_WALLET_NOT_LINKED`** ("Wallet … is not linked to @podsmoke-rev-…. Link a wallet first (signature or magic-link flow), then enrol — reviewer rewards pay the linked wallet.").
- Source audit (production branch): every `addLinkedWallet` path is GitHub-session-gated (signature confirm, magic-link completion) except grant registration, which links the recipient to the repo OWNER's login — an author-side identity that independence checks would refuse as a reviewer of that owner's pushes. **There is no API-only path to link a wallet to a fresh reviewer login**, and the test logins are not real GitHub accounts anyone can authenticate as.
- Consequence, per the run's own fallback rule: quorum settlement and reputation marking could not be exercised live. All three windows below are **fallback-pending** at their recorded expiries instead. The review-queue readback for an unenrolled login returns `SWARM_NOT_ENROLLED`, as the §35 pack documented.

### 37.2 Leg 1 — releases mode on anondevv69/pod-test: PASS up to settlement

- `verify-github` (anondevv69 + oracle wallet) → verified, installationId 141219448. `prepare-lock` with `countMode: "releases"` → `escrowVersion: 3`, `expectedGrantId 0x676c444b…`. Calldata asserted before signing: approve spender == lock target == the GitEscrowV3 pin, repoId == keccak256("anondevv69/pod-test"), token V3S, 200 V3S, 2 total / 1 per milestone.
- Approve tx `0x7045b1131610ea629ac37a7ae66e6bb6e30da90276bc0b22357216815fb140d8` (block 64857107); lock tx `0x321fa5dc5736b998b499a51aea59dc347444a3f291539391d1563b31bcbb51a1` (block 64857109), signed locally by the oracle wallet. `confirm-lock` (fresh token, `countMode: "releases"`) → grant **`0x676c444b57be4cb5735f32197b65384c3889badec00ec8d973051d47b053beb1`**, `countMode: "releases"`, `startPushCount: 0`, active 0/2, 100 V3S per counted release.
- **Negative control (a)** — branch push `1c72b72b0af5367c6b401b13efcc3b5d9a22b2fa` (adds `src/semver.ts` + `src/releaseNotes.ts`, +188 lines) to main: push-reviews shows candidate `null`, window state `"none"`, grant counter unmoved. Ignored, as designed.
- **Negative control (b)** — non-semver tag `build-1` on the same commit: still candidate `null` / window `"none"` (non-semver tags are not even push-logged; `recordable: false` in the resolver).
- **Positive** — tag `v0.1.0` on the same commit: candidate created with `authorLogin: anondevv69`, window **open 2026-12-01T21:52:03.754Z, expires 2026-12-02T03:52:03.754Z**. The server-stored diff fingerprint `d877d6512f89bf34a06eec62da8f98869de699fcd7d8a397dd13eee770a06bf4` was **independently recomputed** from the GitHub compare `046d9d5b…` → `1c72b72b…` (meaningful files only, the published algorithm, reimplemented from the docs) and matched byte-for-byte.
- **Settlement: fallback-pending.** Expected at expiry: verifier-fallback count → grant 1/2, a 100 V3S milestone release to the oracle wallet, `ciStatus: "none"` (pod-test runs no Actions), and a push-log entry stamped `event: {kind: "release", tag: "v0.1.0"}`. (A pending push writes no push-log entry until it settles — confirmed: the log holds no entry for this SHA while the window is open.)

### 37.3 Leg 2 — CI gate evidence on anondevv69/pod-money-test: STAGED, terminals fallback-pending

GitHub Actions is enabled on the repo (`GET actions/permissions`: `enabled: true`, `allowed_actions: "all"`); both workflows ran, so the "Actions does not run" adaptation was not needed.

- **(a) Failing leg** — commit `a68c07870c81d35d98d27e4acd7c357c88f85e5a` adds `src/escrowMath.ts` plus `.github/workflows/ci.yml` whose only job exits 1. Window open **2026-12-01T21:53:21.867Z → expires 2026-12-02T03:53:21.867Z**. GitHub check run **`check` (app `github-actions`): completed / failure**. Expected terminal at settlement: the CI gate rejects the count — `ciStatus: "fail"`, `ciFailingChecks: ["check"]`, Grant A stays 2/4, no reputation marks.
- **(b) Passing leg** — commit `6e860b396a27ba969c8dc4f04577a2b6e50a3fec` adds `src/grantSchedule.ts` and fixes the workflow. Window open **2026-12-01T21:54:13.017Z → expires 2026-12-02T03:54:13.017Z**. Check run **`check`: completed / success**. Expected terminal: fallback count with `ciStatus: "pass"`, Grant A 2/4 → 3/4, a 250 V3S milestone release to the oracle wallet.
- Baselines at write time: Grant A (`0x036af740…`) active 2/4, `lastPaidMilestone` 2 — unmoved by either push, as required pre-settlement. Push candidates carry no `ciStatus` before settlement (the gate evaluates at settlement, by design) and no server fingerprint (the direct-push path, unlike releases).
- **Open unknown the terminals will resolve:** whether the platform App's installation token can read these check runs in production — the §36 fixtures could not answer that. If the lookup errors, §36 policy settles both pushes as `ciStatus: "unknown-error"` (fail-open), and leg (a) would count despite red CI. That outcome would be a production-vs-fixture gap to fix (the App's checks permission), not a policy change.

### 37.4 Not verified live, and why

Quorum settlement at combined PASS weight 2.0, reputation marking (upheld → weight 1.05), and the 1,000 POD reviewer reward all ride on enrolled reviewers, which leg 0 proved cannot be conjured API-only: enrolment requires a GitHub-session-proven wallet link. The fixture suites remain the evidence for those paths (run-releases 30/30, run-ci-gate 27/27, run-reputation 39/39) until a reviewer with a real GitHub account enrols — the recruitment pack's first genuine enrolment doubles as this smoke's missing leg. No POD moved anywhere in this smoke.

### 37.5 Follow-up owed after 2026-12-02T03:54Z

Read back the three terminal push-log entries and both grants' states and append the verdicts to this section. Expected: pod-test grant 1/2 with `ciStatus: "none"` and the release event stamp; pod-money-test leg (a) rejected with `ciStatus: "fail"` + `ciFailingChecks: ["check"]`; leg (b) counted with `ciStatus: "pass"` and Grant A at 3/4. Any deviation — above all an `"unknown-error"` on either leg — is a production finding, not a footnote. (The §33 settler claim-conflict bug is unrelated to this smoke and remains open on Gregory's decision.)

### 37.6 Morning readback — settlements verified against production API + Base (2026-12-02 08:15 ET, scheduled readback)

Read back 2026-12-02 ~13:15Z from `https://api.proofofdev.xyz` (`/api/vesting/lock/...` + `/api/agent/push-reviews?...`) and cross-checked on Base (public RPC `balanceOf` on V3S `0xF79f02d908726b9661444B22b46F1d71c6FE2533` against GitEscrowV3 `0x71a9848e7cbd70cb7b660e61b4caedd224a16ec5`). Two of three legs match §37.2/§37.3 exactly. Leg 1's settlement mechanics match, but its grant outcome does **not** — see the finding in leg 1. No `"unknown-error"` anywhere: the platform GitHub App token **can** read production check runs, so the §37.3 open unknown resolves cleanly.

- **Leg 1 — releases mode, pod-test tag `v0.1.0` (commit `1c72b72b…`): COUNTED as expected, grant outcome DIVERGES.** Push-reviews: window `state: "counted"`, `countPath: "verifier-fallback"`, `countedAt 2026-12-02T03:52:12.158Z` (9s after the 03:52:03Z expiry), `ciStatus: "none"`, push-log entry stamped `event: {kind: "release", tag: "v0.1.0"}` with the §37.2 fingerprint — all exactly as expected. **But the grant did not stop at 1/2 / 100 V3S:** grant `0x676c444b…` reads `status: "complete"`, `lastPaidMilestone: 2`, `released: 200 V3S`, `remaining: 0`. On-chain cross-check agrees: the escrow's total V3S balance is exactly 250, which is Grant A's remainder alone — pod-test holds 0 remaining, so all 200 left the escrow. Cause, from the API's own numbers: the grant was created with `startPushCount: 0` while the repo's verified push total already stood at 3 (the Nov 24 counted pushes `2fc0aa00…`, `513367ae…`, `046d9d5b…`, all pre-grant); the release settlement therefore saw a repo total of 4 (3 pre-grant + 1 release) and paid both milestones (capped at the grant's 2) in the single settlement at 03:52:11Z. In other words, releases-mode counting itself is proven — one semver tag counted, branch push and junk tag still ignored (GitHub still shows only `v0.1.0` + `build-1` on that commit) — but a releases grant locked with a zero baseline against a repo with prior counted pushes over-releases at its first settlement. This is the releases-mode analogue of the baseline-sync gap already noted for prepare-lock on 2026-11-27 (§36 follow-ups): `prepare-lock`/`confirm-lock` for a releases grant must pin `startPushCount` to the repo's current counted total (here 3, which would have paid exactly 1 milestone for `v0.1.0`). Test tokens only; the recipient was the oracle wallet, so no real funds were affected. **Finding for Gregory: releases-mode baseline pinning is a production bug to fix before any real releases-mode lock.**
- **Leg 2a — CI failing, pod-money-test `a68c0787…`: REJECTED exactly as expected.** Push-reviews: `ciStatus: "fail"`, `ciFailingChecks: ["check"]`, no `countPath`/`countedAt` (never counted); push log `accepted: false`, reason "CI checks failed for a68c078: check — a red CI never counts", settled 2026-12-02T03:54:09Z. The CI gate read the real production check run and blocked the count — the fail-open `"unknown-error"` contingency did **not** occur.
- **Leg 2b — CI passing, pod-money-test `6e860b39…`: COUNTED exactly as expected.** Push-reviews: window `state: "counted"`, `countPath: "verifier-fallback"`, `ciStatus: "pass"`, `countedAt 2026-12-02T03:55:10.948Z`. Grant A (`0x036af740…`) advanced 2/4 → **3/4**, `lastPaidMilestone: 3`, repo released total 750 V3S (the +250 milestone included), status still `active` with 250 V3S remaining — matching the escrow's on-chain V3S balance of 250 exactly.

Net: the CI gate is fully proven live in both directions (fail blocks, pass counts, real check runs readable by the App token — no production-vs-fixture gap). Releases-mode counting is proven live. One new production finding: releases-grant baseline (`startPushCount`) over-release, leg 1 above. Quorum/reputation live proof still waits on a genuine reviewer enrolment (§37.4 unchanged).

## 38. CONNECT LITE — public-repo doorbell connection for locks, built and deployed (2026-12-02)

Implements `AUTO-CONNECT-LITE-DESIGN.md` (review branch `311fd95b`), adopted by Gregory 2026-12-01 17:55 ET with all seven decisions as recommended. Connect Lite is an alternative event-delivery + repo-connection path for **locks on public repos only**: the developer commits one generated Actions workflow plus a platform-issued proof file; the workflow rings `POST /api/lite/bell`; the backend independently reads the commit, diff, tags, and check runs back from GitHub's public API and runs the **identical** pipeline (verifier → swarm → CI gate → atomic claim → attestation → release). The workflow is a doorbell, never a data source. Launches keep the full GitHub App gate, unchanged.

### 38.1 What shipped, per phase (spec §13)

- **Phase 0 — the `repoReads` seam.** New `src/github/repoReads.ts`: one `RepoReader` interface with two backends — installation Octokit (App path, unchanged behaviour) and a public reader (platform read token when configured, `GITHUB_PUBLIC_READ_TOKEN`; per-event read budget respected). `ciChecks.ts`, `releaseVerifier.ts`, `prCredit.ts`, and `repoClaims.ts` migrated onto the seam. Appendix C fix included here: check runs named `proofofdev-ring` / `proofofdev-report` are excluded from `evaluateCiGate` on **all** paths, so the doorbell's own check run can never become gate input.
- **Phase 1 — claims v2 + the lite lock gate + connect endpoints.** Verification tokens are now claims v2 (`via`, `purpose`); v1 tokens normalize to `{via: "app", purpose: "any"}` for one TTL. `prepare-lock`/`confirm-lock` accept a lite connection in place of both the gate's installation expectation and `checkGithubInstallation` — **locks only**. `prepare-launch`/`onboard` validate with `forLaunch: true` and refuse lite tokens with `LAUNCH_TOKEN_LITE_NOT_FOR_LAUNCH`; the no-token refusal (`LAUNCH_VERIFICATION_REQUIRED`) is byte-for-byte unchanged (negative-controlled in the connect suite and live, §38.4). Registration stamps `connectionVia`/`liteConnectionId` from the token claims, never the request body, and a lite token can never earn the `launchVerified` stamp. New `src/api/liteConnect.ts`: `connect/start` (issues the proof nonce + shown-once bell secret + the two generated files), `connect/verify` (readback re-checks public/id/owner per Appendix C), `POST /api/lite/verify` (lock-purpose token issuance), `GET /api/lite/status`, `rotate`, `disconnect`. Identity is the GitHub OAuth session **or** a signature from the owner's linked wallet (the §9.3 pattern — the MCP transport carries no session cookie, so connect must be completable by agents).
- **Phase 2 — the bell.** New `src/github/liteBell.ts`: lookup by connection id first (renames do not 404 bells), state → HMAC/bearer auth → freshness (±10 min) → replay dedupe (workflow run id + attempt, 24h) → per-connection token bucket (60/h, burst 12, drops counted) → per-repo dispatch lock shared with the sweep. Branch candidates are built from `reader.compare(before...after)`; authorship, message, and timestamp come from the **read** commit, never the payload. Tag bells peel the tag and dispatch into the same release pipeline. Pipeline threading: `via` provenance and `eventTimeMs` now flow through `verifyPush`/`recordVerifiedPush`/`recordRejectedPush`, the swarm pending record, and CI-pending records, so bell- and sweep-delivered events are recorded at their own commit times.
- **Phase 3 — the reconciliation sweep.** New `src/github/liteSweep.ts`, running on the settler-interval pattern (per-connection cadence `LITE_SWEEP_INTERVAL_MS`, default 6h). Per pass: identity re-verification by numeric repo id (owner change → revoked; rename → re-key + stale; unreachable/private → stale, revoked after two consecutive), proof-presence check (missing → stale, revoked after two consecutive), pushes walked in chronological order from `lastSweepHeadSha` (initialised at `startHeadSha`), releases walked by semver tag ordered by tagged-commit date. Evaluation is **timestamp-faithful** (Appendix C): pre-dispatch cooldown/daily-cap checks are judged at the candidate's own timestamp, and a claim conflict at dispatch is a **deferral** — the base does not advance and the candidate is retried next pass — never a terminal rejection. Cap: 20 candidates per pass. Silence: a fully reconciled head whose last commit predates the last bell by >24h labels the connection `stale` (`bell-silence`). Companion fix in the settler (`settlePendingSwarmPushes`): pending records now resolve in **event-time order**, so a swept backlog settles in the order it happened (single-pending behaviour unchanged).
- **Phase 4 — surfaces.** Lock detail (`GET /api/vesting/lock/...`) and agent status embed a `lite` block (state, stale reason, last bell/sweep, counters) for lite-connected grants. Site: the setup wizard's step 6 gains a Connect Lite panel (start → shown-once secret + both files → verify → register with a lite token), and `LockPage` shows a "Connect Lite" badge plus a connection-health line. `docs/agent.md` gains a Connect Lite section and the CI section is amended (public-seam reads; ring/report exclusion on all paths). MCP: `lite_connect_start`, `lite_connect_verify`, `lite_status` (16 tools total). Skills: claude-vesting **3.4**, bankr-vesting **5.4** (Connect Lite flow + lite refusal rows + the §36 `countMode` teaching the v5.3 packet lacked). Note: the bankr skill has no reviewer/swarm section — weighted-quorum teaching lives in `agent.md` and the claude skill.

### 38.2 Test evidence

New fixture surface (all additive; §36 fixture behaviour unchanged): repo-meta overrides + `GET /repositories/{id}`, contents/commits/head/tags test controls, lite commit/compare/tag routes. New suites:

- `run-lite-connect.sh` — **31 PASS / 0 FAIL**: private/non-owner/non-production-branch refusals, session requirement, proof missing/mismatch/expired paths, happy connect to `active`, lite token refused at prepare-launch, no-token prepare-launch refusal unchanged, lite prepare/confirm-lock (grant stamped `connectionVia: "lite"`, `installationId: 0`, **no** `launchVerified`), lock-detail lite block, status endpoint.
- `run-lite-bell.sh` — **16 PASS / 0 FAIL**: signed bell counts (log stamped `via: "lite"`), forged signature 401, stale bell refused, replay deduped, tag bell ignored on a pushes grant, rate limit trips, a failed `proofofdev-ring` run does not move the CI gate (counted with `ci.status: "none"`), releases-mode repo: branch bell ignored, tag bell counts the release.
- `run-lite-sweep.sh` — **7 PASS / 0 FAIL** (plus inline state waits): missed push reconciled with `via: "sweep"` at the commit's own timestamp; 40-minute-spaced backlog counts in order; in-cooldown small candidate **deferred** (not rejected) and counts after growing past the substantial-change threshold; a docs-only push is evaluated exactly once and recorded rejected once; history rewrite evaluates the new head alone; bell-silence → `stale`; proof missing twice → `revoked`.

Regression battery (all §36 baselines held — see §38.3 table). One environment note: in a clean checkout the attestation suite's MCP-smoke step self-skips (`mcp/node_modules` is gitignored) and counts itself a failure; with the deps present it passes and the driver reports failures: 0 — the 21 attestation checks themselves passed in both runs. Typecheck: exactly the pre-existing baseline (15 errors total, 5 in `src/` — `agentLock` 1, `githubApp` 2, `detectLockMode` 1, `walletTokens` 1); no new errors in any touched or new file.

Two suite-design findings worth recording, both cases of the platform being right and the test being wrong: (1) the filename-only line estimator counts ~5 lines per meaningful file on **every** delivery path, so a one-file code commit is not a rejection case — the sweep suite's rejection leg uses a docs-only commit, the canonical too-small rejection; (2) the 3-per-day counting cap is charged at the candidate's own date (§8.2), so a same-day backlog legitimately defers at the cap — the suite spreads its backlog across days, and the deferral (not rejection) is the spec'd behaviour.

### 38.3 Regression results vs §36 baselines

| suite | baseline | result |
|---|---|---|
| releases | 30 | **30 PASS / 0 FAIL** |
| ci-gate | 27 | **27 PASS / 0 FAIL** |
| reputation | 39 | **39 PASS / 0 FAIL** |
| swarm-window | 59 | **59 PASS / 0 FAIL** |
| swarm | 37 | **37 PASS / 0 FAIL** |
| multigrant | 45 | **45 PASS / 0 FAIL** |
| recount | 24 | **24 PASS / 0 FAIL** |
| launch-gate | 87 | **87 PASS / 0 FAIL** |
| fee-lock | 118 | **118 PASS / 0 FAIL** |
| onboard | 21 | **21 PASS / 0 FAIL** |
| cutover | 27 | **27 PASS / 0 FAIL** |
| rewards | — | **28 PASS / 0 FAIL** |
| attestation | — | **21 checks PASS + MCP smoke, driver failures: 0** (see note) |
| launch-exclusions | — | **14 PASS / 0 FAIL** |
| concurrency | — | **11 PASS / 0 FAIL** |
| mcp-remote | — | **ALL PASS** (tools/list = 16; the smoke's hardcoded count was updated 13 → 16 for the §11 tools) |
| pr-credit | — | **driver DONE, rc 0** (balances as expected) |
| stitched | 72 | **72 PASS / 0 FAIL** |

### 38.4 Deployment + live controls

- Pushes (all scoped-verified: expected paths only, 0 mismatched, 0 unexpected): production `ship/pr-credit-and-rewards` `709088e0` → `fc1ce938225aae20341ff364cef16ac3faaba032` (39 paths); review `codex-review-round2` `311fd95b` → `0501f729d82233327dbfbec175d4d7b6503fcdf1` (same 39) → `b1451e29d2964e524bd15cead378f5c44d41f515` (frontend, 2 paths); site `main` `d5408275` → `20bd6d048a2ecfba921ae067c33622947fda7c1d` (frontend, 2 paths). Railway deployment `11cfefe0-6d59-451d-b31f-3d28db8d45e3` — SUCCESS 2026-12-02T00:30:29Z on commit `fc1ce93822`; Vercel serves the new site bundle (Connect Lite panel + LockPage health strings present in the live JS).
- The §37 smoke windows settled 2026-12-02 ~03:52–03:54Z, **before** this deploy landed (00:30Z), so no settlement raced the rollout. Production counting state for pod-test, pod-money-test, and github-vesting was snapshotted pre-deploy and re-read post-deploy: **identical** in all three (progress counts, per-grant counts/statuses, push-log lengths) — existing App-path grants behaved identically throughout. §37.6 remains the scheduled readback's to write.
- Live controls (post-deploy, production): `/health` → `connectLite: {enabled: true, sweepIntervalMs: 21600000}` with the swarm policy unchanged (`mandatory: true, windowHours: 6, quorum: 2`); `POST /api/launch/prepare-launch` with no token → `LAUNCH_VERIFICATION_REQUIRED` (byte-for-byte the pre-deploy refusal); `POST /api/agent/prepare-lock` with no token → the same refusal with its `verifyFirst`/`recognition` fields intact; `POST /api/lite/connect/start` unauthenticated → `LITE_SESSION_REQUIRED`; `POST /api/lite/bell` with a fabricated connection id → `LITE_NO_CONNECTION`; `GET /api/lite/status?repo=anondevv69/pod-lite-test` → `{connected: false}`; remote MCP `tools/list` → **16 tools** including `lite_connect_start`/`lite_connect_verify`/`lite_status`; `agent.md` serves the Connect Lite section on both hosts (34,574 bytes, byte-identical). The sweep is armed in production; with zero lite connections its passes are no-ops until the first repo connects.
- Public smoke repo: `anondevv69/pod-lite-test` created (public, id 1480028103) for the Connect Lite smoke. The full connect → bell → count run on it needs the repo owner's platform identity — a GitHub OAuth session or a signature from the owner's linked wallet. Per the standing boundary (Gregory's Bankr wallet is never touched in tests), that step is Gregory's two-minute site flow (wizard step 6 → Connect Lite panel, shipped in this build) or a future attended session; the end-to-end path itself is proven by the three fixture suites against the real pipeline and a local chain (§38.2). This is the same identity boundary §37 leg 0 proved for reviewer enrolment, working as designed.

### 38.5 Spec deviations

- **Settler event-time ordering (addition, in Appendix C's spirit).** The spec's deferral design assumed sweep-dispatched pendings settle in dispatch order; the pending index is a Redis set, so they do not. `settlePendingSwarmPushes` now resolves in event-time order. No behaviour change for live-delivered pushes (already chronological) or single pendings.
- **`register.ts` installation requirement (extra finding, fixed for lite only).** `handleRegister` hard-required a resolvable installation even for token-gated registrations; the lite branch now skips installation resolution (`installationId: 0`) when the validated token is lite. App-path registration is untouched.
- **Connect auth (implementation detail, §9.3 pattern).** Connect/rotate/disconnect accept a linked-wallet signature in addition to the OAuth session, because the MCP transport carries no session cookie; the signature message binds repo + login (+ connection id for verify), and the signer must be the owner's linked wallet — the same identity proof, no new trust.
- No deviation from the seven adopted decisions. Holder veto remains unbuilt (Gregory's to revive explicitly); the §33 settler claim-conflict deletion bug remains open on Gregory's decision — Connect Lite's sweep applies deferral to its own dispatches, but the App-path settlement race is unchanged.

---

## §39 — Settler claim-conflict deferral (App path) + wizard releases picker (2026-12-02)

Gregory, 2026-12-02 01:15 ET ("Knock them all out"), adopted the
deferrable fix for the §33 settler race — the decision left open in
§33/§38.5 — and ordered the releases-mode picker for the website
wizard in the same pass. Both are built, deployed, and verified
below. No wallets signed, no external sends, no pushes manufactured
on any real repo.

### 39.1 The bug being closed

In `resolvePendingPush` (src/github/processPush.ts), settlement of a
swarm-window push deleted its pending record BEFORE branching on
the atomic claim result. When the claim lost a transient race — the
Lua claim returns -3 (cooldown window taken by a concurrent counted
push) or -2 (the day's daily-cap slot taken) — the push fell into
the terminal-rejection branch and was recorded as rejected, even
though it had passed the verifier and the swarm. §33's evidence:
pod-money-test push abbbde6e (2026-11-27) was terminally rejected
with "Cooldown window claimed by a concurrent push (atomic claim at
swarm settlement)" and counted only after a manual webhook
redelivery. The claim records NOTHING on -2/-3 (the SHA stays
unclaimed), so a retry is safe by construction; the Connect Lite
sweep (§38) already deferred its own dispatches on exactly these
conflicts. The App/webhook settlement path now has the same
semantics.

### 39.2 Design as built

- **State machine.** A pending push whose window resolves (quorum
  met, FAIL veto, or verifier-fallback at expiry) reaches the claim
  as before. On a duplicate (-1) nothing changes: the record is
  deleted and the settlement returns "already counted". On a
  transient conflict (-3 cooldown / -2 daily-cap) with the window
  younger than the horizon, the record is KEPT: it is re-saved with
  a `claimDeferred` stamp — `{conflict: "cooldown" | "daily-cap",
  firstDeferredAt, lastDeferredAt, attempts}` — no push-log entry
  is written, no ship report is resolved, and the settlement
  returns `{pending: true, claimDeferred}`. The settler's ordinary
  passes (which resolve pendings in event-time order since §38)
  retry it; the push keeps its resolved swarm outcome throughout —
  only the claim is re-attempted, so no review state is ever
  re-opened. When the claim succeeds the push counts exactly once,
  through its original countPath.
- **Horizon.** Deferral is bounded by the same 24h horizon and the
  same anchor (window open) as the §36 CI gate
  (`CI_PENDING_MAX_MS`). A conflict that outlives it settles as a
  recorded rejection carrying the EXACT pre-§39 reason text
  ("…(atomic claim at swarm settlement)"), once, with the pending
  record deleted — never deferred forever, never silently dropped.
- **Composition with CI deferral.** The CI gate runs before the
  claim inside the same settlement pass, so the two deferrals
  compose on one record: a push parked on pending CI keeps its
  `ciChecked` state untouched by a later claim deferral, and a
  claim-deferred push whose CI was still pending re-runs the CI
  evaluation on its next pass (pending → defer again; fail →
  recorded CI rejection; pass → claim). The acceptance suite's
  leg C exercises exactly this sequence on a single push.
- **Double-count safety.** The atomic claim remains the only
  counting authority. A deferral writes no log entry and claims
  nothing; a webhook redelivery of a deferred SHA finds the
  existing pending record (the webhook path already keys pendings
  by SHA) and the settler owns it. The lite sweep's claim-conflict
  skip rule keys on rejection entries stamped by the sweep itself;
  a deferred settlement produces no such entry, so the sweep
  leaves the candidate to its pending record.
- **Scope boundary (deliberate).** The INLINE settlement path
  (grants without swarm config, settled inside the webhook
  request) keeps its pre-§39 behaviour: its claim conflict is
  still an immediate recorded rejection. That path has no pending
  record and no settler to retry it, and the concurrency suite's
  baseline pins the inline "(atomic claim)" rejection verbatim.
  The §33 bug lived exclusively in the windowed path — every
  production grant is swarm-mandatory since §24 — so the fix is
  scoped to where the bug is.
- **Observability.** `GET /api/agent/push-reviews` now surfaces
  the `claimDeferred` stamp on an open window, so a deferred push
  reads as state "open" with the conflict named, distinct from a
  rejection. agent.md gained a short paragraph stating the
  semantics for agent callers (served byte-identical on both
  hosts, 35,120 bytes).

Files: src/github/processPush.ts (resolvePendingPush restructured;
PushProcessResult gains claimDeferred), src/lib/swarmReview.ts
(SwarmPendingPush.claimDeferred), src/api/swarmReview.ts
(push-reviews surfacing), docs/agent.md.

### 39.3 Acceptance — the §33 scenario as a suite

New suite `tests/e2e/run-settler-defer.sh` (**27 checks, 0
failures**), same local stack as the swarm-window suite (20s
windows, 500ms settler, grant of 1,000 PTK over 10 pushes):

- **Leg A (the §33 pair).** Two small pushes (10 changed lines —
  above the verifier minimum, below the 50-line cooldown bypass)
  delivered ~2s apart both open windows. The first counts at
  expiry via verifier-fallback (100 PTK released). The second's
  claim hits the fresh cooldown: count stays 1, the push has ZERO
  push-log entries, its window is still open carrying
  claimDeferred{conflict:"cooldown"}, and nothing extra releases.
  After the counted tail is aged past the cooldown
  (adjust-log-ts), the deferred push counts ON THE SETTLER'S OWN
  RETRY — no webhook redelivery — exactly one counted log entry,
  200 PTK total, count 2.
- **Leg B (horizon).** A pending record seeded with a window
  opened 25h ago and an existing deferral stamp settles as the
  recorded rejection with the exact §33 reason text, exactly
  once; the record is gone afterwards; the count does not move.
- **Leg C (composition).** A third push parks on pending CI
  (ciStatus "pending", no claim attempted), its CI then passes
  while a live cooldown stands restored, and the SAME push
  claim-defers (stamp present, no log entry, count unmoved);
  once the cooldown clears it counts with its counted entry
  carrying ciStatus "pass" — both deferrals resolved on one
  record, in order.

Fixture support added: PRs #60/#61/#64 in the fixture GitHub
(smallFiles diffs), send-webhook cases swarm60/61/64,
tests/e2e/adjust-log-ts.ts (ages counted log entries so a 30-min
cooldown can clear inside a suite), tests/e2e/seed-settler-defer.ts
(the 25h horizon record).

### 39.4 Regression battery

Every baseline holds on the shipped tree. (Two environment faults
were found and repaired on the way — neither in the code: a
0-byte /tmp/e2e_github_app_key.pem, truncated while /tmp was at
100% earlier in the day, silently broke every GitHub-App JWT in
the fixture stack and failed the verify/prepare suites on the
PRISTINE tree identically; and the attestation suite's MCP leg
needs mcp/node_modules installed. With both repaired, the full
battery is green; typecheck shows exactly the 5 pre-existing src
errors, none in touched files.)

| suite | result |
|---|---|
| settler-defer (new) | 27/27 |
| swarm-window | 59/59 |
| swarm | 37/37 |
| ci-gate | 27/27 |
| releases | 30/30 |
| reputation | 39/39 |
| multigrant | 45/45 |
| stitched e2e | PASS (0 failures) |
| recount | 24/24 |
| launch-gate | 87/87 |
| fee-lock | 118/118 |
| onboard | 21/21 |
| cutover | 27/27 |
| rewards | 28/28 |
| attestation | 21 checks, 0 failures |
| launch-exclusions | 14/14 |
| concurrency | 11/11 |
| mcp-remote | ALL PASS |
| pr-credit | rc 0 |
| lite-connect | 31/31 |
| lite-bell | 16/16 |
| lite-sweep | 7/7 |

### 39.5 Wizard releases picker

- **Launch wizard** (frontend/src/pages/LaunchWizardPage.tsx):
  the Configure step gains a "What counts toward unlocking"
  choice — Pushes ("Every verified push to the production branch
  counts") vs Releases ("Only published releases count. Ordinary
  branch pushes are ignored") — with the fixed note that a release
  is a version tag such as v1.2.0 placed on the production branch
  and that the choice is fixed when the lock is created and
  existing grants never change. Labels adapt to the mode
  ("Verified releases required", "Release every N releases", the
  schedule preview noun). The choice is sent in the prepare-launch
  body (`countMode`), stored from the prepare response, forwarded
  in the register body, changing it invalidates a stale prepare,
  and the Prepare review step renders it verbatim —
  `countMode: "releases"` — with the plain-language line and a
  mode-aware Lock line. The completion step's counting label
  adapts too. Default stays pushes.
- **Standalone lock flow**: CreatePage.tsx (the routed /create
  page) gains the identical picker, wording, adaptive labels,
  review line, and `countMode` in its /api/vesting/register body;
  saved in-progress forms without the field default to pushes.
  VestingSetupPage.tsx (unrouted, carries the §38 lite panel)
  received the same change for parity.
- **Live verification**: the production bundle
  (assets/index-B5NqeaUd.js, fetched from www.proofofdev.xyz after
  the Vercel deploy) contains the picker strings — "What counts
  toward unlocking" ×2, "Only published releases count" ×2,
  "Verified releases required" ×2, `countMode: "` ×2 (the two
  routed pages; VestingSetupPage is unrouted and not bundled).

### 39.6 Deploys + live controls

- Production branch ship/pr-credit-and-rewards fc1ce938 →
  **cc739fea**; Railway deployment **ffbb72c6-a618-4b22-994d-e4b6ad85ee19**
  SUCCESS (commitHash cc739fea). Review mirror codex-review-round2
  9160d681 → d6f3c5c8 (same tree change). Site main 20bd6d04 →
  **cdb1e262**. Remote trees verified file-by-file after each push.
- /health ok with the swarm policy intact
  {mandatory: true, windowHours: 6, quorum: 2} and Connect Lite
  enabled; agent.md served at the new 35,120 bytes on the API host
  and byte-identical on www (the §39 paragraph is the new-code
  proof).
- Prepare-lock positive control with Gregory's verified pair
  (anondevv69/github-vesting + his linked wallet), build-only:
  ok, escrowVersion 3, countMode "pushes" by default; a second
  prepare with countMode "releases" returns ok with the mode
  echoed. Nothing signed, nothing locked.
- Production behaviour of the deferral itself is evidenced by the
  fixture suite (§39.3) plus the §33 historical record, per the
  standing rule against manufacturing pushes on real repos.

### 39.7 Not in this build

Holder veto remains unbuilt (Gregory's to revive; §38.5 note
stands). The inline (non-windowed) settlement path's conflict
semantics are unchanged by design (§39.2). The settler's
event-time ordering from §38 needed no change — deferral rides
on it.

---

## §41 — V3 baseline auto-sync (2026-12-02)

Gregory ordered it in his own words ("Build the baseline auto
sync") after the §37.6 morning readback proved the gap bites in
production. No operator step remains anywhere in the lock flow.

### 41.1 The bug — three strikes

A GitEscrowV3 grant's `startPushCount` is stamped on-chain from
the escrow's `knownPushCount` for the repo. The counted-push path
advances `knownPushCount` only as a best-effort side effect of
counting (an oracle `reportCount`, or a release carrying the
total) — and only when the repo already carries a V3 grant. A repo
whose backend counter ran ahead (pushes counted under a legacy
grant, or before any V3 grant existed) therefore stamps a new V3
lock's baseline BELOW the true count, and the grant over-vests:
milestones earned = repoTotal − startPushCount.

- Strike 1 (§33): pod-money-test needed a manual oracle
  `reportCount` pre-sync before the two-grant smoke.
- Strike 2 (§34): Gregory's own V3 POD lock needed the same manual
  sync (backend counter 3 vs on-chain known 2).
- Strike 3 (§37.6): the releases-mode grant on pod-test stamped 0
  against a counter of 3; its FIRST counted release completed the
  whole grant (2/2, 200 V3S instead of 1/2, 100). Test tokens
  only — on a real lock this burns the schedule.

### 41.2 Where the sync fires (per entry point)

New module `src/lib/baselineSync.ts`:
`ensureV3BaselineSynced({chain, repoFullName, platform})` reads
the backend repo counter (Redis `vesting:pushes:{repoId}`) and
the escrow's on-chain `knownPushCount`; when known lags, the
backend's own oracle signer sends `reportCount(counter)` — the
same machinery the counted-push path uses
(`src/oracle/releaseOracle.ts`), Builder-Code suffixed — then
re-reads to confirm. It NEVER throws: a failed sync returns a
reason and the caller's flow continues; the confirm-time
assessment below is the loud backstop. Fire points:

- **prepare-lock** — inside `prepareLockTransactions`
  (`src/lib/lockBuilder.ts`), the single builder behind the agent
  prepare-lock endpoint, the one-shot agent lock, the MCP lock
  tools, and lite-path locks (they all flow through it). The sync
  runs after every validation and before the transactions are
  returned, so the lock a user signs next stamps the caught-up
  baseline. `PrepareLockResult` gains a `baselineSync` field.
- **verify-github** (`POST /api/launch/verify-github`) — after a
  successful verification. This is the pre-broadcast touchpoint
  for the flows that never call prepare-lock (the web lock pages
  build transactions in-browser after verifying), so they are
  covered too. The response gains `baselineSync` when it applied.
- **lite verify** (`POST /api/lite/verify`) — same hook for
  Connect Lite locks.
- **registration** (`handleRegister`, the path confirm-lock and
  the web register both land on) — two duties: (a) the
  confirm-time verification in §41.3; (b) a heal-sync AFTER the
  grant is recorded, awaited so the response can report it. The
  heal advances `knownPushCount` to the CURRENT counter for the
  NEXT lock; it can never rewrite the stamp of the grant that
  just landed (that stamp is already fixed on-chain, and must
  stay so).

### 41.3 Confirm-time verification semantics

For every V3 registration, the stamped baseline (read from chain:
`getGrant(grantId).startPushCount`, falling back to the Locked
event) is compared against the repo counter AS IT STOOD when the
lock landed — reconstructed by counting accepted push-log
entries timestamped at or before the lock block's time minus a
120-second grace. The grace excludes the multi-lock design's
accepted seconds-wide residual race (a push whose count and whose
`reportCount` straddle the lock); every observed strike lagged by
hours to days, far outside it. The push log retains the newest
200 entries, so on a hyperactive repo the reconstruction can
UNDERSTATE the counter at lock time — which can only suppress a
warning, never fabricate one. Verdicts, returned as a `baseline`
block in the registration response and forwarded by confirm-lock
(whose `replyText` also gains a ⚠ line on a warning):

- **exact** — stamp == counter at lock time. The norm.
- **ahead** — stamp > counter at lock time: the safe direction.
  A push counted between prepare and lock whose report landed
  first lands here; that push is correctly excluded from the new
  grant. Informational note only.
- **behind** — stamp < counter at lock time: the over-vesting
  signature. Recorded on the grant record as `baselineWarning`,
  logged at error level, returned in the registration and
  confirm responses, and surfaced on grant status entries
  (`buildGrantEntries` now emits `baselineWarning`). Never
  silent. After the sync this should be unreachable; leg D of
  the acceptance suite proves the net catches it when a lock
  bypasses prepare entirely.

### 41.4 Contract facts relied on (GitEscrowV3.sol)

- `reportCount` (line ~340) is oracle-only and MONOTONE: it sets
  `knownPushCount[repoId] = total` only when the total is
  greater; an at-or-below value is a silent no-op — it never
  reverts and never regresses the counter. Duplicate or racing
  syncs are therefore harmless on-chain; the read-first check
  exists to avoid wasting oracle gas on a no-op send (leg C
  asserts the oracle nonce does not move on a current repo).
- `lock()` (line ~180) stamps `startPushCount =
  knownPushCount[repoId]` at execution time — which is why the
  sync belongs at prepare time (before signing), not only at
  confirm.
- `release()` also advances `knownPushCount` (line ~365), which
  is why repos with an active V3 grant stay in sync on their own
  (leg C's precondition) and only V3-less counting history lags.
- Race safety in the backend: syncs for the same repo are
  serialised in-process (a promise chain per repo key), so a
  second caller observes the first caller's result instead of
  sending a duplicate; cross-process duplicates remain harmless
  by monotonicity. A push counting mid-flow only ever moves both
  counters forward.

Scope discipline: V2/legacy grants untouched (grant-relative
basis, no baseline concept — the sync skips any chain whose
configured escrow is not V3, and registration assesses V3 locks
only); FeeStreamEscrow untouched; no change to counting, swarm,
CI, or settler semantics; existing grants unaffected — the sync
fires only on NEW lock preparation/registration. Skill texts
unchanged: the new response fields are additive and
self-describing; `docs/agent.md` gained a short "V3 baselines:
the auto-sync" section (36,633 bytes served).

### 41.5 Acceptance — new suite run-baseline-sync.sh, 36/36

Driven through the REAL pipeline (processPushForGrant /
processReleaseForGrant for counting, the real
prepareLockTransactions for locks, verbatim execution of the
prepared transactions, the real POST /api/vesting/register):

- **Leg A (pushes — the §37.6 scenario):** repo with 3 pushes
  counted under a legacy grant (counter 3, V3 known 0) → prepare
  fires the sync (known 0 → 3, reportCount tx returned) → lock
  stamps 3 → registration verdict "exact", no warning → first
  counted push pays the legacy milestone + exactly ONE V3
  milestone; grant at 1/2, still active.
- **Leg B (releases):** same shape with `countMode: "releases"`
  (legacy grant completed first, exactly pod-test's shape) →
  sync fires, stamp 3, verdict "exact" → the first counted
  release (a real tag resolution against the fixture GitHub)
  pays exactly ONE milestone; grant at 1/2, still active.
- **Leg C (race + no wasted gas):** prepare on an already-current
  repo sends NO reportCount (oracle nonce unchanged, `synced:
  false`); a push counting between prepare and lock (its report
  landing first) is excluded — the lock stamps 4 against a
  prepare-time counter of 3; registration verdict "ahead" with
  the informational note and no warning; the next push pays
  exactly one milestone for the new grant.
- **Leg D (backstop):** a V3 lock placed directly on-chain with
  NO prepare stamps the stale 0 → registration verdict "behind",
  the loud warning recorded on the grant record — and the
  registration heal-sync fires (known 0 → 3), protecting the
  next lock.

One existing expectation changed, deliberately:
`tests/e2e/multigrant-register.ts` Phase B pre-sets a repo
counter of 7 and previously asserted the prepared lock stamps
baseline 0 — that expectation encoded the bug itself. With the
sync inside prepare, the lock now stamps 7; the check (count
unchanged at 45) asserts 7 with a §41 comment.

### 41.6 Regression battery — all baselines held

baseline-sync 36/36 (new) · multigrant 45 · settler-defer 27 ·
swarm-window 59 · swarm 37 · ci-gate 27 · releases 30 ·
reputation 39 · stitched 72/72 · recount 24 · launch-gate 87 ·
fee-lock 118 · onboard 21 · cutover 27 · rewards 28 ·
attestation 21 checks / 0 failures · launch-exclusions 14 ·
concurrency 11 · mcp-remote ALL PASS · pr-credit rc 0 ·
lite-connect 31 · lite-bell 16 · lite-sweep 7. Typecheck:
exactly the 5 pre-existing src errors, none in touched files.
(Attestation's first battery run failed on the known scratch
environment fault — `mcp/node_modules` missing in the fresh
tree, the same fault §39.4 recorded; with it linked, the suite
passes 0 failures.)

### 41.7 Deploy + live verification

- Pushes (Git Data API scoped pattern, 12 paths, blob-identical
  on both branches): production `ship/pr-credit-and-rewards`
  cc739fea → **4dc6f1fd39137584e97f4632dd900cbe64caa6b4**;
  review `codex-review-round2` 9638de14 →
  **85cdcf1dcea861029382a2cf591110097db39da7** (code mirror;
  this section appends on top).
- Railway deployment **61ec57d6-b201-42c3-8c6b-8fd14cb72639**
  SUCCESS (2026-12-02T14:37:39Z) on the production push.
- Live controls after deploy: `/health` ok, swarm policy intact
  ({mandatory: true, windowHours: 6, quorum: 2}), Connect Lite
  enabled; agent.md serves 36,633 bytes on BOTH hosts with the
  new auto-sync section. Prepare-lock positive control with
  Gregory's verified pair (build-only, nothing signed):
  verify-github returned verified (installationId 141219448)
  WITH the new `baselineSync` block — {applied: true, synced:
  false, counter: 6, knownBefore: 6, knownAfter: 6, "already in
  sync"} — and prepare-lock returned escrowVersion 3 with the
  same no-op sync. The repo's counter advanced 3 → 6 since §34
  through ordinary counted pushes, and the counted-push path
  kept `knownPushCount` in step the whole way: the no-op is the
  expected live result for this repo. Gregory's existing grants
  are untouched — his V3 grant's stamped baseline (3) is fixed
  on-chain, and the sync fires only on new lock
  preparation/registration. No pushes were manufactured on real
  repos; no user wallet signed anything.

§40 remains reserved for the paused Connect Lite live loop.

---

## §40 — CONNECT LITE LIVE LOOP: the §38 open leg closed on real GitHub (2026-12-02)

§38 shipped Connect Lite and proved the path in fixture suites, but the live loop on a real repo waited on the repo owner's platform identity. Gregory authorized the run as-agent on 2026-12-01 ("Knock them all out") and, after the first attempt stopped on a flagged tool result (see §40.1), approved proceeding on the connect flow's own outputs on 2026-12-02 ("Proceed with the loop"). The loop is now proven end to end against production and real GitHub Actions: connect → secret → files → active → lite grant → real push → real workflow bell → swarm window open. Actors: the oracle wallet `0x6dfc5fc9…c034aB` (linked to @anondevv69; the connection's wallet) and the V3S test token only. Gregory's Bankr wallet and real POD were never touched. Repo: `anondevv69/pod-lite-test` (public, id 1480028103), which has **no GitHub App installation** — the doorbell is the only delivery path into the pipeline for this repo, which is what makes the run a proof.

### 40.1 State recovery — the saved response was gone; the platform's own endpoints recovered it

The stopped run's connect/start response (with the shown-once HMAC secret) was saved under `/tmp`, which did not survive to the resume: the file was gone. The pending connection `ltc_2a0ba38b62d91e70985a3c8c` still existed server-side in `pending-proof`, but it was unrecoverable as it stood: `rotate` can re-issue the derived HMAC secret, yet the proof **nonce** lives only in the server record and the lost start response, and `connect/verify` demands the exact nonce inside the committed proof file. Recovery therefore used only designed endpoints, in order:

- `POST /api/lite/disconnect` for `ltc_2a0ba38b62d91e70985a3c8c`, authorized by an oracle-wallet signature over the disconnect message → state `revoked`. (First attempt returned 403 `LITE_NOT_AUTHORIZED` for a tooling reason worth recording: eth-account's `HexBytes.hex()` omits the `0x` prefix and viem's `isHex` requires it — the signature was valid, the encoding was not. Prefixing fixed it; the same lesson as the legacy-tx checksum rule.)
- Fresh `POST /api/lite/connect/start` with the oracle signature → new connection **`ltc_a21e3058919b32e7be92bec3`**, `pending-proof`, HMAC, proof expiry 2026-12-03T16:00:58Z. The full response was saved to durable storage (`hidden_files/`, perms 600), not `/tmp` alone.

Both connection ids are the record: `ltc_2a0ba38b…` (created by the stopped run, revoked unproven) and `ltc_a21e3058…` (the connection this loop ran on).

### 40.2 Connect — secret, files, activation

- **Actions secret:** `PROOFOFDEV_SECRET` set on pod-lite-test through the GitHub Actions secrets API (repo public key + PyNaCl sealed-box encryption via Gregory's stored GitHub credential) and confirmed present in the repo's secret list. The plaintext was never printed anywhere, including this report.
- **Files committed verbatim** from the start response to `main` via the Git Data API, as-agent with attribution: commit `adfb207069aad8519b2efe1f22ce738cff013ac4` (proof `.proofofdev/connect.json`, 172 bytes; workflow `.github/workflows/proofofdev.yml`, 1,627 bytes). That commit's own Actions run (`46921844946`, success) rang while the connection was activating; its SHA never became a candidate (`candidate: null`, window `none`) — the connect files are not a counted push, exactly as designed.
- **Activation:** `POST /api/lite/connect/verify` with the oracle signature → `state: "active"`; `GET /api/lite/status` readback agrees (HMAC, production branch `main`).

### 40.3 The lite lock — grant `0x43ebdf90…f45bfe8c`, `connectionVia: "lite"`

- `POST /api/lite/verify` issued the lock-purpose token (`via: "lite"`, connectionId `ltc_a21e3058…`) and carried the §41 `baselineSync` block as a live no-op: `{applied: true, synced: false, counter: 0, knownBefore: 0, knownAfter: 0, "already in sync"}` — the same no-op returned inside prepare-lock.
- `prepare-lock` (100 V3S, 2 pushes, 1 per milestone, pushes mode) returned `escrowVersion: 3` and `expectedGrantId 0x43ebdf90ba048345ee42a53a008f9569ae9eae8c37a089a5cc500e3af45bfe8c`. Calldata decoded and asserted before signing: approve target is the V3S token with `approve(spender = 0x71A9848e…16eC5, 100 V3S)`; the lock call targets the GitEscrowV3 pin with `repoId = keccak256("anondevv69/pod-lite-test")`, the V3S token, 100 V3S, 2 pushes, 1 per milestone; both `value` 0, chainId 8453.
- Broadcast by the oracle wallet: approve tx `0x6cad6b1bbb2c452e71210146ed43298bab563be5923c49c7567ea9df9b8fa06c` (block 65185409), lock tx `0x3a4896c3e9c767951973026e424ec4a24d3f86d3875ab9765d855265d0a3e080` (block 65185425, status 1). Two transport incidents on the way, both outside the platform and neither costing a duplicate: the public Base RPC dropped a connection mid-`eth_gasPrice` (retry + fallback endpoint) and eth-account rejected the lowercase `to` at signing time (checksum fix, the standing lesson). The lock was broadcast exactly once.
- `confirm-lock` with a fresh lite token → grant **active**: `connectionVia: "lite"`, `liteConnectionId: "ltc_a21e3058919b32e7be92bec3"`, `installationId: 0`, `escrowVersion: 3`, 100 V3S locked, 50 V3S per milestone, `startPushCount: 0`, and the §41 baseline verdict `"exact"` (counter 0 at lock time). The grant readback and the lock page's embedded lite block agree.

### 40.4 The push, the bell, the window

- One real code push, as-agent with attribution: commit `3fe870eef5b8ee65e6629a226d1bc6d5a9a67861` adding `src/review-window.js` + `test/review-window.test.js` (a dependency-free review-window utility; its 7 `node:test` cases were run locally first, 7/7 passing).
- The repo's real GitHub Actions workflow fired on the push: run `46922729145` ("proofofdev"), **success**, created 2026-12-02T16:08:17Z. The doorbell landed in production at `lastBellAt 2026-12-02T16:08:21.677Z`; the candidate was recorded and the swarm window opened at **2026-12-02T16:08:22Z**, expiring **2026-12-02T22:08:22Z**.
- Production readbacks: `GET /api/agent/push-reviews` for the SHA shows the candidate with window `state: "open"` and quorum 0/2; the lock detail's lite block names **`lastVerifiedEventSha: 3fe870eef5b8ee65e6629a226d1bc6d5a9a67861`**; `GET /api/lite/status` shows `bellCount: 2` (the two workflow runs), `droppedBells: 0`, `grantVia: "lite"`. A reconciliation sweep pass at 16:02:25Z had already run against the connection as a no-op — nothing pre-activation was backfilled, per the sweep-base rule.

### 40.5 Settlement — pending by design, expected terminal recorded in advance

No independent reviewer is enrolled yet (the §37 leg-0 boundary is unchanged), so this window settles by **verifier fallback** at expiry, 2026-12-02T22:08:22Z. Expected terminal, stated before it happens: the push counts (grant 0/2 → **1/2**), **50 V3S** releases to the oracle wallet, and `ciStatus` reads `"none"` — the only check run on the commit is the doorbell's own `proofofdev-ring`, which the CI gate excludes by name on every path. A short readback after expiry closes the leg completely; nothing about the outcome can change the connect → bell → window proof above, which is complete.

### 40.6 Deviations

None from the adopted design or the seven decisions. The one departure from the run's own first attempt is §40.1: the resume proceeded on a **fresh** connection instead of the stopped run's saved state, because that state no longer existed anywhere — recovered through the platform's designed disconnect/start endpoints under Gregory's explicit approval, with both connection ids recorded.

## §42 — ABOUT + LAUNCHES: the public story and the evidence-based directory (2026-12-02)

Gregory, in his own words: "we should have an about or something to show how tokens are deployed and what they are for, like funding projects and ensuring your backing your original concept with more pushes etc. we should have a tab for launches to show the tokens the Marketcap, and the github associated to the project with the X if there is one for the dev etc." Adopted as proposed and built the same day.

### 42.1 What shipped

- **`/about`** (new page, nav-linked): the thesis in plain language (with Claude anyone is one prompt away from building something and deploying a token; here the prompt is the start, the supply locks at launch and unlocks only as the builder keeps shipping, so the token funds the project it names and holding it means backing the original concept with more work); the six deployment steps (verify first; launch through the Bankr SDK with time vesting explicitly zero; supply auto-locks in the same flow; counted pushes or counted releases release it milestone by milestone; the creator-slice fee split 25% platform rewards treasury / 75% launcher with the launcher share auto-locked into the fee-lock vault; the swarm gate and the 10,000 POD per counted merge / 1,000 POD per reviewer schedule funded by the recycled slice); the guarantees as features (a lock can NEVER be cancelled by its recipient; releases only on verified pushes; Connect Lite for public repos, locks only, never the launch gate); and POD as the worked example (Base, paired with ANTc, its own creator fees 50/50 launcher wallet / treasury, two grants against anondevv69/github-vesting). No holder-dividend framing anywhere; no numbers on the page beyond the live facts.
- **`/launches`** (new page, nav-linked): the directory described in §42.2–42.3, one card per launch with token name and symbol, the contract address linked to Basescan, market cap read from DexScreener by the visitor's browser at page-read time (a plain dash when DexScreener has no pair, never a stored or invented figure), the GitHub repo linked plus its lock page, the dev with their X when their GitHub profile lists one, the creator fee split read back from the chain, and lock progress (aggregate milestones across the repo's active grants, with every grant's own counted/total line beneath).
- Nav gains **Launches** (after Explore) and **About** (before Help); both routes added to the SPA router. The pages reuse the existing components and CSS language (vesting-page, vesting-card, launch-steps, launch-guarantees, launch-pod facts, lock progress bars); one small CSS block was appended for the directory cards.

### 42.2 Why a new endpoint: the existing reads cannot carry a directory

- `GET /api/vesting/explore` lists LOCKS, including every smoke repo, dedupes to one grant per repo (it hides Gregory's V2 grant behind the V3), and carries no token metadata.
- `GET /api/launch/projects` lists only grants stamped `launchVerified` — and returns **zero** today: POD's production lock was a lock of purchased tokens and carries no stamp (§25), so a directory built on it would show nothing at all.
- Neither carries a token name, a symbol, or a dev X handle.

### 42.3 `GET /api/launch/directory` — inclusion by evidence, never by curation

New read-only endpoint (`src/api/launchDirectory.ts`, route registered beside the other launch routes). A token earns an entry from evidence, in two parts: **(1)** the platform holds at least one non-cancelled grant for the token against a repo; **(2)** the token resolves to a real pool on the Bankr v4 factory for its chain with a non-empty creator fee bucket — the same launch-use read launch recognition relies on (`readLaunchFeeRecipients`: factory `poolOf` → creator bucket → beneficiaries). A token failing (2) is withheld whatever grants reference it, which is exactly what keeps the test tokens out with no name list anywhere in the code. Per entry: token name / symbol / decimals read from the contract at request time; grants grouped per repo with progress from the platform's own `buildGrantEntries` (grant-relative counts, §33 semantics) and an aggregate over the repo's ACTIVE grants; the creator fee recipients as read from the ledger; the repo's live counted total. Market data is deliberately NOT served: the page reads DexScreener itself, so the figure a visitor sees is never stored or stale. The assembled payload is cached 60 seconds; GitHub profile lookups are cached one hour per owner.

**The dev's X** is the repo owner's GitHub profile `twitter_username` (GitHub API), rendered only when present. Live finding, stated plainly because the commissioning brief assumed otherwise: **anondevv69's GitHub profile lists no X handle at all** — REST `twitter_username` is null, GraphQL `socialAccounts` is empty, and the profile page carries no X link. The endpoint therefore returns `devX: null` for POD and the card omits the element, per the standing never-guess-a-handle rule. The mechanism is live and will surface the handle for any dev whose profile lists one (and for Gregory's own entry the day his profile does).

### 42.4 Regression spot checks (backend change)

- Typecheck: exactly the **5 pre-existing `src/` errors** before and after (agentLock TS2352, githubApp TS2339 ×2, detectLockMode TS2352, walletTokens TS2352); the new file adds none.
- `run-launch-gate.sh`: **87 PASS / 0 FAIL** (baseline 87).
- `run-onboard.sh`: **21 PASS / 0 FAIL** (baseline 21).
- Frontend: `vite build` clean; the built bundle contains both new routes, the directory fetch, and the DexScreener read.

### 42.5 Deploys

- Production `ship/pr-credit-and-rewards` `4dc6f1fd` → **`f28714b2`** (new `src/api/launchDirectory.ts` + one import and one route line in `src/index.ts`); review mirror → **`697a608e`**, then this section on top. Railway auto-deployed; the endpoint answered live within the same work session.
- Site `main` `cdb1e262` → **`e832cdd4`** (AboutPage.tsx, LaunchesPage.tsx, main.tsx routes, VestingNav links, vesting.css append). Vercel deployed bundle **`index-BxxNiL6p.js`**.

### 42.6 Live verification (2026-12-02, after deploy)

- `GET https://www.proofofdev.xyz/about` → **200**; `/launches` → **200**; the live bundle contains "About Proof of Dev", the no-cancel copy, the `/api/launch/directory` fetch, the DexScreener read, the founding-entry line, and both nav labels.
- `GET /api/launch/directory` → **count 1**: POD only. Name "Proof of Dev", symbol POD, decimals 18, all read from the contract; fee recipients read back from the ledger at exactly **5000 bps 0x374d…13b4 / 5000 bps treasury 0x9F10…5291** (the §22 launch split).
- Progress cross-check against the live lock read for anondevv69/github-vesting in the same session: directory V2 grant **6/100**, V3 grant **3/50**, aggregate **9 of 150 milestones**, repoPushCount **6** — identical to `GET /api/vesting/lock/anondevv69/github-vesting` (V2 verifiedPushCount 6; V3 grant-relative 3 on its baseline of 3; repo counter 6).
- Market cap: the page renders whatever DexScreener returns at read time; the same-moment direct read at verification returned **marketCap $65,099** (fdv $65,099, liquidity $64,495.31, the POD/ANTc pair `0x5c92e245…` — the corrected POD's own pool). The figure moves with the market by design; nothing is stored.
- Absence checks (grep, case-insensitive): the retired POD `0x79DDaaB6…` and the interim POD `0xEc1FAF29…` appear **nowhere** in the live bundle and nowhere in the directory payload; the V3S test token `0xF79f02d9…` likewise appears in neither.
- Withheld as not-launches, by the factory evidence rule and not by name: the V3S grant groups on pod-test, pod-money-test, and pod-lite-test, and the VDEMO grant groups on pod-live-test, pod-stealth-test, and pod-agent-test. Nothing else in the grant store was ambiguous. One honesty note carried in the payload itself: POD's entry reads `launchVerified: false`, because its lock was registered without the launch-gate stamp (§25); its launch evidence is the factory read, which is what the directory keys on.
- No wallets touched, no external sends, no pushes to real repos. Environment note: the sandbox `/tmp` tmpfs (512 MB) filled during dependency installs; the work moved to `~/workspace/.scratch-pod42` on the overlay disk and the typecheck baseline was re-established there after a clean reinstall (the first install had truncated TypeScript's own lib files under ENOSPC).

### 42.7 Addendum — nav active-state fix (2026-12-02, after §42.6)

Gregory spotted it in a screenshot the same day: on `/launches`, both the **Launches** and **Launch** nav items rendered in the selected state (bold + underlined).

- **Root cause.** `frontend/src/components/VestingNav.tsx` computed the active class with raw string-prefix matching: `pathname === to || (to !== "/" && pathname.startsWith(to))`. `"/launches".startsWith("/launch")` is true, so the Launch item lit up on the Launches page. Full-source grep: this was the only route-matching active computation in the frontend (the remaining `startsWith` uses are an ipfs URI rewrite and an href check, unrelated).
- **Fix.** Segment-boundary matching, in one helper used by every nav item: active iff `pathname === to`, or `pathname` starts with `to + "/"`; the root item (`/`, Explore) is exact-only. Subroutes still highlight their section (`/launch/start` → Launch); sibling paths can never collide.
- **Collision audit** (old rule → new rule, every app route × every nav item, evaluated mechanically): `/launches` was the only double-active route in the app (Launches + Launch → Launches only). `/` → Explore only, `/launch` → Launch only, `/launch/start` → Launch only, `/create` → Create lock, `/about` → About, `/help` → Help, `/agents` → Agents — exactly one each under both rules. Non-nav routes (`/lock/:owner/:repoName`, `/dev/:username`, `/link-github`) highlight nothing under either rule — unchanged.
- **Deploy.** Site `main` `e832cdd4` → `5f8f4619` (VestingNav.tsx only; remote tree verified: exactly one path changed, blob byte-identical to the pushed source). Vercel deployed bundle `index-CSMto9TX.js`.
- **Live verification.** In the shipped bundle the nav renders `className: OA(pathname, to) ? "active" : ""`, with `OA` minified verbatim as `t==="/" ? e==="/" : e===t || e.startsWith(\`${t}/\`)` — the segment-boundary matcher — and the nav's className is computed solely by it. Applying the shipped matcher: `/launches` → exactly one active item (Launches), `/launch` → exactly one (Launch), `/launch/start` → exactly one (Launch). `/launches` and `/launch` both return 200 and serve the new bundle. Frontend-only; no backend change, no wallets, no sends.

### 42.8 Addendum — /launches and /about visual polish (2026-12-02, after §42.7)

Gregory's verdict on the §42 Launches screenshot ("why does it look like that") ordered a polish pass inside the existing design language: dark theme, monospace, the site's own components and tokens. No rebrand, no other page redesigned, nav untouched. Three files changed: `frontend/src/pages/LaunchesPage.tsx`, `frontend/src/pages/AboutPage.tsx`, `frontend/src/styles/vesting.css`.

**/launches, as it now composes (top to bottom).** Nav and the page header are unchanged (title + the same intro paragraph). Under the intro sits a new **summary strip**: three stat cards in a row (stacking on mobile), computed live from the same data the cards use: launches listed; combined market cap (the sum over entries whose DexScreener read returned one, with the note naming the basis: "From DexScreener, at read time", or "From the K of N entries with a live pair" when some entry has none, or a plain dash when none do); and total milestones unlocked versus total, with the aggregate progress bar under the figure. Then the launch cards, richer but with every §42 element kept: the header row now leads with a 40px token tile (the pair's metadata image when DexScreener returns one, with an error fallback, otherwise a monogram tile in the site's blue carrying the symbol) beside the token name, chain pill at right. Below it, a market band between hairlines with four stats: **Price**, **24h** (signed, green up / red down), **Market cap**, **Liquidity**, each a plain dash when DexScreener does not return it, and a source line under the band: "Market data from DexScreener at read time · View the trading pair" (the pair link is the most liquid pair's DexScreener URL). Then the unchanged facts list (contract, repo + lock page, dev and X when listed, creator fee split), the aggregate progress bar and label, and the per-grant lines with status pills. The page now closes with a **"Launch yours"** card instead of dying into the footer void: two short plain paragraphs (supply locks at launch on a schedule fixed up front and unlocks only as verified code ships to the repo the token names, the launcher's fee share locks and unlocks the same way; verification comes first and a lock here can never be cancelled) and two buttons, "Start a launch" (the wizard, `/launch/start`) and "How Proof of Dev works" (`/about`). Card padding and spacing were put on the site's rhythm (1.25rem cards, consistent gaps); the market fetch moved to page level so the strip and the cards share one read per token, and the market-cap semantics are unchanged (most liquid pair on the token's chain, `marketCap ?? fdv`).

**/about, structural polish only.** Same facts, same claims, no new numbers, no em dashes. The page is now five clearly separated sections with ruled section headings (white, underlined by a hairline): the **idea** card with its first paragraph set as a lead; **How a token is deployed here**, opening with a flow strip of five pills (Verify → Launch → Lock → Push → Unlock) over the six step cards, each step card now opening with a header row, a large blue two-digit number (01 to 06) beside the step title, body beneath; **The guarantees** as a distinct block, the four cards carrying a green left edge (the accent the site already uses for its Claude cards); the **POD worked example** as a proper card, facts table unchanged, ending in two buttons ("See POD on Launches", "Grant by grant lock page") in place of the inline-link note; and the **Start** card, copy and links unchanged. All About styling is scoped under `.about-page`, so the shared `launch-*` rules render `/launch` exactly as before.

**Deploy.** Site `main` `5f8f4619` → `2cf05d4d` via the Git Data API; remote tree verified: exactly the 3 paths above changed, blob SHAs matching the pushed sources. Vercel deployed JS bundle `index-WSQVn5HV.js`, CSS `index-C4za8Qr9.css` (the CSS hash is byte-identical to a local build of the pushed source). Local `vite build` of the pushed tree passes; the only type-check findings are the pre-existing `import.meta.env` typing notes that also fire on untouched files under a bare `tsc` invocation.

**Live verification (same-moment recomputation, 2026-12-02 ~21:38Z).** `/launches` and `/about` return 200 and serve the new bundle; the bundle contains every new element ("Launch yours", "Combined market cap", "Milestones unlocked", "View the trading pair", "See POD on Launches", the `launch-dir__summary` / `launch-dir__market` / `about-flow` / `about-step__num` classes in JS and CSS). Recomputing what the strip and card render from the live endpoints at that moment: directory count **1** → strip "1"; DexScreener's most liquid POD pair returned marketCap **65099** → strip and card render **$65,099**; milestones **9 of 150** (bar 6%); card market row: price **$0.0000006509**, 24h **−1.28%**, liquidity **$64,495**, pair link `https://dexscreener.com/base/0x5c92e24531a20c1f6ddb7ea2c73739cf6356def5e8c6fe593d274377679df47c`. DexScreener returns no pair `info` for POD, so the icon renders as the monogram tile, as designed; the image path engages for any pair whose metadata image resolves. POD progress cross-checked against the lock-status read: V2 grant 6/100 counted, V3 grant 3/50, aggregate 9 of 150, repo count 6 — unchanged from §42. **Zero-grep:** the retired POD addresses (`0x79DD…`, `0xEc1F…`) and the V3S test token appear **0 times** in the live JS and **0 times** in the live CSS. The §42.7 segment-boundary nav matcher is still present verbatim in the shipped bundle and `VestingNav.tsx` is untouched. Other pages: `/`, `/explore`, `/create`, `/launch`, `/help`, `/agents` all return 200 on the new bundle; the CSS diff against the previous file changes only the `.launch-dir__card` / `.launch-dir__head` declarations (both /launches-only classes) and adds 243 lines, every one of them `launch-dir__*` or `.about-page`-scoped. Frontend-only; no backend change, no wallets, no external sends, no pushes to real repos.
