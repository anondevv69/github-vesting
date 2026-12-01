/**
 * CI checks gate (§36, 2026-12-01): a counted-candidate push/release
 * must not count while the repo's own CI says the commit is broken.
 *
 * Consulted ONLY from the platform counting path (processPush), at
 * settlement time — after the swarm gate has returned "count" and
 * before the atomic claim records the push. Like swarm attestations,
 * this gate can only block or delay a count; it never counts, pays,
 * or releases anything itself.
 *
 * POLICY (Gregory's adopted rule, 2026-12-01 — build exactly this):
 *   - The gate BINDS only when at least one COMPLETED check run
 *     exists for the head SHA. A repo with no CI at all is never
 *     blocked by this gate (ciStatus "none").
 *   - Any completed check run with conclusion failure / timed_out /
 *     action_required → the event does NOT count (ciStatus "fail",
 *     recorded as a verifier-stage rejection: no release, no
 *     reviewer rewards).
 *   - Completed runs all success / neutral / skipped (and none still
 *     running) → the gate passes (ciStatus "pass").
 *   - Check runs still pending at settlement → settlement DEFERS:
 *     the push stays in its pending record and the settler re-checks
 *     on later sweeps, up to CI_PENDING_MAX_MS (24h) from the review
 *     window's open. Still pending after that → the push settles
 *     without a CI result (ciStatus "unknown-timeout").
 *   - Combined commit status is the fallback when the Checks API
 *     returns no runs at all: a failure/error status fails the gate,
 *     a pending status defers like a pending run, success passes.
 *   - A lookup that ERRORS (App lacks the checks permission, GitHub
 *     outage, no installation) never blocks a count: the gate passes
 *     with ciStatus "unknown-error" stamped on the record, so the
 *     gap is visible rather than silent. Failing closed on
 *     infrastructure would let a GitHub outage halt all vesting;
 *     failing closed on an actual red CI is the rule that matters.
 */

import { getGithubApp, resolveInstallationForRepo } from "./githubApp";
import { splitRepo } from "../lib/repoId";

/** Conclusions that mean "CI says this commit is broken". */
const FAILING_CONCLUSIONS = new Set(["failure", "timed_out", "action_required"]);

/** How long a pending CI may defer settlement, from window open. */
export const CI_PENDING_MAX_MS = 24 * 3600_000;

/** Bound one gate evaluation so a slow GitHub can never stall a sweep. */
const CI_LOOKUP_TIMEOUT_MS = 10_000;

export type CiStatus =
  | "pass"
  | "fail"
  | "none"
  | "pending"
  | "unknown-timeout"
  | "unknown-error";

export type CiGateResult =
  | { state: "pass"; ciStatus: Exclude<CiStatus, "fail" | "pending">; failingChecks: string[] }
  | { state: "fail"; ciStatus: "fail"; failingChecks: string[]; reason: string }
  | { state: "pending"; ciStatus: "pending"; failingChecks: string[] };

type CheckRunShape = {
  name?: string;
  status?: string;
  conclusion?: string | null;
};

type CombinedStatusShape = {
  state?: string;
  statuses?: Array<{ context?: string; state?: string }>;
};

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_resolve, reject) =>
      setTimeout(() => reject(new Error(`CI lookup timed out after ${ms}ms`)), ms),
    ),
  ]);
}

/**
 * Evaluate the CI gate for one counted-candidate event. Never throws:
 * every failure mode maps onto the policy outcomes above.
 */
export async function evaluateCiGate(args: {
  repoFullName: string;
  installationId?: number;
  headSha: string;
  /** Review-window open time (ms epoch) — the 24h deferral clock. */
  windowOpenedAt: number;
  nowMs?: number;
}): Promise<CiGateResult> {
  const now = args.nowMs ?? Date.now();
  const deferOrTimeout = (): CiGateResult =>
    now - args.windowOpenedAt >= CI_PENDING_MAX_MS
      ? { state: "pass", ciStatus: "unknown-timeout", failingChecks: [] }
      : { state: "pending", ciStatus: "pending", failingChecks: [] };

  try {
    const [owner, repo] = splitRepo(args.repoFullName, "github");
    const installation =
      args.installationId && args.installationId > 0
        ? args.installationId
        : await resolveInstallationForRepo(owner, repo);
    if (!installation) {
      return { state: "pass", ciStatus: "unknown-error", failingChecks: [] };
    }
    const app = getGithubApp();
    const octokit = await app.getInstallationOctokit(installation);
    const ref = args.headSha.toLowerCase();

    const runsResp = await withTimeout(
      octokit.request("GET /repos/{owner}/{repo}/commits/{ref}/check-runs", {
        owner,
        repo,
        ref,
        per_page: 100,
      }),
      CI_LOOKUP_TIMEOUT_MS,
    );
    const runs = ((runsResp.data as unknown as { check_runs?: CheckRunShape[] }).check_runs ??
      []) as CheckRunShape[];

    if (runs.length > 0) {
      const completed = runs.filter((r) => r.status === "completed");
      const failing = completed
        .filter((r) => r.conclusion && FAILING_CONCLUSIONS.has(r.conclusion))
        .map((r) => r.name ?? "(unnamed check)");
      if (failing.length > 0) {
        return {
          state: "fail",
          ciStatus: "fail",
          failingChecks: failing,
          reason:
            `CI checks failed for ${ref.slice(0, 7)}: ${failing.join(", ")} — ` +
            `a red CI never counts`,
        };
      }
      if (completed.length === runs.length) {
        return { state: "pass", ciStatus: "pass", failingChecks: [] };
      }
      // Some runs still in flight and none failed yet: defer.
      return deferOrTimeout();
    }

    // No check runs at all — fall back to the combined commit status.
    const statusResp = await withTimeout(
      octokit.request("GET /repos/{owner}/{repo}/commits/{ref}/status", {
        owner,
        repo,
        ref,
      }),
      CI_LOOKUP_TIMEOUT_MS,
    );
    const combined = statusResp.data as unknown as CombinedStatusShape;
    const statuses = combined.statuses ?? [];
    if (statuses.length === 0) {
      return { state: "pass", ciStatus: "none", failingChecks: [] };
    }
    const failingContexts = statuses
      .filter((s) => s.state === "failure" || s.state === "error")
      .map((s) => s.context ?? "(unnamed status)");
    if (failingContexts.length > 0) {
      return {
        state: "fail",
        ciStatus: "fail",
        failingChecks: failingContexts,
        reason:
          `CI status failed for ${ref.slice(0, 7)}: ${failingContexts.join(", ")} — ` +
          `a red CI never counts`,
      };
    }
    if (combined.state === "pending") return deferOrTimeout();
    return { state: "pass", ciStatus: "pass", failingChecks: [] };
  } catch (err) {
    console.warn(
      `[ciGate] check lookup failed for ${args.repoFullName}@${args.headSha.slice(0, 7)} (gate passes, ciStatus unknown-error):`,
      err instanceof Error ? err.message : err,
    );
    return { state: "pass", ciStatus: "unknown-error", failingChecks: [] };
  }
}
