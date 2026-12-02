/**
 * TEST-ONLY fixture GitHub REST API server.
 *
 * Implements just enough of the GitHub App + Pulls API for prCredit.ts to
 * resolve a merged PR against it, when the vesting server is started with
 * GITHUB_API_BASE_URL=http://127.0.0.1:8977 (see src/github/githubApp.ts —
 * the env hook defaults to https://api.github.com in production).
 *
 * Endpoints served (any repo in REPOS below):
 *   GET  /repos/:owner/:repo/installation                 -> { id: 777 }
 *   POST /app/installations/777/access_tokens              -> fake token
 *   GET  /repos/:owner/:repo/pulls/:n                      -> PR meta
 *   GET  /repos/:owner/:repo/pulls/:n/files                -> PR files
 *   GET  /repos/:owner/:repo                               -> repo metadata
 *        (owner = :owner; used by the launch gate's ownership check and
 *        by validateRepoAccess)
 *   GET  /repos/:owner/:repo/collaborators/:user/permission
 *        -> { permission: "admin" } when :user == :owner, else "read"
 *
 * Launch-gate fixtures (run-launch-gate.sh):
 *   any repo named "notinstalled"  -> installation lookup 404s (app absent)
 *   testauthor/launchrepo          -> installed, owned by testauthor
 *   otherowner/theirrepo           -> installed, owned by otherowner
 *
 * Repos:
 *   testowner/testrepo — the grant repo (seed.ts):
 *     PR #42 merged, human author (@testauthor)
 *     PR #43 merged, bot author (dependabot[bot])
 *     PR #47 merged, human author (@testauthor) — swarm happy path
 *     PR #48 merged, human author (@testauthor) — swarm duplicate case:
 *       its file list is IDENTICAL to PR #47's, so its diff fingerprint
 *       exactly equals PR #47's counted fingerprint
 *     PRs #49/#50/#51 merged, human author (@testauthor) — swarm
 *       mandatory-window suite (run-swarm-window.sh): distinct diffs
 *       for the quorum / FAIL-veto / 1-PASS-fallback cases
 *   testowner/nogrant — NO vesting grant (grant-less reward tests):
 *     PR #44 merged, human author (@testauthor, wallet linked)
 *     PR #45 merged, human author (@ghostdev, NO wallet linked)
 *
 * The merge_commit_sha values below MUST match the `after` SHAs used by
 * the matching cases in send-webhook.mjs (prCredit refuses to credit a
 * push whose head SHA is not the PR's merge commit).
 */
const http = require("http");

const HUMAN_SHA = "c0ffee0000000000000000000000000000000042";
const BOT_SHA = "b070000000000000000000000000000000000043";
const SWARM_SHA = "47".repeat(20); // PR #47 merge commit (swarm happy path)
const SWARM_DUP_SHA = "48".repeat(20); // PR #48 merge commit (duplicate diff)
const SWARM_WINDOW_QUORUM_SHA = "49".repeat(20); // PR #49 (window suite: quorum)
const SWARM_WINDOW_VETO_SHA = "50".repeat(20); // PR #50 (window suite: FAIL veto)
const SWARM_WINDOW_FALLBACK_SHA = "51".repeat(20); // PR #51 (window suite: 1-PASS fallback)
const GRANTLESS_LINKED_SHA = "44".repeat(20); // PR #44 merge commit
const GRANTLESS_UNLINKED_SHA = "45".repeat(20); // PR #45 merge commit
const INSTALLATION_ID = 777;

const codeFiles = (prefix) =>
  Array.from({ length: 11 }, (_, i) => ({
    filename: `src/feature/${prefix}${i + 1}.ts`,
    status: "added",
    additions: 5,
    deletions: 0,
    changes: 5,
  }));

// §39 settler-deferral fixtures: SMALL diffs (2 files × 5 lines =
// 10 lines — above the 3-line minimum, below the 50-line cooldown
// bypass), so two of them landing inside 30 minutes race the
// cooldown at settlement exactly like pod-money-test's §33 pair.
const smallFiles = (prefix) =>
  Array.from({ length: 2 }, (_, i) => ({
    filename: `src/feature/${prefix}${i + 1}.ts`,
    status: "added",
    additions: 5,
    deletions: 0,
    changes: 5,
  }));

const REPOS = {
  "testowner/testrepo": {
    42: {
      number: 42,
      title: "feat: shiny thing",
      merged_at: "2026-11-23T12:00:00Z",
      merge_commit_sha: HUMAN_SHA,
      user: { login: "testauthor", type: "User" },
      files: codeFiles("p"),
    },
    43: {
      number: 43,
      title: "chore: bump deps",
      merged_at: "2026-11-23T12:05:00Z",
      merge_commit_sha: BOT_SHA,
      user: { login: "dependabot[bot]", type: "Bot" },
      files: codeFiles("b"),
    },
    47: {
      number: 47,
      title: "feat: swarm-reviewed thing",
      merged_at: "2026-11-25T12:00:00Z",
      merge_commit_sha: SWARM_SHA,
      user: { login: "testauthor", type: "User" },
      files: codeFiles("s"),
    },
    48: {
      number: 48,
      title: "feat: same code again",
      merged_at: "2026-11-25T12:05:00Z",
      merge_commit_sha: SWARM_DUP_SHA,
      user: { login: "testauthor", type: "User" },
      // IDENTICAL file list to PR #47 — same diff fingerprint.
      files: codeFiles("s"),
    },
    49: {
      number: 49,
      title: "feat: window quorum thing",
      merged_at: "2026-11-26T12:00:00Z",
      merge_commit_sha: SWARM_WINDOW_QUORUM_SHA,
      user: { login: "testauthor", type: "User" },
      files: codeFiles("w"),
    },
    50: {
      number: 50,
      title: "feat: window veto thing",
      merged_at: "2026-11-26T12:05:00Z",
      merge_commit_sha: SWARM_WINDOW_VETO_SHA,
      user: { login: "testauthor", type: "User" },
      files: codeFiles("x"),
    },
    51: {
      number: 51,
      title: "feat: window fallback thing",
      merged_at: "2026-11-26T12:10:00Z",
      merge_commit_sha: SWARM_WINDOW_FALLBACK_SHA,
      user: { login: "testauthor", type: "User" },
      files: codeFiles("y"),
    },
    // §36 CI gate: failing check runs on the head SHA (seeded below).
    52: {
      number: 52,
      title: "feat: red CI thing",
      merged_at: "2026-12-01T12:00:00Z",
      merge_commit_sha: "52".repeat(20),
      user: { login: "testauthor", type: "User" },
      files: codeFiles("cf"),
    },
    // §36 CI gate: check runs pending first, flipped to success by
    // the suite through the /__test control endpoints.
    53: {
      number: 53,
      title: "feat: slow CI thing",
      merged_at: "2026-12-01T12:05:00Z",
      merge_commit_sha: "53".repeat(20),
      user: { login: "testauthor", type: "User" },
      files: codeFiles("cp"),
    },
    // §36 CI gate: no check runs at all (ciStatus "none").
    54: {
      number: 54,
      title: "feat: no CI thing",
      merged_at: "2026-12-01T12:10:00Z",
      merge_commit_sha: "54".repeat(20),
      user: { login: "testauthor", type: "User" },
      files: codeFiles("cn"),
    },
    // §39 settler-deferral cases: small diffs (see smallFiles).
    60: {
      number: 60,
      title: "feat: deferral case one",
      merged_at: "2026-12-02T12:00:00Z",
      merge_commit_sha: "60".repeat(20),
      user: { login: "testauthor", type: "User" },
      files: smallFiles("d1"),
    },
    61: {
      number: 61,
      title: "feat: deferral case two",
      merged_at: "2026-12-02T12:01:00Z",
      merge_commit_sha: "61".repeat(20),
      user: { login: "testauthor", type: "User" },
      files: smallFiles("d2"),
    },
    // §39 composition case: small diff + CI runs the suite seeds
    // pending, then flips to success through /__test/check-runs.
    64: {
      number: 64,
      title: "feat: deferral plus CI case",
      merged_at: "2026-12-02T12:05:00Z",
      merge_commit_sha: "64".repeat(20),
      user: { login: "testauthor", type: "User" },
      files: smallFiles("d4"),
    },
    // §36 reputation cases.
    55: {
      number: 55,
      title: "feat: reputation case one",
      merged_at: "2026-12-01T12:15:00Z",
      merge_commit_sha: "55".repeat(20),
      user: { login: "testauthor", type: "User" },
      files: codeFiles("r1"),
    },
    56: {
      number: 56,
      title: "feat: reputation case two",
      merged_at: "2026-12-01T12:20:00Z",
      merge_commit_sha: "56".repeat(20),
      user: { login: "testauthor", type: "User" },
      files: codeFiles("r2"),
    },
    57: {
      number: 57,
      title: "feat: reputation case three",
      merged_at: "2026-12-01T12:25:00Z",
      merge_commit_sha: "57".repeat(20),
      user: { login: "testauthor", type: "User" },
      files: codeFiles("r3"),
    },
  },
  "testowner/nogrant": {
    44: {
      number: 44,
      title: "feat: grantless thing",
      merged_at: "2026-11-23T12:10:00Z",
      merge_commit_sha: GRANTLESS_LINKED_SHA,
      user: { login: "testauthor", type: "User" },
      files: codeFiles("n"),
    },
    45: {
      number: 45,
      title: "feat: ghost thing",
      merged_at: "2026-11-23T12:15:00Z",
      merge_commit_sha: GRANTLESS_UNLINKED_SHA,
      user: { login: "ghostdev", type: "User" },
      files: codeFiles("h"),
    },
  },
};

// §36 CI gate fixtures: check runs + combined statuses per
// (repo, sha). Suites mutate them through the /__test control
// endpoints (pending -> success flip, timeout seeding).
const CHECK_RUNS = new Map([
  [
    `testowner/testrepo@${"52".repeat(20)}`,
    [
      { id: 1, name: "unit-tests", status: "completed", conclusion: "failure" },
      { id: 2, name: "lint", status: "completed", conclusion: "success" },
    ],
  ],
  [
    `testowner/testrepo@${"53".repeat(20)}`,
    [{ id: 3, name: "build", status: "in_progress", conclusion: null }],
  ],
  [
    `testowner/testrepo@${"58".repeat(20)}`,
    [{ id: 4, name: "slow-suite", status: "queued", conclusion: null }],
  ],
]);
const COMBINED_STATUS = new Map();

// §36 release fixtures for testowner/relrepo: semver tags, their
// commits, reachability compares (vs main) and diff compares
// (previous counted release -> tag).
const REL_V100 = "a1".repeat(20);
const REL_V110 = "b1".repeat(20);
const REL_V120 = "c1".repeat(20);
const REL_OFFBRANCH = "d1".repeat(20);
const REL_TAGS = {
  "testowner/relrepo": {
    "v1.0.0": REL_V100,
    "v1.1.0": REL_V110,
    "v1.2.0": REL_V120,
    "v9.9.9": REL_OFFBRANCH,
  },
};
const REL_COMMITS = {
  [REL_V100]: { sha: REL_V100, parents: [], files: codeFiles("ra") },
  [REL_V110]: { sha: REL_V110, parents: [{ sha: REL_V100 }], files: codeFiles("rb") },
  [REL_V120]: { sha: REL_V120, parents: [{ sha: REL_V110 }], files: codeFiles("rc") },
  [REL_OFFBRANCH]: { sha: REL_OFFBRANCH, parents: [], files: codeFiles("ro") },
};
const REL_COMPARES = {
  [`${REL_V100}...main`]: { status: "ahead", files: [] },
  [`${REL_V110}...main`]: { status: "ahead", files: [] },
  [`${REL_V120}...main`]: { status: "ahead", files: [] },
  [`${REL_OFFBRANCH}...main`]: { status: "diverged", files: [] },
  [`${REL_V100}...${REL_V110}`]: { status: "ahead", files: codeFiles("rb") },
  [`${REL_V110}...${REL_V120}`]: { status: "ahead", files: codeFiles("rc") },
  // v1.2.0 diffed straight from v1.0.0 (v1.1.0 not yet counted when
  // the tag lands — the resolver diffs from the last COUNTED tag).
  [`${REL_V100}...${REL_V120}`]: { status: "ahead", files: codeFiles("rbc") },
};

// ─── Connect Lite fixtures ──────────────────────────────────────────
// Programmable per-repo state for the lite suites (connect / bell /
// sweep). Everything defaults to the pre-lite behaviour above; the
// suites drive it through /__test controls:
//   POST /__test/repo-meta {repo, id?, private?, default_branch?, owner?, gone?}
//   POST /__test/contents  {repo, path, content|null}   (null deletes)
//   POST /__test/commits   {repo, commits:[{sha,message,date,authorLogin,parents,files}]}
//                          (newest first; also moves the branch head)
//   POST /__test/head      {repo, sha}                  (move head, no bell)
//   POST /__test/tags      {repo, tags:[{name, sha}]}
const REPO_META = new Map(); // repo -> {id?, private?, default_branch?, owner?, gone?}
const CONTENTS = new Map(); // `${repo}@${path}` -> utf8 content
const COMMITS_BY_REPO = new Map(); // repo -> [commit,...] newest first
const COMMIT_BY_SHA = new Map(); // sha -> {repo, commit}
const HEADS = new Map(); // repo -> head sha
const TAGS_BY_REPO = new Map(); // repo -> [{name, sha}]

function liteCommitShape(c) {
  return {
    sha: c.sha,
    commit: {
      message: c.message ?? "",
      committer: { date: c.date ?? "2026-12-01T00:00:00Z", name: c.authorLogin ?? "testauthor" },
      author: { name: c.authorLogin ?? "testauthor", date: c.date ?? "2026-12-01T00:00:00Z" },
    },
    author: { login: c.authorLogin ?? "testauthor", type: c.authorType ?? "User" },
    parents: (c.parents ?? []).map((sha) => ({ sha })),
    files: c.files ?? [],
  };
}

function liteCompare(repo, base, head) {
  base = base.toLowerCase();
  head = head.toLowerCase();
  // Branch names resolve to the repo's current head (release
  // reachability compares tag...<branch>).
  if (!COMMIT_BY_SHA.has(base) && HEADS.has(repo)) base = HEADS.get(repo);
  if (!COMMIT_BY_SHA.has(head) && HEADS.has(repo)) head = HEADS.get(repo);
  if (base === head) return { status: "identical", files: [], commits: [], total_commits: 0 };
  // Walk head's ancestry (following first parents through the map).
  const chain = [];
  let cursor = head;
  const seen = new Set();
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const entry = COMMIT_BY_SHA.get(cursor);
    if (!entry) break;
    if (cursor === base) break;
    chain.push(entry.commit);
    cursor = (entry.commit.parents ?? [])[0]?.toLowerCase();
  }
  if (cursor === base) {
    const commits = chain.reverse().map(liteCommitShape);
    const headEntry = COMMIT_BY_SHA.get(head);
    return {
      status: "ahead",
      files: headEntry ? headEntry.commit.files ?? [] : [],
      commits,
      total_commits: commits.length,
    };
  }
  // Is head an ancestor of base? (branch moved backwards)
  let back = base;
  const seenBack = new Set();
  while (back && !seenBack.has(back)) {
    if (back === head) return { status: "behind", files: [], commits: [], total_commits: 0 };
    seenBack.add(back);
    const entry = COMMIT_BY_SHA.get(back);
    if (!entry) break;
    back = (entry.commit.parents ?? [])[0]?.toLowerCase();
  }
  const headEntry = COMMIT_BY_SHA.get(head);
  if (!headEntry) return null;
  return {
    status: "diverged",
    files: headEntry.commit.files ?? [],
    commits: [liteCommitShape(headEntry.commit)],
    total_commits: 1,
  };
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://fixture.local");
  const path = url.pathname;
  const send = (code, obj) => {
    const body = JSON.stringify(obj);
    res.writeHead(code, { "content-type": "application/json" });
    res.end(body);
    console.log(`[fixture] ${req.method} ${path} -> ${code}`);
  };

  // Collect request bodies (access-token POST ignores them; the
  // /__test control endpoints parse them).
  const bodyChunks = [];
  req.on("data", (chunk) => bodyChunks.push(chunk));
  req.on("end", () => {
    let reqBody = {};
    try {
      reqBody = JSON.parse(Buffer.concat(bodyChunks).toString("utf8") || "{}");
    } catch {
      reqBody = {};
    }
    if (req.method === "POST" && path === `/app/installations/${INSTALLATION_ID}/access_tokens`) {
      return send(201, {
        token: "fixture-installation-token",
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
        permissions: { contents: "read", metadata: "read" },
        repository_selection: "selected",
      });
    }
    const instMatch = path.match(/^\/repos\/([^/]+)\/([^/]+)\/installation$/);
    if (req.method === "GET" && instMatch) {
      if (instMatch[2] === "notinstalled") {
        return send(404, { message: "Not Found" }); // launch-gate: app absent
      }
      return send(200, { id: INSTALLATION_ID, app_id: 123456 });
    }
    const permMatch = path.match(/^\/repos\/([^/]+)\/([^/]+)\/collaborators\/([^/]+)\/permission$/);
    if (req.method === "GET" && permMatch) {
      const isOwner = permMatch[3].toLowerCase() === permMatch[1].toLowerCase();
      return send(200, {
        permission: isOwner ? "admin" : "read",
        user: { login: permMatch[3], type: "User" },
      });
    }
    const repoMatch = path.match(/^\/repos\/([^/]+)\/([^/]+)$/);
    if (req.method === "GET" && repoMatch) {
      const fullName = `${repoMatch[1]}/${repoMatch[2]}`;
      const meta = REPO_META.get(fullName.toLowerCase()) ?? {};
      if (meta.gone) return send(404, { message: "Not Found" });
      return send(200, {
        id: meta.id ?? 424242,
        full_name: fullName,
        name: repoMatch[2],
        private: meta.private ?? false,
        default_branch: meta.default_branch ?? "main",
        owner: { login: meta.owner ?? repoMatch[1], type: "User" },
      });
    }
    // Connect Lite: numeric-id lookup (rename/transfer detection).
    const byIdMatch = path.match(/^\/repositories\/(\d+)$/);
    if (req.method === "GET" && byIdMatch) {
      const wantId = Number(byIdMatch[1]);
      for (const [name, meta] of REPO_META.entries()) {
        if ((meta.id ?? 424242) === wantId && !meta.gone) {
          const [o, r] = name.split("/");
          return send(200, {
            id: wantId,
            full_name: name,
            name: r,
            private: meta.private ?? false,
            default_branch: meta.default_branch ?? "main",
            owner: { login: meta.owner ?? o, type: "User" },
          });
        }
      }
      return send(404, { message: "Not Found" });
    }
    // Connect Lite test controls.
    if (req.method === "POST" && path === "/__test/repo-meta") {
      const key = String(reqBody.repo).toLowerCase();
      const prev = REPO_META.get(key) ?? {};
      REPO_META.set(key, { ...prev, ...reqBody, repo: undefined });
      return send(200, { ok: true });
    }
    if (req.method === "POST" && path === "/__test/contents") {
      const key = `${String(reqBody.repo).toLowerCase()}@${reqBody.path}`;
      if (reqBody.content === null || reqBody.content === undefined) CONTENTS.delete(key);
      else CONTENTS.set(key, String(reqBody.content));
      return send(200, { ok: true });
    }
    if (req.method === "POST" && path === "/__test/commits") {
      const repo = String(reqBody.repo).toLowerCase();
      const commits = reqBody.commits ?? [];
      COMMITS_BY_REPO.set(repo, commits);
      for (const c of commits) {
        COMMIT_BY_SHA.set(String(c.sha).toLowerCase(), { repo, commit: c });
      }
      if (commits.length > 0) HEADS.set(repo, String(commits[0].sha).toLowerCase());
      return send(200, { ok: true });
    }
    if (req.method === "POST" && path === "/__test/head") {
      HEADS.set(String(reqBody.repo).toLowerCase(), String(reqBody.sha).toLowerCase());
      return send(200, { ok: true });
    }
    if (req.method === "POST" && path === "/__test/tags") {
      TAGS_BY_REPO.set(String(reqBody.repo).toLowerCase(), reqBody.tags ?? []);
      return send(200, { ok: true });
    }
    // Connect Lite: file contents (proof readback).
    const contentsMatch = path.match(/^\/repos\/([^/]+)\/([^/]+)\/contents\/(.+)$/);
    if (req.method === "GET" && contentsMatch) {
      const repo = `${contentsMatch[1]}/${contentsMatch[2]}`.toLowerCase();
      const filePath = decodeURIComponent(contentsMatch[3]);
      const content = CONTENTS.get(`${repo}@${filePath}`);
      if (content === undefined) return send(404, { message: "Not Found" });
      return send(200, {
        type: "file",
        encoding: "base64",
        content: Buffer.from(content, "utf8").toString("base64"),
        path: filePath,
      });
    }
    // Connect Lite: commit list (sweep walk).
    const commitsListMatch = path.match(/^\/repos\/([^/]+)\/([^/]+)\/commits$/);
    if (req.method === "GET" && commitsListMatch) {
      const repo = `${commitsListMatch[1]}/${commitsListMatch[2]}`.toLowerCase();
      const list = COMMITS_BY_REPO.get(repo) ?? [];
      return send(200, list.map(liteCommitShape));
    }
    // Connect Lite: tag list (sweep releases).
    const tagsListMatch = path.match(/^\/repos\/([^/]+)\/([^/]+)\/tags$/);
    if (req.method === "GET" && tagsListMatch) {
      const repo = `${tagsListMatch[1]}/${tagsListMatch[2]}`.toLowerCase();
      const tags = TAGS_BY_REPO.get(repo) ?? [];
      return send(200, tags.map((t) => ({ name: t.name, commit: { sha: t.sha } })));
    }
    const prMatch = path.match(/^\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)(\/files)?$/);
    if (req.method === "GET" && prMatch) {
      const pr = REPOS[`${prMatch[1]}/${prMatch[2]}`]?.[Number(prMatch[3])];
      if (!pr) return send(404, { message: "Not Found" });
      if (prMatch[4]) return send(200, pr.files);
      const { files, ...meta } = pr;
      return send(200, meta);
    }
    // §36 test controls: mutate CI fixture state mid-run.
    if (req.method === "POST" && path === "/__test/check-runs") {
      CHECK_RUNS.set(`${reqBody.repo}@${String(reqBody.sha).toLowerCase()}`, reqBody.runs ?? []);
      return send(200, { ok: true });
    }
    if (req.method === "POST" && path === "/__test/status") {
      COMBINED_STATUS.set(`${reqBody.repo}@${String(reqBody.sha).toLowerCase()}`, {
        state: reqBody.state ?? "success",
        statuses: reqBody.statuses ?? [],
      });
      return send(200, { ok: true });
    }
    // §36 Checks API.
    const checkRunsMatch = path.match(/^\/repos\/([^/]+)\/([^/]+)\/commits\/([^/]+)\/check-runs$/);
    if (req.method === "GET" && checkRunsMatch) {
      const runs =
        CHECK_RUNS.get(`${checkRunsMatch[1]}/${checkRunsMatch[2]}@${checkRunsMatch[3].toLowerCase()}`) ??
        [];
      return send(200, { total_count: runs.length, check_runs: runs });
    }
    const statusMatch = path.match(/^\/repos\/([^/]+)\/([^/]+)\/commits\/([^/]+)\/status$/);
    if (req.method === "GET" && statusMatch) {
      const entry = COMBINED_STATUS.get(
        `${statusMatch[1]}/${statusMatch[2]}@${statusMatch[3].toLowerCase()}`,
      );
      return send(200, entry ?? { state: "success", statuses: [] });
    }
    // §36 release endpoints.
    const refMatch = path.match(/^\/repos\/([^/]+)\/([^/]+)\/git\/ref\/(.+)$/);
    if (req.method === "GET" && refMatch) {
      // Octokit URL-encodes the ref ("tags%2Fv1.1.0").
      const ref = decodeURIComponent(refMatch[3]);
      const repoKey = `${refMatch[1]}/${refMatch[2]}`.toLowerCase();
      if (ref.startsWith("heads/")) {
        const head = HEADS.get(repoKey);
        if (!head) return send(404, { message: "Not Found" });
        return send(200, { ref: `refs/${ref}`, object: { sha: head, type: "commit" } });
      }
      const tagName = ref.replace(/^tags\//, "");
      const liteTag = (TAGS_BY_REPO.get(repoKey) ?? []).find((t) => t.name === tagName);
      const sha = REL_TAGS[`${refMatch[1]}/${refMatch[2]}`]?.[tagName] ?? liteTag?.sha;
      if (!sha) return send(404, { message: "Not Found" });
      return send(200, {
        ref: `refs/tags/${tagName}`,
        object: { sha, type: "commit" },
      });
    }
    const tagObjMatch = path.match(/^\/repos\/([^/]+)\/([^/]+)\/git\/tags\/([^/]+)$/);
    if (req.method === "GET" && tagObjMatch) {
      return send(404, { message: "Not Found" }); // fixture tags point straight at commits
    }
    const compareMatch = path.match(/^\/repos\/([^/]+)\/([^/]+)\/compare\/(.+)\.\.\.(.+)$/);
    if (req.method === "GET" && compareMatch) {
      const entry = REL_COMPARES[`${compareMatch[3]}...${compareMatch[4]}`];
      if (entry) {
        return send(200, { status: entry.status, files: entry.files, total_commits: 1, commits: [] });
      }
      const lite = liteCompare(
        `${compareMatch[1]}/${compareMatch[2]}`,
        compareMatch[3],
        compareMatch[4],
      );
      if (!lite) return send(404, { message: "Not Found" });
      return send(200, lite);
    }
    const commitMatch = path.match(/^\/repos\/([^/]+)\/([^/]+)\/commits\/([^/]+)$/);
    if (req.method === "GET" && commitMatch) {
      const liteEntry = COMMIT_BY_SHA.get(commitMatch[3].toLowerCase());
      if (liteEntry) return send(200, liteCommitShape(liteEntry.commit));
      const commit = REL_COMMITS[commitMatch[3].toLowerCase()];
      if (!commit) return send(404, { message: "Not Found" });
      return send(200, commit);
    }
    return send(404, { message: `fixture: no route for ${req.method} ${path}` });
  });
});

const PORT = 8977;
server.listen(PORT, "127.0.0.1", () => {
  console.log(`[fixture] GitHub API fixture listening on http://127.0.0.1:${PORT}`);
});
