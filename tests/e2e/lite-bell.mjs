/**
 * TEST-ONLY Connect Lite bell ringer: builds a bell payload, signs
 * it with the connection secret (HMAC-SHA256 over the exact body
 * bytes, like the generated workflow's openssl step), and POSTs it.
 *
 * Env: LITE_SECRET, LITE_CONN, LITE_REPO, LITE_REF, LITE_BEFORE,
 *      LITE_AFTER, LITE_RUN_ID, LITE_API (default 127.0.0.1:3210),
 *      LITE_SIG (override signature — forgery tests),
 *      LITE_SENTAT (override sentAt — staleness tests),
 *      LITE_CHECKS (JSON array for reportedChecks)
 */
import { createHmac } from "crypto";

const api = process.env.LITE_API ?? "http://127.0.0.1:3210";
const payload = {
  v: 1,
  repo: process.env.LITE_REPO,
  ref: process.env.LITE_REF ?? "refs/heads/main",
  before: process.env.LITE_BEFORE ?? "",
  after: process.env.LITE_AFTER ?? "",
  workflow: {
    runId: Number(process.env.LITE_RUN_ID ?? "1"),
    runAttempt: Number(process.env.LITE_ATTEMPT ?? "1"),
    name: "proofofdev",
  },
  reportedChecks: JSON.parse(process.env.LITE_CHECKS ?? "[]"),
  sentAt: process.env.LITE_SENTAT ?? new Date().toISOString(),
};
const body = JSON.stringify(payload);
const sig =
  process.env.LITE_SIG ??
  createHmac("sha256", Buffer.from(process.env.LITE_SECRET ?? "", "utf8"))
    .update(body)
    .digest("hex");

const res = await fetch(`${api}/api/lite/bell`, {
  method: "POST",
  headers: {
    "content-type": "application/json",
    "x-pod-connection": process.env.LITE_CONN ?? "",
    "x-pod-signature": `sha256=${sig}`,
  },
  body,
});
console.log(`HTTP ${res.status}`);
console.log(await res.text());
