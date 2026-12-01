# Connect Lite Design — Auto-Connect for Locks on Public Repos

Status: **DESIGN ONLY** (Gregory's order, 2026-12-01: after the
bankrbot thread proposed CI checks, release tags, holder veto, swarm
verification, and a simpler GitHub connection, Gregory asked how
auto-connect could work, reviewed the doorbell shape in chat, and
ordered: "Spec the auto connect lite path"). No code, no deploys, no
behaviour change in this run. This document is written to be built
from without further design work.

## Why

Connecting a repo to Proof of Dev today takes two separate GitHub
handshakes:

1. **Install the GitHub App** on the repo (App settings → select
   repositories), which is what delivers push/tag webhooks and lends
   the backend its installation token for reads.
2. **Link the wallet** through an OAuth session, which is the
   identity proof that binds a GitHub login to a wallet.

Handshake 2 is not friction to remove — §37 proved it is the identity
proof itself: two manufactured test reviewers were refused enrolment
(`SWARM_WALLET_NOT_LINKED`) precisely because no API-only link path
exists. Connect Lite does not touch it.

Handshake 1 is the friction bankrbot pointed at ("a repo-level
webhook or a CI workflow file committed to the repository that pings
your verification backend directly"). For a **public** repo, the App
installation buys two things: event delivery, and authenticated
reads. Both have a public substitute:

- Event delivery can be a **doorbell**: a small GitHub Actions
  workflow the developer commits, which pings the backend on push
  and tag events.
- Reads of a public repo (commits, compares, tags, check runs) are
  available from GitHub's public API with no installation at all —
  the codebase already does this in one place
  (`fetchClaimFileFromGithub`, `src/lib/repoClaims.ts:225-258`,
  falls back to an unauthenticated `api.github.com` fetch when no
  installation exists).

So Connect Lite is: **the workflow rings, the backend verifies
everything itself.** The workflow is never a data source. Every fact
the pipeline counts on — the diff, the line count, the fingerprint,
the tag's commit, the CI verdict — is read back from GitHub by the
backend, exactly as the App path reads it today. What lite gives up
is event *completeness* (a developer can edit or delete their own
workflow), and §8's reconciliation sweep is the price of that delta:
deleting the doorbell can delay settlement, never dodge it.

Lite is for **locks on public repos only**. Launches keep the full
App gate, unchanged, forever, unless Gregory separately reverses the
2026-11-25 verification-gate decision (§6, Decision 3).

---

## DECISIONS FOR GREGORY

Each item has a recommendation. Nothing in the build phase should
re-litigate these without coming back here.

1. **Credential model — HMAC secret in Actions secrets, bearer as
   fallback.** *Recommendation: HMAC primary.* The platform
   generates a per-connection key, shows it once, and the developer
   stores it as the Actions secret `PROOFOFDEV_SECRET`; every bell
   is HMAC-SHA256-signed. The alternative — a bearer token committed
   inside `.proofofdev/connect.json` — is zero extra steps but is
   public by construction on a public repo. §3 shows a leaked bell
   credential can do almost nothing (it can only trigger evaluation
   of real commits; the backend reads everything itself), so this is
   a spam-attribution decision, not a safety decision. Bearer stays
   as the documented fallback for repos that cannot use Actions
   secrets. *Cost of the other way:* bearer-only removes the one
   setup step lite exists to remove friction from — but makes every
   connection's bell budget spendable by anyone who can read the
   repo, forever, with rotation requiring a recommit.
2. **Reconciliation cadence — sweep every 6 hours, stale after 24h
   of silence.** *Recommendation: ADOPT.* Each active lite
   connection is swept every 6 hours (§8); if the production branch
   has moved and no bell has arrived within 24 hours of the head
   commit, the connection is marked `stale` on every surface.
   *Cost of the other way:* a faster sweep (hourly) multiplies
   public-read spend per repo ~6× for a latency gain nobody's
   vesting can feel inside a 6-hour swarm window; a slower one
   (daily) lets a dead doorbell hide for a day.
3. **Lite and the launch gate — never.** *Recommendation: a lite
   connection NEVER satisfies launch verification.* `prepare-launch`
   and `onboard` keep requiring an App-backed token;
   `LAUNCH_VERIFICATION_REQUIRED` behaviour is byte-for-byte
   unchanged (§6). Lite tokens are purpose-bound to locks. *Cost
   of the other way:* letting lite verify launches reopens the
   2026-11-25 gate decision — launch recognition would rest on a
   connection the developer can silently dismantle, and the
   launch path's installation reads (§0.3) would still be missing.
4. **Public display — show it.** *Recommendation: lite connections
   are shown on lock pages* with a "Connect Lite" badge and the
   connection health (state, last bell, last verified event). The
   trust delta vs the App path is real (§7); the platform's pattern
   is to label it, not hide it. *Cost of the other way:* hiding the
   badge makes a lite lock indistinguishable from an App lock on
   the one surface spectators actually read — the trust delta
   becomes a surprise instead of a disclosure.
5. **Who may connect — repo owner only.** *Recommendation: lite v1
   requires the connecting GitHub login to be the repo OWNER*
   (publicly verifiable with no installation). Admins and
   collaborators use the App path, where
   `getCollaboratorPermission` (`src/github/githubApp.ts:117-136`)
   can check them. Revisit only if owner-only proves too narrow in
   practice. *Cost of the other way:* admitting admins requires a
   collaborator-permission read the public API cannot make
   unauthenticated — lite would need a user token in the loop,
   reintroducing a handshake it exists to remove.
6. **Sweep behaviour on gaps — evaluate and count.**
   *Recommendation: the sweep runs missed events through the
   identical pipeline* (verifier → swarm → CI gate → claim), in
   order, under the same cooldown/daily-cap semantics (§8). A sweep
   that only reported gaps would make workflow deletion an escape
   hatch; a sweep that counts makes deletion pure self-harm.
   *Cost of the other way:* a report-only sweep hands every lite
   developer a working "pause counting whenever I like" switch —
   the exact completeness hole the App path doesn't have.
7. **Grant-less repos — lite requires a grant.**
   *Recommendation: no grant-less reward counting over lite bells.*
   The grant-less path (audit H1, `processPushGrantless`) exists
   because an installed App webhooks repos the platform never
   onboarded. A lite repo has no ambient presence at all — no
   connection, no grant, no bells accepted. *Cost of the other
   way:* grant-less lite counting would pay rewards on repos whose
   only platform relationship is a file anyone could commit —
   reward surface with no verified owner behind it.

---

## 0. Ground truth — what the code does today

Every design point below depends on these facts, read from the tree
at review head `cd9f2e82` (§37). Where the design brief's shape and
the code disagree, the disagreement is named, not papered over.

### 0.1 One gate serves both locks and launches today

There is **no separate lock gate**. `POST /api/launch/verify-github`
(`src/api/launchVerify.ts:523`, `handleLaunchVerifyGithub`) issues
an HMAC token via `verifyGithubForLaunch`
(`src/lib/launchGate.ts:123-215`) after three checks: (a) the App is
installed and can access the repo (`resolveInstallationForRepo`,
`launchGate.ts:143-156`; failure = `LAUNCH_APP_NOT_INSTALLED`), (b)
the login owns the repo or is an admin (`launchGate.ts:158-176`),
(c) the wallet is linked to the login (`launchGate.ts:178-185`;
failure = `LAUNCH_WALLET_NOT_LINKED`). The token's claims
(`LaunchVerificationClaims`, `launchGate.ts:61-71`) bind
`{githubLogin, repo, wallet, chainId, installationId, nonce}` for
15 minutes (`LAUNCH_TOKEN_TTL_SEC`, `launchGate.ts:59`).

That same token gates the lock path: `handleAgentPrepareLock` and
`handleAgentConfirmLock` both call `requireLaunchGate`
(`src/api/agentLock.ts:90-113`, call sites `:354` and `:456`), which
runs `validateLaunchToken` and 403s with the gate's codes. "Locks
only" therefore cannot mean "reuse the existing lock check" — it
requires a **purpose split in the token itself** (§6).

### 0.2 Prepare/confirm-lock ALSO hard-require the installation

Independently of the token, both lock handlers call
`checkGithubInstallation` (`src/api/agentLock.ts:168-202`, call
sites `:375` and `:521`), which resolves the installation and
validates access, returning 400 "GitHub App required" otherwise.
Lite must replace **both** checks on the lock path, not just the
token. (The web registration handler has the same requirement —
`src/api/register.ts:535-560` — and is explicitly out of lite v1's
scope; see §6.4.)

### 0.3 The counting pipeline's reads are installation reads

The bell alone changes nothing, because every GitHub read in the
counting path goes through an installation Octokit:

- Release resolution: `octokitFor` in
  `src/github/releaseVerifier.ts:86-101` resolves an installation
  and returns null without one ("No GitHub App installation can
  read … — release not counted", `:137-142`).
- CI gate: `evaluateCiGate` in `src/github/ciChecks.ts:99-204`
  resolves the installation the same way; no installation →
  `unknown-error` pass (`:125-127`).
- PR credit: `resolveMergedPrCredit` in `src/github/prCredit.ts`
  (installation resolution at `:109-116`) returns null without one,
  silently degrading a merged PR to the raw-push flow.

So the load-bearing build item is a **public-read seam** (§5) that
these three modules route through. The encouraging pattern is
already in the tree: all three treat `installationId` 0/absent as
"resolve it yourself", and `GrantRecord.installationId` is the only
field that has to learn the value 0 (§0.4).

### 0.4 Grant records assume an installation

`GrantRecord.installationId: number` is non-optional
(`src/lib/redis.ts`, GrantRecord type). `processPushForGrant`
passes it into the CI gate and PR credit
(`src/github/processPush.ts:1070-1081`); `processReleaseForGrant`
passes it to release resolution (`:1181-1187`). Lite grants store
`installationId: 0` plus two new fields (§6.5). Every current
consumer already guards with `installationId && installationId > 0`
before using it (e.g. `prCredit.ts:110-111`,
`releaseVerifier.ts:93-95`), so 0 is a safe sentinel once the read
seam exists.

### 0.5 The recount replays the log, not GitHub

`src/lib/recount.ts` certifies a repo's counter by replaying the
**recorded push log** through the verifier's rules (its header,
`:1-58`, is explicit: pushes whose webhooks were never delivered
"leave no entry at all"). §8's sweep therefore cannot be a recount
feature. What the sweep builds on is the recount's *contract*: any
event the sweep evaluates must land in the push log in the same
shape the webhook path writes (`recordVerifiedPush` /
`recordRejectedPush`, `src/github/pushVerifier.ts`), so a later
recount still certifies the counter. The sweep is a new
GitHub-history reader feeding the existing pipeline; the recount
stays the independent reconstruction over whatever the pipeline
recorded.

### 0.6 The §37 check-run unknown is still open

Whether the production App installation token can read check runs
on real repos is unresolved at the time of writing (§37.5; the
readback is scheduled for 2026-12-02). The CI gate already fails
open on lookup errors (`unknown-error`, `ciChecks.ts` policy
header). Lite's design (§5.4) therefore treats workflow-reported CI
conclusions as **hints that are always cross-checked** and never
lets a self-report become a gate verdict — the design does not
depend on how §37.5 resolves, in either direction.

---

## 1. Scope and non-goals

### 1.1 In scope

- An alternative connection for a repo that carries (or will carry)
  **locks**: event delivery (push + release-tag bells) and the
  lock-path verification requirement, for **public** GitHub repos
  whose production branch is one of `main`, `master`, `production`,
  `prod` (the verifier's set, `src/github/pushVerifier.ts:23` —
  a repo whose default branch is outside that set can never count
  on any path, so lite refuses it at connect time instead of
  connecting a dead repo).
- Both counting modes (§10): branch pushes and semver release tags.
- The agent-driven connect flow (§2.5): an agent generates the two
  files and pushes them with the user's own GitHub credentials.
  No step of the lite flow visits GitHub App settings.

### 1.2 Non-goals — what stays App-only, and why

| Capability | Why App-only |
|---|---|
| Launches (`prepare-launch`, `onboard`, fee-stream onboarding) | Gregory's 2026-11-25 gate: anyone deploying on the platform or through an agent passes App verification first. The launch path also needs installation reads for vault/fee-grant validation (`src/api/launchVerify.ts`). Decision 3. |
| Private repos | Every lite read is a public read. A private repo 404s to the public API, indistinguishably from a missing one. |
| Fee-stream grants / FeeLockVault onboarding | A launch artefact (above), registered through the launch path (`GrantRecord.feeLockVault`, `src/lib/redis.ts`). |
| Grant-less reward counting | Decision 7. |
| Wallet↔GitHub linking | Unchanged by design. The OAuth session link (`src/lib/githubSession.ts`, magic-link flow) remains the only link path; §37 is the standing proof of why. |
| Web registration (`POST /api/vesting/register`) | Keeps requiring an installation in lite v1 (§6.4). Lite grants register through `confirm-lock`. |

### 1.3 What lite is not

Lite is not a weaker verifier. The candidate a bell produces runs
`evaluateAndRecordPush` (`src/github/processPush.ts:139`) — the same
function the App webhook's candidates run — with the same swarm
gate, CI gate, atomic claim, and attestation. The only differences
are how the event arrives and which credential reads GitHub.

---

## 2. Connect flow, end to end

### 2.1 Actors and prerequisites

The connector is a GitHub login + wallet pair that could already
pass verify-github checks (b) and (c): the login **owns** the repo
(Decision 5) and the wallet is **already linked** to the login
through the existing OAuth link flow. Lite changes how the repo is
reached, never who may speak for it.

### 2.2 Step 1 — connect request

`POST /api/lite/connect/start` — new handler
`src/api/liteConnect.ts`, route registered in `src/index.ts`
alongside the launch routes (`src/index.ts:223-228`).

Request:

```json
{ "githubLogin": "anondevv69", "repo": "anondevv69/some-repo", "wallet": "0x…" }
```

The handler is proof-based, not session-based — the same style as
`verifyGithubForLaunch` (`launchGate.ts:123`), which also takes an
unauthenticated request and proves every fact server-side:

1. Normalise the repo (`normalizeRepoFullName`), split owner/name
   (`splitRepo`, `src/lib/repoId.ts`).
2. Public repo read (`repoReads.getRepo`, §5): 404 →
   `LITE_REPO_NOT_FOUND`; `private: true` → `LITE_REPO_NOT_PUBLIC`
   (with App-install guidance in the message); `owner.login` ≠
   `githubLogin` (case-insensitive) → `LITE_NOT_REPO_OWNER`;
   `default_branch` ∉ production set → `LITE_BRANCH_NOT_PRODUCTION`.
   The response also captures the repo's **numeric GitHub id** —
   it keys the connection against renames/transfers (§9.4).
3. Wallet link check: `isWalletLinked(login, wallet)` — the exact
   check at `launchGate.ts:178`. Unlinked →
   `LAUNCH_WALLET_NOT_LINKED` (same code as the App gate; the fix
   is the same link flow).
4. Existing connection for the repo: an `active` one →
   `LITE_ALREADY_CONNECTED` (rotate/disconnect are the verbs for
   changing it, §9); a `pending-proof` one is replaced (new nonce,
   old nonce dies).
5. Issue the proof nonce: 16 random bytes hex (the
   `launchVerifyNonce` pattern, `launchGate.ts:190`), stored at
   `KEYS.liteProofNonce(nonce)` and on the new `LiteConnection`
   record in state `pending-proof`, TTL 24h — the repo-claim
   challenge precedent (`CLAIM_CHALLENGE_TTL_SEC`,
   `src/lib/repoClaims.ts:20`). The record also captures
   `startHeadSha` — the production branch's head in the step-2
   read — which becomes the reconciliation sweep's initial base
   (§8.2), so no commit made after connecting began can fall into
   a gap between the two files landing.
   A failed start (any check in steps 2–3) writes **nothing**: no
   record, no nonce. Probing the endpoint cannot litter state for
   repos the requester doesn't own.

Response — everything the developer (or their agent) needs, in one
payload, so no second round trip exists:

```json
{
  "ok": true,
  "connectionId": "ltc_…",
  "state": "pending-proof",
  "expiresAt": "…",
  "credentialKind": "hmac",
  "secret": "pod_lite_key_…",          // shown ONCE, §3; absent on re-issue
  "secretName": "PROOFOFDEV_SECRET",
  "files": {
    "proof":    { "path": ".proofofdev/connect.json",
                  "contents": "<exact bytes, §2.3>" },
    "workflow": { "path": ".github/workflows/proofofdev.yml",
                  "contents": "<exact bytes, §2.4>" }
  },
  "verifyUrl": "https://api.proofofdev.xyz/api/lite/connect/verify"
}
```

### 2.3 The proof file

`.proofofdev/connect.json` — the directory is already reserved:
`pushVerifier.ts` IGNORED_PATTERNS excludes `/^\.proofofdev\//`,
so committing the connect files can never itself be a counted
push, on either path.

```json
{
  "v": 1,
  "connectionId": "ltc_9f2c…",
  "repo": "anondevv69/some-repo",
  "nonce": "3fa9…",
  "credential": "hmac"
}
```

The nonce is the proof. It is issued only after the owner + link
checks above, is bound to the connection record (repo, login,
wallet), is single-use, and expires in 24h. The file's *contents*
are not secret in HMAC mode (the secret lives in Actions secrets);
in bearer fallback mode the file additionally carries the token —
see §3 for exactly what that gives away (a doorbell key, nothing
else).

### 2.4 The workflow file

`.github/workflows/proofofdev.yml` — generated with the repo's
actual production branch substituted. Mode A (standalone doorbell,
the default):

```yaml
name: proofofdev
on:
  push:
    branches: [<production-branch>]
    tags: ['**']
permissions:
  contents: read
jobs:
  ring:
    name: proofofdev-ring
    runs-on: ubuntu-latest
    steps:
      - name: Ring the Proof of Dev bell
        continue-on-error: true
        env:
          POD_SECRET: ${{ secrets.PROOFOFDEV_SECRET }}
        run: |
          payload=$(jq -n \
            --arg repo "$GITHUB_REPOSITORY" \
            --arg ref "$GITHUB_REF" \
            --arg before "${{ github.event.before }}" \
            --arg after "$GITHUB_SHA" \
            --arg runId "$GITHUB_RUN_ID" \
            --arg runAttempt "$GITHUB_RUN_ATTEMPT" \
            '{v:1, repo:$repo, ref:$ref, before:$before, after:$after,
              workflow:{runId:($runId|tonumber), runAttempt:($runAttempt|tonumber), name:"proofofdev"},
              reportedChecks: [], sentAt: (now | todateiso8601)}')
          sig=$(printf '%s' "$payload" | openssl dgst -sha256 -hmac "$POD_SECRET" -r | cut -d' ' -f1)
          curl -sS -X POST https://api.proofofdev.xyz/api/lite/bell \
            -H "content-type: application/json" \
            -H "x-pod-connection: <connectionId>" \
            -H "x-pod-signature: sha256=$sig" \
            --data-binary "$payload" || true
```

Notes the build must honour:

- **The ring job is failure-proof, deliberately.** Its step is
  `continue-on-error: true` and its `curl` ends in `|| true`: a
  bell that fails (backend down, secret not yet set) must never
  make the job conclude `failure`, because the job's own check
  run lands on the very commit the CI gate will later judge
  (§5.4). A lost bell is the sweep's problem, never the commit's.
- The job is named `proofofdev-ring` so the CI gate can exclude
  exactly it (§5.4). Mode B's reporter job is likewise named
  `proofofdev-report` in the snippet, for the same exclusion.
- `tags: ['**']` rings for every tag; the backend ignores
  non-semver tags exactly as the webhook handler does today
  (`webhookHandler.ts:63-79`). Tag pushes report `before` as the
  zero SHA — harmless, because tag resolution never trusts it
  (§4.3).
- The job needs no checkout and no repo contents access beyond the
  event context; `permissions: contents: read` is belt-and-braces
  minimalism.
- A failed `curl` fails the job visibly in the Actions UI but can
  never fail the developer's own CI — this workflow is separate
  from it.

Mode B (embedded reporter, for repos with an existing CI workflow):
the platform also returns a **job snippet** the developer pastes
into their own workflow. This is the shape Gregory approved — a
reporter job that runs after the repo's own test job and reports
its conclusion:

```yaml
  proofofdev-report:
    needs: [<their-test-job>]
    if: always()
    runs-on: ubuntu-latest
    steps:
      - name: Report to Proof of Dev
        env:
          POD_SECRET: ${{ secrets.PROOFOFDEV_SECRET }}
          TEST_RESULT: ${{ needs.<their-test-job>.result }}
        run: |
          # identical bell POST, with
          # reportedChecks: [{ "name": "<their-test-job>", "conclusion": $TEST_RESULT }]
```

`needs.*.result` values (`success` / `failure` / `cancelled` /
`skipped`) are carried as **hints only** (§5.4). Mode B is an
offering, not a requirement: the backend cannot tell A from B and
must not care.

### 2.5 Step 2 — proof readback → active

`POST /api/lite/connect/verify` `{ "repo": "owner/name" }`:

1. Load the connection; no record or state ≠ `pending-proof` →
   precise error (`LITE_NO_PENDING_CONNECTION`, or the current
   state when already `active` — verify is idempotent for the
   developer's retry button).
2. Nonce expired → `LITE_PROOF_EXPIRED` (start again; cheap).
3. Read `.proofofdev/connect.json` **from the production branch**
   via `repoReads.getContents` (§5). Missing → `LITE_PROOF_NOT_FOUND`
   ("commit the file to <branch>, then verify again" — the hint
   names the branch, because committing the file to a feature
   branch is the common failure and is indistinguishable from not
   committing it at all from the production branch's point of view).
4. Re-run the ownership facts against a fresh `reader.getRepo`:
   the repo must still be public, still at the recorded numeric
   id, and still owned by `connection.githubLogin`. A transfer
   during the pending-proof window → `LITE_REPO_CHANGED` and the
   connection is revoked on the spot (§9.4) — the readback never
   activates a connection whose proof has already voided.
5. Parse and compare: `connectionId`, `repo`, `nonce` must all
   match the record. Any mismatch → `LITE_PROOF_MISMATCH` (and the
   nonce is burned on a nonce mismatch — a wrong nonce in the file
   means the file was not generated from this connection's start
   response; §12.3).
6. Mark `active`: `proof.verifiedAt`, `proof.proofCommitSha` (the
   branch head the read resolved at), nonce consumed. Two verify
   calls racing (an agent and its human both click) are safe:
   activation is idempotent, the second call observes `active`
   and returns it.

The agent-driven variant is the same two calls with a git push in
the middle: the agent calls `connect/start`, writes both files
verbatim, commits and pushes them **with the user's own GitHub
credentials** (their token, their SSH key — the platform is not
involved in the push at all), then calls `connect/verify`. At no
point does anyone open GitHub App settings; the only GitHub web
step in the whole flow is the one-time secret paste (§3.3), and
even that has an API path when the user's credential can write
Actions secrets.

### 2.6 After active

The connection alone counts nothing. The developer proceeds to
lock exactly as today — `verify` (§6) → `prepare-lock` →
sign → `confirm-lock` — and pushes/tags start ringing. A repo may
hold an active lite connection and no grant (bells then evaluate
to "no active grant" and stop, §4.4), and a grant may exist before
the connection (the lock registers; counting starts when events
do — the sweep backfills the gap, §8). The setup ordering
(files → secret → verify) is the recommended one, but **every
ordering converges**: a workflow committed before the secret is
set loses its early bells to 401s (and, per §2.4, its job still
concludes success), a proof committed before the workflow simply
has nothing ringing yet — and in both cases the sweep's initial
base is `startHeadSha` (§2.2), so the in-between commits are
evaluated once the connection is active.

---

## 3. Credential design

### 3.1 The two candidates

**(a) HMAC secret in Actions secrets.** The platform derives a
per-connection key (§9.3), displays it once in the `connect/start`
response, and the developer stores it as the repo Actions secret
`PROOFOFDEV_SECRET`. Bells carry `x-pod-signature: sha256=<hmac>`
over the raw body — the same construction the App webhook uses
(`verifySignature`, `src/github/webhookHandler.ts:21-30`,
timing-safe compare included).

**(b) Bearer token in the committed file.** `connect.json` carries
`"bearer": "pod_lite_…"`; bells carry `authorization: Bearer …`.
Zero setup steps beyond the commit — and on a public repo the
token is world-readable from the moment it lands.

### 3.2 What a leaked or forged bell can and cannot do

This analysis is why the choice is low-stakes, and it must stay
true in the build:

A bell is **not an event**. It is a request to evaluate one real
commit. Before anything counts, the backend independently reads
the commit, its diff, its tag, and its check runs from GitHub
(§5). Therefore a leaked credential lets an attacker:

- **Ring for real commits** — the evaluation runs and reaches
  whatever verdict the pipeline reaches for that commit anyway.
  The same commit would be evaluated when the real workflow rings,
  or by the sweep. No verdict changes.
- **Ring early** — timing only. Counting still waits for the swarm
  window, the CI gate, and the atomic claim.
- **Spam** — the one real cost: each forged bell burns backend and
  GitHub-API budget. This is a rate-limit problem (§3.4), not an
  integrity problem.

A leaked credential does **not** let an attacker invent a commit
(the compare/read 404s), fake a diff or a line count (read
server-side), fake a CI verdict (§5.4), attribute a push to a
different author (authorship comes from the read commit, §4.3),
double-count (the seen-SHA set + atomic claim,
`pushVerifier.ts` CLAIM_PUSH_LUA), or touch any other repo (the
credential is bound to one connection; the repo in the payload
must match it).

The residual difference between (a) and (b) is **attribution**:
with (b), anyone on earth can spend the connection's bell budget,
so spam can exhaust the rate limit and delay (never forge) real
bells — and the sweep (§8) bounds even that to one cadence of
delay. With (a), spending the budget requires the key, which
lives in exactly two places (the platform's derivation, the
repo's Actions secrets).

### 3.3 Recommendation

**Adopt (a) HMAC as the primary and default**, (b) bearer as a
per-connection fallback chosen at `connect/start`
(`"credentialKind": "bearer"`) for repos whose owners cannot set
Actions secrets (e.g. an agent credential with push rights but no
secrets rights). The connection record stores which kind it is;
the bell handler enforces that kind only. The one-time secret
paste is a GitHub web step, but it is the *repo's own* settings,
not the platform's App settings — and when the connecting
credential is a token with secrets-write access, the site/agent
flow sets it via `PUT /repos/{owner}/{repo}/actions/secrets/{name}`
(public-key + sealed-box encryption) with no web step at all.

### 3.4 Replay protection and rate limits (both kinds)

- **Freshness:** `sentAt` must be within ±10 minutes of server
  time, else `LITE_BELL_STALE`. (Workflow clocks are GitHub's;
  10 minutes is generous.)
- **Dedupe:** `SET NX` at `KEYS.liteBellDedupe(connectionId,
  runId, runAttempt)` with 24h TTL, checked after auth. A replayed
  bell returns `200 { ok: true, deduped: true }` and does nothing.
  GitHub run ids are unique per repo and monotonic, so a replay
  must reuse one — and reuse is exactly what the key catches.
  (Pipeline-level dedupe — the seen-SHA set — makes even a
  dedupe-bypassing replay harmless; this layer exists to make
  replays *cheap*.)
- **Rate limit:** per-connection token bucket at
  `KEYS.liteBellBucket(connectionId)`: 60 bells/hour sustained,
  burst 12. Excess → `429 { error: "rate limited", code:
  "LITE_BELL_RATE_LIMITED" }` and `droppedBells` increments on the
  record (a health signal, §11.3). A repo legitimately pushing
  more than 60 times an hour loses nothing but latency — the
  sweep reconciles.
- **Order of checks is a security property:** connection lookup →
  state → **auth** → freshness → dedupe → rate limit → *then* the
  first GitHub read. An unauthenticated request must never cause
  a GitHub API call, or the endpoint becomes a free proxy for
  burning the platform's read budget.

---

---

## 4. The event endpoint (the bell)

### 4.1 Route and payload

`POST /api/lite/bell` — handler `src/github/liteBell.ts`, route in
`src/index.ts` next to the App webhook (`src/index.ts:171`).

```json
{
  "v": 1,
  "repo": "anondevv69/some-repo",
  "ref": "refs/heads/main",
  "before": "9f2c…",
  "after": "b71a…",
  "workflow": { "runId": 19887766554, "runAttempt": 1, "name": "proofofdev" },
  "reportedChecks": [ { "name": "test", "conclusion": "success" } ],
  "sentAt": "2026-12-01T17:52:03Z"
}
```

Headers: `x-pod-connection: <connectionId>` plus the credential
(§3). `event` kind is derived from `ref` (`refs/heads/*` = push,
`refs/tags/*` = tag), never from a payload field — one less thing
to forge inconsistently.

### 4.2 Handler order

1. Body size cap + JSON parse; malformed → 400.
2. Connection lookup **by `x-pod-connection` first** (via
   `KEYS.liteConnectionById`), falling back to the normalised
   payload `repo`. Lookup by id is what makes bells survive a
   repo rename (§9.4): the workflow reports the *current* name,
   the record may still carry the old one. The payload repo must
   match the record's current or recorded name — a bell claiming
   a different repo than its connection is for →
   `400 { code: "LITE_REPO_MISMATCH" }`. Unknown either way →
   `404 { code: "LITE_NO_CONNECTION" }` (no GitHub call has
   happened yet, and none will for a bad request).
3. State: `pending-proof` → `409 LITE_NOT_ACTIVE`;
   `revoked` → `410 LITE_CONNECTION_REVOKED`; `active` and
   `stale` proceed (stale is a health label, §8.4 — a returning
   workflow clears it).
4. Auth, freshness, dedupe, rate limit — §3.4, in that order.
5. Grant lookup: `getGrantByRepoFullName(repo)` — the same lookup
   the webhook handler performs (`webhookHandler.ts:56`). No
   grant, or grant not `active` → `200 { ok: true, ignored: true,
   reason: "no active grant" }`. Lite never runs the grant-less
   path (Decision 7) and never processes repo claims from a bell
   (claims have their own endpoints; the webhook's claim-from-push
   branch, `webhookHandler.ts:150`, is an App-path optimisation
   lite does not inherit).
6. Per-repo dispatch lock (§4.5), then routing (§4.3/§4.4).
7. Response mirrors the webhook's JSON for the equivalent outcome
   (`{ ok, accepted | pending | ignored, reason, swarm?, ci? }`)
   plus `via: "lite"`, so agent tooling parses one shape.

### 4.3 Candidate construction — branch push

The bell's `before`/`after` are *claims*; the candidate is built
from reads:

1. `repoReads.compare(before...after)`. `before` = zero SHA
   (branch creation) → ignore (a production branch appearing is
   not a counted push; the compare also cannot be built).
   Compare status `diverged` → the synthesised payload carries
   `forced: true`, and the verifier rejects it exactly as it
   rejects a force-push webhook (`pushVerifier.ts` rule 2).
2. File lists come from the compare's files (status →
   added/modified/removed), collapsed into a **single-commit
   payload** — the same normalisation the release path performs
   (`processPush.ts:1196-1215`) and PR credit produces. The
   payload's one commit is `{ id: after, message: <head commit
   message from the compare>, added, removed, modified,
   timestamp: <head commit committer date> }`.
3. **Authorship comes from the read, not the bell:**
   `pusher.name` / `sender.login` = the head commit's `author.login`
   from the compare (falling back to `getCommit(after)`), and
   `sender.type` from that user object — so the bot-sender rule
   (`pushVerifier.ts:129-137`) bites identically.
4. Dispatch: `processPushForGrant(grant, payload)` — the identical
   entry the webhook uses (`webhookHandler.ts:255`). Inside it,
   PR credit resolves through the read seam (§5), the swarm gate
   opens, the CI gate reads real check runs, and the atomic claim
   records. Line counts take the same estimate path a raw App push
   takes (the webhook payload has no real line counts either;
   PR-credited events get real counts on both paths).

If the compare read fails (rate budget, GitHub outage), the bell
returns `502 { code: "LITE_READ_FAILED" }` — the workflow job
shows the failure, nothing is recorded, and the sweep (§8)
reconciles the commit later. A failed read never fabricates a
candidate and never records a rejection: absence of evidence is
not evidence of a bad push.

### 4.4 Candidate construction — tag

For `refs/tags/<name>`: build the skeleton payload
`processReleaseForGrant` expects — `{ ref, after: <bell after>,
repository, pusher/sender from the tagged commit's author read }`
— and call `processReleaseForGrant(grant, payload)`
(`processPush.ts:1134`). Everything else is already the pipeline's
business: semver parsing, tag peeling, the moved-tag cross-check
against the bell's `after` (`releaseVerifier.ts:166-177`),
reachability, the diff against the last counted release, the
window, the CI gate, the claim. Routing by the primary grant's
`countMode` mirrors the webhook's (`webhookHandler.ts:63-79` for
tags, `:239-248` for branch pushes on releases-mode repos): a tag
bell on a pushes-mode repo and a branch bell on a releases-mode
repo are both `200 ignored`, never rejections.

### 4.5 Ordering and idempotency

Bells for one repo are dispatched serially under a Redis lock
(`vesting:lite_dispatch_lock:<repo>`, `SET NX EX 60`, short
in-handler wait, then `409 LITE_BUSY` — the sweep backstops a
dropped dispatch). Ordering matters for two pieces of state the
atomic claim does not order: the last-counted-release diff base
(`KEYS.lastCountedRelease`) and the cooldown's last-accepted
timestamp. Idempotency is layered, cheapest first: run-id dedupe
(§3.4) → pending-record reuse by head SHA
(`processPushForGrant` checks `loadPendingPush` first,
`processPush.ts:1060-1065`) → the seen-SHA set → the atomic claim.
A bell replayed at any layer is a no-op.

### 4.6 Dual delivery: a repo with BOTH the App and lite

Nothing prevents a repo from having an App installation *and* an
active lite connection (a developer connects lite, later installs
the App for a launch). Both sources then deliver the same events
into the same pipeline. The design's position: **tolerated, not
recommended** — and the reason it is safe is that dual delivery
is equivalent to a case the platform already survives daily, a
**redelivered webhook**:

- Both dispatches converge on `processPushForGrant` /
  `processReleaseForGrant` for the same name-derived repoId.
- While the event sits in its swarm window, the second dispatch
  finds the pending record by head SHA and merely re-evaluates
  the gate (`processPush.ts:1060-1065`).
- After settlement, the seen-SHA set rejects the second copy at
  the verifier's fast path.
- In a true simultaneous race, both can pass the fast path (the
  documented SISMEMBER caveat, `pushVerifier.ts` claim comment)
  and the **atomic claim** decides: one counts, the other records
  a duplicate-conflict rejection — the exact outcome of two
  concurrent webhook deliveries today, and total-preserving
  under the recount's field-based replay (§8.2).
- For releases, both dispatches resolve against the same
  last-counted-release base and build the same candidate; the
  claim dedupes the count and the base advances once.

What dual delivery costs is noise, not correctness: an occasional
duplicate-rejection entry in the push log (indistinguishable from
a webhook redelivery's) and doubled read spend. Mechanics:
`connect/start` on a repo with an installation returns
`warning: "app-also-installed"` and stamps `dualDelivery: true`
on the record; push-log entries gain a `via: "app" | "lite" |
"sweep"` stamp so provenance is visible in the record (the
recount ignores unknown fields; its `PushLogEntry` type gains
the optional field for completeness). The surfaces recommend the
end state plainly: **a repo that installs the App should
disconnect lite** — the App path is strictly stronger on
completeness (§7), and lite's job is done.

---

## 5. Independent verification reads

### 5.1 The read seam (Phase 0, the load-bearing piece)

New module `src/github/repoReads.ts`:

```ts
export type RepoReader = {
  getRepo(): Promise<RepoInfo>;                       // incl. private, owner.login, default_branch, id
  getContents(path: string, ref?: string): Promise<string | null>;
  getRef(ref: string): Promise<{ sha: string; type: string } | null>;
  getTagObject(sha: string): Promise<{ sha: string } | null>;
  compare(base: string, head: string): Promise<CompareResult>;
  getCommit(ref: string): Promise<CommitResult>;
  listCommits(branch: string, perPage?: number): Promise<CommitListItem[]>;
  listTags(perPage?: number): Promise<Array<{ name: string; sha: string }>>;
  getCheckRuns(ref: string): Promise<CheckRun[]>;
  getCombinedStatus(ref: string): Promise<CombinedStatus>;
  getPull(n: number): Promise<PullResult>;
  getPullFiles(n: number): Promise<ReleaseFile[]>;
};
export function repoReader(repoFullName: string, installationId?: number): RepoReader;
```

Two backends behind one interface:

- **Installation backend** (installationId > 0): today's behaviour,
  byte-identical — `getGithubApp().getInstallationOctokit(id)`
  (`githubApp.ts:82-89` and siblings).
- **Public backend** (installationId 0/absent): a plain Octokit
  against `api.github.com`, authenticated with
  `env.GITHUB_PUBLIC_READ_TOKEN` when set (a platform-owned,
  fine-grained, read-only token — it reads only what the world can
  read; it confers no access), unauthenticated otherwise.

Both backends honour the `GITHUB_API_BASE_URL` test override that
today lives in `getGithubApp` (`githubApp.ts:10-26`): the override
moves into the seam so the e2e fixture serves public reads too
(§13.2).

Migration (Phase 0, zero behaviour change for App repos):

| Call site today | Change |
|---|---|
| `releaseVerifier.ts` `octokitFor` (`:86-101`) | Resolve via `repoReader(repo, installationId)`; the "no installation can read" failure becomes "no reader could resolve" only when both backends fail. |
| `ciChecks.ts` `evaluateCiGate` resolution (`:117-131`) | Same reader; **policy code untouched** (§5.4). |
| `prCredit.ts` `resolveMergedPrCredit` (`:109-116`) | Same reader. |
| `repoClaims.ts` `fetchClaimFileFromGithub` (`:225-258`) | Replace the hand-rolled installation-or-fetch fallback with `reader.getContents` — it is the seam, written early and inline. |
| `launchGate.ts` repo reads | **Not migrated.** Launch verification stays installation-only; lite's owner/public checks call `reader.getRepo` directly from the lite code. |

### 5.2 Routes used (all standard GitHub REST)

`GET /repos/{owner}/{repo}` · `GET /repos/{owner}/{repo}/contents/{path}`
· `GET /repos/{owner}/{repo}/git/ref/{ref}` ·
`GET /repos/{owner}/{repo}/git/tags/{tag_sha}` ·
`GET /repos/{owner}/{repo}/compare/{base}...{head}` ·
`GET /repos/{owner}/{repo}/commits/{ref}` ·
`GET /repos/{owner}/{repo}/commits?sha={branch}` ·
`GET /repos/{owner}/{repo}/tags` ·
`GET /repos/{owner}/{repo}/commits/{ref}/check-runs` ·
`GET /repos/{owner}/{repo}/commits/{ref}/status` ·
`GET /repos/{owner}/{repo}/pulls/{n}` and `/files`. These are the
routes the installation backend already calls (compare:
`releaseVerifier.ts:183-188`; check runs: `ciChecks.ts:134-143`).

### 5.3 Rate budget

Unauthenticated GitHub reads cap at 60/hour per IP — that is
roughly ten bell evaluations an hour across **all** lite repos,
so the platform read token (5,000/hour) is effectively required
before lite opens beyond test repos; the design treats its
absence as a deployment state, not an error (connect still works;
bells degrade to sweep cadence via §4.3's read-failure path).
Per-event read cost through the seam:

| Event | Reads |
|---|---|
| Bell, branch push | compare 1 · commit 0–1 · check-runs 1 · status 0–1 · PR 0–2 → **≤ 6** |
| Bell, tag | repo 1 · ref 1 · tag object 0–1 · compare 2 · check-runs 1 → **≤ 6** |
| Connect verify | contents 1 |
| Sweep, per connection | repo 1 · compare or commits 1 · tags 0–1 → **≤ 3 + 6 per missed event** |

At 5,000/hour the token budget supports ~800 evaluations/hour —
far beyond any plausible lock traffic — and the 6-hour sweep costs
~12 reads/day/repo. The reader surfaces GitHub's
`x-ratelimit-remaining` in logs so exhaustion is visible before it
bites.

### 5.4 CI semantics: identical, not a twin

The lite CI rule is the §36 rule, because it is the same function:
`evaluateCiGate` (`ciChecks.ts`) is consulted at settlement with
the grant's `installationId` (0 for lite), resolves through the
seam, and applies its policy unchanged — **binds only when at
least one completed check run exists**; failing conclusions block;
pending defers up to 24h from window open; no runs → combined
status fallback; lookup error → `unknown-error` pass.

The workflow's `reportedChecks` (§2.4, §4.1) are recorded on the
push-log entry as `ci.hint` and compared against the API verdict;
a disagreement stamps `ci.hintMismatch: true` on the entry (the
recount already carries `ci` on entries, `recount.ts`
PushLogEntry). The hint never feeds the gate.

**The doorbell's own check run — the one place lite could have
become a weaker twin, designed out.** The ring job is itself a
check run on the pushed commit. Naively, that breaks parity
twice: a repo with no other CI would read `ciStatus: "pass"`
(from the ring job's success) where the App path reads `"none"`,
and a *failed* ring — secret unset, backend down — would read as
a failing check and block a count for reasons that have nothing
to do with the commit. Two mechanisms close both holes:

1. The ring job is failure-proof by construction (§2.4:
   `continue-on-error: true`, `curl … || true`), so its
   conclusion is `success` whenever Actions itself ran.
2. `evaluateCiGate` excludes the platform's own jobs **by name**
   — `proofofdev-ring` (mode A) and `proofofdev-report` (mode B)
   — on **all** paths, App included (a dual-delivery repo's
   webhook path must reach the same verdict). The exclusion list
   is a named constant beside `FAILING_CONCLUSIONS` in
   `ciChecks.ts`. A developer who renames a real test job to
   `proofofdev-ring` has visibly opted that job out of gating in
   a public workflow file — self-defeating and self-documenting.

With the exclusion, a lite repo with no real CI reads
`ciStatus: "none"`, exactly as the same repo does on the App
path, and the gate's bind/defer/fail behaviour is the §36
behaviour in every other respect. And per §0.6: if production
check-run reads turn out to be broken for installation tokens
too, lite inherits `unknown-error` semantics rather than
inventing a second policy.

---

## 6. Gate integration

### 6.1 The token learns purpose and path

`LaunchVerificationClaims` (`launchGate.ts:61-71`) becomes v2:

```ts
export type LaunchVerificationClaims = {
  v: 2;
  githubLogin: string;
  repo: string;
  wallet: string;
  chainId: number;
  installationId: number;          // 0 for lite
  via: "app" | "lite";
  purpose: "any" | "lock";         // app issues "any" (today's behaviour); lite issues "lock"
  connectionId?: string;           // lite only
  iat: number; exp: number; nonce: string;
};
```

v1 tokens in flight at deploy time live at most 15 minutes
(`LAUNCH_TOKEN_TTL_SEC`); the decoder accepts v1 as
`{ via: "app", purpose: "any" }` for one TTL window and then v1
support is deleted. No stored state migrates (issuance records
expire on the same clock).

### 6.2 Launch call sites: unchanged behaviour, one new rejection

`validateLaunchToken` gains an expected-purpose parameter.
`handlePrepareLaunch` and `handleLaunchOnboard`
(`src/api/launchVerify.ts:132, 405`) require `via: "app"`:

- No token → `LAUNCH_VERIFICATION_REQUIRED`, byte-for-byte the
  message at `launchGate.ts:230-236`. **Unchanged.**
- A lite token → new `403 { code: "LAUNCH_TOKEN_LITE_NOT_FOR_LAUNCH" }`
  ("This repo was verified through Connect Lite, which covers
  locks only. Launches require the GitHub App verification.").
- Everything else about the launch gate — the three checks, the
  nonce record, the recognition record — is untouched.

### 6.3 Lite verify: the lock-path token

`POST /api/lite/verify` `{ githubLogin, repo, wallet, chain }` →
`verifyGithubForLockLite` (new, beside `verifyGithubForLaunch` in
`launchGate.ts`):

1. Connection exists for the repo and is `active` (or `stale` —
   a stale connection still proves the repo; staleness is about
   event delivery, not identity) → else `LITE_NOT_CONNECTED` /
   state-specific error.
2. `connection.githubLogin === login` and
   `connection.wallet === wallet` → else `LITE_CONNECTION_MISMATCH`.
3. Wallet still linked to the login (`launchGate.ts:178` check;
   connections required it at creation, links can be removed
   after) → else `LAUNCH_WALLET_NOT_LINKED`.
4. Repo still public, still owned by the login, still at the same
   numeric GitHub id (`reader.getRepo`) → else `LITE_REPO_CHANGED`
   and the connection is flagged per §9.4.

Issues the v2 token (`via: "lite"`, `purpose: "lock"`,
`installationId: 0`, `connectionId`), same TTL, same nonce-record
machinery (`KEYS.launchVerifyNonce`).

### 6.4 Lock handlers: the second check is the one that changes

`requireLaunchGate` (`agentLock.ts:90-113`) accepts a token whose
purpose is `any` or `lock` — app flow untouched. The
installation check is replaced by a dispatcher at both call sites
(`agentLock.ts:375, 521`):

```ts
checkLockConnection(repo, claims):
  claims.via === "lite"  → connection active && claims.connectionId matches
                           ? { ok: true, installationId: 0, via: "lite" }
                           : { ok: false, code: "LITE_CONNECTION_INACTIVE", … }
  otherwise              → checkGithubInstallation(repo)   // existing, unchanged
```

`prepare-lock` responses for lite carry `installationId: 0` and
`connectionVia: "lite"` so skills can branch on them. The web
registration handler (`src/api/register.ts:535-560`) is **not**
given a lite branch in v1: lite grants register through
`confirm-lock`, and the site's lite flow (§11.1) drives the agent
endpoints, not `/api/vesting/register`.

### 6.5 Grant record

`GrantRecord` (`src/lib/redis.ts`) gains:

```ts
/** Connect Lite (§design): how this grant's repo events reach the
 *  platform. Unset/"app" on every pre-lite grant. Lite grants carry
 *  installationId 0 — every read for the repo goes through the
 *  public side of the repoReads seam. */
connectionVia?: "app" | "lite";
liteConnectionId?: string;
```

The primary-grant rule (§36) is untouched: mode and connection
are both read off the primary grant at dispatch.

---

---

## 7. Trust delta vs the App path

| Dimension | App path | Lite path | Mitigation / accepted risk |
|---|---|---|---|
| Event authenticity | GitHub signs every webhook with the platform's webhook secret (`webhookHandler.ts:21-30`); the sender is GitHub. | The bell is signed with a per-connection key held in the repo's Actions secrets (or is a public bearer token). The sender is whoever holds the key. | Accepted by design: the bell only *triggers evaluation* of a real commit (§3.2). Forgery cannot manufacture a count at any layer below. |
| Diff integrity | Backend reads compare/PR data with the installation token. | Backend reads the same data from the public API. Same GitHub, same bytes. | None needed. Identical. |
| Author identity | Webhook `sender` is GitHub-attested. | Bell carries no trusted sender; authorship is taken from the independently read commit's author (§4.3). | Identical in effect; the read *is* the attestation. |
| CI integrity | Check runs read via installation token at settlement. | Check runs read via the public seam at settlement; workflow self-reports are hints, cross-checked (§5.4). | Identical policy (`ciChecks.ts` unchanged). §0.6's open question applies to both paths equally. |
| Event completeness | GitHub delivers every push/tag on installed repos; the developer cannot suppress an event without uninstalling the App — a loud, API-visible act. | The developer can edit, disable, or delete the workflow silently. Events stop arriving in real time. | The reconciliation sweep (§8) evaluates missed commits/tags in order; silence is detected and the connection goes `stale`. Residual accepted risk: settlement can lag by up to one sweep cadence. Deletion can never erase or forge a count. |
| Revocation visibility | Uninstall is immediately visible (`GET /repos/{owner}/{repo}/installation` starts 404ing; verify fails `LAUNCH_APP_NOT_INSTALLED`). | Deletion is inferred at the next sweep (≤ 6h), or immediately if the proof file disappears and a sweep/verify touches the repo. | Accepted; bounded by cadence (Decision 2). |
| History rewriting | Force-push webhooks arrive and are rejected by verifier rule 2. | A force-push produces a `diverged` compare → `forced: true` → same rejection (§4.3); a rewrite with no bell at all is caught by the sweep's diverged-compare handling (§8.2). | Identical verdicts; lite's may arrive one cadence later. |
| Private repos | Supported. | Impossible — public reads 404. | Hard scope boundary (§1.2); connect refuses private repos with App guidance. |
| Platform cost | Installation tokens: generous, per-installation budgets. | Public reads share one budget (§5.3). | Platform read token + sweep cadence; exhaustion degrades lite to sweep-only, never corrupts. |
| Repo rename / transfer | Grants key on the repo's full name on both paths today — a rename darkens counting until surfaces are re-pointed (pre-existing platform behaviour, not lite-specific). | Same, plus: transfer voids the ownership proof → connection auto-revokes (§9.4). | Named plainly in §9.4 rather than designed around. |

---

## 8. Missed-event reconciliation (the sweep)

### 8.1 Shape

New module `src/github/liteSweep.ts`, run on an interval beside
the swarm settler (`src/index.ts:282-283` pattern), cadence
`LITE_SWEEP_INTERVAL_MS` default **6h** (Decision 2). The sweep
enumerates the connection index (`KEYS.liteConnectionIndex`),
skips `revoked`, and processes each connection independently —
one connection's failure never blocks another's.

Per §0.5, the sweep is **not** the recount. It is a GitHub-history
reader whose outputs are ordinary pipeline records; the recount
(`src/lib/recount.ts`) then certifies the counter over those
records exactly as it does for webhook-delivered events.

### 8.2 Pushes mode

State per connection: `lastSweepHeadSha` (the sweep's base) —
initialised at activation to the connection's `startHeadSha`
(the production head when the developer began connecting, §2.2,
so commits landing between the two setup files are inside the
walk, not behind it), advanced **only forward, only past
evaluated commits**.

1. `reader.getRepo` → current production-branch head `H`.
   404/private/owner-changed → §9.4 handling, stop.
2. `H === lastSweepHeadSha` → nothing missed; update
   `lastSweepAt`, stop (this is also the silence check's input,
   §8.4).
3. `compare(lastSweepHeadSha...H)`:
   - `diverged` → history was rewritten. Record a health event on
     the connection, evaluate `H` alone as a candidate (its own
     parent compare), reset the base to `H`. (The rewritten-away
     commits were either counted already — the seen set and the
     log stand — or never counted, and a rewrite is precisely the
     case where the platform should not chase ghosts.)
   - `ahead` → the compare's commits, oldest → newest, are the
     candidate list.
4. For each candidate commit `C`, in order:
   - Skip if `C` is in the seen-SHA set or appears in the push
     log: **recorded events are never re-evaluated.** (A push the
     live path rejected keeps its rejection; the sweep is not an
     appeals court. The base-advance rule below is what makes
     this structural rather than a 200-entry log scan: commits
     behind the base are never revisited at all.)
   - Build the candidate from `compare(parent(C)...C)` exactly as
     §4.3 builds a bell candidate, and dispatch it through
     `processPushForGrant` under the same per-repo dispatch lock.
   - Advance the base past `C` once it has been *evaluated*
     (counted, rejected, or parked in a swarm window — all three
     are pipeline outcomes with records). One exception, the
     deferral rule below: a sweep-dispatched candidate that loses
     an atomic-claim race is **not** evaluated, and the base does
     not advance past it.
5. `lastVerifiedEventSha` tracks the newest evaluated head.

**Faithful timestamps — the rule that keeps the sweep honest.**
Every candidate is judged at **its own commit time**, not at
sweep time. A sweep evaluating a two-day backlog against today's
clock corrupts the pipeline's two time-based rules:

- *Cooldown*: five pushes genuinely 40 minutes apart would reach
  the claim within seconds of each other; pushes 2–5 would eat
  atomic-claim cooldown conflicts and be **terminally rejected**
  — the §33 settler-race failure (two real pushes ten seconds
  apart, the later one permanently rejected when the settler
  claimed the cooldown out of order) recreated at backlog scale.
- *Daily cap*: a backlog spanning two real days would be charged
  entirely against the sweep day's cap of 3, terminally rejecting
  pushes live delivery would have counted.

So sweep-sourced dispatch carries an explicit evaluation clock
(bell- and webhook-sourced events keep wall-clock — their
arrival time *is* their event time within seconds):

- `processPushForGrant` / `processReleaseForGrant` accept
  `opts.eventTimeMs` (the candidate commit's committer
  timestamp; for releases, the tag target's).
- `verifyPush`'s cooldown pre-check compares against
  `eventTimeMs` when provided (its inputs already come from the
  log: `lastAcceptedPushTs`).
- `recordVerifiedPush` already accepts `opts.nowMs`
  (`pushVerifier.ts:275`); the change is that the push-log
  entry's `ts` and the daily-count key's date derive from the
  same clock when provided (today both hardcode `Date.now()` /
  `dateStr(new Date())` — a contained change in
  `pushVerifier.ts`, test-covered in §13).

With faithful timestamps, a swept backlog produces **exactly the
verdicts live delivery would have produced at the real times** —
no banked bursts (a four-push day still caps at three, judged on
that day) and no compression rejections — and the recount, which
already replays from recorded `ts` values, agrees with the live
outcome by construction.

**Deferral, the §33 lesson applied.** Even faithfully timed, a
sweep candidate can lose an atomic-claim race to a *concurrent
live* event (a bell landing mid-sweep). On a claim conflict
(daily-cap / cooldown / duplicate) from a sweep dispatch:

- the candidate counts as **not evaluated** — the base does not
  advance past it and it retries next pass;
- the sweep pre-checks the recorded log state before dispatching
  (last counted `ts`, the candidate-date's counted total), so
  the conflict path is practically unreachable outside a genuine
  simultaneous live delivery;
- if it happens anyway, the pipeline will already have written
  a conflict-rejection entry — and that is safe, for a reason
  worth stating: the recount replays from entry **fields**, not
  the `accepted` flag, so a conflict entry followed by the later
  counted entry for the same SHA contributes exactly one count
  (the first replays on its fields; the second hits replay
  rule 4, duplicate SHA). The pair is total-preserving. The skip
  rule in step 4 therefore exempts sweep-stamped claim-conflict
  entries from "already recorded", or the retry would never
  happen.

**Per-pass cap.** A pass dispatches at most **20 candidates per
connection**; a longer backlog drains across passes (≤80/day at
the recommended cadence). Bounded read spend, bounded
settlement bursts, and no pass can monopolise the settler.

### 8.3 Releases mode

`reader.listTags` → semver tags (§36's `parseSemverTag`) whose
peeled commit is not recorded (not in the push log's release
entries, not `KEYS.lastCountedRelease`), ordered by the tagged
commit's committer date, oldest first. Each dispatches through
`processReleaseForGrant` with the §4.4 skeleton. The pipeline's
own last-counted-release tracking keeps diff bases correct
across sweep/bell interleavings, and the dispatch lock keeps
them serial.

### 8.4 Silence and staleness

- If the branch head moved (`H !== lastVerifiedEventSha`) and no
  bell has arrived within 24h of the head commit's timestamp →
  state `stale`, reason `bell-silence`. The likely cause is a
  deleted/disabled workflow; the sweep still reconciles, so
  counting continues at sweep cadence while every surface shows
  the connection as degraded.
- If the proof file itself 404s at a sweep → `stale`, reason
  `proof-missing`; missing at **two consecutive** sweeps →
  `revoked` (the developer has dismantled the connection's
  in-repo half; §9.2).
- If the repo itself is unreachable at a sweep (404 from the
  public reader — deleted, or made private; the two are
  indistinguishable unauthenticated) → `stale`, reason
  `repo-unreachable`; unreachable at **two consecutive** sweeps
  → `revoked`, mirroring the proof-missing rule. Lite has no
  private-repo story by design (§1), so a repo going private is
  a dismantling, not an error.
- Any successful bell or sweep reconciliation clears `stale`
  back to `active`.

---

## 9. Data model

### 9.1 The record

New type in `src/lib/redis.ts` (beside `RepoClaimRecord`), stored
as JSON at `KEYS.liteConnection(repo)`:

```ts
export type LiteConnectionState =
  | "pending-proof" | "active" | "stale" | "revoked";

export type LiteConnection = {
  connectionId: string;              // "ltc_" + 24 hex chars
  repoFullName: string;              // lowercase owner/name at connect time
  githubRepoId: number;              // numeric GitHub repo id — survives renames
  repoId: string;                    // platform repoId (repoIdFromFullName)
  githubLogin: string;               // repo owner, lowercase
  wallet: string;                    // lock wallet, lowercase
  credentialKind: "hmac" | "bearer";
  keyVersion: number;                // HMAC derivation version (§9.3)
  bearerHash?: string;               // sha256 hex — bearer kind only; the token itself is never stored
  proof: {
    nonce: string;                   // 32 hex chars, single-use
    filePath: ".proofofdev/connect.json";
    issuedAt: string;                // ISO
    expiresAt: string;               // issuedAt + 24h
    verifiedAt?: string;
    proofCommitSha?: string;         // branch head the readback resolved at
  };
  workflowPath: ".github/workflows/proofofdev.yml";
  productionBranch: string;
  state: LiteConnectionState;
  staleReason?: "bell-silence" | "proof-missing" | "repo-renamed" | "branch-renamed" | "repo-unreachable";
  startHeadSha?: string;             // production head at connect/start (§2.2) — the sweep's initial base
  dualDelivery?: boolean;            // App installation also present (§4.6)
  lastBellAt?: string;
  lastBellRunId?: number;
  lastVerifiedEventSha?: string;
  lastSweepAt?: string;
  lastSweepHeadSha?: string;
  bellCount: number;
  droppedBells: number;              // rate-limited bells (§3.4) — a health signal
  createdAt: string;
  updatedAt: string;
  rotatedAt?: string;
  revokedAt?: string;
};
```

### 9.2 Redis keys (additions to `KEYS`, `src/lib/redis.ts`)

```ts
liteConnection: (repoFullName: string) =>
  `vesting:lite_conn:${repoFullName.toLowerCase()}`,
liteConnectionById: (connectionId: string) =>
  `vesting:lite_conn_by_id:${connectionId}`,                   // connectionId → repo name; the bell's rename-proof lookup (§4.2)
liteConnectionIndex: () => `vesting:lite_conn_index`,          // SET of repo names (sweep enumeration; cf. KEYS.grantlessRepos)
liteProofNonce: (nonce: string) => `vesting:lite_proof_nonce:${nonce}`,
liteBellDedupe: (connectionId: string, runId: number, attempt: number) =>
  `vesting:lite_bell:${connectionId}:${runId}:${attempt}`,
liteBellBucket: (connectionId: string) => `vesting:lite_bell_bucket:${connectionId}`,
liteDispatchLock: (repoFullName: string) =>
  `vesting:lite_dispatch_lock:${repoFullName.toLowerCase()}`,
```

### 9.3 Credential storage

- **HMAC:** nothing per-connection is stored. The key is derived
  on demand:
  `key = HMAC-SHA256(env.SESSION_SECRET, "lite-bell:" + connectionId + ":v" + keyVersion)`,
  rendered as the shown-once secret. Rotation (§9.5) is
  `keyVersion += 1`; the bell handler accepts the current and
  previous versions for 24h after a rotation, then only current.
  (If `SESSION_SECRET` itself ever rotates, all lite keys change
  at once — the same blast radius the launch tokens already have,
  since they are HMAC'd with it too, `launchGate.ts:84-86`.)
- **Bearer:** only `sha256(token)` is stored; verification hashes
  the presented token and compares timing-safe. The token itself
  exists only in the start response and the committed file.

### 9.4 Lifecycle, rename, transfer

States: `pending-proof` → (readback) → `active` ⇄ `stale`
(§8.4) → `revoked` (terminal). `pending-proof` records expire
with their nonce (24h) and are replaced by a fresh `connect/start`.

- **Rename:** the sweep resolves the repo by numeric id
  (`GET /repositories/{githubRepoId}`) each pass. A changed
  `full_name` updates the record's `repoFullName` for *delivery*
  purposes — concretely, the record is **re-keyed**: written
  under the new name's `liteConnection` key, the old key deleted,
  the index entry swapped, and `liteConnectionById` re-pointed,
  all in one sweep step, because the record's storage key is the
  name itself. Bells never wait for the sweep to notice: the
  handler looks connections up by id first (§4.2), so a bell
  rung minutes after a rename still lands on the record. But
  counting continuity keys on the name-derived `repoId` — the
  same limitation the App path has today (§7). The connection
  goes `stale` with reason `repo-renamed` and the surfaces
  instruct a re-connect under the new name; grants under the old
  name are untouched and dark on both paths until then. No
  silent re-pointing of grants, ever. Note the bell authenticates
  the *repo*, never the pusher (§4.3): a rename changes nothing
  about who can ring, because it never depended on a person.
- **Transfer:** `owner.login !== githubLogin` at any read →
  `revoked` immediately, `revokedAt` stamped. The ownership proof
  the connection rests on no longer holds; bells return 410.
- **Production-branch rename:** `default_branch` changes to
  another production-set name → `productionBranch` updates, the
  connection goes `stale` (`branch-renamed`) because the
  committed workflow still filters on the old branch name; a bell
  arriving on the new branch ref is evaluated (the pipeline's own
  branch rules decide) and clears the staleness. A default branch
  outside the production set → `stale` with no clearing path
  short of the branch being renamed back — counting is impossible
  on any path for such a repo (verifier rule 1).

### 9.5 Disconnect and rotation

- `POST /api/lite/disconnect` `{ repo }` — authenticated by a
  GitHub session for the owner login **or** a wallet signature
  over the disconnect message (the `verifyWalletMessage`
  machinery the repo-claim flow already uses,
  `src/lib/repoClaims.ts:182-191`). Sets `revoked`. Grants are
  **not** touched: a disconnect stops future events, it does not
  reach into escrow. The lock page shows the disconnection (§11).
- `POST /api/lite/rotate` `{ repo }` — same auth. HMAC:
  `keyVersion += 1`, new secret shown once, `rotatedAt` stamped.
  Bearer: new token issued, `bearerHash` replaced, and the
  response carries the updated `connect.json` contents for the
  developer to commit (the old token dies after a 24h grace).

---

## 10. countMode interaction

The connection is **mode-agnostic**: it rings for branch pushes
and for all tags, and routing reads the primary grant's
`countMode` at dispatch, exactly as the webhook handler does
(`webhookHandler.ts:63-79, 239-248`). Concretely:

- Pushes-mode repo: tag bells are `200 ignored`; branch bells run
  the push pipeline.
- Releases-mode repo: branch bells are `200 ignored`; tag bells
  run the release pipeline, with diff bases from
  `KEYS.lastCountedRelease` — maintained by the pipeline, correct
  under any bell/sweep interleaving given the dispatch lock.
- A mode change is a grant operation (new grant / prepare-lock),
  never a connection operation. The §36 primary-grant rule is
  untouched, and mixed-mode repos behave identically on both
  delivery paths.

---

## 11. Surfaces

### 11.1 Site

- **Setup flow** (`frontend/src/pages/VestingSetupPage.tsx`):
  when the repo is public and has no App installation, the
  connect step offers "Connect Lite" beside "Install the GitHub
  App": it calls `connect/start`, renders both files with
  copy/download, shows the secret once with Actions-secret
  instructions (repo → Settings → Secrets and variables →
  Actions), and a "Verify connection" button wired to
  `connect/verify`. Registration then proceeds through the agent
  endpoints (verify → prepare → confirm), per §6.4.
- **Lock page** (`frontend/src/pages/LockPage.tsx`): lite grants
  show the "Connect Lite" badge (Decision 4) and a connection
  health line — state, last bell, last verified event, last
  sweep — from the lock-detail payload, which gains a `lite`
  block when `grant.connectionVia === "lite"`.

### 11.2 Agent surfaces

- **`docs/agent.md`**: a "Connect Lite (public repos, locks
  only)" section after the App-install section: the two calls,
  the two files, the secret step, and the rule that lite tokens
  never prepare a launch.
- **`skills/claude-vesting/SKILL.md`**: in the verify step, on
  `LAUNCH_APP_NOT_INSTALLED` with a public repo, the lite branch:
  `lite_connect_start` → write files verbatim → push with the
  user's own git credentials → `lite_connect_verify` →
  `POST /api/lite/verify` → prepare-lock as today. The error table
  gains the `LITE_*` codes.
- **`skills/bankr-vesting/SKILL.md`** (+ `AGENT-API.md`,
  `ONE-LINE-INTENTS.md`): the same flow in the Bankr phrasing —
  "connect lite to <repo>" as a one-line intent, with the
  BANKR-SUBMIT note that the file push is a git operation, not a
  wallet transaction.
- **MCP** (`src/lib/mcpTools.ts`): new tools `lite_connect_start
  {repo, wallet}`, `lite_connect_verify {repo}`, `lite_status
  {repo}`. `verify_github` is unchanged.

### 11.3 Status readbacks

`GET /api/lite/status?repo=` → the connection's public face:
`{ state, credentialKind, productionBranch, lastBellAt,
lastVerifiedEventSha, lastSweepAt, bellCount, droppedBells }`.
The same block is embedded in `GET /api/agent/status` and the
lock-detail response for lite grants, so an agent (or Gregory)
can answer "is this repo's doorbell alive?" in one call.

---

## 12. Abuse cases

### 12.1 Forged bells

No valid credential → 401 before any GitHub read (§3.4's check
order). Valid-but-leaked credential → §3.2's full analysis: the
attacker can ring for real commits and spam, and nothing else.
Invented SHAs die at the compare read; invented diffs are never
read from the bell at all.

### 12.2 Bell spam / budget exhaustion

Per-connection bucket (§3.4) caps evaluation triggers; dedupe
makes replays free to reject; the platform read budget (§5.3) is
protected by the auth-before-reads order and by `droppedBells`
visibility. Worst case is delay, backstopped by the sweep.

### 12.3 Proof-file squatting

*Someone commits a nonce file to a repo they don't control, or
copies one into their own repo.* Both fail structurally:

- The nonce is issued only to a requester who already passed the
  owner + wallet-link checks **for that repo** (§2.2) — there is
  no nonce for a repo the requester doesn't own.
- Readback reads the file **from the connection's repo, on its
  production branch** (§2.5) — a copy in any other repo is never
  looked at, and a fork's copy lives in the fork.
- A nonce mismatch at readback burns the nonce (§2.5), so a
  leaked start response cannot be retried into a connection.

### 12.4 Workflow tampering to skip bad pushes

A developer edits the workflow to not ring for a push they
regret. Skipping a bell **cannot create a count** (nothing
evaluates) and **cannot erase one** (records are append-only).
The skipped commit is evaluated by the sweep in order (§8.2) —
including its swarm window and CI gate — so the tamper buys at
most one cadence of delay. And skipping *good* pushes only slows
the developer's own vesting: the incentive gradient points the
right way without any enforcement.

### 12.5 Token leakage after transfer / rename

Covered in §9.4: transfer auto-revokes (the leaked key dies with
the connection), rename flags the connection and never silently
re-points grants, and rotation (§9.5) is one call if a key is
merely suspected leaked. A leaked bearer token on a transferred
repo is doubly dead: the connection is revoked and the token
hash no longer matches any active record.

### 12.6 The swarm is not a lite surface

Reviewers read diffs from GitHub themselves and submit
attestations against the candidate's fingerprint
(`src/api/swarmReview.ts`) — for a public repo those reads are
public on any path, so lite changes nothing for reviewers. The
§37 enrolment boundary (wallet linking is session-gated) is
untouched: lite creates no new identity, for reviewers or for
anyone else.

---

## 13. Build phases and test plan

### 13.1 Phases

- **Phase 0 — read seam.** `src/github/repoReads.ts`; migrate
  `releaseVerifier`, `ciChecks`, `prCredit`, `repoClaims`
  (§5.1). Zero behaviour change: every §36 suite and the
  launch-gate suite must hold before anything else starts.
- **Phase 1 — connection + gate.** `LiteConnection` record and
  keys; `connect/start`, `connect/verify`, `lite/verify`,
  `lite/status`; claims v2 + purpose checks; `checkLockConnection`
  at both `agentLock` call sites; grant fields (§6.5).
- **Phase 2 — bell.** `liteBell.ts`, candidate builders, dispatch
  lock, rate limits, response parity.
- **Phase 3 — sweep.** `liteSweep.ts` + interval; staleness and
  §9.4 transitions.
- **Phase 4 — surfaces.** Site setup + lock page; agent.md; both
  skills; MCP tools.
- **Phase 5 — live smoke** (§13.3). No lite connection on any
  non-test repo before Phase 5 passes.

### 13.2 Tests

The fixture (`tests/e2e/github-fixture.js`) already serves the
installation lookup (404 for repos named `notinstalled`, fixture
`:21`), PRs, check runs, combined statuses, compares, commits,
and tags through the `GITHUB_API_BASE_URL` override. Extensions:

- The public backend must honour the same override (Phase 0), so
  fixture repos named for lite (installation 404) serve public
  reads from the same fixture process.
- New fixture routes: `GET contents` (proof file, programmable
  per repo), `GET commits?sha=` list, `GET tags` list, and
  `/__test` controls to move the branch head without a bell
  (sweep cases) and to delete the proof file.
- New suites: `run-lite-connect.sh` (start → proof readback →
  active; private repo refused; non-owner refused; squatted
  nonce refused), `run-lite-bell.sh` (push counts; tag counts on
  a releases grant; forged signature 401 with zero fixture
  reads; replay deduped; rate limit trips; releases-mode branch
  bell ignored; a completed check run named `proofofdev-ring`
  does not move the gate verdict), `run-lite-sweep.sh` (missed
  push reconciled in order; backlog judged at commit timestamps
  — a 40-minute-spaced backlog counts past the cooldown and a
  two-day backlog is charged to its own days' caps;
  claim-conflict candidate deferred with the base unadvanced and
  retried next pass; rejected push not re-evaluated; diverged
  rewrite handled; silence → stale; proof missing ×2 → revoked;
  repo unreachable ×2 → revoked).
- Invariant: the §36 suites (`run-releases` 30, `run-ci-gate`
  27, `run-reputation` 39, `run-swarm-window` 59, `run-swarm`
  37, `run-multigrant` 45, `run-recount`, `run-launch-gate` 87,
  `run-fee-lock` 118, `run-stitched` 72, `run-onboard` 21,
  `run-cutover` 27) hold unchanged, and typecheck stays at its
  pre-existing error baseline with none in touched files.

### 13.3 Live smoke (one public test repo)

On a fresh public test repo with **no App installed**
(e.g. `anondevv69/pod-lite-test`), operator wallet and test
tokens only:

1. Agent flow: `connect/start` → push both files with ordinary
   git credentials → set the Actions secret → `connect/verify`
   → active.
2. Lite verify → prepare-lock (pushes mode) → lock a test token.
3. A real code push rings, counts through its window; a tag on a
   second, releases-mode grant (second test repo — the
   primary-grant rule makes mode per-repo) counts as a release.
4. A push with a deliberately failing Actions check is blocked
   by the CI gate with `ciStatus: "fail"` read from real check
   runs.
5. Delete the workflow; push again; the next sweep reconciles
   the push and the connection shows `stale`.
6. Transfer/rename drills are **not** run live (they are
   fixture-tested); a rename drill on a throwaway repo is
   optional if Gregory wants it.

---

## Appendix A — endpoint inventory

| Endpoint | Purpose | Auth |
|---|---|---|
| `POST /api/lite/connect/start` | Issue nonce + files + secret | Proof-based (owner + link checks server-side) |
| `POST /api/lite/connect/verify` | Proof readback → active | The nonce in the committed file |
| `POST /api/lite/verify` | Lock-purpose verification token | Active connection + link re-check |
| `POST /api/lite/bell` | Event doorbell | Per-connection HMAC or bearer (§3) |
| `POST /api/lite/rotate` | Credential rotation | GitHub session (owner) or wallet signature |
| `POST /api/lite/disconnect` | Revoke the connection | GitHub session (owner) or wallet signature |
| `GET /api/lite/status?repo=` | Connection health readback | Public (same data the lock page shows) |

## Appendix B — new error codes

`LITE_REPO_NOT_FOUND` · `LITE_REPO_NOT_PUBLIC` ·
`LITE_NOT_REPO_OWNER` · `LITE_BRANCH_NOT_PRODUCTION` ·
`LITE_ALREADY_CONNECTED` · `LITE_NO_PENDING_CONNECTION` ·
`LITE_PROOF_EXPIRED` · `LITE_PROOF_NOT_FOUND` ·
`LITE_PROOF_MISMATCH` · `LITE_NOT_CONNECTED` ·
`LITE_CONNECTION_MISMATCH` · `LITE_CONNECTION_INACTIVE` ·
`LITE_REPO_CHANGED` · `LITE_NO_CONNECTION` ·
`LITE_NOT_ACTIVE` · `LITE_CONNECTION_REVOKED` ·
`LITE_BELL_STALE` · `LITE_BELL_RATE_LIMITED` · `LITE_BUSY` ·
`LITE_READ_FAILED` · `LAUNCH_TOKEN_LITE_NOT_FOR_LAUNCH`
(reused unchanged: `LAUNCH_WALLET_NOT_LINKED`,
`LAUNCH_VERIFICATION_REQUIRED` and the rest of the gate's codes).

---

## Appendix C. Iteration notes (first draft → this version)

Gregory asked for the design to be iterated, not just drafted
(2026-12-01). This appendix records what one explicit red-team
pass over the first draft changed, and why — each item was
checked against the production source, not argued in the
abstract.

1. **The doorbell's own check run (§2.4, §5.4).** The first
   draft claimed a lite repo with no other CI "reads
   `ciStatus: 'none'`" — wrong: the ring job is itself a check
   run on the commit, so the §36 gate would have read `"pass"`
   where the App path reads `"none"`, and a *failed* ring
   (secret unset, backend down) would have blocked counts as a
   CI failure. Fixed by construction: the job is failure-proof
   (`continue-on-error`, `curl || true`), named
   `proofofdev-ring`, and `evaluateCiGate` excludes the
   platform's own job names on all paths. Lite CI semantics are
   now the §36 semantics, not a weaker twin.
2. **Sweep verdicts are timestamp-faithful (§8.2).** The first
   draft let the sweep judge a backlog at wall-clock and
   accepted cap/cooldown rejections as "intended". That
   recreates the §33 settler race at backlog scale and charges
   two days of pushes against one day's cap. The design now
   carries an explicit evaluation clock (`opts.eventTimeMs`,
   log `ts` and cap-date derived from it), a pre-dispatch
   conflict check, a claim-conflict **deferral** rule (base does
   not advance; the conflict entry is total-preserving under the
   recount's field-based replay), and a 20-candidate per-pass
   cap.
3. **Dual delivery is specified, not ignored (§4.6).** The
   first draft never addressed a repo holding both an App
   installation and a lite connection. The pass showed dual
   delivery is equivalent to webhook redelivery — pending-record
   reuse, seen-set rejection, atomic-claim arbitration — so the
   design tolerates it, stamps `dualDelivery` and a `via`
   provenance field, and recommends disconnecting lite once the
   App lands.
4. **Bells survive renames (§4.2, §9.2, §9.4).** The first
   draft looked connections up by payload repo name, so a
   rename silently 404'd every bell until the sweep noticed.
   Lookup is now by connection id first (`liteConnectionById`),
   with the sweep re-keying the record under the new name.
5. **The sweep base predates the proof (§2.2, §8.2).** The
   first draft initialised the base at the proof commit's head,
   which strands commits landing between the workflow file and
   the proof file (their bells are refused while pending, and
   they would sit *behind* the base forever). `connect/start`
   now records `startHeadSha`, and every setup ordering
   converges through the sweep.
6. **Readback re-verifies the world (§2.5).** Verify now
   re-checks public/id/owner against a fresh repo read — a
   transfer during the pending-proof window revokes instead of
   activating — and the proof-not-found error names the
   production branch, the common failure being a proof committed
   to a feature branch.
7. **Unreachable repos have an end state (§8.4).** Deleted or
   made-private repos (indistinguishable on public reads) now go
   `stale` (`repo-unreachable`) and revoke after two consecutive
   unreachable sweeps, mirroring proof-missing.
8. **Identity assumptions audited (§2.2, §9.4, §12).** Per the
   §37 enrolment lesson — the platform never trusts an assertion
   it cannot check — the pass confirmed lite's proofs are all
   checked facts (owner via public read, wallet via the
   unchanged session-gated link) and made two things explicit:
   failed `connect/start` calls write no state, and the bell
   authenticates the repo, never the pusher.
9. **Decisions carry their costs.** Each item in the decisions
   list now states the one-line cost of choosing the other way.
