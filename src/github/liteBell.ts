/**
 * Connect Lite — the bell (design §4).
 *
 * POST /api/lite/bell is a DOORBELL, never a data source. A repo's
 * committed Actions workflow rings it on push/tag events; the
 * handler authenticates the ring (per-connection HMAC or bearer,
 * §3), then builds the candidate from the backend's OWN GitHub
 * reads (repoReads) and dispatches it through the identical
 * pipeline the App webhook uses — processPushForGrant /
 * processReleaseForGrant. A bell can therefore only ever trigger
 * evaluation of a real commit; it cannot invent one, fake its
 * diff, or attribute it to anyone else.
 *
 * Check order is a security property (§3.4): connection lookup →
 * state → AUTH → freshness → dedupe → rate limit → grant lookup →
 * and only then the first GitHub read. An unauthenticated request
 * never causes a GitHub API call.
 */

import type { Request, Response } from "express";
import { getRedis, KEYS, getGrantByRepoFullName } from "../lib/redis";
import { normalizeRepoFullName } from "../lib/repoId";
import {
  getLiteConnection,
  getLiteConnectionById,
  saveLiteConnection,
  verifyBellCredential,
  type LiteConnection,
} from "../lib/liteConnections";
import { repoReader } from "./repoReads";
import { processPushForGrant, processReleaseForGrant } from "./processPush";
import type { PushPayload } from "./pushVerifier";
import { resolveShipReport, recordPushSettlement } from "../api/shipReport";

const ZERO_SHA = "0".repeat(40);
const BELL_FRESHNESS_MS = 10 * 60_000;
const BELL_BUCKET_CAPACITY = 12; // burst
const BELL_BUCKET_REFILL_PER_HOUR = 60; // sustained

export type BellPayload = {
  v: number;
  repo: string;
  ref: string;
  before: string;
  after: string;
  workflow: { runId: number; runAttempt: number; name?: string };
  reportedChecks?: Array<{ name: string; conclusion: string }>;
  sentAt: string;
};

/** Token bucket (§3.4): 60 bells/hour sustained, burst 12. */
async function bellRateLimit(conn: LiteConnection): Promise<boolean> {
  const redis = getRedis();
  const key = KEYS.liteBellBucket(conn.connectionId);
  const now = Date.now();
  const raw = await redis.get(key);
  let tokens = BELL_BUCKET_CAPACITY;
  let updatedAt = now;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { tokens: number; updatedAt: number };
      tokens = parsed.tokens;
      updatedAt = parsed.updatedAt;
    } catch { /* fresh bucket */ }
  }
  const refill = ((now - updatedAt) / 3600_000) * BELL_BUCKET_REFILL_PER_HOUR;
  tokens = Math.min(BELL_BUCKET_CAPACITY, tokens + refill);
  if (tokens < 1) {
    await redis.set(key, JSON.stringify({ tokens, updatedAt: now }), "EX", 7200);
    conn.droppedBells += 1;
    await saveLiteConnection(conn);
    return false;
  }
  await redis.set(key, JSON.stringify({ tokens: tokens - 1, updatedAt: now }), "EX", 7200);
  return true;
}

/** Per-repo dispatch lock (§4.5): bells and sweep dispatches for one
 *  repo are serialised so ordering-sensitive state (cooldown,
 *  last-counted-release base) never races. */
export async function withLiteDispatchLock<T>(
  repoFullName: string,
  fn: () => Promise<T>,
): Promise<T | null> {
  const redis = getRedis();
  const key = KEYS.liteDispatchLock(repoFullName);
  const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const deadline = Date.now() + 10_000;
  for (;;) {
    const acquired = await redis.set(key, token, "EX", 60, "NX");
    if (acquired) break;
    if (Date.now() > deadline) return null;
    await new Promise((r) => setTimeout(r, 250));
  }
  try {
    return await fn();
  } finally {
    const current = await redis.get(key);
    if (current === token) await redis.del(key);
  }
}

function resultJson(result: {
  accepted: boolean;
  pending?: boolean;
  reason: string;
  verifiedPushCount?: number;
  swarm?: unknown;
  ci?: unknown;
  releaseEvent?: unknown;
}): Record<string, unknown> {
  return {
    ok: true,
    via: "lite",
    accepted: result.accepted,
    ...(result.pending ? { pending: true } : {}),
    reason: result.reason,
    ...(result.verifiedPushCount !== undefined
      ? { verifiedPushCount: result.verifiedPushCount }
      : {}),
    ...(result.swarm ? { swarm: result.swarm } : {}),
    ...(result.ci ? { ci: result.ci } : {}),
    ...(result.releaseEvent ? { releaseEvent: result.releaseEvent } : {}),
  };
}

export async function handleLiteBell(req: Request, res: Response): Promise<void> {
  try {
    const rawBody: Buffer =
      (req as Request & { rawBody?: Buffer }).rawBody ??
      Buffer.from(JSON.stringify(req.body ?? {}));
    let payload: BellPayload;
    try {
      payload = JSON.parse(rawBody.toString("utf8")) as BellPayload;
    } catch {
      res.status(400).json({ ok: false, error: "Malformed bell payload", code: "LITE_BELL_MALFORMED" });
      return;
    }
    if (
      !payload ||
      payload.v !== 1 ||
      typeof payload.repo !== "string" ||
      typeof payload.ref !== "string" ||
      typeof payload.after !== "string" ||
      !payload.workflow ||
      typeof payload.workflow.runId !== "number"
    ) {
      res.status(400).json({ ok: false, error: "Malformed bell payload", code: "LITE_BELL_MALFORMED" });
      return;
    }

    // 2. Connection lookup — by connection id first (rename-proof,
    // §4.2), falling back to the normalised payload repo.
    const connectionHeader = String(req.headers["x-pod-connection"] ?? "").trim();
    let conn: LiteConnection | null = null;
    if (connectionHeader) conn = await getLiteConnectionById(connectionHeader);
    if (!conn) conn = await getLiteConnection(payload.repo).catch(() => null);
    if (!conn) {
      res.status(404).json({ ok: false, error: "No Connect Lite connection for this repo", code: "LITE_NO_CONNECTION" });
      return;
    }
    const payloadRepo = normalizeRepoFullName(payload.repo).toLowerCase();
    if (payloadRepo !== conn.repoFullName.toLowerCase()) {
      res.status(400).json({
        ok: false,
        error: `Bell payload repo ${payloadRepo} does not match connection repo ${conn.repoFullName}`,
        code: "LITE_REPO_MISMATCH",
      });
      return;
    }

    // 3. State.
    if (conn.state === "pending-proof") {
      res.status(409).json({ ok: false, error: "Connection is not active yet — complete the proof readback first", code: "LITE_NOT_ACTIVE" });
      return;
    }
    if (conn.state === "revoked") {
      res.status(410).json({ ok: false, error: "Connection has been revoked", code: "LITE_CONNECTION_REVOKED" });
      return;
    }

    // 4. Auth → freshness → dedupe → rate limit (§3.4, in that order).
    const signature = String(req.headers["x-pod-signature"] ?? "");
    const authz = String(req.headers["authorization"] ?? "");
    const bearer = authz.toLowerCase().startsWith("bearer ") ? authz.slice(7).trim() : undefined;
    if (!verifyBellCredential(conn, { rawBody, signatureHeader: signature, bearerToken: bearer })) {
      res.status(401).json({ ok: false, error: "Invalid bell credential", code: "LITE_BELL_BAD_CREDENTIAL" });
      return;
    }
    const sentAtMs = Date.parse(payload.sentAt ?? "");
    if (!Number.isFinite(sentAtMs) || Math.abs(Date.now() - sentAtMs) > BELL_FRESHNESS_MS) {
      res.status(400).json({ ok: false, error: "Bell is stale (sentAt outside ±10 minutes)", code: "LITE_BELL_STALE" });
      return;
    }
    const redis = getRedis();
    const dedupeKey = KEYS.liteBellDedupe(
      conn.connectionId,
      payload.workflow.runId,
      payload.workflow.runAttempt ?? 1,
    );
    const fresh = await redis.set(dedupeKey, "1", "EX", 24 * 3600, "NX");
    if (!fresh) {
      res.json({ ok: true, via: "lite", deduped: true });
      return;
    }
    if (!(await bellRateLimit(conn))) {
      res.status(429).json({ ok: false, error: "Bell rate limit exceeded for this connection", code: "LITE_BELL_RATE_LIMITED" });
      return;
    }

    // 5. Grant lookup — lite never runs the grant-less path (Decision 7).
    const repoFullName = conn.repoFullName;
    const grant = await getGrantByRepoFullName(repoFullName);
    conn.lastBellAt = new Date().toISOString();
    conn.lastBellRunId = payload.workflow.runId;
    conn.bellCount += 1;
    if (conn.state === "stale") {
      conn.state = "active";
      conn.staleReason = undefined;
    }
    await saveLiteConnection(conn);
    if (!grant || grant.status !== "active") {
      res.json({ ok: true, via: "lite", ignored: true, reason: "no active grant" });
      return;
    }

    // 6. Dispatch under the per-repo lock.
    const outcome = await withLiteDispatchLock(repoFullName, async () => {
      const reader = await repoReader(repoFullName, grant.installationId);
      if (!reader) {
        return { status: 502 as const, body: { ok: false, error: "GitHub read failed", code: "LITE_READ_FAILED" } };
      }

      if (payload.ref.startsWith("refs/tags/")) {
        if ((grant.countMode ?? "pushes") !== "releases") {
          return { status: 200 as const, body: { ok: true, via: "lite", ignored: true, reason: "Tag bell ignored — repo counts pushes, not releases" } };
        }
        // Authorship from the tagged commit's author read (§4.4) —
        // the connection owner is only a fallback when the peel
        // cannot be read (the release pipeline re-resolves and
        // cross-checks the tag itself either way).
        let taggerLogin = conn!.githubLogin;
        let taggerType = "User";
        try {
          const tagName = payload.ref.replace("refs/tags/", "");
          const refObj = await reader.getRef(`tags/${tagName}`);
          let commitSha = refObj?.sha?.toLowerCase();
          if (refObj?.type === "tag" && commitSha) {
            const inner = await reader.getTagObject(commitSha);
            commitSha = inner?.sha?.toLowerCase() ?? commitSha;
          }
          if (commitSha) {
            const commit = await reader.getCommit(commitSha);
            if (commit.author?.login) {
              taggerLogin = commit.author.login;
              taggerType = commit.author.type ?? "User";
            }
          }
        } catch { /* fall back to the connection login */ }
        const tagPayload: PushPayload = {
          ref: payload.ref,
          forced: false,
          after: payload.after.toLowerCase(),
          commits: [],
          repository: { full_name: repoFullName },
          pusher: { name: taggerLogin },
          sender: { login: taggerLogin, type: taggerType },
        };
        const result = await processReleaseForGrant(grant, tagPayload, { via: "lite" });
        return { status: 200 as const, body: resultJson(result) };
      }

      if (!payload.ref.startsWith("refs/heads/")) {
        return { status: 200 as const, body: { ok: true, via: "lite", ignored: true, reason: `Ref ${payload.ref} is not a branch or tag` } };
      }
      if ((grant.countMode ?? "pushes") === "releases") {
        return { status: 200 as const, body: { ok: true, via: "lite", ignored: true, reason: "Branch bell ignored — repo counts releases, not pushes" } };
      }

      const before = (payload.before ?? "").toLowerCase();
      const after = payload.after.toLowerCase();
      if (!before || before === ZERO_SHA) {
        return { status: 200 as const, body: { ok: true, via: "lite", ignored: true, reason: "Branch creation is not a counted push" } };
      }

      // The candidate is built from READS, never from the bell (§4.3).
      let compare;
      try {
        compare = await reader.compare(before, after);
      } catch {
        return { status: 502 as const, body: { ok: false, error: "GitHub compare read failed — the sweep will reconcile this commit", code: "LITE_READ_FAILED" } };
      }
      const headCommit = compare.commits[compare.commits.length - 1];
      let headMessage = headCommit?.commit?.message ?? "";
      let headTimestamp = headCommit?.commit?.committer?.date ?? new Date().toISOString();
      let authorLogin = headCommit?.author?.login ?? "";
      let authorType = headCommit?.author?.type ?? "User";
      if (!headCommit) {
        try {
          const commit = await reader.getCommit(after);
          headMessage = commit.commit?.message ?? "";
          headTimestamp = commit.commit?.committer?.date ?? headTimestamp;
          authorLogin = commit.author?.login ?? "";
          authorType = commit.author?.type ?? "User";
        } catch {
          return { status: 502 as const, body: { ok: false, error: "GitHub commit read failed — the sweep will reconcile this commit", code: "LITE_READ_FAILED" } };
        }
      }
      if (!authorLogin) authorLogin = conn!.githubLogin;

      const added = compare.files.filter((f) => f.status === "added").map((f) => f.filename);
      const removed = compare.files.filter((f) => f.status === "removed").map((f) => f.filename);
      const modified = compare.files
        .filter((f) => f.status !== "added" && f.status !== "removed")
        .map((f) => f.filename);

      const candidate: PushPayload = {
        ref: payload.ref,
        forced: compare.status === "diverged",
        after,
        commits: [
          { id: after, message: headMessage, added, removed, modified, timestamp: headTimestamp },
        ],
        repository: { full_name: repoFullName },
        pusher: { name: authorLogin },
        sender: { login: authorLogin, type: authorType },
      };

      const result = await processPushForGrant(grant, candidate, {
        via: "lite",
        ciHint: payload.reportedChecks ?? [],
      });

      // Attestation-layer bookkeeping, mirroring the webhook path.
      const headSha = after;
      if (!result.accepted && !result.pending) {
        await resolveShipReport(repoFullName, headSha, { kind: "rejected", reason: result.reason });
      } else if (result.accepted) {
        const releaseTxHash =
          result.release && result.release.triggered ? result.release.txHash : undefined;
        const reward = result.reward;
        if (releaseTxHash || reward?.paid) {
          await recordPushSettlement(repoFullName, headSha, {
            ...(releaseTxHash ? { releaseTxHash } : {}),
            ...(result.release && result.release.triggered && result.release.milestone !== undefined
              ? { milestone: result.release.milestone }
              : {}),
            ...(reward?.paid
              ? { rewardTxHash: reward.txHash, rewardRecipient: reward.recipient, rewardAmount: reward.amount }
              : {}),
          });
        }
        await resolveShipReport(repoFullName, headSha, {
          kind: "counted",
          reason: result.reason,
          ...(result.verifiedPushCount !== undefined
            ? { verifiedPushCount: result.verifiedPushCount }
            : {}),
          ...(releaseTxHash ? { releaseTxHash } : {}),
          ...(result.release && result.release.triggered && result.release.milestone !== undefined
            ? { milestone: result.release.milestone }
            : {}),
          ...(reward?.paid
            ? { rewardTxHash: reward.txHash, rewardRecipient: reward.recipient, rewardAmount: reward.amount }
            : {}),
        });
      }
      return { status: 200 as const, body: resultJson(result) };
    });

    if (!outcome) {
      res.status(409).json({ ok: false, error: "Another dispatch is in flight for this repo — the sweep will reconcile", code: "LITE_BUSY" });
      return;
    }
    // A bell that actually evaluated its event marks it
    // bell-verified (§8.4's silence test reads this).
    if (
      outcome.status === 200 &&
      !(outcome.body as { ignored?: boolean }).ignored
    ) {
      const fresh = await getLiteConnection(repoFullName);
      if (fresh && fresh.state !== "revoked") {
        fresh.lastVerifiedEventSha = payload.after.toLowerCase();
        if (fresh.state === "stale" && fresh.staleReason === "bell-silence") {
          fresh.state = "active";
          fresh.staleReason = undefined;
        }
        await saveLiteConnection(fresh);
      }
    }
    res.status(outcome.status).json(outcome.body);
  } catch (err) {
    console.error("[lite-bell] unhandled error:", err);
    res.status(500).json({ ok: false, error: "Bell handler failed" });
  }
}

