/**
 * Release-tag counting (§36, 2026-12-01): for a grant in "releases"
 * count mode, the counted event is not a branch push but a SEMVER
 * RELEASE TAG — a tag named v<strict semver> (the "v" is optional)
 * whose commit is reachable from the repo's production branch.
 *
 * This module resolves a tag webhook into the same shape the push
 * pipeline already counts: a normalised single-commit payload on the
 * production branch, the release's REAL diff lines (the compare
 * against the previously counted release tag, or the tag commit's
 * parent for the first release), and a diff fingerprint for the
 * swarm's uniqueness ledger. From there the release runs the exact
 * same pipeline as a push — deterministic verifier (fed the
 * normalised payload + real line count), mandatory swarm window,
 * CI gate, atomic claim, oracle attestation — so the repo counter,
 * milestones, and V2/V3 grant maths are untouched.
 *
 * Fail-closed like the rest of the platform: a tag that is not
 * strict semver, cannot be resolved, or points at a commit the
 * production branch cannot reach never counts.
 */

import { getGithubApp, resolveInstallationForRepo } from "./githubApp";
import { isMeaningfulFile } from "./pushVerifier";
import { computeDiffFingerprint } from "../lib/swarmReview";
import { getRedis, KEYS } from "../lib/redis";
import { splitRepo } from "../lib/repoId";

const PRODUCTION_BRANCHES = new Set(["main", "master", "production", "prod"]);

/** Strict semver (semver.org regex) with an optional leading "v". */
const SEMVER_TAG_RE =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

export function parseSemverTag(tagName: string): { version: string } | null {
  const m = SEMVER_TAG_RE.exec(tagName.trim());
  if (!m) return null;
  return { version: tagName.trim().replace(/^v/, "") };
}

export type ReleaseFile = {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
};

export type ReleaseResolution =
  | {
      ok: true;
      tagName: string;
      version: string;
      /** The commit the tag ultimately points at (tags peeled). */
      tagSha: string;
      /** The repo's production branch the tag must be reachable from. */
      branch: string;
      /** Meaningful (non-ignored) files of the release diff. */
      files: ReleaseFile[];
      linesChanged: number;
      fingerprint: string;
    }
  | {
      ok: false;
      reason: string;
      /**
       * True when the tag resolved far enough that the rejection is
       * worth a push-log entry (unreachable / empty diff). Non-semver
       * tags are not release candidates at all and are not logged.
       */
      recordable: boolean;
      /** The resolved commit + branch, when resolution got that far. */
      tagSha?: string;
      branch?: string;
    };

type CompareShape = {
  status?: string;
  files?: ReleaseFile[];
};

type CommitShape = {
  sha?: string;
  parents?: Array<{ sha?: string }>;
  files?: ReleaseFile[];
};

async function octokitFor(args: {
  repoFullName: string;
  installationId?: number;
}) {
  const [owner, repo] = splitRepo(args.repoFullName, "github");
  const installation =
    args.installationId && args.installationId > 0
      ? args.installationId
      : await resolveInstallationForRepo(owner, repo);
  if (!installation) return null;
  const app = getGithubApp();
  const octokit = await app.getInstallationOctokit(installation);
  return { owner, repo, octokit };
}

/**
 * Resolve a release tag to its commit, production branch, and diff.
 * Never throws — API failures resolve to { ok: false }.
 */
export async function resolveReleaseEvent(args: {
  repoFullName: string;
  repoId: string;
  tagName: string;
  /** The webhook payload's `after` (tag object or commit SHA), when sent. */
  payloadAfter?: string;
  installationId?: number;
}): Promise<ReleaseResolution> {
  const parsed = parseSemverTag(args.tagName);
  if (!parsed) {
    return {
      ok: false,
      recordable: false,
      reason: `Tag "${args.tagName}" is not a semver release tag — not counted`,
    };
  }

  try {
    const ctx = await octokitFor(args);
    if (!ctx) {
      return {
        ok: false,
        recordable: false,
        reason: `No GitHub App installation can read ${args.repoFullName} — release not counted`,
      };
    }
    const { owner, repo, octokit } = ctx;

    // Production branch = the repo's default branch, when it is one.
    const repoResp = await octokit.request("GET /repos/{owner}/{repo}", { owner, repo });
    const branch = (repoResp.data as unknown as { default_branch?: string }).default_branch ?? "";
    if (!PRODUCTION_BRANCHES.has(branch)) {
      return {
        ok: false,
        recordable: true,
        branch,
        reason: `Repo default branch "${branch}" is not a production branch — release ${args.tagName} not counted`,
      };
    }

    // Resolve the tag ref, peeling annotated tags to their commit.
    const refResp = await octokit.request("GET /repos/{owner}/{repo}/git/ref/{ref}", {
      owner,
      repo,
      ref: `tags/${args.tagName}`,
    });
    const refObj = (refResp.data as unknown as { object?: { sha?: string; type?: string } }).object;
    if (!refObj?.sha) {
      return { ok: false, recordable: false, reason: `Tag ${args.tagName} could not be resolved` };
    }
    let tagSha = refObj.sha.toLowerCase();
    if (refObj.type === "tag") {
      const tagResp = await octokit.request("GET /repos/{owner}/{repo}/git/tags/{tag_sha}", {
        owner,
        repo,
        tag_sha: refObj.sha,
      });
      const inner = (tagResp.data as unknown as { object?: { sha?: string } }).object;
      if (!inner?.sha) {
        return { ok: false, recordable: false, reason: `Tag ${args.tagName} could not be peeled to a commit` };
      }
      tagSha = inner.sha.toLowerCase();
    }

    // The webhook's own pointer must agree with the ref we resolved
    // (a moved tag between delivery and resolution is not this event).
    const after = args.payloadAfter?.toLowerCase();
    if (after && after !== tagSha && after !== refObj.sha.toLowerCase()) {
      return {
        ok: false,
        recordable: true,
        tagSha,
        branch,
        reason: `Tag ${args.tagName} moved since the webhook (payload ${after.slice(0, 7)} ≠ ref ${tagSha.slice(0, 7)}) — not counted`,
      };
    }

    // Reachability: the tagged commit must be an ancestor of (or the
    // tip of) the production branch. Compare base=tag → head=branch:
    // "ahead" means the branch is ahead of the tag (tag is an
    // ancestor); "identical" means the tag IS the branch tip.
    const reachResp = await octokit.request("GET /repos/{owner}/{repo}/compare/{base}...{head}", {
      owner,
      repo,
      base: tagSha,
      head: branch,
    });
    const reach = reachResp.data as unknown as CompareShape;
    if (reach.status !== "ahead" && reach.status !== "identical") {
      return {
        ok: false,
        recordable: true,
        tagSha,
        branch,
        reason:
          `Release ${args.tagName} (${tagSha.slice(0, 7)}) is not reachable from ${branch} ` +
          `(compare: ${reach.status ?? "unknown"}) — not counted`,
      };
    }

    // The release diff: previous counted release → this tag. For the
    // first counted release, the tag commit's own parent (a root
    // commit diffs against its own file list).
    const previous = await getLastCountedRelease(args.repoId);
    let files: ReleaseFile[];
    if (previous && previous.sha.toLowerCase() !== tagSha) {
      const diffResp = await octokit.request(
        "GET /repos/{owner}/{repo}/compare/{base}...{head}",
        { owner, repo, base: previous.sha, head: tagSha },
      );
      files = ((diffResp.data as unknown as CompareShape).files ?? []) as ReleaseFile[];
    } else {
      const commitResp = await octokit.request("GET /repos/{owner}/{repo}/commits/{ref}", {
        owner,
        repo,
        ref: tagSha,
      });
      const commit = commitResp.data as unknown as CommitShape;
      const parent = commit.parents?.[0]?.sha;
      if (parent) {
        const diffResp = await octokit.request(
          "GET /repos/{owner}/{repo}/compare/{base}...{head}",
          { owner, repo, base: parent, head: tagSha },
        );
        files = ((diffResp.data as unknown as CompareShape).files ?? []) as ReleaseFile[];
      } else {
        files = (commit.files ?? []) as ReleaseFile[];
      }
    }

    const meaningful = files.filter((f) => isMeaningfulFile(f.filename));
    const linesChanged = meaningful.reduce(
      (sum, f) => sum + (f.additions ?? 0) + (f.deletions ?? 0),
      0,
    );

    return {
      ok: true,
      tagName: args.tagName,
      version: parsed.version,
      tagSha,
      branch,
      files: meaningful,
      linesChanged,
      fingerprint: computeDiffFingerprint(meaningful),
    };
  } catch (err) {
    console.warn(
      `[release] resolution failed for ${args.repoFullName}@${args.tagName}:`,
      err instanceof Error ? err.message : err,
    );
    return {
      ok: false,
      recordable: false,
      reason: `Release ${args.tagName} could not be resolved against the GitHub API — not counted`,
    };
  }
}

// ─── Last counted release (the next release's diff base) ─────────────────

export type CountedRelease = { tag: string; sha: string };

export async function getLastCountedRelease(repoId: string): Promise<CountedRelease | null> {
  const raw = await getRedis().get(KEYS.lastCountedRelease(repoId));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as CountedRelease;
    return parsed.tag && parsed.sha ? parsed : null;
  } catch {
    return null;
  }
}

export async function saveLastCountedRelease(
  repoId: string,
  release: CountedRelease,
): Promise<void> {
  await getRedis().set(KEYS.lastCountedRelease(repoId), JSON.stringify(release));
}
