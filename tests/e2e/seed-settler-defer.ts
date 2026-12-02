/**
 * TEST-ONLY seed for the settler-deferral HORIZON case
 * (run-settler-defer.sh): inserts a swarm pending record whose
 * window opened 25 HOURS ago and which already carries a
 * claimDeferred stamp — a push that has been deferring past the
 * 24h horizon. The settler must finalise it as the recorded
 * claim-conflict rejection (never defer forever, never silently
 * drop it) the next time its claim conflicts. Run with the same
 * test env as the server, after a first push has counted (so the
 * cooldown the claim checks against is live).
 */
import { noteSwarmCandidate, savePendingPush, computeDiffFingerprint } from "../../src/lib/swarmReview";
import { repoIdFromFullName } from "../../src/lib/repoId";
import type { PushPayload } from "../../src/github/pushVerifier";

const REPO = "testowner/testrepo";
export const DEFER_HORIZON_SHA = "63".repeat(20);

async function main() {
  const files = Array.from({ length: 2 }, (_, i) => ({
    filename: `src/feature/d3${i + 1}.ts`,
    status: "added",
    additions: 5,
    deletions: 0,
  }));
  const fingerprint = computeDiffFingerprint(files);
  const now = Date.now();
  const windowOpenedAt = now - 25 * 60 * 60 * 1000;
  const windowExpiresAt = windowOpenedAt + 20 * 1000;

  await noteSwarmCandidate({
    repo: REPO,
    headSha: DEFER_HORIZON_SHA,
    authorLogin: "testauthor",
    fingerprint,
    windowOpenedAt,
    windowExpiresAt,
  });

  const payload = {
    ref: "refs/heads/main",
    before: "0".repeat(40),
    after: DEFER_HORIZON_SHA,
    forced: false,
    repository: { full_name: REPO, default_branch: "main" },
    commits: [
      {
        id: DEFER_HORIZON_SHA,
        message: "feat: seeded deferred push (horizon case)",
        added: files.map((f) => f.filename),
        modified: [],
        removed: [],
      },
    ],
    head_commit: { id: DEFER_HORIZON_SHA },
    pusher: { name: "testdev" },
    sender: { login: "testdev", type: "User" },
  } as unknown as PushPayload;

  await savePendingPush({
    repo: REPO,
    repoId: repoIdFromFullName(REPO),
    headSha: DEFER_HORIZON_SHA,
    payload,
    prCredit: null,
    verifyReason: "Seeded pending push (settler-deferral horizon case)",
    linesEstimate: 10,
    platform: "github",
    claimDeferred: {
      conflict: "cooldown",
      firstDeferredAt: windowOpenedAt + 60_000,
      lastDeferredAt: now - 60_000,
      attempts: 3,
    },
    windowOpenedAt,
    windowExpiresAt,
    storedAt: new Date(windowOpenedAt).toISOString(),
  });
  console.log("seeded horizon-deferred pending push", DEFER_HORIZON_SHA, "windowOpenedAt", windowOpenedAt);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
