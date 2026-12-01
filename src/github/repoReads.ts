/**
 * repoReads — the public-read seam (Connect Lite design §5, Phase 0).
 *
 * Every GitHub read the counting pipeline performs goes through one
 * interface with two backends:
 *
 *   - Installation backend (installationId > 0, or resolvable): the
 *     GitHub App installation Octokit — byte-identical to the direct
 *     calls this module replaces.
 *   - Public backend (no installation): a plain Octokit against the
 *     GitHub API, authenticated with env.GITHUB_PUBLIC_READ_TOKEN
 *     when set (a platform-owned, fine-grained, read-only token — it
 *     reads only what the world can read), unauthenticated otherwise.
 *     This is the backend Connect Lite repos read through.
 *
 * Both backends honour the GITHUB_API_BASE_URL test override (the
 * hook that used to live in getGithubApp) so the e2e fixture serves
 * public reads too.
 *
 * Resolution rule: an explicit installationId wins; otherwise the
 * installation is resolved for the repo; otherwise the public
 * backend serves. App-path repos always resolve an installation, so
 * their behaviour is unchanged — the public backend only ever
 * engages for repos the App cannot read (lite repos, and reads the
 * App path already treated as best-effort).
 */

import { Octokit } from "@octokit/rest";
import { env } from "../lib/env";
import { getGithubApp, resolveInstallationForRepo } from "./githubApp";
import { splitRepo } from "../lib/repoId";

export type RepoInfo = {
  id: number;
  full_name: string;
  name: string;
  private: boolean;
  default_branch: string;
  owner: { login: string; type?: string };
};

export type GithubFile = {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
};

export type GithubCommitRef = {
  sha: string;
  commit: {
    message: string;
    author?: { date: string };
    committer: { date: string };
  };
  author: { login: string; type?: string } | null;
  parents: Array<{ sha: string }>;
};

export type CompareResult = {
  status?: string;
  files: GithubFile[];
  commits: GithubCommitRef[];
  total_commits?: number;
};

export type CommitResult = GithubCommitRef & { files: GithubFile[] };

export type CheckRunShape = {
  id?: number;
  name?: string;
  status?: string;
  conclusion?: string | null;
};

export type CombinedStatusShape = {
  state?: string;
  statuses: Array<{ context?: string; state?: string }>;
};

export type PullShape = {
  number: number;
  merged_at: string | null;
  merge_commit_sha: string | null;
  title: string;
  user: { login: string; type?: string } | null;
};

export type RepoReader = {
  /** "app" when reads ride an installation token, "public" otherwise. */
  readonly backend: "app" | "public";
  getRepo(): Promise<RepoInfo>;
  /** File contents at `path` (optionally at `ref`), decoded; null when absent/not a file. */
  getContents(path: string, ref?: string): Promise<string | null>;
  getRef(ref: string): Promise<{ sha: string; type: string } | null>;
  /** Peel one level of an annotated tag object: the object it points at. */
  getTagObject(sha: string): Promise<{ sha: string; type: string } | null>;
  compare(base: string, head: string): Promise<CompareResult>;
  getCommit(ref: string): Promise<CommitResult>;
  listCommits(branch: string, perPage?: number): Promise<GithubCommitRef[]>;
  listTags(perPage?: number): Promise<Array<{ name: string; sha: string }>>;
  getCheckRuns(ref: string): Promise<CheckRunShape[]>;
  getCombinedStatus(ref: string): Promise<CombinedStatusShape>;
  getPull(n: number): Promise<PullShape>;
  getPullFiles(n: number): Promise<GithubFile[]>;
};

type RequestFn = (
  route: string,
  params: Record<string, unknown>,
) => Promise<{ data: unknown; headers?: Record<string, string> }>;

function logRateLimit(headers?: Record<string, string>): void {
  const remaining = headers?.["x-ratelimit-remaining"];
  if (remaining !== undefined && Number(remaining) < 50) {
    console.warn(`[repoReads] GitHub read budget low: x-ratelimit-remaining=${remaining}`);
  }
}

function readerFromRequest(
  backend: "app" | "public",
  owner: string,
  repo: string,
  request: RequestFn,
): RepoReader {
  const call = async <T>(route: string, params: Record<string, unknown>): Promise<T> => {
    const resp = await request(route, { owner, repo, ...params });
    if (backend === "public") logRateLimit(resp.headers);
    return resp.data as T;
  };
  return {
    backend,
    async getRepo() {
      return call<RepoInfo>("GET /repos/{owner}/{repo}", {});
    },
    async getContents(path: string, ref?: string) {
      try {
        const data = await call<{
          type?: string;
          content?: string;
        }>("GET /repos/{owner}/{repo}/contents/{path}", {
          path,
          ...(ref ? { ref } : {}),
        });
        if (!data || data.type !== "file" || typeof data.content !== "string") return null;
        return Buffer.from(data.content.replace(/\n/g, ""), "base64").toString("utf8");
      } catch {
        return null;
      }
    },
    async getRef(ref: string) {
      try {
        const data = await call<{ object?: { sha?: string; type?: string } }>(
          "GET /repos/{owner}/{repo}/git/ref/{ref}",
          { ref },
        );
        if (!data.object?.sha) return null;
        return { sha: data.object.sha, type: data.object.type ?? "commit" };
      } catch {
        return null;
      }
    },
    async getTagObject(sha: string) {
      try {
        const data = await call<{ object?: { sha?: string; type?: string } }>(
          "GET /repos/{owner}/{repo}/git/tags/{tag_sha}",
          { tag_sha: sha },
        );
        if (!data.object?.sha) return null;
        return { sha: data.object.sha, type: data.object.type ?? "commit" };
      } catch {
        return null;
      }
    },
    async compare(base: string, head: string) {
      const data = await call<{
        status?: string;
        files?: GithubFile[];
        commits?: GithubCommitRef[];
        total_commits?: number;
      }>("GET /repos/{owner}/{repo}/compare/{base}...{head}", { base, head });
      return {
        status: data.status,
        files: data.files ?? [],
        commits: data.commits ?? [],
        total_commits: data.total_commits,
      };
    },
    async getCommit(ref: string) {
      return call<CommitResult>("GET /repos/{owner}/{repo}/commits/{ref}", { ref });
    },
    async listCommits(branch: string, perPage = 100) {
      return call<GithubCommitRef[]>("GET /repos/{owner}/{repo}/commits", {
        sha: branch,
        per_page: perPage,
      });
    },
    async listTags(perPage = 100) {
      const data = await call<Array<{ name: string; commit?: { sha?: string } }>>(
        "GET /repos/{owner}/{repo}/tags",
        { per_page: perPage },
      );
      return data
        .filter((t) => t.name && t.commit?.sha)
        .map((t) => ({ name: t.name, sha: t.commit!.sha!.toLowerCase() }));
    },
    async getCheckRuns(ref: string) {
      const data = await call<{ check_runs?: CheckRunShape[] }>(
        "GET /repos/{owner}/{repo}/commits/{ref}/check-runs",
        { ref, per_page: 100 },
      );
      return data.check_runs ?? [];
    },
    async getCombinedStatus(ref: string) {
      const data = await call<CombinedStatusShape>(
        "GET /repos/{owner}/{repo}/commits/{ref}/status",
        { ref },
      );
      return { state: data.state, statuses: data.statuses ?? [] };
    },
    async getPull(n: number) {
      return call<PullShape>("GET /repos/{owner}/{repo}/pulls/{pull_number}", {
        pull_number: n,
      });
    },
    async getPullFiles(n: number) {
      return call<GithubFile[]>("GET /repos/{owner}/{repo}/pulls/{pull_number}/files", {
        pull_number: n,
        per_page: 100,
      });
    },
  };
}

let _publicOctokit: Octokit | null = null;

function publicOctokit(): Octokit {
  if (!_publicOctokit) {
    const baseUrl = env.GITHUB_API_BASE_URL.trim().replace(/\/$/, "");
    _publicOctokit = new Octokit({
      ...(baseUrl ? { baseUrl } : {}),
      ...(env.GITHUB_PUBLIC_READ_TOKEN
        ? { auth: env.GITHUB_PUBLIC_READ_TOKEN }
        : {}),
      userAgent: "github-vesting",
    });
  }
  return _publicOctokit;
}

function publicRequest(): RequestFn {
  const octokit = publicOctokit();
  return async (route, params) =>
    octokit.request(route as never, params as never) as Promise<{
      data: unknown;
      headers?: Record<string, string>;
    }>;
}

/** A reader over the public backend only (no installation attempt). */
export function publicRepoReader(repoFullName: string): RepoReader {
  const [owner, repo] = splitRepo(repoFullName, "github");
  return readerFromRequest("public", owner, repo, publicRequest());
}

/**
 * Resolve the reader for a repo: the installation backend when an
 * installation is given or resolvable, otherwise the public backend.
 * Returns null only when an explicit installation's Octokit cannot
 * be constructed (App misconfiguration) — the public fallback always
 * resolves.
 */
export async function repoReader(
  repoFullName: string,
  installationId?: number,
): Promise<RepoReader | null> {
  const [owner, repo] = splitRepo(repoFullName, "github");
  const installation =
    installationId && installationId > 0
      ? installationId
      : await resolveInstallationForRepo(owner, repo);
  if (installation) {
    try {
      const app = getGithubApp();
      const octokit = await app.getInstallationOctokit(installation);
      const request: RequestFn = async (route, params) =>
        octokit.request(route as never, params as never) as Promise<{
          data: unknown;
          headers?: Record<string, string>;
        }>;
      return readerFromRequest("app", owner, repo, request);
    } catch (err) {
      console.warn(
        `[repoReads] installation Octokit unavailable for ${repoFullName}:`,
        err instanceof Error ? err.message : err,
      );
      return null;
    }
  }
  return publicRepoReader(repoFullName);
}

/**
 * Resolve a repo by its numeric GitHub id through the public backend
 * (rename/transfer detection for lite connections, design §9.4).
 * Returns null when the id does not resolve (deleted repo).
 */
export async function getRepoByNumericId(githubRepoId: number): Promise<RepoInfo | null> {
  try {
    const resp = await publicRequest()("GET /repositories/{id}", { id: githubRepoId });
    return resp.data as RepoInfo;
  } catch {
    return null;
  }
}
