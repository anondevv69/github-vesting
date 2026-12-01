/**
 * TEST-ONLY release reviewer client (§36). Usage:
 *   tsx tests/e2e/release-review.ts enrol   <login> <privateKey>
 *   tsx tests/e2e/release-review.ts review  <login> <tagSha> <pass|fail> [prevTagSha]
 *   tsx tests/e2e/release-review.ts show    <tagSha>
 *
 * Same wire protocol as swarm-review.ts (enrolment = linked wallet,
 * reviews carry verdict + different/meaningful/checksPass +
 * fingerprint), but the fingerprint is computed the way the RELEASE
 * pipeline does: for the first counted release the diff is the tag
 * commit's own files (fixture commits endpoint); after that it is
 * the compare of the previous counted release's sha to the tag sha.
 * Uses the platform's own computeDiffFingerprint + isMeaningfulFile.
 */
import { privateKeyToAccount } from "viem/accounts";
import { computeDiffFingerprint } from "../../src/lib/swarmReview";
import { isMeaningfulFile } from "../../src/github/pushVerifier";

const API = process.env.API_BASE ?? "http://127.0.0.1:3210";
const FIXTURE = process.env.GITHUB_API_BASE_URL ?? "http://127.0.0.1:8977";
const REPO = process.env.RELEASE_REPO ?? "testowner/relrepo";

type DiffFile = {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
};

async function j(method: string, url: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

async function fingerprintFor(tagSha: string, prevTagSha?: string): Promise<string> {
  let files: DiffFile[];
  if (prevTagSha) {
    const cmp = await j("GET", `${FIXTURE}/repos/${REPO}/compare/${prevTagSha}...${tagSha}`);
    files = (cmp.files ?? []) as DiffFile[];
  } else {
    const commit = await j("GET", `${FIXTURE}/repos/${REPO}/commits/${tagSha}`);
    files = (commit.files ?? []) as DiffFile[];
  }
  return computeDiffFingerprint(files.filter((f) => isMeaningfulFile(f.filename)));
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);

  if (cmd === "enrol") {
    const [login, key] = args;
    const wallet = privateKeyToAccount(key as `0x${string}`).address;
    const out = await j("POST", `${API}/api/agent/enrol-reviewer`, { githubLogin: login, wallet });
    console.log(JSON.stringify(out));
    return;
  }

  if (cmd === "review") {
    const [login, tagSha, verdict, prevTagSha] = args;
    const fingerprint = await fingerprintFor(tagSha, prevTagSha);
    const body =
      verdict.toLowerCase() === "pass"
        ? { verdict: "pass", different: true, meaningful: true, checksPass: true }
        : {
            verdict: "fail",
            different: false,
            meaningful: true,
            checksPass: true,
            note: "release diff does not hold up",
          };
    const out = await j("POST", `${API}/api/agent/review-push`, {
      repo: REPO,
      headSha: tagSha,
      reviewerLogin: login,
      fingerprint,
      ...body,
    });
    console.log(JSON.stringify(out));
    return;
  }

  if (cmd === "show") {
    const [tagSha] = args;
    const out = await j(
      "GET",
      `${API}/api/agent/push-reviews?repo=${encodeURIComponent(REPO)}&sha=${tagSha}`,
    );
    console.log(JSON.stringify(out));
    return;
  }

  console.error("usage: release-review.ts enrol|review|show ...");
  process.exit(2);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
