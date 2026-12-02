/**
 * TEST-ONLY driver for the §41 BASELINE AUTO-SYNC suite
 * (run-baseline-sync.sh). Reproduces the stale-baseline bug's three
 * strikes (§33 manual pre-sync, §34 Gregory's V3 lock, §37.6 the
 * releases grant that completed on its first counted release) and
 * proves the fix end to end through the REAL pipeline: pushes count
 * through processPushForGrant, locks are built by the REAL
 * prepareLockTransactions, executed verbatim, and registered
 * through the REAL POST /api/vesting/register.
 *
 *   Leg A (pushes):   counter 3 under a legacy grant, V3 known 0 →
 *                     prepare syncs → lock stamps 3 → register
 *                     verdict "exact" → first counted push pays
 *                     exactly ONE milestone.
 *   Leg B (releases): same shape, countMode "releases" → first
 *                     counted RELEASE pays exactly ONE milestone.
 *   Leg C (race):     prepare on an already-current repo sends NO
 *                     reportCount (oracle nonce unchanged); a push
 *                     counting between prepare and lock is excluded
 *                     (stamp 4), register verdict "ahead" (note, no
 *                     warning), next push pays exactly one.
 *   Leg D (backstop): a V3 lock placed WITHOUT prepare stamps the
 *                     stale 0 → registration verdict "behind", the
 *                     warning is recorded on the grant, and the
 *                     registration heal-sync protects the next lock.
 *
 * The pre-history pushes are aged 25h in the push log after they
 * count (fixture time travel — the same technique the settler suite
 * uses on window expiries): in production the lagging pushes were
 * hours-to-days old, and the confirm-time comparison's 120s grace
 * must not swallow them. For the releases leg, repoB's daily-cap
 * counter is also cleared — those pushes counted "yesterday", so
 * the release is today's first counted event.
 */
import { readFileSync } from "fs";
import { join } from "path";
import {
  createPublicClient,
  createWalletClient,
  http,
  parseAbi,
  parseEventLogs,
  type Address,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";

const API = "http://127.0.0.1:3210";
const RPC = "http://127.0.0.1:8545";
const FIXTURE = "http://127.0.0.1:8977";
/** Hardhat account #1 — the fixture escrows' oracle. */
const ORACLE = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as Address;

let failures = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? "PASS" : "FAIL"}: ${name}${extra !== undefined ? ` (${String(extra)})` : ""}`);
  if (!cond) failures++;
}

const ERC20 = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
]);
const V2 = parseAbi([
  "function lock(bytes32 repoId, address token, uint256 amount, uint256 totalPushes, uint256 pushesPerMile) external",
]);
const V3 = parseAbi([
  "function lock(bytes32 repoId, address token, uint256 amount, uint256 totalPushes, uint256 pushesPerMile) external returns (bytes32)",
  "function knownPushCount(bytes32 repoId) view returns (uint256)",
  "event Locked(bytes32 indexed grantId, bytes32 indexed repoId, address indexed recipient, address token, uint256 amount, uint256 totalPushesRequired, uint256 releasesPerMilestone, uint256 tokensPerMilestone, uint256 startPushCount)",
]);

async function main() {
  const state = JSON.parse(readFileSync(join(__dirname, "state-multigrant.json"), "utf8"));
  const E18 = 10n ** 18n;

  const { saveGrant, saveGrantById, getGrant, getGrantById, getRedis, KEYS } = await import(
    "../../src/lib/redis"
  );
  const { addLinkedWallet } = await import("../../src/lib/devWallets");
  const { processPushForGrant, processReleaseForGrant, buildDevPushPayload } = await import(
    "../../src/github/processPush"
  );
  const { prepareLockTransactions } = await import("../../src/lib/lockBuilder");
  const { repoIdFromFullName } = await import("../../src/lib/repoId");
  type GrantRec = Awaited<ReturnType<typeof getGrant>>;

  const client = createPublicClient({ chain: base, transport: http(RPC) });
  const recipientAcct = privateKeyToAccount(state.recipientKey as `0x${string}`);
  const wallet = createWalletClient({ account: recipientAcct, chain: base, transport: http(RPC) });
  const redis = getRedis();
  await addLinkedWallet("testdev", state.author, "signed");

  const bal = (who: string) =>
    client.readContract({ address: state.ptk as Address, abi: ERC20, functionName: "balanceOf", args: [who as Address] });
  const known = async (repoId: string) =>
    Number(
      await client.readContract({
        address: state.v3 as Address,
        abi: V3,
        functionName: "knownPushCount",
        args: [`0x${repoId}` as `0x${string}`],
      }),
    );

  async function lockV2Direct(repoFullName: string, amount: bigint, totalPushes: number) {
    const repoId = repoIdFromFullName(repoFullName);
    await wallet.writeContract({ address: state.ptk as Address, abi: ERC20, functionName: "approve", args: [state.v2 as Address, amount] });
    const hash = await wallet.writeContract({
      address: state.v2 as Address,
      abi: V2,
      functionName: "lock",
      args: [`0x${repoId}` as `0x${string}`, state.ptk as Address, amount, BigInt(totalPushes), 1n],
    });
    await client.waitForTransactionReceipt({ hash });
    return hash;
  }

  async function saveLegacy(repoFullName: string, lockTx: string, amount: bigint, totalPushes: number) {
    const now = new Date().toISOString();
    await saveGrant({
      repoId: repoIdFromFullName(repoFullName),
      repoFullName,
      platform: "github",
      recipient: state.recipient,
      token: state.ptk,
      chain: "base",
      totalLocked: amount.toString(),
      totalPushesRequired: totalPushes,
      pushesPerMilestone: 1,
      tokensPerMilestone: (amount / BigInt(totalPushes)).toString(),
      verifiedPushCount: 0,
      lastPaidMilestone: 0,
      onChainTxHash: lockTx,
      installationId: 777,
      status: "active",
      streaming: false,
      escrowAddress: state.v2,
      escrowVersion: 2,
      createdAt: now,
      updatedAt: now,
    });
  }

  let shaCounter = 0;
  async function drivePush(repoFullName: string, primary?: GrantRec) {
    const grant = primary ?? (await getGrant(repoIdFromFullName(repoFullName)));
    if (!grant) throw new Error(`no grant record to drive pushes for ${repoFullName}`);
    shaCounter++;
    const sha = shaCounter.toString(16).padStart(40, "0");
    const result = await processPushForGrant(grant, buildDevPushPayload(repoFullName, sha) as never, {
      bypassCooldown: true,
      bypassDailyCap: true,
    });
    if (!result.accepted) throw new Error(`push on ${repoFullName} not counted: ${result.reason}`);
    return result;
  }

  /** Fixture time travel: age every push-log entry (see header). */
  async function agePushLog(repoId: string, ageMs = 25 * 3600_000) {
    const key = KEYS.pushLog(repoId);
    const raw = (await redis.lrange(key, 0, -1)) as string[];
    if (!raw.length) return;
    const agedTo = Date.now() - ageMs;
    const rewritten = raw.map((entry) => {
      try {
        const e = JSON.parse(entry) as { ts?: unknown };
        if (typeof e.ts === "number") e.ts = agedTo;
        return JSON.stringify(e);
      } catch {
        return entry;
      }
    });
    await redis.del(key);
    for (const entry of rewritten) await redis.rpush(key, entry);
  }

  async function executePrepared(prep: Awaited<ReturnType<typeof prepareLockTransactions>>) {
    let found: { hash: string; grantId: string; startPushCount: number } | null = null;
    for (const tx of prep.transactions) {
      const hash = await wallet.sendTransaction({
        to: tx.to as Address,
        data: tx.data as `0x${string}`,
        value: BigInt(tx.value ?? "0"),
      });
      const receipt = await client.waitForTransactionReceipt({ hash });
      const evs = parseEventLogs({ abi: V3, logs: receipt.logs, eventName: "Locked" });
      if (evs.length) {
        found = {
          hash,
          grantId: evs[0]!.args.grantId.toLowerCase(),
          startPushCount: Number(evs[0]!.args.startPushCount),
        };
      }
    }
    if (!found) throw new Error("no Locked event in the prepared transactions");
    return found;
  }

  async function lockV3Direct(repoFullName: string, amount: bigint, totalPushes: bigint) {
    const repoId = repoIdFromFullName(repoFullName);
    await wallet.writeContract({ address: state.ptk as Address, abi: ERC20, functionName: "approve", args: [state.v3 as Address, amount] });
    const hash = await wallet.writeContract({
      address: state.v3 as Address,
      abi: V3,
      functionName: "lock",
      args: [`0x${repoId}` as `0x${string}`, state.ptk as Address, amount, totalPushes, 1n],
    });
    const receipt = await client.waitForTransactionReceipt({ hash });
    const evs = parseEventLogs({ abi: V3, logs: receipt.logs, eventName: "Locked" });
    return { hash, grantId: evs[0]!.args.grantId.toLowerCase(), startPushCount: Number(evs[0]!.args.startPushCount) };
  }

  async function registerHttp(
    repoFullName: string,
    lockTxHash: string,
    totalLocked: bigint,
    totalPushes: number,
    grantId: string,
    countMode?: "releases",
  ) {
    const res = await fetch(`${API}/api/vesting/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        repoFullName,
        platform: "github",
        recipient: state.recipient,
        token: state.ptk,
        chain: "base",
        totalLocked: totalLocked.toString(),
        totalPushesRequired: totalPushes,
        pushesPerMilestone: 1,
        tokensPerMilestone: (totalLocked / BigInt(totalPushes)).toString(),
        onChainTxHash: lockTxHash,
        installationId: 777,
        streaming: false,
        grantId,
        ...(countMode ? { countMode } : {}),
      }),
    });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  }

  async function fixturePost(path: string, body: unknown) {
    const res = await fetch(`${FIXTURE}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`fixture ${path} → ${res.status}`);
  }

  // ═══ LEG A — pushes mode: the §37.6 scenario, fixed ═══════════
  const repoA = "testowner/baseline-a";
  const repoAId = repoIdFromFullName(repoA);
  const lockA0 = await lockV2Direct(repoA, 10000n * E18, 100);
  await saveLegacy(repoA, lockA0, 10000n * E18, 100);
  for (let i = 0; i < 3; i++) await drivePush(repoA);
  check("A: backend counter is 3 after legacy-era pushes", (await redis.get(KEYS.pushCount(repoAId))) === "3");
  check("A: V3 knownPushCount still 0 (the §37.6 precondition)", (await known(repoAId)) === 0, await known(repoAId));
  await agePushLog(repoAId);

  const prepA = await prepareLockTransactions({
    wallet: state.recipient as Address,
    repoFullName: repoA,
    token: state.ptk as Address,
    amount: "200",
    totalPushes: 2,
    pushesPerMilestone: 1,
    chain: "base",
  });
  check("A: prepare targets V3", prepA.escrowVersion === 3);
  check(
    "A: prepare SYNCED the baseline (known 0 → 3, reportCount sent)",
    prepA.baselineSync?.applied === true &&
      prepA.baselineSync.synced === true &&
      prepA.baselineSync.counter === 3 &&
      prepA.baselineSync.knownBefore === 0 &&
      prepA.baselineSync.knownAfter === 3 &&
      typeof prepA.baselineSync.txHash === "string",
    JSON.stringify(prepA.baselineSync),
  );
  check("A: knownPushCount is 3 on chain after prepare", (await known(repoAId)) === 3);

  const execA = await executePrepared(prepA);
  check("A: lock stamped startPushCount 3", execA.startPushCount === 3, execA.startPushCount);
  const regA = await registerHttp(repoA, execA.hash, 200n * E18, 2, execA.grantId);
  check("A: registration ok", regA.status === 200 && regA.body.ok === true, JSON.stringify(regA.body).slice(0, 200));
  check("A: baseline verdict exact", regA.body.baseline?.verdict === "exact", JSON.stringify(regA.body.baseline));
  check(
    "A: grant recorded baseline 3 with no warning",
    regA.body.grant?.startPushCount === 3 && !regA.body.grant?.baselineWarning,
  );
  check(
    "A: registration re-check present and a no-op (already current)",
    regA.body.baselineSync?.applied === true && regA.body.baselineSync?.synced === false,
    JSON.stringify(regA.body.baselineSync),
  );

  const balBeforeA = await bal(state.recipient);
  await drivePush(repoA);
  const balAfterA = await bal(state.recipient);
  check(
    "A: first counted push pays legacy milestone + exactly ONE V3 milestone (200 total)",
    balAfterA - balBeforeA === 200n * E18,
    (balAfterA - balBeforeA).toString(),
  );
  const grantA = await getGrantById(execA.grantId);
  check(
    "A: V3 grant at milestone 1 of 2, still active (NOT completed by one push)",
    grantA?.lastPaidMilestone === 1 && grantA?.status === "active",
    JSON.stringify({ m: grantA?.lastPaidMilestone, s: grantA?.status }),
  );

  // ═══ LEG B — releases mode: the §37.6 scenario in its own shape ═══
  const repoB = "testowner/baseline-b";
  const repoBId = repoIdFromFullName(repoB);
  const lockB0 = await lockV2Direct(repoB, 300n * E18, 3);
  await saveLegacy(repoB, lockB0, 300n * E18, 3);
  for (let i = 0; i < 3; i++) await drivePush(repoB);
  check("B: legacy grant completed by its 3 pushes", (await getGrant(repoBId))?.status === "complete");
  check(
    "B: counter 3 with V3 knownPushCount still 0",
    (await redis.get(KEYS.pushCount(repoBId))) === "3" && (await known(repoBId)) === 0,
  );
  await agePushLog(repoBId);

  const prepB = await prepareLockTransactions({
    wallet: state.recipient as Address,
    repoFullName: repoB,
    token: state.ptk as Address,
    amount: "200",
    totalPushes: 2,
    pushesPerMilestone: 1,
    chain: "base",
  });
  check(
    "B: prepare SYNCED the baseline (known 0 → 3)",
    prepB.baselineSync?.synced === true && prepB.baselineSync?.knownAfter === 3,
    JSON.stringify(prepB.baselineSync),
  );
  const execB = await executePrepared(prepB);
  check("B: lock stamped startPushCount 3", execB.startPushCount === 3, execB.startPushCount);
  const regB = await registerHttp(repoB, execB.hash, 200n * E18, 2, execB.grantId, "releases");
  check(
    "B: registration ok, releases mode recorded",
    regB.status === 200 && regB.body.grant?.countMode === "releases",
    JSON.stringify(regB.body).slice(0, 200),
  );
  check(
    "B: baseline verdict exact, baseline 3, no warning",
    regB.body.baseline?.verdict === "exact" && regB.body.grant?.startPushCount === 3 && !regB.body.grant?.baselineWarning,
    JSON.stringify(regB.body.baseline),
  );

  // Fixture GitHub: a release commit (child of a base commit) + tag.
  const relParent = "c1".padStart(40, "0");
  const relSha = "c2".padStart(40, "0");
  await fixturePost("/__test/repo-meta", { repo: repoB, default_branch: "main" });
  await fixturePost("/__test/commits", {
    repo: repoB,
    commits: [
      {
        sha: relSha,
        message: "release v1.0.0",
        date: new Date().toISOString(),
        authorLogin: "testdev",
        parents: [relParent],
        files: [{ filename: "src/release-feature.ts", status: "added", additions: 40, deletions: 0 }],
      },
      {
        sha: relParent,
        message: "base commit",
        date: new Date().toISOString(),
        authorLogin: "testdev",
        parents: [],
        files: [{ filename: "src/base.ts", status: "added", additions: 10, deletions: 0 }],
      },
    ],
  });
  await fixturePost("/__test/head", { repo: repoB, sha: relSha });
  await fixturePost("/__test/tags", { repo: repoB, tags: [{ name: "v1.0.0", sha: relSha }] });

  // The 3 pre-pushes "counted yesterday" (their log entries are
  // aged 25h above): clear today's daily-cap counter for repoB so
  // the release is judged as today's first counted event, exactly
  // as it would be in production. (processReleaseForGrant has no
  // cap bypass — by design this leg runs the real gate.)
  await redis.del(KEYS.dailyCount(repoBId, new Date().toISOString().slice(0, 10)));

  const grantB = await getGrantById(execB.grantId);
  if (!grantB) throw new Error("releases grant missing after registration");
  const balBeforeB = await bal(state.recipient);
  const relResult = await processReleaseForGrant(grantB, {
    ref: "refs/tags/v1.0.0",
    after: relSha,
    before: "0".repeat(40),
    repository: { full_name: repoB },
    pusher: { name: "testdev" },
    sender: { login: "testdev", type: "User" },
  } as never);
  check("B: release v1.0.0 counted", relResult.accepted === true, relResult.reason);
  const balAfterB = await bal(state.recipient);
  check(
    "B: first counted release pays exactly ONE milestone (100)",
    balAfterB - balBeforeB === 100n * E18,
    (balAfterB - balBeforeB).toString(),
  );
  const grantB2 = await getGrantById(execB.grantId);
  check(
    "B: releases grant at milestone 1 of 2, still active",
    grantB2?.lastPaidMilestone === 1 && grantB2?.status === "active",
    JSON.stringify({ m: grantB2?.lastPaidMilestone, s: grantB2?.status }),
  );

  // ═══ LEG C — no wasted gas + the prepare→lock race ════════════
  const repoC = "testowner/baseline-c";
  const repoCId = repoIdFromFullName(repoC);
  const lockC1 = await lockV3Direct(repoC, 10000n * E18, 100n);
  check("C: first V3 grant stamps baseline 0 on a fresh repo", lockC1.startPushCount === 0);
  const nowC = new Date().toISOString();
  await saveGrantById({
    repoId: repoCId,
    repoFullName: repoC,
    platform: "github",
    recipient: state.recipient,
    token: state.ptk,
    chain: "base",
    totalLocked: (10000n * E18).toString(),
    totalPushesRequired: 100,
    pushesPerMilestone: 1,
    tokensPerMilestone: (100n * E18).toString(),
    verifiedPushCount: 0,
    lastPaidMilestone: 0,
    onChainTxHash: lockC1.hash,
    installationId: 777,
    status: "active",
    streaming: false,
    escrowAddress: state.v3,
    escrowVersion: 3,
    grantId: lockC1.grantId,
    startPushCount: 0,
    createdAt: nowC,
    updatedAt: nowC,
  });
  const c1Rec = await getGrantById(lockC1.grantId);
  for (let i = 0; i < 3; i++) await drivePush(repoC, c1Rec);
  check(
    "C: counter 3 and knownPushCount 3 (the counted-push path keeps V3 repos in sync)",
    (await redis.get(KEYS.pushCount(repoCId))) === "3" && (await known(repoCId)) === 3,
  );
  await agePushLog(repoCId);

  const oracleNonceBefore = await client.getTransactionCount({ address: ORACLE });
  const prepC = await prepareLockTransactions({
    wallet: state.recipient as Address,
    repoFullName: repoC,
    token: state.ptk as Address,
    amount: "200",
    totalPushes: 2,
    pushesPerMilestone: 1,
    chain: "base",
  });
  check(
    "C: prepare on a current repo sends NO reportCount",
    prepC.baselineSync?.applied === true && prepC.baselineSync.synced === false && !prepC.baselineSync.txHash,
    JSON.stringify(prepC.baselineSync),
  );
  check(
    "C: oracle nonce unchanged by the no-op prepare (no wasted gas)",
    (await client.getTransactionCount({ address: ORACLE })) === oracleNonceBefore,
  );

  // A push counts between prepare and lock; its report lands first.
  await drivePush(repoC, await getGrantById(lockC1.grantId));
  check(
    "C: mid-flow push advanced counter + known to 4",
    (await redis.get(KEYS.pushCount(repoCId))) === "4" && (await known(repoCId)) === 4,
  );
  const execC = await executePrepared(prepC);
  check("C: lock stamped 4 — the mid-flow push is excluded from the new grant", execC.startPushCount === 4, execC.startPushCount);
  const regC = await registerHttp(repoC, execC.hash, 200n * E18, 2, execC.grantId);
  check(
    "C: baseline verdict 'ahead' with the informational note, no warning",
    regC.body.baseline?.verdict === "ahead" && typeof regC.body.baseline?.note === "string" && !regC.body.baseline?.warning,
    JSON.stringify(regC.body.baseline),
  );
  check(
    "C: grant recorded baseline 4, no baselineWarning",
    regC.body.grant?.startPushCount === 4 && !regC.body.grant?.baselineWarning,
  );
  const balBeforeC = await bal(state.recipient);
  await drivePush(repoC, await getGrantById(lockC1.grantId));
  const balAfterC = await bal(state.recipient);
  check(
    "C: next push pays C1 milestone + C2 exactly ONE milestone (200 total)",
    balAfterC - balBeforeC === 200n * E18,
    (balAfterC - balBeforeC).toString(),
  );
  const grantC2 = await getGrantById(execC.grantId);
  check(
    "C: C2 at milestone 1 of 2, still active",
    grantC2?.lastPaidMilestone === 1 && grantC2?.status === "active",
    JSON.stringify({ m: grantC2?.lastPaidMilestone, s: grantC2?.status }),
  );

  // ═══ LEG D — the backstop: an unsynced lock is caught loudly ═══
  const repoD = "testowner/baseline-d";
  const repoDId = repoIdFromFullName(repoD);
  const lockD0 = await lockV2Direct(repoD, 10000n * E18, 100);
  await saveLegacy(repoD, lockD0, 10000n * E18, 100);
  for (let i = 0; i < 3; i++) await drivePush(repoD);
  await agePushLog(repoDId);
  const lockD = await lockV3Direct(repoD, 200n * E18, 2n);
  check("D: unsynced direct lock stamps the stale baseline 0", lockD.startPushCount === 0, lockD.startPushCount);
  const regD = await registerHttp(repoD, lockD.hash, 200n * E18, 2, lockD.grantId);
  check("D: registration still succeeds (the grant is real)", regD.status === 200 && regD.body.ok === true, JSON.stringify(regD.body).slice(0, 200));
  check(
    "D: baseline verdict 'behind' with a loud warning",
    regD.body.baseline?.verdict === "behind" && typeof regD.body.baseline?.warning === "string",
    JSON.stringify(regD.body.baseline),
  );
  check(
    "D: warning recorded on the grant record",
    typeof regD.body.grant?.baselineWarning === "string" && regD.body.grant.baselineWarning.includes("over-vest"),
    regD.body.grant?.baselineWarning,
  );
  check(
    "D: registration heal-sync fired for the NEXT lock (known 0 → 3)",
    regD.body.baselineSync?.synced === true && regD.body.baselineSync?.knownAfter === 3 && (await known(repoDId)) === 3,
    JSON.stringify(regD.body.baselineSync),
  );

  console.log(failures === 0 ? "BASELINE-SYNC DRIVE: ALL PASS" : `BASELINE-SYNC DRIVE: ${failures} FAILURES`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
