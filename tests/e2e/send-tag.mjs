/**
 * TEST-ONLY tag-push webhook sender (§36 release counting).
 * Usage:
 *   node send-tag.mjs <tag> <sha> [repo]
 * Signs a GitHub `push` webhook for refs/tags/<tag> with the suite
 * secret and POSTs it to the test server. The tagged commit is the
 * payload's `after` sha (the fixture resolves the tag ref to it).
 */
import crypto from "node:crypto";

const [, , tag, sha, repoArg] = process.argv;
if (!tag || !sha) {
  console.error("usage: node send-tag.mjs <tag> <sha> [repo]");
  process.exit(2);
}

const repo = repoArg ?? "testowner/relrepo";
const [owner, name] = repo.split("/");
const secret = process.env.GITHUB_WEBHOOK_SECRET ?? "test-webhook-secret";
const port = process.env.PORT ?? "3210";

const payload = {
  ref: `refs/tags/${tag}`,
  before: "0".repeat(40),
  after: sha,
  created: true,
  deleted: false,
  forced: false,
  base_ref: "refs/heads/main",
  compare: `https://github.local/${repo}/compare/v0...${tag}`,
  commits: [],
  head_commit: {
    id: sha,
    message: `release ${tag}`,
    author: { name: "Test Dev", username: "testdev" },
  },
  repository: {
    id: 424243,
    full_name: repo,
    name,
    default_branch: "main",
    owner: { login: owner },
  },
  pusher: { name: "testdev", email: "testdev@example.com" },
  sender: { login: "testdev", type: "User" },
};

const body = JSON.stringify(payload);
const signature =
  "sha256=" + crypto.createHmac("sha256", secret).update(body).digest("hex");

const res = await fetch(`http://127.0.0.1:${port}/api/webhook/github`, {
  method: "POST",
  headers: {
    "content-type": "application/json",
    "x-github-event": "push",
    "x-hub-signature-256": signature,
  },
  body,
});

console.log(`[send-tag] ${tag} -> HTTP ${res.status}`);
console.log(await res.text());
