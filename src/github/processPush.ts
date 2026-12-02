import type { GrantRecord } from "../lib/redis";
import {
  updateGrant,
  updateGrantById,
  listGrantsForRepo,
  getRedis,
  getGrantByRepoFullName,
  KEYS,
} from "../lib/redis";
import {
  verifyPush,
  recordVerifiedPush,
  recordRejectedPush,
  type PushPayload,
  type SwarmLogInfo,
  type VerifyResult,
} from "./pushVerifier";
import { evaluateCiGate, CI_PENDING_MAX_MS, type CiStatus } from "./ciChecks";
import {
  parseSemverTag,
  resolveReleaseEvent,
  saveLastCountedRelease,
} from "./releaseVerifier";
import { writePushCheckpoint } from "../lib/recount";
import { resolveMergedPrCredit, type MergedPrCredit } from "./prCredit";
import {
  triggerReleaseIfMilestone,
  reportRepoCountToV3,
  isV3Grant,
  type ReleaseResult,
} from "../oracle/releaseOracle";
import { triggerFeeReleaseIfDue, type FeeReleaseResult } from "../oracle/feeLock";
import {
  payRewardForMerge,
  payReviewerRewardsForMerge,
  type RewardResult,
  type ReviewerRewardOutcome,
} from "../oracle/shipRewards";
import {
  evaluateSwarmWindow,
  loadPendingPush,
  savePendingPush,
  deletePendingPush,
  listPendingPushRefs,
  noteSwarmWindow,
  noteSwarmCounted,
  noteCiOutcome,
  noteCiHint,
  markReviewOutcomes,
  quorumReviewers,
  recordCountedFingerprint,
  SWARM_REVIEW_WINDOW_MS,
  type QuorumStatus,
  type SwarmCountPath,
  type SwarmPendingPush,
} from "../lib/swarmReview";
import { resolveShipReport, recordPushSettlement } from "../api/shipReport";
import { repoIdFromFullName } from "../lib/repoId";

export type PushProcessResult = {
  accepted: boolean;
  reason: string;
  /**
   * True when the push passed the verifier and is held inside its
   * mandatory swarm review window (not counted yet, not rejected):
   * it counts on quorum PASS or at window expiry (verifier fallback).
   */
  pending?: boolean;
  verifiedPushCount?: number;
  release?: Awaited<ReturnType<typeof triggerReleaseIfMilestone>>;
  /** Fee-lock tranche release (only for grants with a fee-lock vault). */
  feeRelease?: FeeReleaseResult;
  /** Set when the counted push was credited to a merged PR (Ship spec §8). */
  prCredit?: { prNumber: number; authorLogin: string };
  /** Per-merge Ship reward outcome (spec §8B) — only for PR-credited pushes. */
  reward?: RewardResult;
  /** Reviewer-swarm outcome — every grant push is swarm-gated. */
  swarm?: {
    quorum: QuorumStatus;
    /** How the push counted ("swarm" | "verifier-fallback"), when counted. */
    countPath?: SwarmCountPath;
    /** Review-window expiry (ms epoch), while the push is pending. */
    windowExpiresAt?: number;
    reviewerRewards?: ReviewerRewardOutcome[];
  };
  /** CI gate outcome (§36), when the gate was consulted. */
  ci?: { status: CiStatus; failingChecks?: string[] };
  /**
   * Claim-conflict deferral (§39): present when the push stays
   * pending because settlement's atomic claim lost a transient
   * race (cooldown / daily cap). The settler retries the push
   * until the conflict clears or the 24h-from-window-open horizon
   * ends it as a recorded rejection.
   */
  claimDeferred?: { conflict: "cooldown" | "daily-cap"; attempts: number };
  /** Release identity (§36), when the counted event was a release tag. */
  releaseEvent?: { tag: string; version: string };
};

type EvaluatedPush =
  | { accepted: false; reason: string }
  | {
      accepted: false;
      pending: true;
      reason: string;
      pendingPush: SwarmPendingPush;
      quorum: QuorumStatus;
    }
  | {
      accepted: true;
      reason: string;
      verifiedPushCount: number;
      prCredit: MergedPrCredit | null;
      /** Swarm path the push counted through (grant path only). */
      countPath?: SwarmCountPath;
      quorum?: QuorumStatus;
      /** CI gate stamp (§36), when the gate was consulted inline. */
      ci?: { status: CiStatus; failingChecks?: string[] };
    };

/** The swarm gate's three outcomes for a verifier-accepted push. */
type SwarmGateOutcome =
  | { action: "count"; countPath: SwarmCountPath; swarm: SwarmLogInfo; quorum: QuorumStatus }
  | { action: "veto"; reason: string; swarm: SwarmLogInfo; quorum: QuorumStatus }
  | {
      action: "pending";
      reason: string;
      swarm: SwarmLogInfo;
      quorum: QuorumStatus;
      pendingPush: SwarmPendingPush;
    };

/**
 * The shared core of both push paths: PR-credit resolution → verifier →
 * record. The verifier's anti-gaming rules (branch, bot, docs-only,
 * min-lines, duplicate SHA, daily cap, cooldown) apply identically
 * whether or not the repo has a vesting grant — counting is keyed by the
 * repo's standard repoId either way, so a repo that later gets a grant
 * keeps one continuous counter history.
 */
/** Head SHA of the effective (possibly PR-normalised) payload. */
function effectiveHeadSha(payload: PushPayload): string {
  if (payload.after) return payload.after.toLowerCase();
  const last = payload.commits[payload.commits.length - 1];
  return (last?.id ?? "").toLowerCase();
}

async function evaluateAndRecordPush(args: {
  repoId: string;
  repoFullName: string;
  payload: PushPayload;
  installationId?: number;
  platform: "github" | "gitlawb";
  bypassCooldown?: boolean;
  bypassDailyCap?: boolean;
  /**
   * Reviewer-swarm gate (mandatory for grants, 2026-11-26): consulted
   * AFTER the verifier accepts and BEFORE the push is recorded as
   * counted. "count" records the push now; "veto" records a rejection
   * with the swarm verdict stamped on, exactly like a verifier
   * rejection; "pending" records NOTHING — the push waits inside its
   * review window (the caller has stored the pending record) and
   * finalises when the gate later returns count/veto. The gate can
   * only block or delay — counting still happens here, on the
   * platform counting path, or nowhere.
   */
  swarmGate?: (ctx: {
    prCredit: MergedPrCredit | null;
    effectivePayload: PushPayload;
    verifyResult: Extract<VerifyResult, { accepted: true }>;
  }) => Promise<SwarmGateOutcome>;
  /**
   * Pre-resolved credit (§36, release counting): when provided, PR
   * resolution is skipped and this credit (the release's tagger +
   * fingerprint + real diff lines, shaped as a PR credit) is used.
   */
  prCreditOverride?: MergedPrCredit | null;
  /** Release credit to store on a pending record (§36). */
  releaseCredit?: SwarmPendingPush["releaseCredit"];
  /**
   * CI gate (§36): when provided, the counted-candidate event is
   * checked against the repo's GitHub check runs at settlement —
   * after the swarm gate clears it, before the atomic claim.
   */
  ciGate?: { installationId?: number };
  /** Release tag name (§36): stamps the log entry as a release event. */
  eventTag?: string;
  /** Connect Lite (§8.2): evaluation clock for sweep-dispatched
   *  candidates (their own commit timestamp). Absent = wall-clock. */
  eventTimeMs?: number;
  /** Connect Lite (§4.6): delivery provenance for the log entry. */
  via?: "app" | "lite" | "sweep";
  /** Connect Lite (§5.4): the doorbell workflow's self-reported
   *  check conclusions — stamped as a hint, never gate input. */
  ciHint?: Array<{ name: string; conclusion: string }>;
}): Promise<EvaluatedPush> {
  const { repoId, payload } = args;
  const eventStamp = args.eventTag
    ? { event: { kind: "release" as const, tag: args.eventTag } }
    : {};

  // Ship PR-credit (§8): a merged PR is evaluated on the PR's own diff/author
  // and normalised to a single commit, so one merge counts at most once.
  // Non-PR pushes (and any PR-lookup failure) keep the legacy raw-push flow.
  let prCredit: MergedPrCredit | null = null;
  let effectivePayload = payload;
  let linesOverride: number | undefined;
  if (args.prCreditOverride !== undefined) {
    prCredit = args.prCreditOverride;
    if (prCredit) {
      effectivePayload = prCredit.payload;
      linesOverride = prCredit.linesChanged;
    }
  } else if (args.platform === "github") {
    prCredit = await resolveMergedPrCredit(args.repoFullName, payload, args.installationId);
    if (prCredit) {
      effectivePayload = prCredit.payload;
      linesOverride = prCredit.linesChanged;
    }
  }

  const verifyResult = await verifyPush(repoId, effectivePayload, {
    platform: args.platform,
    ...(args.bypassCooldown ? { bypassCooldown: true } : {}),
    ...(args.bypassDailyCap ? { bypassDailyCap: true } : {}),
    ...(linesOverride !== undefined ? { linesOverride } : {}),
    ...(args.eventTimeMs !== undefined ? { nowMs: args.eventTimeMs } : {}),
  });

  if (!verifyResult.accepted) {
    await recordRejectedPush(repoId, effectivePayload, verifyResult, {
      ...eventStamp,
      ...(args.via ? { via: args.via } : {}),
      ...(args.eventTimeMs !== undefined ? { nowMs: args.eventTimeMs } : {}),
    });
    return { accepted: false, reason: verifyResult.reason };
  }

  // Connect Lite (§5.4): a doorbell-reported CI hint is stamped on
  // the candidate record for later cross-checking. It is NEVER gate
  // input — the CI gate below reads check runs itself.
  if (args.ciHint && args.ciHint.length > 0) {
    const hintSha = effectiveHeadSha(effectivePayload);
    if (hintSha) {
      await noteCiHint(args.repoFullName, hintSha, args.ciHint).catch((err) =>
        console.warn("[processPush] noteCiHint failed:", err),
      );
    }
  }

  // Reviewer swarm: the mandatory gate between verifier acceptance
  // and counting. A "veto" verdict is recorded as a rejection (same
  // push log, same semantics as a verifier rejection). A "pending"
  // verdict records NOTHING — the push sits in its review window and
  // the stored pending record finalises it later, so the recount
  // never sees a half-state. The swarm verdict is stamped onto
  // whichever log entry a counted/vetoed push produces, so the
  // recount can replay swarm decisions (Codex round-2).
  let swarmInfo: SwarmLogInfo | undefined;
  let swarmCountPath: SwarmCountPath | undefined;
  let swarmQuorum: QuorumStatus | undefined;
  if (args.swarmGate) {
    const gate = await args.swarmGate({
      prCredit,
      effectivePayload,
      verifyResult: verifyResult as Extract<VerifyResult, { accepted: true }>,
    });
    swarmInfo = gate.swarm;
    swarmQuorum = gate.quorum;
    if (gate.action === "veto") {
      await recordRejectedPush(
        repoId,
        effectivePayload,
        {
          accepted: false,
          reason: gate.reason,
          linesEstimate: verifyResult.linesEstimate,
        },
        {
          ...(swarmInfo ? { swarm: swarmInfo } : {}),
          ...eventStamp,
          ...(args.via ? { via: args.via } : {}),
          ...(args.eventTimeMs !== undefined ? { nowMs: args.eventTimeMs } : {}),
        },
      );
      return { accepted: false, reason: gate.reason };
    }
    if (gate.action === "pending") {
      return {
        accepted: false,
        pending: true,
        reason: gate.reason,
        pendingPush: gate.pendingPush,
        quorum: gate.quorum,
      };
    }
    swarmCountPath = gate.countPath;
  }

  // CI gate (§36): the swarm gate has cleared this event to count;
  // before the claim records it, the repo's own CI gets its say. A
  // red CI rejects the event outright (recorded like a verifier
  // rejection, CI evidence stamped on). A still-running CI PARKS the
  // event in a pending record — the settler re-evaluates it on later
  // sweeps, exactly like an open review window.
  let ciStamp: { status: CiStatus; failingChecks?: string[] } | undefined;
  if (args.ciGate) {
    const headSha = effectiveHeadSha(effectivePayload);
    const ci = await evaluateCiGate({
      repoFullName: args.repoFullName,
      installationId: args.ciGate.installationId,
      headSha,
      windowOpenedAt: swarmInfo?.windowOpenedAt ?? Date.now(),
    });
    await noteCiOutcome(args.repoFullName, headSha, ci.ciStatus, ci.failingChecks).catch(
      () => {},
    );
    if (ci.state === "fail") {
      await recordRejectedPush(
        repoId,
        effectivePayload,
        { accepted: false, reason: ci.reason, linesEstimate: verifyResult.linesEstimate },
        {
          ...(swarmInfo ? { swarm: swarmInfo } : {}),
          ci: { status: "fail", failingChecks: ci.failingChecks },
          ...eventStamp,
          ...(args.via ? { via: args.via } : {}),
          ...(args.eventTimeMs !== undefined ? { nowMs: args.eventTimeMs } : {}),
        },
      );
      return { accepted: false, reason: ci.reason };
    }
    if (ci.state === "pending") {
      const now = Date.now();
      const pendingPush: SwarmPendingPush = {
        repo: args.repoFullName,
        repoId,
        headSha,
        payload: effectivePayload,
        prCredit: args.releaseCredit
          ? null
          : prCredit
            ? (({ payload: _payload, ...rest }) => rest)(prCredit)
            : null,
        ...(args.releaseCredit ? { releaseCredit: args.releaseCredit } : {}),
        verifyReason: verifyResult.reason,
        linesEstimate: verifyResult.linesEstimate,
        platform: args.platform,
        ...(args.bypassCooldown ? { bypassCooldown: true } : {}),
        ...(args.bypassDailyCap ? { bypassDailyCap: true } : {}),
        ...(args.eventTimeMs !== undefined ? { eventTimeMs: args.eventTimeMs } : {}),
        ...(args.via ? { via: args.via } : {}),
        windowOpenedAt: swarmInfo?.windowOpenedAt ?? now,
        windowExpiresAt: swarmInfo?.windowExpiresAt ?? now + SWARM_REVIEW_WINDOW_MS,
        storedAt: new Date().toISOString(),
      };
      await savePendingPush(pendingPush);
      await noteSwarmWindow(
        args.repoFullName,
        headSha,
        pendingPush.windowOpenedAt,
        pendingPush.windowExpiresAt,
      );
      return {
        accepted: false,
        pending: true,
        reason:
          `CI checks still pending for ${headSha.slice(0, 7)} — settlement deferred ` +
          `until they conclude (or 24h from window open)`,
        pendingPush,
        quorum: swarmQuorum ?? {
          required: 0,
          passCount: 0,
          passWeight: 0,
          failCount: 0,
          duplicateFlagged: false,
          met: false,
          blocked: false,
        },
      };
    }
    ciStamp = {
      status: ci.ciStatus,
      ...(ci.failingChecks.length ? { failingChecks: ci.failingChecks } : {}),
    };
  }

  const claim = await recordVerifiedPush(repoId, effectivePayload, verifyResult, {
    ...(args.bypassCooldown ? { bypassCooldown: true } : {}),
    ...(args.bypassDailyCap ? { bypassDailyCap: true } : {}),
    ...(swarmInfo ? { swarm: swarmInfo } : {}),
    ...(ciStamp ? { ci: ciStamp } : {}),
    ...eventStamp,
    ...(args.via ? { via: args.via } : {}),
    ...(args.eventTimeMs !== undefined ? { nowMs: args.eventTimeMs } : {}),
  });
  if ("conflict" in claim) {
    // Lost the atomic claim. "duplicate": a concurrent delivery of
    // this same push already counted it. "daily-cap" / "cooldown"
    // (Codex round-2): a DIFFERENT push won the race for the last
    // cap slot / inside the cooldown window — the verifier's
    // pre-checks passed against state that changed before the claim.
    // All three are rejections (logged like any other) so no
    // release/reward path runs twice for one push.
    const reason =
      claim.conflict === "duplicate"
        ? "Duplicate push — already counted by a concurrent delivery"
        : claim.conflict === "daily-cap"
          ? "Daily cap reached by a concurrent push (atomic claim)"
          : "Cooldown window claimed by a concurrent push (atomic claim)";
    await recordRejectedPush(
      repoId,
      effectivePayload,
      {
        accepted: false,
        reason,
        linesEstimate: verifyResult.linesEstimate,
      },
      {
        ...eventStamp,
        ...(args.via ? { via: args.via } : {}),
        ...(args.eventTimeMs !== undefined ? { nowMs: args.eventTimeMs } : {}),
      },
    );
    return { accepted: false, reason };
  }
  return {
    accepted: true,
    reason: verifyResult.reason,
    verifiedPushCount: claim.total,
    prCredit,
    ...(swarmCountPath ? { countPath: swarmCountPath } : {}),
    ...(swarmQuorum ? { quorum: swarmQuorum } : {}),
    ...(ciStamp ? { ci: ciStamp } : {}),
  };
}

/**
 * Ship dual reward (§8B): every counted merged PR pays the flat per-merge
 * reward to the PR author's linked wallet — or accrues it as pending when
 * the author has none. ONE implementation shared by the grant path and
 * the grant-less path; safely no-ops when ShipRewards is not configured
 * or the configured amount is 0.
 */
async function rewardForCountedPush(args: {
  chain: string;
  repoId: string;
  repoFullName: string;
  prCredit: MergedPrCredit | null;
}): Promise<RewardResult | undefined> {
  if (!args.prCredit) return undefined;
  return payRewardForMerge({
    chain: args.chain,
    repoId: args.repoId,
    repoFullName: args.repoFullName,
    authorLogin: args.prCredit.authorLogin,
    mergeCommitSha: args.prCredit.mergeCommitSha,
  });
}

/**
 * Persist the recount checkpoint after a counted push (Codex
 * round-2): the snapshot a future recount starts from when the push
 * log has been trimmed past this point. Bookkeeping only — a failed
 * checkpoint write never fails push processing (the recount then
 * falls back to genesis replay / refusal, never a wrong total).
 */
async function checkpointQuietly(repoId: string, repoFullName: string, total: number): Promise<void> {
  try {
    await writePushCheckpoint(repoId, repoFullName, total);
  } catch (err) {
    console.warn("[processPush] recount checkpoint write failed (ignored):", err);
  }
}

function prCreditSummary(prCredit: MergedPrCredit | null): Pick<PushProcessResult, "prCredit"> {
  return prCredit
    ? { prCredit: { prNumber: prCredit.prNumber, authorLogin: prCredit.authorLogin } }
    : {};
}

/**
 * Everything that happens once a push is COUNTED, shared by the
 * webhook path and the swarm settler: grant counter, milestone +
 * fee-tranche releases, author reward, the counted fingerprint in
 * the uniqueness ledger, reviewer rewards (swarm path only), the
 * candidate's count-path stamp, and the recount checkpoint.
 */
async function afterCountedPush(
  grant: GrantRecord,
  args: {
    /** The verifier's acceptance reason (what the push log records). */
    reason: string;
    verifiedPushCount: number;
    prCredit: MergedPrCredit | null;
    /** Payload whose head SHA identifies the push (PR-normalised when credited). */
    effectivePayload: PushPayload;
    countPath: SwarmCountPath;
    quorum?: QuorumStatus;
    /** Release identity (§36) when the counted event was a release tag. */
    release?: { tag: string; version: string };
  },
): Promise<PushProcessResult> {
  const repoId = grant.repoId;
  const headSha = effectiveHeadSha(args.effectivePayload);
  const fingerprint = args.prCredit?.fingerprint;

  // Multi-lock (design §4.4): the repo counter incremented ONCE
  // (recordVerifiedPush, before this hook). The supply-release step
  // now loops EVERY active grant on the repo, each on its own
  // basis — V3 grants against the repo cumulative total, legacy
  // grants against their own record count (which advances by one
  // per counted push while the grant is active, exactly the
  // lockstep it kept with the counter in the one-grant era). One
  // grant's failure is logged and never blocks the others.
  const repoTotal = args.verifiedPushCount;
  const allGrants = await listGrantsForRepo(repoId);
  const activeGrants = allGrants.filter((g) => g.status === "active");
  let release: ReleaseResult | undefined;
  let v3ReleaseCarriedTotal = false;
  let firstV3Grant: GrantRecord | undefined;
  for (const g of activeGrants) {
    const v3 = isV3Grant(g);
    if (v3 && !firstV3Grant) firstV3Grant = g;
    try {
      if (v3) {
        const relative = Math.max(0, repoTotal - (g.startPushCount ?? 0));
        await updateGrantById(g.grantId!, { verifiedPushCount: relative });
        const r = await triggerReleaseIfMilestone(repoId, { ...g, verifiedPushCount: relative }, repoTotal);
        if (r.triggered) v3ReleaseCarriedTotal = true;
        if (g.grantId === grant.grantId) release = r;
      } else {
        const relative = g.verifiedPushCount + 1;
        if (g.grantId) {
          await updateGrantById(g.grantId, { verifiedPushCount: relative });
        } else {
          await updateGrant(repoId, { verifiedPushCount: relative });
        }
        const r = await triggerReleaseIfMilestone(repoId, { ...g, verifiedPushCount: relative }, relative);
        const isPrimary =
          g.repoId === grant.repoId && (g.grantId ?? null) === (grant.grantId ?? null);
        if (isPrimary) release = r;
      }
    } catch (err) {
      console.error(
        `[processPush] release step failed for grant ${g.grantId ?? g.repoId} on ${g.repoFullName} (continuing):`,
        err,
      );
    }
  }
  if (!release) {
    // The passed-in grant was not in the active loop (e.g. it just
    // completed): fall back to its own release attempt result shape.
    release = { triggered: false, reason: "grant not active in this pass" };
  }
  // §2.3 reportCount obligation: a repo with V3 grants whose new
  // total no V3 release carried still owes the V3 escrow the count,
  // so the next lock stamps a fresh baseline.
  if (firstV3Grant && !v3ReleaseCarriedTotal) {
    await reportRepoCountToV3(firstV3Grant, repoTotal).catch((err) =>
      console.warn("[processPush] reportCount failed (ignored):", err),
    );
  }
  // Fee-lock: the launcher's locked trading-fee tranches vest on the
  // same counted pushes, through the same oracle — independently of
  // supply milestones (their own pushesPerTranche schedule on-chain).
  const feeRelease = await triggerFeeReleaseIfDue(repoId, grant, repoTotal);
  const reward = await rewardForCountedPush({
    chain: grant.chain,
    repoId,
    repoFullName: grant.repoFullName,
    prCredit: args.prCredit,
  });

  // Reviewer swarm, post-count (still the platform counting path —
  // reviews alone never reach this code): record the counted diff's
  // fingerprint in the repo's uniqueness ledger, stamp how the push
  // counted onto its candidate record, and — ONLY when the push
  // counted through the swarm — pay each PASS reviewer in the quorum
  // from the same ShipRewards pool as the author's reward. A push
  // that counted via the verifier fallback pays no reviewer rewards.
  if (fingerprint) {
    await recordCountedFingerprint(grant.repoFullName, headSha, fingerprint);
  }
  let reviewerRewards: ReviewerRewardOutcome[] | undefined;
  if (args.countPath === "swarm" && args.prCredit) {
    const reviewers = await quorumReviewers(grant.repoFullName, headSha);
    // If the PR path gave no server fingerprint, the fingerprint the
    // quorum agreed on still enters the uniqueness ledger.
    if (!fingerprint && reviewers.length > 0) {
      await recordCountedFingerprint(grant.repoFullName, headSha, reviewers[0]!.fingerprint);
    }
    reviewerRewards = await payReviewerRewardsForMerge({
      chain: grant.chain,
      repoId,
      repoFullName: grant.repoFullName,
      mergeCommitSha: args.prCredit.mergeCommitSha,
      reviewers: reviewers.map((r) => ({ reviewerLogin: r.reviewerLogin })),
    });
  }
  await noteSwarmCounted(grant.repoFullName, headSha, args.countPath);

  // Reviewer reputation (§36): a push that counted THROUGH the swarm
  // marks its reviews — PASS reviewers upheld, any FAIL contradicted.
  // Fallback counts mark nothing (the swarm did not decide them).
  if (args.countPath === "swarm") {
    await markReviewOutcomes(grant.repoFullName, headSha, "swarm").catch((err) =>
      console.warn("[processPush] reviewer outcome marking failed (ignored):", err),
    );
  }

  // Release counting (§36): a counted release becomes the next
  // release's diff base for this repo.
  if (args.release) {
    await saveLastCountedRelease(repoId, { tag: args.release.tag, sha: headSha }).catch(
      (err) => console.warn("[processPush] last-counted-release write failed (ignored):", err),
    );
  }

  // Checkpoint AFTER the counted fingerprint entered the registry, so
  // the snapshot's registry digest covers this push too.
  await checkpointQuietly(repoId, grant.repoFullName, args.verifiedPushCount);

  return {
    accepted: true,
    reason: args.reason,
    verifiedPushCount: args.verifiedPushCount,
    release,
    feeRelease,
    ...(args.release ? { releaseEvent: args.release } : prCreditSummary(args.prCredit)),
    ...(reward ? { reward } : {}),
    swarm: {
      quorum: args.quorum ?? {
        required: 0,
        passCount: 0,
        passWeight: 0,
        failCount: 0,
        duplicateFlagged: false,
        met: true,
        blocked: false,
      },
      countPath: args.countPath,
      ...(reviewerRewards ? { reviewerRewards } : {}),
    },
  };
}

/** Build the push-log swarm stamp for a gate verdict on a grant push. */
function swarmLogInfo(args: {
  fingerprint?: string;
  quorum: QuorumStatus;
  met: boolean;
  countPath?: SwarmCountPath;
  windowOpenedAt?: number;
  windowExpiresAt?: number;
}): SwarmLogInfo {
  return {
    required: true,
    ...(args.fingerprint ? { fingerprint: args.fingerprint } : {}),
    passCount: args.quorum.passCount,
    passWeight: args.quorum.passWeight,
    failCount: args.quorum.failCount,
    duplicateFlagged: args.quorum.duplicateFlagged,
    met: args.met,
    ...(args.countPath ? { countPath: args.countPath } : {}),
    ...(args.windowOpenedAt !== undefined ? { windowOpenedAt: args.windowOpenedAt } : {}),
    ...(args.windowExpiresAt !== undefined ? { windowExpiresAt: args.windowExpiresAt } : {}),
  };
}

/**
 * Re-evaluate ONE pending (in-window) push against the current gate
 * state and finalise it when the gate resolves: count it (quorum or
 * expired window), veto it (FAIL / duplicate), or leave it pending.
 * A count verdict whose atomic claim loses a transient cooldown /
 * daily-cap race ALSO leaves it pending — stamped claimDeferred
 * (§39) — for settler retry inside the 24h-from-window-open
 * horizon; only a conflict that outlives the horizon finalises as
 * a rejection. Invoked from webhook redeliveries, review
 * submissions, and the platform settler — all three run this same
 * counting code, and the atomic claim in recordVerifiedPush
 * arbitrates any race between them, so a push can never count
 * (or pay) twice.
 */
export async function resolvePendingPush(
  grant: GrantRecord,
  pending: SwarmPendingPush,
): Promise<PushProcessResult> {
  const repoId = grant.repoId;
  const headSha = pending.headSha;
  const payload = pending.payload;
  const releaseInfo = pending.releaseCredit
    ? { tag: pending.releaseCredit.tag, version: pending.releaseCredit.version }
    : undefined;
  const eventStamp = releaseInfo
    ? { event: { kind: "release" as const, tag: releaseInfo.tag } }
    : {};
  // Connect Lite (§8.2/§4.6): a sweep-dispatched pending settles at
  // its own event time with its provenance stamped; wall-clock and
  // no stamp for every pre-lite record.
  const deliveryStamp = {
    ...(pending.via ? { via: pending.via } : {}),
    ...(pending.eventTimeMs !== undefined ? { nowMs: pending.eventTimeMs } : {}),
  };
  const prCredit: MergedPrCredit | null = pending.prCredit
    ? ({ ...pending.prCredit, payload } as unknown as MergedPrCredit)
    : pending.releaseCredit
      ? ({
          prNumber: 0,
          authorLogin: pending.releaseCredit.authorLogin,
          authorType: "User",
          authorIsBot: false,
          mergeCommitSha: headSha,
          linesChanged: pending.linesEstimate,
          fingerprint: pending.releaseCredit.fingerprint,
          meaningfulFiles: [],
          payload,
        } as unknown as MergedPrCredit)
      : null;

  const verdict = await evaluateSwarmWindow({
    repo: grant.repoFullName,
    headSha,
    authorLogin: prCredit?.authorLogin,
    fingerprint: prCredit?.fingerprint,
    pending,
  });

  if (verdict.state === "pending") {
    return {
      accepted: false,
      pending: true,
      reason: verdict.reason,
      swarm: { quorum: verdict.quorum, windowExpiresAt: verdict.windowExpiresAt },
    };
  }

  if (verdict.state === "veto") {
    await recordRejectedPush(
      repoId,
      payload,
      { accepted: false, reason: verdict.reason, linesEstimate: pending.linesEstimate },
      {
        swarm: swarmLogInfo({
          fingerprint: prCredit?.fingerprint,
          quorum: verdict.quorum,
          met: false,
        }),
        ...eventStamp,
        ...deliveryStamp,
      },
    );
    await deletePendingPush(grant.repoFullName, headSha);
    // Reviewer reputation (§36): the veto held — FAIL reviewers are
    // upheld, PASS reviewers overruled. Marked once, here at the
    // settlement point (the outcomes record makes it idempotent).
    await markReviewOutcomes(grant.repoFullName, headSha, "vetoed").catch((err) =>
      console.warn("[processPush] reviewer outcome marking failed (ignored):", err),
    );
    // Attestation layer bookkeeping, mirroring the webhook path.
    await resolveShipReport(grant.repoFullName, headSha, {
      kind: "rejected",
      reason: verdict.reason,
    });
    return {
      accepted: false,
      reason: verdict.reason,
      swarm: { quorum: verdict.quorum },
    };
  }

  // verdict.state === "count": the CI gate (§36) gets its say before
  // the claim — a red CI rejects the event (recorded, no release, no
  // reviewer rewards, no reputation marks: the swarm did not fail,
  // the code did), and a still-running CI keeps the pending record
  // for the next settler sweep (bounded by 24h from window open,
  // after which the gate settles it without a CI result).
  let ciStamp: { status: CiStatus; failingChecks?: string[] } | undefined;
  if ((grant.platform ?? "github") === "github") {
    const ci = await evaluateCiGate({
      repoFullName: grant.repoFullName,
      installationId: grant.installationId,
      headSha,
      windowOpenedAt: pending.windowOpenedAt,
    });
    await noteCiOutcome(grant.repoFullName, headSha, ci.ciStatus, ci.failingChecks).catch(
      () => {},
    );
    if (ci.state === "pending") {
      return {
        accepted: false,
        pending: true,
        reason:
          `CI checks still pending for ${headSha.slice(0, 7)} — settlement deferred ` +
          `until they conclude (or 24h from window open)`,
        swarm: { quorum: verdict.quorum, windowExpiresAt: verdict.windowExpiresAt },
        ci: { status: ci.ciStatus },
      };
    }
    if (ci.state === "fail") {
      await recordRejectedPush(
        repoId,
        payload,
        { accepted: false, reason: ci.reason, linesEstimate: pending.linesEstimate },
        {
          swarm: swarmLogInfo({
            fingerprint: prCredit?.fingerprint,
            quorum: verdict.quorum,
            met: true,
            countPath: verdict.countPath,
            windowOpenedAt: verdict.windowOpenedAt,
            windowExpiresAt: verdict.windowExpiresAt,
          }),
          ci: { status: "fail", failingChecks: ci.failingChecks },
          ...eventStamp,
          ...deliveryStamp,
        },
      );
      await deletePendingPush(grant.repoFullName, headSha);
      await resolveShipReport(grant.repoFullName, headSha, {
        kind: "rejected",
        reason: ci.reason,
      });
      return {
        accepted: false,
        reason: ci.reason,
        swarm: { quorum: verdict.quorum },
        ci: { status: "fail", failingChecks: ci.failingChecks },
      };
    }
    ciStamp = {
      status: ci.ciStatus,
      ...(ci.failingChecks.length ? { failingChecks: ci.failingChecks } : {}),
    };
  }

  // Record through the same atomic claim the webhook path uses,
  // stamping the path the push counted by.
  const claim = await recordVerifiedPush(
    repoId,
    payload,
    { accepted: true, reason: pending.verifyReason, linesEstimate: pending.linesEstimate },
    {
      ...(pending.bypassCooldown ? { bypassCooldown: true } : {}),
      ...(pending.bypassDailyCap ? { bypassDailyCap: true } : {}),
      swarm: swarmLogInfo({
        fingerprint: prCredit?.fingerprint,
        quorum: verdict.quorum,
        met: true,
        countPath: verdict.countPath,
        windowOpenedAt: verdict.windowOpenedAt,
        windowExpiresAt: verdict.windowExpiresAt,
      }),
      ...(ciStamp ? { ci: ciStamp } : {}),
      ...eventStamp,
      ...(pending.via ? { via: pending.via } : {}),
      ...(pending.eventTimeMs !== undefined ? { nowMs: pending.eventTimeMs } : {}),
    },
  );
  if ("conflict" in claim) {
    if (claim.conflict === "duplicate") {
      // A concurrent evaluation already counted this push and ran the
      // settlement tail there. Nothing more to do — and nothing to
      // log: the counted entry already exists.
      await deletePendingPush(grant.repoFullName, headSha);
      return {
        accepted: false,
        reason: "Duplicate push — already counted by a concurrent settlement",
        swarm: { quorum: verdict.quorum, countPath: verdict.countPath },
      };
    }
    // A different push won the last daily-cap slot / the cooldown
    // window while this push waited out its review window. Both
    // conflicts are TRANSIENT by nature — the cooldown expires, the
    // cap's date rolls over — and the claim recorded nothing (the
    // SHA is unclaimed), so the push can still count when the race
    // clears. §39 (Gregory's adopted fix for the §33 settler race):
    // KEEP the pending record, stamp the deferral, and let the
    // settler retry it in event-time order. The record is deleted
    // and the rejection recorded ONLY when the conflict outlives
    // the deferral horizon — 24h from window open, the CI gate's
    // horizon — so a deferred push never waits forever and never
    // silently drops. Before §39 this branch deleted the record
    // first and terminally rejected the push (pod-money-test's
    // abbbde6e, 2026-11-27, counted only after a manual webhook
    // redelivery).
    const nowMs = Date.now();
    if (nowMs - pending.windowOpenedAt < CI_PENDING_MAX_MS) {
      const claimDeferred: NonNullable<SwarmPendingPush["claimDeferred"]> = {
        conflict: claim.conflict,
        firstDeferredAt: pending.claimDeferred?.firstDeferredAt ?? nowMs,
        lastDeferredAt: nowMs,
        attempts: (pending.claimDeferred?.attempts ?? 0) + 1,
      };
      const deferred: SwarmPendingPush = { ...pending, claimDeferred };
      await savePendingPush(deferred);
      const reason =
        claim.conflict === "daily-cap"
          ? "Daily cap reached by a concurrent push — settlement deferred " +
            "(atomic claim at swarm settlement; settler retries until the cap clears " +
            "or 24h from window open)"
          : "Cooldown window claimed by a concurrent push — settlement deferred " +
            "(atomic claim at swarm settlement; settler retries until the cooldown " +
            "clears or 24h from window open)";
      return {
        accepted: false,
        pending: true,
        reason,
        swarm: { quorum: verdict.quorum, windowExpiresAt: verdict.windowExpiresAt },
        ...(ciStamp ? { ci: ciStamp } : {}),
        claimDeferred: {
          conflict: claim.conflict,
          attempts: claimDeferred.attempts,
        },
      };
    }
    // Horizon passed with the conflict still live: settle as the
    // recorded rejection this always was (the recount replays the
    // cap/cooldown rules from the record, as with webhook races).
    const reason =
      claim.conflict === "daily-cap"
        ? "Daily cap reached by a concurrent push (atomic claim at swarm settlement)"
        : "Cooldown window claimed by a concurrent push (atomic claim at swarm settlement)";
    await deletePendingPush(grant.repoFullName, headSha);
    await recordRejectedPush(
      repoId,
      payload,
      { accepted: false, reason, linesEstimate: pending.linesEstimate },
      {
        swarm: swarmLogInfo({
          fingerprint: prCredit?.fingerprint,
          quorum: verdict.quorum,
          met: true,
          countPath: verdict.countPath,
          windowOpenedAt: verdict.windowOpenedAt,
          windowExpiresAt: verdict.windowExpiresAt,
        }),
        ...eventStamp,
        ...deliveryStamp,
      },
    );
    return { accepted: false, reason, swarm: { quorum: verdict.quorum } };
  }
  await deletePendingPush(grant.repoFullName, headSha);

  const counted = await afterCountedPush(grant, {
    reason: pending.verifyReason,
    verifiedPushCount: claim.total,
    prCredit,
    effectivePayload: payload,
    countPath: verdict.countPath,
    quorum: verdict.quorum,
    ...(releaseInfo ? { release: releaseInfo } : {}),
  });
  if (ciStamp) counted.ci = ciStamp;

  // Attestation layer bookkeeping, mirroring the webhook path: the
  // push counted HERE (settler / review trigger / redelivery), so the
  // settlement evidence and the report resolution are recorded here.
  const releaseTxHash =
    counted.release && counted.release.triggered ? counted.release.txHash : undefined;
  const reward = counted.reward;
  if (releaseTxHash || reward?.paid) {
    await recordPushSettlement(grant.repoFullName, headSha, {
      ...(releaseTxHash ? { releaseTxHash } : {}),
      ...(counted.release && counted.release.triggered && counted.release.milestone !== undefined
        ? { milestone: counted.release.milestone }
        : {}),
      ...(reward?.paid
        ? {
            rewardTxHash: reward.txHash,
            rewardRecipient: reward.recipient,
            rewardAmount: reward.amount,
          }
        : {}),
    });
  }
  await resolveShipReport(grant.repoFullName, headSha, {
    kind: "counted",
    reason: counted.reason,
    ...(counted.verifiedPushCount !== undefined
      ? { verifiedPushCount: counted.verifiedPushCount }
      : {}),
    ...(releaseTxHash ? { releaseTxHash } : {}),
    ...(counted.release && counted.release.triggered && counted.release.milestone !== undefined
      ? { milestone: counted.release.milestone }
      : {}),
    ...(reward?.paid
      ? {
          rewardTxHash: reward.txHash,
          rewardRecipient: reward.recipient,
          rewardAmount: reward.amount,
        }
      : {}),
  });

  return counted;
}

/**
 * Best-effort settlement attempt for one push (review submissions and
 * other triggers): resolves the push iff it is pending on an active
 * grant. Returns null when there is nothing to settle.
 */
export async function trySettlePendingPush(
  repoFullName: string,
  headSha: string,
): Promise<PushProcessResult | null> {
  const pending = await loadPendingPush(repoFullName, headSha);
  if (!pending) return null;
  const grant = await getGrantByRepoFullName(repoFullName);
  if (!grant || grant.status !== "active") return null;
  return resolvePendingPush(grant, pending);
}

/**
 * The platform settler sweep: finalise every pending swarm push whose
 * gate has resolved (quorum met, FAIL veto, or window expired). Runs
 * on an interval from the server bootstrap; a failed push is logged
 * and left pending for the next sweep — the sweep never forces a
 * count the gate did not return.
 */
export async function settlePendingSwarmPushes(): Promise<{
  settled: number;
  vetoed: number;
  stillPending: number;
}> {
  const refs = await listPendingPushRefs();
  let settled = 0;
  let vetoed = 0;
  let stillPending = 0;
  // Resolve in EVENT-TIME order (Connect Lite Appendix C): the
  // reconciliation sweep dispatches backlogged candidates in
  // chronological order, but the pending index is a Redis set — if a
  // later event settled first, an earlier event's atomic claim would
  // conflict against the later accepted timestamp and be lost.
  // Sorting by the event's own timestamp (falling back to window
  // open time for live-delivered pushes, whose order is already
  // chronological) makes settlement order match event order. This
  // does not change single-pending behaviour.
  const loaded: Array<{
    ref: { repo: string; headSha: string };
    pending: Awaited<ReturnType<typeof loadPendingPush>>;
  }> = [];
  for (const ref of refs) {
    loaded.push({ ref, pending: await loadPendingPush(ref.repo, ref.headSha) });
  }
  loaded.sort((a, b) => {
    const ta = a.pending?.eventTimeMs ?? a.pending?.windowOpenedAt ?? 0;
    const tb = b.pending?.eventTimeMs ?? b.pending?.windowOpenedAt ?? 0;
    return ta - tb;
  });
  for (const { ref, pending } of loaded) {
    try {
      if (!pending) {
        // Stale index member (record expired): prune it.
        await deletePendingPush(ref.repo, ref.headSha);
        continue;
      }
      const grant = await getGrantByRepoFullName(pending.repo);
      if (!grant || grant.status !== "active") continue;
      const result = await resolvePendingPush(grant, pending);
      if (result.accepted) settled++;
      else if (result.pending) stillPending++;
      else vetoed++;
    } catch (err) {
      console.warn(
        `[swarmSettler] could not resolve pending push ${ref.repo}@${ref.headSha.slice(0, 7)} — left pending:`,
        err,
      );
    }
  }
  return { settled, vetoed, stillPending };
}

type SwarmGateFn = NonNullable<Parameters<typeof evaluateAndRecordPush>[0]["swarmGate"]>;

/**
 * The mandatory swarm gate as a reusable closure — shared by the
 * branch-push path and the release-tag path (§36), which differ only
 * in where the event's author/fingerprint identity comes from.
 * Swarm review is MANDATORY for every grant (Gregory, 2026-11-26):
 * there is no launcher opt-in/opt-out. The gate runs after the
 * verifier and before counting, on every grant event.
 */
function buildSwarmGate(args: {
  grant: GrantRecord;
  platform: "github" | "gitlawb";
  bypassCooldown?: boolean;
  bypassDailyCap?: boolean;
  onQuorum?: (quorum: QuorumStatus) => void;
  /** Release events (§36): identity comes from the release credit,
   *  and the pending record stores it instead of a PR credit. */
  releaseCredit?: SwarmPendingPush["releaseCredit"];
  /** Connect Lite (§8.2/§4.6): carried onto the pending record so
   *  settlement claims at the event's own time with its provenance. */
  eventTimeMs?: number;
  via?: "app" | "lite" | "sweep";
}): SwarmGateFn {
  const { grant } = args;
  return async ({ prCredit, effectivePayload, verifyResult }) => {
    const headSha = effectiveHeadSha(effectivePayload);
    const authorLogin = args.releaseCredit?.authorLogin ?? prCredit?.authorLogin;
    const fingerprint = args.releaseCredit?.fingerprint ?? prCredit?.fingerprint;
    const verdict = await evaluateSwarmWindow({
      repo: grant.repoFullName,
      headSha,
      authorLogin,
      fingerprint,
    });
    args.onQuorum?.(verdict.quorum);
    if (verdict.state === "veto") {
      return {
        action: "veto" as const,
        reason: verdict.reason,
        quorum: verdict.quorum,
        swarm: swarmLogInfo({ fingerprint, quorum: verdict.quorum, met: false }),
      };
    }
    if (verdict.state === "count") {
      return {
        action: "count" as const,
        countPath: verdict.countPath,
        quorum: verdict.quorum,
        swarm: swarmLogInfo({
          fingerprint,
          quorum: verdict.quorum,
          met: true,
          countPath: verdict.countPath,
          windowOpenedAt: verdict.windowOpenedAt,
          windowExpiresAt: verdict.windowExpiresAt,
        }),
      };
    }
    // Pending: the review window opens at THIS verifier pass. Store
    // everything settlement needs so the push can finalise without
    // a webhook redelivery (settler / review-triggered resolution).
    const pendingPush: SwarmPendingPush = {
      repo: grant.repoFullName,
      repoId: grant.repoId,
      headSha,
      payload: effectivePayload,
      prCredit: args.releaseCredit
        ? null
        : prCredit
          ? (({ payload: _payload, ...rest }) => rest)(prCredit)
          : null,
      ...(args.releaseCredit ? { releaseCredit: args.releaseCredit } : {}),
      verifyReason: verifyResult.reason,
      linesEstimate: verifyResult.linesEstimate,
      platform: args.platform,
      ...(args.bypassCooldown ? { bypassCooldown: true } : {}),
      ...(args.bypassDailyCap ? { bypassDailyCap: true } : {}),
      ...(args.eventTimeMs !== undefined ? { eventTimeMs: args.eventTimeMs } : {}),
      ...(args.via ? { via: args.via } : {}),
      windowOpenedAt: verdict.windowOpenedAt,
      windowExpiresAt: verdict.windowExpiresAt,
      storedAt: new Date().toISOString(),
    };
    await savePendingPush(pendingPush);
    await noteSwarmWindow(
      grant.repoFullName,
      headSha,
      verdict.windowOpenedAt,
      verdict.windowExpiresAt,
    );
    return {
      action: "pending" as const,
      reason: verdict.reason,
      quorum: verdict.quorum,
      pendingPush,
      swarm: swarmLogInfo({
        fingerprint,
        quorum: verdict.quorum,
        met: false,
        windowOpenedAt: verdict.windowOpenedAt,
        windowExpiresAt: verdict.windowExpiresAt,
      }),
    };
  };
}

/** Shared push → verify → count → optional release flow (webhook + dev simulate). */
export async function processPushForGrant(
  grant: GrantRecord,
  payload: PushPayload,
  options?: {
    bypassCooldown?: boolean;
    bypassDailyCap?: boolean;
    platform?: "github" | "gitlawb";
    /** Connect Lite (§4.6): delivery provenance for log entries. */
    via?: "app" | "lite" | "sweep";
    /** Connect Lite (§8.2): evaluation clock (sweep candidates). */
    eventTimeMs?: number;
    /** Connect Lite (§5.4): doorbell-reported check conclusions. */
    ciHint?: Array<{ name: string; conclusion: string }>;
  },
): Promise<PushProcessResult> {
  const repoId = grant.repoId;
  const platform = options?.platform ?? grant.platform ?? "github";

  // A push already inside its review window re-evaluates ONLY the
  // swarm gate: the verifier passed when the window opened, and
  // re-running it now could spuriously reject (the daily cap or
  // cooldown moved in the meantime) a push that is legitimately
  // pending. Redelivery is one of the gate's settlement triggers.
  const rawHeadSha = effectiveHeadSha(payload);
  if (rawHeadSha) {
    const pending = await loadPendingPush(grant.repoFullName, rawHeadSha);
    if (pending) return resolvePendingPush(grant, pending);
  }

  let swarmQuorum: QuorumStatus | undefined;

  const evaluated = await evaluateAndRecordPush({
    repoId,
    repoFullName: grant.repoFullName,
    payload,
    installationId: grant.installationId,
    platform,
    bypassCooldown: options?.bypassCooldown,
    bypassDailyCap: options?.bypassDailyCap,
    ...(options?.eventTimeMs !== undefined ? { eventTimeMs: options.eventTimeMs } : {}),
    ...(options?.via ? { via: options.via } : {}),
    ...(options?.ciHint ? { ciHint: options.ciHint } : {}),
    // CI gate (§36): GitHub-platform grants only — the gate reads
    // GitHub check runs for the head SHA at settlement.
    ...(platform === "github" ? { ciGate: { installationId: grant.installationId } } : {}),
    swarmGate: buildSwarmGate({
      grant,
      platform,
      bypassCooldown: options?.bypassCooldown,
      bypassDailyCap: options?.bypassDailyCap,
      ...(options?.eventTimeMs !== undefined ? { eventTimeMs: options.eventTimeMs } : {}),
      ...(options?.via ? { via: options.via } : {}),
      onQuorum: (q) => {
        swarmQuorum = q;
      },
    }),
  });

  if (!evaluated.accepted) {
    if ("pending" in evaluated && evaluated.pending) {
      return {
        accepted: false,
        pending: true,
        reason: evaluated.reason,
        swarm: {
          quorum: evaluated.quorum,
          windowExpiresAt: evaluated.pendingPush.windowExpiresAt,
        },
      };
    }
    return {
      accepted: false,
      reason: evaluated.reason,
      ...(swarmQuorum ? { swarm: { quorum: swarmQuorum } } : {}),
    };
  }

  const counted = await afterCountedPush(grant, {
    reason: evaluated.reason,
    verifiedPushCount: evaluated.verifiedPushCount,
    prCredit: evaluated.prCredit,
    effectivePayload: evaluated.prCredit?.payload ?? payload,
    // The inline path can only count through the swarm (a fallback
    // count requires a stored window, which resolvePendingPush owns);
    // evaluateAndRecordPush reports the gate's path explicitly.
    countPath: evaluated.countPath ?? "swarm",
    quorum: evaluated.quorum ?? swarmQuorum,
  });
  if (evaluated.ci) counted.ci = evaluated.ci;
  return counted;
}

/**
 * Release-tag flow (§36): a semver tag push on a releases-mode repo.
 * The tag is resolved against the GitHub API (semver shape, peeled
 * commit, reachability from the production branch, real diff vs the
 * previous counted release), normalised into the same single-commit
 * payload shape a merged PR produces, and run through the SAME
 * evaluate → swarm gate → CI gate → atomic claim pipeline as a push.
 * The repo counter advances by one per counted release; grant maths
 * (V2 grant-relative, V3 repo-total) never sees the difference.
 */
export async function processReleaseForGrant(
  grant: GrantRecord,
  payload: PushPayload,
  options?: {
    /** Connect Lite (§4.6): delivery provenance for log entries. */
    via?: "app" | "lite" | "sweep";
    /** Connect Lite (§8.2): evaluation clock (sweep candidates). */
    eventTimeMs?: number;
  },
): Promise<PushProcessResult> {
  const repoId = grant.repoId;
  const tagName = payload.ref.replace("refs/tags/", "");
  const parsed = parseSemverTag(tagName);
  if (!parsed) {
    return {
      accepted: false,
      reason: `Tag "${tagName}" is not a semver release tag — not counted`,
    };
  }

  // A redelivery of a tag whose release is already inside its review
  // window re-evaluates ONLY the gate (same rule as pushes).
  const rawAfter = payload.after?.toLowerCase();
  if (rawAfter) {
    const pending = await loadPendingPush(grant.repoFullName, rawAfter);
    if (pending) return resolvePendingPush(grant, pending);
  }

  const resolved = await resolveReleaseEvent({
    repoFullName: grant.repoFullName,
    repoId,
    tagName,
    payloadAfter: payload.after,
    installationId: grant.installationId,
  });
  if (!resolved.ok) {
    if (resolved.recordable) {
      const sha = (resolved.tagSha ?? rawAfter ?? "").toLowerCase();
      if (sha) {
        const skeleton: PushPayload = {
          ref: `refs/heads/${resolved.branch ?? "main"}`,
          forced: false,
          after: sha,
          commits: [
            {
              id: sha,
              message: `Release ${tagName}`,
              added: [],
              removed: [],
              modified: [],
              timestamp: new Date().toISOString(),
            },
          ],
          repository: payload.repository,
          pusher: payload.pusher,
          sender: payload.sender,
        };
        await recordRejectedPush(
          repoId,
          skeleton,
          { accepted: false, reason: resolved.reason, linesEstimate: 0 },
          {
            event: { kind: "release", tag: tagName },
            ...(options?.via ? { via: options.via } : {}),
            ...(options?.eventTimeMs !== undefined ? { nowMs: options.eventTimeMs } : {}),
          },
        ).catch(() => {});
      }
    }
    return { accepted: false, reason: resolved.reason };
  }

  const senderLogin = payload.sender?.login ?? payload.pusher?.name ?? "unknown";
  const added = resolved.files.filter((f) => f.status === "added").map((f) => f.filename);
  const removed = resolved.files.filter((f) => f.status === "removed").map((f) => f.filename);
  const modified = resolved.files
    .filter((f) => f.status !== "added" && f.status !== "removed")
    .map((f) => f.filename);
  const normalized: PushPayload = {
    ref: `refs/heads/${resolved.branch}`,
    forced: false,
    after: resolved.tagSha,
    commits: [
      {
        id: resolved.tagSha,
        message: `Release ${resolved.tagName}`,
        added,
        removed,
        modified,
        timestamp: new Date().toISOString(),
      },
    ],
    repository: payload.repository,
    pusher: { name: senderLogin },
    sender: { login: senderLogin, type: payload.sender?.type ?? "User" },
  };
  const releaseCredit: NonNullable<SwarmPendingPush["releaseCredit"]> = {
    tag: resolved.tagName,
    version: resolved.version,
    authorLogin: senderLogin,
    fingerprint: resolved.fingerprint,
  };
  const credit: MergedPrCredit = {
    prNumber: 0,
    authorLogin: senderLogin,
    authorType: payload.sender?.type ?? "User",
    authorIsBot: payload.sender?.type === "Bot" || senderLogin.endsWith("[bot]"),
    mergeCommitSha: resolved.tagSha,
    linesChanged: resolved.linesChanged,
    fingerprint: resolved.fingerprint,
    meaningfulFiles: resolved.files.map((f) => ({ filename: f.filename, status: f.status })),
    payload: normalized,
  };

  let swarmQuorum: QuorumStatus | undefined;
  const evaluated = await evaluateAndRecordPush({
    repoId,
    repoFullName: grant.repoFullName,
    payload: normalized,
    installationId: grant.installationId,
    platform: "github",
    prCreditOverride: credit,
    releaseCredit,
    eventTag: resolved.tagName,
    ciGate: { installationId: grant.installationId },
    ...(options?.eventTimeMs !== undefined ? { eventTimeMs: options.eventTimeMs } : {}),
    ...(options?.via ? { via: options.via } : {}),
    swarmGate: buildSwarmGate({
      grant,
      platform: "github",
      releaseCredit,
      ...(options?.eventTimeMs !== undefined ? { eventTimeMs: options.eventTimeMs } : {}),
      ...(options?.via ? { via: options.via } : {}),
      onQuorum: (q) => {
        swarmQuorum = q;
      },
    }),
  });

  if (!evaluated.accepted) {
    if ("pending" in evaluated && evaluated.pending) {
      return {
        accepted: false,
        pending: true,
        reason: evaluated.reason,
        swarm: {
          quorum: evaluated.quorum,
          windowExpiresAt: evaluated.pendingPush.windowExpiresAt,
        },
        releaseEvent: { tag: resolved.tagName, version: resolved.version },
      };
    }
    return {
      accepted: false,
      reason: evaluated.reason,
      ...(swarmQuorum ? { swarm: { quorum: swarmQuorum } } : {}),
      releaseEvent: { tag: resolved.tagName, version: resolved.version },
    };
  }

  const counted = await afterCountedPush(grant, {
    reason: evaluated.reason,
    verifiedPushCount: evaluated.verifiedPushCount,
    prCredit: evaluated.prCredit,
    effectivePayload: normalized,
    countPath: evaluated.countPath ?? "swarm",
    quorum: evaluated.quorum ?? swarmQuorum,
    release: { tag: resolved.tagName, version: resolved.version },
  });
  if (evaluated.ci) counted.ci = evaluated.ci;
  return counted;
}

/**
 * Grant-less push flow (audit H1): the repo has the GitHub App installed
 * (it webhooks us) but NO active vesting grant. Pushes are still verified
 * and counted, and a counted merged PR earns its author the per-merge
 * reward — paid from the Base ShipRewards pool (Base is the reward chain
 * when no grant dictates one). There is no unlock: nothing is locked.
 */
export async function processPushGrantless(
  repoFullName: string,
  payload: PushPayload,
): Promise<PushProcessResult> {
  const repoId = repoIdFromFullName(repoFullName);

  // Index the repo as grant-less-active so the recent-pushes feed
  // (discovery.ts) can find its push log — the feed enumerates grants,
  // and this repo has none. Bookkeeping only; never fail processing on it.
  try {
    await getRedis().sadd(KEYS.grantlessRepos(), repoFullName);
  } catch (err) {
    console.warn("[processPush] grantless repo index failed (ignored):", err);
  }

  const evaluated = await evaluateAndRecordPush({
    repoId,
    repoFullName,
    payload,
    platform: "github",
  });

  if (!evaluated.accepted) {
    return { accepted: false, reason: evaluated.reason };
  }

  const reward = await rewardForCountedPush({
    chain: "base",
    repoId,
    repoFullName,
    prCredit: evaluated.prCredit,
  });

  await checkpointQuietly(repoId, repoFullName, evaluated.verifiedPushCount);

  return {
    accepted: true,
    reason: evaluated.reason,
    verifiedPushCount: evaluated.verifiedPushCount,
    ...prCreditSummary(evaluated.prCredit),
    ...(reward ? { reward } : {}),
  };
}

export function buildDevPushPayload(repoFullName: string, sha?: string): PushPayload {
  const id = sha ?? `dev${Date.now().toString(16)}`.padEnd(40, "0").slice(0, 40);
  return {
    ref: "refs/heads/main",
    forced: false,
    commits: [
      {
        id,
        message: "feat: verified code change for vesting milestone",
        added: ["src/vesting/feature.ts"],
        removed: [],
        modified: ["src/vesting/core.ts", "src/vesting/util.ts"],
        timestamp: new Date().toISOString(),
      },
    ],
    repository: { full_name: repoFullName },
    pusher: { name: "dev-simulator" },
  };
}
