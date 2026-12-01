/**
 * Connect Lite — reconciliation sweep (design §8).
 *
 * The price of the doorbell's one weakness: a developer can edit or
 * delete their workflow, so lite events are not complete the way
 * App webhooks are. The sweep closes that gap. Every
 * LITE_SWEEP_INTERVAL_MS (6h, Decision 2) it walks each lite
 * connection's production branch on GitHub and runs every missed
 * commit/tag through the IDENTICAL pipeline, in order, judged at
 * its own commit timestamp (§8.2) — so a swept backlog produces
 * exactly the verdicts live delivery would have produced, deletion
 * can delay settlement by at most one cadence, and it can never
 * erase or forge a count.
 *
 * The sweep is NOT the recount (§0.5): it is a GitHub-history
 * reader whose outputs are ordinary pipeline records; the recount
 * then certifies the counter over those records as usual.
 */

import { env } from "../lib/env";
import { getRedis, KEYS, getGrantByRepoFullName, type GrantRecord } from "../lib/redis";
import {
  getLiteConnection,
  listLiteConnections,
  rekeyLiteConnection,
  saveLiteConnection,
  type LiteConnection,
} from "../lib/liteConnections";
import { LITE_PROOF_PATH, parseProofFile } from "../lib/liteFiles";
import { publicRepoReader, getRepoByNumericId, type RepoReader } from "./repoReads";
import { processPushForGrant, processReleaseForGrant } from "./processPush";
import { parseSemverTag } from "./releaseVerifier";
import { isMeaningfulFile, type PushPayload } from "./pushVerifier";
import { withLiteDispatchLock } from "./liteBell";

const PRODUCTION_BRANCHES = new Set(["main", "master", "production", "prod"]);
const MAX_CANDIDATES_PER_PASS = 20;
const COOLDOWN_MS = 30 * 60_000;
const COOLDOWN_BYPASS_MIN_LINES = 50;
const MAX_PUSHES_PER_DAY = 3;
const SILENCE_MS = 24 * 3600_000;

const CLAIM_CONFLICT_RE =
  /^(Daily cap reached by a concurrent push|Cooldown window claimed by a concurrent push|Duplicate push — already counted by a concurrent)/;

type LogEntry = {
  ts: number;
  sha: string;
  accepted?: boolean;
  reason?: string;
  via?: string;
  event?: { kind: string; tag: string };
};

async function readPushLog(repoId: string): Promise<LogEntry[]> {
  const raw = await getRedis().lrange(KEYS.pushLog(repoId), 0, -1);
  const out: LogEntry[] = [];
  for (const entry of raw) {
    try {
      out.push(JSON.parse(entry) as LogEntry);
    } catch { /* skip malformed */ }
  }
  return out;
}

/**
 * The skip rule (§8.2 step 4): a commit is "already recorded" when
 * the push log holds an entry for it — EXCEPT a sweep-stamped
 * claim-conflict rejection, which is precisely the deferral case:
 * the candidate was never truly evaluated and must be retried.
 */
function isRecorded(entries: LogEntry[], sha: string): boolean {
  return entries.some((e) => {
    if (e.sha.toLowerCase() !== sha.toLowerCase()) return false;
    if (
      e.accepted === false &&
      e.via === "sweep" &&
      typeof e.reason === "string" &&
      CLAIM_CONFLICT_RE.test(e.reason)
    ) {
      return false; // deferred claim conflict — retryable
    }
    return true;
  });
}

function lastCountedTs(entries: LogEntry[]): number | null {
  let max: number | null = null;
  for (const e of entries) {
    if (e.accepted !== false && typeof e.ts === "number") {
      if (max === null || e.ts > max) max = e.ts;
    }
  }
  return max;
}

function countedOnDate(entries: LogEntry[], dateStr: string): number {
  let n = 0;
  for (const e of entries) {
    if (e.accepted === false) continue;
    if (new Date(e.ts).toISOString().slice(0, 10) === dateStr) n++;
  }
  return n;
}

async function buildCommitCandidate(
  reader: RepoReader,
  repoFullName: string,
  branch: string,
  parentSha: string | null,
  commitSha: string,
): Promise<{ payload: PushPayload; lines: number; eventTimeMs: number } | null> {
  const commit = await reader.getCommit(commitSha);
  if (!commit) return null;
  let files = commit.files ?? [];
  if (parentSha) {
    const cmp = await reader.compare(parentSha, commitSha);
    files = cmp.files ?? [];
  }
  const added = files.filter((f) => f.status === "added").map((f) => f.filename);
  const removed = files.filter((f) => f.status === "removed").map((f) => f.filename);
  const modified = files
    .filter((f) => f.status !== "added" && f.status !== "removed")
    .map((f) => f.filename);
  const lines = files
    .filter((f) => isMeaningfulFile(f.filename))
    .reduce((sum, f) => sum + (f.additions ?? 0) + (f.deletions ?? 0), 0);
  const authorLogin = commit.author?.login ?? "";
  return {
    payload: {
      ref: `refs/heads/${branch}`,
      forced: false,
      after: commitSha.toLowerCase(),
      commits: [
        {
          id: commitSha.toLowerCase(),
          message: commit.commit?.message ?? "",
          added,
          removed,
          modified,
          timestamp: commit.commit?.committer?.date ?? new Date().toISOString(),
        },
      ],
      repository: { full_name: repoFullName },
      pusher: { name: authorLogin },
      sender: { login: authorLogin, type: commit.author?.type ?? "User" },
    },
    lines,
    eventTimeMs: Date.parse(commit.commit?.committer?.date ?? "") || Date.now(),
  };
}

/**
 * The bell-silence label (§8.4): the branch head is fully evaluated
 * (or there is nothing to evaluate) but no bell has rung within 24h
 * of the head commit's own timestamp — the workflow may have been
 * deleted or broken. Advisory only: counting continues via sweep.
 */
async function applySilenceLabel(
  conn: LiteConnection,
  reader: RepoReader,
  headSha: string,
): Promise<void> {
  try {
    const headCommit = await reader.getCommit(headSha);
    const headMs = Date.parse(headCommit.commit?.committer?.date ?? "");
    const lastBellMs = conn.lastBellAt ? Date.parse(conn.lastBellAt) : 0;
    if (
      Number.isFinite(headMs) &&
      Date.now() - headMs > SILENCE_MS &&
      lastBellMs < headMs
    ) {
      if (conn.state === "active") {
        conn.state = "stale";
        conn.staleReason = "bell-silence";
      }
    } else if (conn.state === "stale" && conn.staleReason === "bell-silence") {
      conn.state = "active";
      conn.staleReason = undefined;
    }
  } catch { /* head read is best-effort for the staleness label */ }
}

export type SweepOutcome = {
  repo: string;
  evaluated: number;
  deferred: number;
  note?: string;
};

/** Sweep ONE connection. Never throws — failures are recorded on
 *  the connection and retried next pass. */
export async function sweepLiteConnection(connIn: LiteConnection): Promise<SweepOutcome> {
  let conn = connIn;
  const outcome: SweepOutcome = { repo: conn.repoFullName, evaluated: 0, deferred: 0 };
  try {
    // ── Identity re-verification (§9.4) ─────────────────────────────
    const byId = await getRepoByNumericId(conn.githubRepoId);
    if (!byId || byId.private) {
      conn.unreachableSweeps = (conn.unreachableSweeps ?? 0) + 1;
      conn.state = conn.unreachableSweeps >= 2 ? "revoked" : "stale";
      if (conn.state === "stale") conn.staleReason = "repo-unreachable";
      if (conn.state === "revoked") conn.revokedAt = new Date().toISOString();
      conn.lastSweepAt = new Date().toISOString();
      await saveLiteConnection(conn);
      outcome.note = byId ? "repo went private" : "repo unreachable";
      return outcome;
    }
    conn.unreachableSweeps = 0;

    const currentName = byId.full_name.toLowerCase();
    if ((byId.owner?.login ?? "").toLowerCase() !== conn.githubLogin.toLowerCase()) {
      conn.state = "revoked";
      conn.revokedAt = new Date().toISOString();
      conn.lastSweepAt = new Date().toISOString();
      await saveLiteConnection(conn);
      outcome.note = "repo transferred — connection revoked";
      return outcome;
    }
    if (currentName !== conn.repoFullName.toLowerCase()) {
      conn = await rekeyLiteConnection(conn, currentName);
      conn.state = "stale";
      conn.staleReason = "repo-renamed";
      conn.lastSweepAt = new Date().toISOString();
      await saveLiteConnection(conn);
      outcome.note = `repo renamed to ${currentName} — re-connect under the new name`;
      return outcome;
    }
    if (byId.default_branch && byId.default_branch !== conn.productionBranch) {
      conn.productionBranch = byId.default_branch;
      if (PRODUCTION_BRANCHES.has(byId.default_branch)) {
        conn.state = "stale";
        conn.staleReason = "branch-renamed";
      } else {
        conn.state = "stale";
        conn.staleReason = "branch-renamed";
      }
    }

    const reader = publicRepoReader(conn.repoFullName);

    // ── Proof file presence (§8.4) ──────────────────────────────────
    const proofText = await reader.getContents(LITE_PROOF_PATH, conn.productionBranch);
    if (!proofText || !parseProofFile(proofText)) {
      conn.proofMissingSweeps = (conn.proofMissingSweeps ?? 0) + 1;
      conn.state = conn.proofMissingSweeps >= 2 ? "revoked" : "stale";
      if (conn.state === "stale") conn.staleReason = "proof-missing";
      if (conn.state === "revoked") conn.revokedAt = new Date().toISOString();
      conn.lastSweepAt = new Date().toISOString();
      await saveLiteConnection(conn);
      outcome.note = "proof file missing";
      return outcome;
    }
    conn.proofMissingSweeps = 0;

    const grant = await getGrantByRepoFullName(conn.repoFullName);
    const headRef = await reader.getRef(`heads/${conn.productionBranch}`);
    const headSha = headRef?.sha?.toLowerCase();

    if (!grant || grant.status !== "active" || !headSha) {
      // Nothing to evaluate (no grant yet, or branch unreadable):
      // advance the base so pre-grant history is never backfilled
      // into a later grant's counting. The silence label (§8.4) is
      // connection health and applies with or without a grant.
      if (headSha) {
        conn.lastSweepHeadSha = headSha;
        await applySilenceLabel(conn, reader, headSha);
      }
      conn.lastSweepAt = new Date().toISOString();
      await saveLiteConnection(conn);
      return outcome;
    }

    const mode = grant.countMode ?? "pushes";
    if (mode === "releases") {
      await sweepReleases(conn, reader, grant, outcome);
    } else {
      await sweepPushes(conn, reader, grant, headSha, outcome);
    }

    // ── Silence / staleness (§8.4) ──────────────────────────────────
    if (headSha && conn.lastSweepHeadSha === headSha) {
      // Fully reconciled up to head. Silence is judged against the
      // head commit's own timestamp vs the last bell.
      await applySilenceLabel(conn, reader, headSha);
    }

    conn.lastSweepAt = new Date().toISOString();
    await saveLiteConnection(conn);
    return outcome;
  } catch (err) {
    console.warn(
      `[liteSweep] sweep failed for ${conn.repoFullName} (will retry next pass):`,
      err instanceof Error ? err.message : err,
    );
    try {
      conn.lastSweepAt = new Date().toISOString();
      await saveLiteConnection(conn);
    } catch { /* ignore */ }
    outcome.note = "sweep error";
    return outcome;
  }
}

async function sweepPushes(
  conn: LiteConnection,
  reader: RepoReader,
  grant: GrantRecord,
  headSha: string,
  outcome: SweepOutcome,
): Promise<void> {
  const repoId = grant.repoId;
  let base = (conn.lastSweepHeadSha ?? conn.startHeadSha ?? "").toLowerCase();
  if (!base) {
    conn.lastSweepHeadSha = headSha;
    return;
  }
  if (base === headSha) return;

  const entries = await readPushLog(repoId);
  const cmp = await reader.compare(base, headSha);

  const dispatchOne = async (
    parentSha: string | null,
    commitSha: string,
  ): Promise<"evaluated" | "deferred"> => {
    const built = await buildCommitCandidate(
      reader,
      conn.repoFullName,
      conn.productionBranch,
      parentSha,
      commitSha,
    );
    if (!built) return "evaluated"; // unreadable commit — nothing to judge; do not wedge the walk
    // Pre-dispatch conflict check (§8.2): judge the candidate
    // against recorded state at ITS OWN timestamp first, so a
    // backlog never eats a terminal claim conflict the live path
    // would have deferred.
    const lastTs = lastCountedTs(entries);
    if (
      lastTs !== null &&
      built.eventTimeMs - lastTs < COOLDOWN_MS &&
      built.eventTimeMs - lastTs >= 0 &&
      built.lines < COOLDOWN_BYPASS_MIN_LINES
    ) {
      return "deferred";
    }
    const dateStr = new Date(built.eventTimeMs).toISOString().slice(0, 10);
    if (countedOnDate(entries, dateStr) >= MAX_PUSHES_PER_DAY) return "deferred";

    const result = await withLiteDispatchLock(conn.repoFullName, () =>
      processPushForGrant(grant, built.payload, {
        via: "sweep",
        eventTimeMs: built.eventTimeMs,
      }),
    );
    if (!result) return "deferred"; // dispatch lock busy — next pass
    if (!result.accepted && CLAIM_CONFLICT_RE.test(result.reason)) return "deferred";
    if (result.accepted || !result.pending) {
      entries.push({
        ts: built.eventTimeMs,
        sha: commitSha.toLowerCase(),
        accepted: result.accepted,
        reason: result.reason,
        via: "sweep",
      });
    }
    return "evaluated";
  };

  if (cmp.status === "diverged" || cmp.status === "behind") {
    // History was rewritten (§8.2): evaluate the new head alone,
    // reset the base to it. Rewritten-away commits keep whatever
    // record they already had; the platform does not chase ghosts.
    conn.lastSweepNote = `history rewritten before ${headSha.slice(0, 7)} — head evaluated alone`;
    const headCommit = await reader.getCommit(headSha);
    const parent = headCommit.parents?.[0]?.sha?.toLowerCase() ?? null;
    const verdict = await dispatchOne(parent, headSha);
    if (verdict === "evaluated") {
      conn.lastSweepHeadSha = headSha;
      outcome.evaluated += 1;
    } else {
      outcome.deferred += 1;
    }
    return;
  }

  const commits = (cmp.commits ?? []).map((c) => c.sha.toLowerCase());
  // The compare's commit list is chronological (oldest first). Walk
  // it in order; each commit's parent is the previous list entry
  // (or the base for the first).
  let dispatched = 0;
  for (let i = 0; i < commits.length; i++) {
    const sha = commits[i]!;
    if (isRecorded(entries, sha)) {
      base = sha;
      conn.lastSweepHeadSha = base;
      continue;
    }
    if (dispatched >= MAX_CANDIDATES_PER_PASS) break;
    const parent = i === 0 ? base : commits[i - 1]!;
    const verdict = await dispatchOne(parent, sha);
    if (verdict === "deferred") {
      outcome.deferred += 1;
      break; // base does NOT advance past a deferred candidate
    }
    dispatched += 1;
    outcome.evaluated += 1;
    base = sha;
    conn.lastSweepHeadSha = base;
  }
}

async function sweepReleases(
  conn: LiteConnection,
  reader: RepoReader,
  grant: GrantRecord,
  outcome: SweepOutcome,
): Promise<void> {
  const entries = await readPushLog(grant.repoId);
  const tags = await reader.listTags(100);
  const candidates: Array<{ tag: string; sha: string; eventTimeMs: number }> = [];
  for (const t of tags) {
    if (!parseSemverTag(t.name)) continue;
    // Peel annotated tags to their commit.
    let commitSha = t.sha.toLowerCase();
    try {
      const refObj = await reader.getRef(`tags/${t.name}`);
      if (refObj?.type === "tag") {
        const inner = await reader.getTagObject(refObj.sha);
        if (inner?.sha) commitSha = inner.sha.toLowerCase();
      }
      const commit = await reader.getCommit(commitSha);
      const recorded = entries.some(
        (e) =>
          e.sha.toLowerCase() === commitSha &&
          !(e.accepted === false && e.via === "sweep" && CLAIM_CONFLICT_RE.test(e.reason ?? "")),
      );
      if (recorded) continue;
      candidates.push({
        tag: t.name,
        sha: commitSha,
        eventTimeMs: Date.parse(commit.commit?.committer?.date ?? "") || Date.now(),
      });
    } catch { /* unreadable tag — next pass */ }
  }
  candidates.sort((a, b) => a.eventTimeMs - b.eventTimeMs);
  let dispatched = 0;
  for (const cand of candidates) {
    if (dispatched >= MAX_CANDIDATES_PER_PASS) break;
    const skeleton: PushPayload = {
      ref: `refs/tags/${cand.tag}`,
      forced: false,
      after: cand.sha,
      commits: [],
      repository: { full_name: conn.repoFullName },
      pusher: { name: conn.githubLogin },
      sender: { login: conn.githubLogin, type: "User" },
    };
    const result = await withLiteDispatchLock(conn.repoFullName, () =>
      processReleaseForGrant(grant, skeleton, {
        via: "sweep",
        eventTimeMs: cand.eventTimeMs,
      }),
    );
    if (!result) {
      outcome.deferred += 1;
      break;
    }
    if (!result.accepted && CLAIM_CONFLICT_RE.test(result.reason)) {
      outcome.deferred += 1;
      break;
    }
    dispatched += 1;
    outcome.evaluated += 1;
  }
}

/** One sweep pass over every due connection (index.ts interval). */
export async function runLiteSweep(): Promise<{
  checked: number;
  evaluated: number;
  deferred: number;
}> {
  const conns = await listLiteConnections();
  let evaluated = 0;
  let deferred = 0;
  let checked = 0;
  for (const conn of conns) {
    if (conn.state === "revoked" || conn.state === "pending-proof") continue;
    const last = conn.lastSweepAt ? Date.parse(conn.lastSweepAt) : 0;
    if (Date.now() - last < env.LITE_SWEEP_INTERVAL_MS) continue;
    checked += 1;
    const outcome = await sweepLiteConnection(conn);
    evaluated += outcome.evaluated;
    deferred += outcome.deferred;
    if (outcome.evaluated > 0 || outcome.note) {
      console.log(
        `[liteSweep] ${conn.repoFullName}: ${outcome.evaluated} evaluated, ${outcome.deferred} deferred${outcome.note ? ` — ${outcome.note}` : ""}`,
      );
    }
  }
  return { checked, evaluated, deferred };
}
