/**
 * Connect Lite — generated repo files (design §2.3, §2.4).
 *
 * The two files a developer (or their agent) commits to connect a
 * public repo: the proof file `.proofofdev/connect.json` and the
 * doorbell workflow `.github/workflows/proofofdev.yml`. Both are
 * generated server-side and returned verbatim by connect/start, so
 * every surface (site, skills, MCP) hands out identical bytes.
 *
 * The workflow is a DOORBELL, never a data source: it carries only
 * the event's coordinates (repo, ref, before/after, run id). Every
 * fact the pipeline counts on is read back from GitHub by the
 * backend (src/github/repoReads.ts).
 */

export const LITE_PROOF_PATH = ".proofofdev/connect.json";
export const LITE_WORKFLOW_PATH = ".github/workflows/proofofdev.yml";
export const LITE_SECRET_NAME = "PROOFOFDEV_SECRET";
export const LITE_BELL_URL_PATH = "/api/lite/bell";

export type LiteProofFile = {
  v: 1;
  connectionId: string;
  repo: string;
  nonce: string;
  credential: "hmac" | "bearer";
  /** Bearer fallback only (§3): the token itself, public by construction. */
  bearer?: string;
};

export function buildProofFileContents(args: {
  connectionId: string;
  repo: string;
  nonce: string;
  credentialKind: "hmac" | "bearer";
  bearerToken?: string;
}): string {
  const file: LiteProofFile = {
    v: 1,
    connectionId: args.connectionId,
    repo: args.repo,
    nonce: args.nonce,
    credential: args.credentialKind,
    ...(args.credentialKind === "bearer" && args.bearerToken
      ? { bearer: args.bearerToken }
      : {}),
  };
  return JSON.stringify(file, null, 2) + "\n";
}

export function parseProofFile(text: string): LiteProofFile | null {
  try {
    const data = JSON.parse(text) as Partial<LiteProofFile>;
    if (
      data.v !== 1 ||
      typeof data.connectionId !== "string" ||
      typeof data.repo !== "string" ||
      typeof data.nonce !== "string" ||
      (data.credential !== "hmac" && data.credential !== "bearer")
    ) {
      return null;
    }
    return data as LiteProofFile;
  } catch {
    return null;
  }
}

/**
 * Mode A — the standalone doorbell workflow. The ring job is
 * failure-proof by construction (§2.4): `continue-on-error: true`
 * and `curl … || true`, because the job's own check run lands on the
 * very commit the CI gate will later judge — a lost bell must never
 * read as a failing check (the gate also excludes the job by name,
 * §5.4). It is named `proofofdev-ring` for that exclusion.
 */
export function buildWorkflowContents(args: {
  connectionId: string;
  productionBranch: string;
  serverUrl: string;
  credentialKind: "hmac" | "bearer";
}): string {
  const bellUrl = `${args.serverUrl.replace(/\/+$/, "")}${LITE_BELL_URL_PATH}`;
  const authLines =
    args.credentialKind === "hmac"
      ? `          sig=$(printf '%s' "$payload" | openssl dgst -sha256 -hmac "$POD_SECRET" -r | cut -d' ' -f1)
          auth_header="x-pod-signature: sha256=$sig"`
      : `          auth_header="authorization: Bearer $POD_BEARER"`;
  const envLines =
    args.credentialKind === "hmac"
      ? `          POD_SECRET: \${{ secrets.${LITE_SECRET_NAME} }}`
      : `          POD_BEARER: \${{ secrets.${LITE_SECRET_NAME} }}`;
  return `# Proof of Dev — Connect Lite doorbell.
# This workflow only RINGS the platform bell on push/tag events; the
# platform reads the commit, diff, and check runs back from GitHub
# itself. Deleting this file delays counting (the platform's
# reconciliation sweep still evaluates missed events) — it can never
# forge or erase a count.
name: proofofdev
on:
  push:
    branches: [${args.productionBranch}]
    tags: ['**']
permissions:
  contents: read
jobs:
  ring:
    name: proofofdev-ring
    runs-on: ubuntu-latest
    steps:
      - name: Ring the Proof of Dev bell
        continue-on-error: true
        env:
${envLines}
        run: |
          payload=$(jq -n \\
            --arg repo "$GITHUB_REPOSITORY" \\
            --arg ref "$GITHUB_REF" \\
            --arg before "\${{ github.event.before }}" \\
            --arg after "$GITHUB_SHA" \\
            --arg runId "$GITHUB_RUN_ID" \\
            --arg runAttempt "$GITHUB_RUN_ATTEMPT" \\
            '{v:1, repo:$repo, ref:$ref, before:$before, after:$after,
              workflow:{runId:($runId|tonumber), runAttempt:($runAttempt|tonumber), name:"proofofdev"},
              reportedChecks: [], sentAt: (now | todateiso8601)}')
${authLines}
          curl -sS -X POST ${bellUrl} \\
            -H "content-type: application/json" \\
            -H "x-pod-connection: ${args.connectionId}" \\
            -H "$auth_header" \\
            --data-binary "$payload" || true
`;
}

/**
 * Mode B — the reporter job snippet (§2.4) a developer pastes into
 * their own CI workflow: it runs after their test job
 * (`needs:` + `if: always()`) and reports its conclusion as a HINT
 * (the CI gate always cross-checks against real check runs, §5.4).
 * The job is named `proofofdev-report` for the gate's name exclusion.
 */
export function buildReporterSnippet(args: {
  connectionId: string;
  serverUrl: string;
  testJobName: string;
}): string {
  const bellUrl = `${args.serverUrl.replace(/\/+$/, "")}${LITE_BELL_URL_PATH}`;
  const job = args.testJobName;
  return `  # Proof of Dev — Connect Lite reporter (paste into your CI workflow).
  proofofdev-report:
    name: proofofdev-report
    needs: [${job}]
    if: always()
    runs-on: ubuntu-latest
    steps:
      - name: Report to Proof of Dev
        continue-on-error: true
        env:
          POD_SECRET: \${{ secrets.${LITE_SECRET_NAME} }}
          TEST_RESULT: \${{ needs.${job}.result }}
        run: |
          payload=$(jq -n \\
            --arg repo "$GITHUB_REPOSITORY" \\
            --arg ref "$GITHUB_REF" \\
            --arg before "\${{ github.event.before }}" \\
            --arg after "$GITHUB_SHA" \\
            --arg runId "$GITHUB_RUN_ID" \\
            --arg runAttempt "$GITHUB_RUN_ATTEMPT" \\
            --arg testResult "$TEST_RESULT" \\
            '{v:1, repo:$repo, ref:$ref, before:$before, after:$after,
              workflow:{runId:($runId|tonumber), runAttempt:($runAttempt|tonumber), name:"proofofdev"},
              reportedChecks: [{name: "${job}", conclusion: $testResult}],
              sentAt: (now | todateiso8601)}')
          sig=$(printf '%s' "$payload" | openssl dgst -sha256 -hmac "$POD_SECRET" -r | cut -d' ' -f1)
          curl -sS -X POST ${bellUrl} \\
            -H "content-type: application/json" \\
            -H "x-pod-connection: ${args.connectionId}" \\
            -H "x-pod-signature: sha256=$sig" \\
            --data-binary "$payload" || true
`;
}
