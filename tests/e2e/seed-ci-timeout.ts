/**
 * TEST-ONLY seed for the CI gate's pending-timeout case
 * (run-ci-gate.sh): inserts a swarm pending record whose window
 * opened 25 HOURS ago for a head SHA whose fixture check runs stay
 * pending forever. The settler must settle it WITHOUT a CI result
 * (ciStatus "unknown-timeout") instead of deferring forever.
 * Run with the same test env as the server (after the server is up;
 * the settler picks the record up on its next sweep).
 */
import { noteSwarmCandidate, savePendingPush, computeDiffFingerprint } from "../../src/lib/swarmReview";
import { repoIdFromFullName } from "../../src/lib/repoId";
import type { PushPayload } from "../../src/github/pushVerifier";

const REPO = "testowner/testrepo";
export const TIMEOUT_SHA = "58".repeat(20);

async function main() {
  const files = Array.from({ length: 11 }, (_, i) => ({
    filename: `src/feature/ct${i + 1}.ts`,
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
    headSha: TIMEOUT_SHA,
    authorLogin: "testauthor",
    fingerprint,
    windowOpenedAt,
    windowExpiresAt,
  });

  const payload = {
    ref: "refs/heads/main",
    before: "0".repeat(40),
    after: TIMEOUT_SHA,
    forced: false,
    repository: { full_name: REPO, default_branch: "main" },
    commits: [
      {
        id: TIMEOUT_SHA,
        message: "feat: seeded pending push (CI timeout case)",
        added: files.map((f) => f.filename),
        modified: [],
        removed: [],
      },
    ],
    head_commit: { id: TIMEOUT_SHA },
    pusher: { name: "testdev" },
    sender: { login: "testdev", type: "User" },
  } as unknown as PushPayload;

  await savePendingPush({
    repo: REPO,
    repoId: repoIdFromFullName(REPO),
    headSha: TIMEOUT_SHA,
    payload,
    prCredit: null,
    verifyReason: "Seeded pending push (CI timeout case)",
    linesEstimate: 55,
    windowOpenedAt,
    windowExpiresAt,
    storedAt: new Date(windowOpenedAt).toISOString(),
  });
  console.log("seeded CI-timeout pending push", TIMEOUT_SHA, "windowOpenedAt", windowOpenedAt);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
