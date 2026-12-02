/**
 * Connect Lite — connection endpoints (design §2, §6.3, §9.3, §11.2).
 *
 *   POST /api/lite/connect/start   — begin a connection (session-authed)
 *   POST /api/lite/connect/verify  — proof readback → active
 *   POST /api/lite/verify          — issue a lock-purpose gate token
 *   GET  /api/lite/status?repo=    — connection status (public view)
 *   POST /api/lite/rotate          — rotate the bell credential
 *   POST /api/lite/disconnect      — revoke the connection
 *
 * Identity at connect time is the GitHub OAuth SESSION (the same
 * session the wallet-link flow uses) — the caller must be signed in
 * as the repo's owner. The connect flow issues a nonce; committing
 * it in .proofofdev/connect.json on the production branch is the
 * ownership proof, verified by READING the file back from GitHub's
 * public API. Nothing here weakens the launch gate: lite tokens are
 * lock-purpose only (see launchGate.verifyGithubForLockLite).
 */


import type { Request, Response } from "express";
import { env } from "../lib/env";
import { getRedis, KEYS, getGrantByRepoFullName } from "../lib/redis";
import { normalizeRepoFullName, repoIdFromFullName } from "../lib/repoId";
import { getGithubSession } from "../lib/githubSession";
import { verifyWalletMessage } from "../lib/walletSignature";
import { verifyGithubForLockLite } from "../lib/launchGate";
import { parseVestingChain } from "../lib/lockBuilder";
import { defaultVestingChain, type VestingChainKey } from "../lib/chains";
import type { Address, Hex } from "viem";
import {
  getLiteConnection,
  saveLiteConnection,
  liteStatusView,
  liteSecretFor,
  newBearerToken,
  hashBearerToken,
  newConnectionId,
  newProofNonce,
  LITE_PROOF_TTL_SEC,
  type LiteConnection,
} from "../lib/liteConnections";
import {
  LITE_PROOF_PATH,
  LITE_WORKFLOW_PATH,
  LITE_SECRET_NAME,
  buildProofFileContents,
  buildWorkflowContents,
  parseProofFile,
} from "../lib/liteFiles";
import { publicRepoReader } from "../github/repoReads";
import { ensureV3BaselineSynced } from "../lib/baselineSync";

const PRODUCTION_BRANCHES = new Set(["main", "master", "production", "prod"]);

function err(res: Response, status: number, code: string, error: string, extra?: Record<string, unknown>): void {
  res.status(status).json({ ok: false, error, code, ...(extra ?? {}) });
}

/** Session login or null. Connect/rotate/disconnect are owner ops. */
async function sessionLogin(req: Request): Promise<string | null> {
  const session = await getGithubSession(req);
  return session?.login ? session.login.toLowerCase() : null;
}

/**
 * Connect-flow identity (§2.1 + §9.3 pattern): the GitHub OAuth
 * session (website path), OR a signature from the wallet being
 * connected (agent/MCP path — the MCP transport carries no session
 * cookie). Either way the caller must ALSO commit the proof file
 * to the repo, which is the actual ownership proof; this check only
 * binds the request to the {login, wallet} pair being connected.
 */
async function connectLogin(
  req: Request,
  repoFullName: string,
  action: "connect" | "verify",
  connectionId?: string,
  walletOverride?: string,
): Promise<string | null> {
  const session = await sessionLogin(req);
  if (session) return session;
  const login = String(req.body?.githubLogin ?? "").trim().toLowerCase();
  const wallet = String(walletOverride ?? req.body?.wallet ?? "").trim().toLowerCase();
  const signature = String(req.body?.signature ?? "").trim();
  if (!login || !/^0x[a-f0-9]{40}$/.test(wallet) || !signature) return null;
  const message =
    action === "connect"
      ? `Proof of Dev Connect Lite connect: ${repoFullName} (${login})`
      : `Proof of Dev Connect Lite verify: ${repoFullName} (${connectionId ?? ""})`;
  try {
    const ok = await verifyWalletMessage(wallet as Address, message, signature as Hex);
    return ok ? login : null;
  } catch {
    return null;
  }
}

function resolveChain(req: Request): VestingChainKey {
  const raw = String(
    req.body?.chain ?? req.query["chain"] ?? defaultVestingChain(),
  ).trim();
  return parseVestingChain(raw);
}

/** Owner authorisation for rotate/disconnect (§9.3): the GitHub
 *  session for the connection's login, OR a wallet signature from
 *  the connection's wallet over the action message. */
async function authorizeOwnerAction(
  req: Request,
  conn: LiteConnection,
  action: "rotate" | "disconnect",
): Promise<boolean> {
  const login = await sessionLogin(req);
  if (login && login === conn.githubLogin.toLowerCase()) return true;
  const signature = String(req.body?.signature ?? "").trim();
  const wallet = String(req.body?.wallet ?? "").trim().toLowerCase();
  if (signature && wallet && wallet === conn.wallet.toLowerCase()) {
    const message = `Proof of Dev Connect Lite ${action}: ${conn.repoFullName} (${conn.connectionId})`;
    try {
      return await verifyWalletMessage(wallet as Address, message, signature as Hex);
    } catch {
      return false;
    }
  }
  return false;
}

export async function handleLiteConnectStart(req: Request, res: Response): Promise<void> {
  const repoRaw = String(req.body?.repo ?? req.body?.repoFullName ?? "").trim();
  if (!repoRaw.includes("/")) {
    err(res, 400, "LITE_BAD_INPUT", "repo required (owner/name)");
    return;
  }
  const repoFullName = normalizeRepoFullName(repoRaw);
  const login = await connectLogin(req, repoFullName, "connect");
  if (!login) {
    err(res, 401, "LITE_SESSION_REQUIRED", "Connect Lite setup needs your GitHub session (sign in first), or a signature from the wallet being connected over: Proof of Dev Connect Lite connect: <repo> (<githubLogin>).");
    return;
  }
  const wallet = String(req.body?.wallet ?? "").trim().toLowerCase();
  if (!/^0x[a-f0-9]{40}$/.test(wallet)) {
    err(res, 400, "LITE_BAD_INPUT", "wallet required (0x…) — the wallet linked to your GitHub login");
    return;
  }
  const credential = req.body?.credential === "bearer" ? "bearer" : "hmac";

  // Facts first (§2.2): the repo must exist, be public, and be OWNED
  // by the session login (Decision 5 — owner-only in v1).
  const reader = publicRepoReader(repoFullName);
  let info;
  try {
    info = await reader.getRepo();
  } catch {
    err(res, 404, "LITE_REPO_NOT_FOUND", `Repository ${repoFullName} could not be read from GitHub's public API — check the name (Connect Lite covers public repos).`);
    return;
  }
  if (info.private) {
    err(res, 400, "LITE_REPO_NOT_PUBLIC", `Repository ${repoFullName} is private — Connect Lite covers public repos only; private repos use the GitHub App.`);
    return;
  }
  if ((info.owner?.login ?? "").toLowerCase() !== login) {
    err(res, 403, "LITE_NOT_REPO_OWNER", `Connect Lite v1 connects repos you OWN — ${repoFullName} is owned by @${info.owner?.login ?? "unknown"}, and you are signed in as @${login}. Collaborators and org admins use the GitHub App path.`);
    return;
  }
  const productionBranch = info.default_branch ?? "";
  if (!PRODUCTION_BRANCHES.has(productionBranch)) {
    err(res, 400, "LITE_BRANCH_NOT_PRODUCTION", `Default branch "${productionBranch}" is not a production branch (main, master, production, prod) — the platform only counts production work.`);
    return;
  }

  const existing = await getLiteConnection(repoFullName);
  if (existing && existing.state !== "revoked") {
    err(res, 409, "LITE_ALREADY_CONNECTED", `${repoFullName} already has a Connect Lite connection (${existing.connectionId}, state ${existing.state}). Disconnect it first to start over.`, {
      connectionId: existing.connectionId,
      state: existing.state,
    });
    return;
  }

  // The branch head right now (§8.2/Appendix C5): the sweep base is
  // initialised here so commits between start and activation are
  // never backfilled into counting.
  let startHeadSha: string | undefined;
  try {
    const ref = await reader.getRef(`heads/${productionBranch}`);
    startHeadSha = ref?.sha?.toLowerCase();
  } catch { /* head read is best-effort; activation re-reads it */ }

  const connectionId = newConnectionId();
  const nonce = newProofNonce();
  const bearer = credential === "bearer" ? newBearerToken() : undefined;
  const now = new Date().toISOString();
  const conn: LiteConnection = {
    connectionId,
    repoId: repoIdFromFullName(repoFullName),
    repoFullName,
    githubRepoId: info.id,
    githubLogin: login,
    wallet,
    productionBranch,
    state: "pending-proof",
    credentialKind: credential,
    keyVersion: 1,
    ...(bearer ? { bearerHash: hashBearerToken(bearer) } : {}),
    proof: {
      nonce,
      filePath: LITE_PROOF_PATH,
      issuedAt: now,
      expiresAt: new Date(Date.now() + LITE_PROOF_TTL_SEC * 1000).toISOString(),
    },
    workflowPath: LITE_WORKFLOW_PATH,
    ...(startHeadSha ? { startHeadSha } : {}),
    bellCount: 0,
    droppedBells: 0,
    createdAt: now,
    updatedAt: now,
  };
  await saveLiteConnection(conn);
  await getRedis().set(KEYS.liteProofNonce(nonce), connectionId, "EX", LITE_PROOF_TTL_SEC);

  const secret = credential === "hmac" ? liteSecretFor(conn) : bearer!;
  const proofContents = buildProofFileContents({
    connectionId,
    repo: repoFullName,
    nonce,
    credentialKind: credential,
    bearerToken: bearer,
  });
  const workflowContents = buildWorkflowContents({
    connectionId,
    productionBranch,
    serverUrl: env.SERVER_URL,
    credentialKind: credential,
  });

  res.json({
    ok: true,
    connectionId,
    repo: repoFullName,
    state: conn.state,
    credential,
    // Shown exactly once. For HMAC it lives in the repo's Actions
    // secrets; the platform derives it on demand and never stores it.
    secret,
    secretName: LITE_SECRET_NAME,
    files: [
      { path: LITE_PROOF_PATH, contents: proofContents },
      { path: LITE_WORKFLOW_PATH, contents: workflowContents },
    ],
    instructions:
      `1. Add the secret: repo Settings → Secrets and variables → Actions → New repository secret, name ${LITE_SECRET_NAME}, value = the secret above.\n` +
      `2. Commit both files to the ${productionBranch} branch (the workflow file under .github/workflows/, the proof under .proofofdev/).\n` +
      `3. Call POST /api/lite/connect/verify { repo: "${repoFullName}" } — the platform reads the proof back from GitHub and activates the connection.\n` +
      `The proof expires in 24h. Committing the files is not a counted push (.proofofdev/ and .github/ paths never count).`,
    expiresAt: conn.proof.expiresAt,
  });
}

export async function handleLiteConnectVerify(req: Request, res: Response): Promise<void> {
  const repoRaw = String(req.body?.repo ?? req.body?.repoFullName ?? "").trim();
  if (!repoRaw.includes("/")) {
    err(res, 400, "LITE_BAD_INPUT", "repo required (owner/name)");
    return;
  }
  const repoFullName = normalizeRepoFullName(repoRaw);
  const conn = await getLiteConnection(repoFullName);
  if (!conn || conn.state === "revoked") {
    err(res, 404, "LITE_NO_PENDING_CONNECTION", `No pending Connect Lite connection for ${repoFullName} — start one with POST /api/lite/connect/start.`);
    return;
  }
  const login = await connectLogin(
    req,
    repoFullName,
    "verify",
    conn.connectionId,
    String(req.body?.wallet ?? conn.wallet),
  );
  if (!login) {
    err(res, 401, "LITE_SESSION_REQUIRED", "Verification needs your GitHub session, or a signature from the connection's wallet.");
    return;
  }
  if (conn.githubLogin.toLowerCase() !== login) {
    err(res, 403, "LITE_CONNECTION_MISMATCH", `This connection belongs to @${conn.githubLogin}; you are signed in as @${login}.`);
    return;
  }
  if (conn.state !== "pending-proof") {
    res.json({ ok: true, ...liteStatusView(conn), alreadyActive: conn.state === "active" });
    return;
  }
  if (Date.parse(conn.proof.expiresAt) < Date.now()) {
    err(res, 410, "LITE_PROOF_EXPIRED", "The proof nonce expired (24h) — start the connection again to get a fresh one.");
    return;
  }

  // Readback (§2.3): the proof must be ON the production branch,
  // naming THIS connection and nonce — and the repo must still be
  // the repo that was connected (Appendix C6: public, same id,
  // same owner), so a transfer mid-proof revokes the attempt.
  const reader = publicRepoReader(repoFullName);
  let info;
  try {
    info = await reader.getRepo();
  } catch {
    err(res, 502, "LITE_REPO_CHANGED", `${repoFullName} could not be read back from GitHub.`);
    return;
  }
  if (info.private || info.id !== conn.githubRepoId || (info.owner?.login ?? "").toLowerCase() !== conn.githubLogin.toLowerCase()) {
    conn.state = "revoked";
    conn.revokedAt = new Date().toISOString();
    await saveLiteConnection(conn);
    err(res, 409, "LITE_REPO_CHANGED", `${repoFullName} changed owner, visibility, or identity since connect/start — the pending connection has been revoked. Start again under the current repo.`);
    return;
  }
  const proofText = await reader.getContents(LITE_PROOF_PATH, conn.productionBranch);
  if (!proofText) {
    err(res, 404, "LITE_PROOF_NOT_FOUND", `${LITE_PROOF_PATH} was not found on the ${conn.productionBranch} branch of ${repoFullName} — commit the generated proof file to ${conn.productionBranch} (the production branch), then verify again.`, {
      hint: `Expected at https://github.com/${repoFullName}/blob/${conn.productionBranch}/${LITE_PROOF_PATH}`,
    });
    return;
  }
  const proof = parseProofFile(proofText);
  if (
    !proof ||
    proof.connectionId !== conn.connectionId ||
    proof.nonce !== conn.proof.nonce ||
    proof.repo.toLowerCase() !== repoFullName.toLowerCase()
  ) {
    err(res, 400, "LITE_PROOF_MISMATCH", "The committed proof file does not match this connection (connectionId / nonce / repo) — commit the exact file connect/start generated.");
    return;
  }

  // Activate: the sweep base starts at the CURRENT head (§8.2).
  try {
    const ref = await reader.getRef(`heads/${conn.productionBranch}`);
    const head = ref?.sha?.toLowerCase();
    if (head) {
      conn.startHeadSha = conn.startHeadSha ?? head;
      conn.lastSweepHeadSha = head;
      conn.proof.proofCommitSha = head;
    }
  } catch { /* best-effort; the first sweep pass initialises */ }
  conn.state = "active";
  conn.proof.verifiedAt = new Date().toISOString();
  await saveLiteConnection(conn);
  await getRedis().del(KEYS.liteProofNonce(proof.nonce));

  res.json({
    ok: true,
    ...liteStatusView(conn),
    next: `Connected. Verify the pair for locks with POST /api/lite/verify { githubLogin: "${conn.githubLogin}", repo: "${repoFullName}", wallet: "${conn.wallet}" }, then prepare-lock as usual.`,
  });
}

export async function handleLiteVerify(req: Request, res: Response): Promise<void> {
  const githubLogin = String(req.body?.githubLogin ?? "").trim();
  const repo = String(req.body?.repo ?? req.body?.repoFullName ?? "").trim();
  const wallet = String(req.body?.wallet ?? "").trim();
  const chain = resolveChain(req);
  const outcome = await verifyGithubForLockLite({ githubLogin, repo, wallet, chain });
  if (!outcome.ok) {
    res.status(403).json({ ok: false, error: outcome.error, code: outcome.code });
    return;
  }
  // §41 baseline auto-sync: lite verify is the pre-broadcast
  // touchpoint for lite-path locks — catch the V3 escrow's
  // knownPushCount up with the backend repo counter before any
  // lock is signed (prepare-lock re-runs it, idempotently).
  const baselineSync = await ensureV3BaselineSynced({
    chain,
    repoFullName: outcome.claims.repo,
  });
  res.json({
    ok: true,
    verified: true,
    via: "lite",
    purpose: "lock",
    verificationToken: outcome.token,
    token: outcome.token,
    expiresAt: outcome.expiresAt,
    repo: outcome.claims.repo,
    wallet: outcome.claims.wallet,
    githubLogin: outcome.claims.githubLogin,
    connectionId: outcome.claims.connectionId,
    ...(baselineSync.applied ? { baselineSync } : {}),
    note: "This token prepares and confirms LOCKS only. Launches still require the GitHub App verification (POST /api/launch/verify-github).",
  });
}

export async function handleLiteStatus(req: Request, res: Response): Promise<void> {
  const repoRaw = String(req.query["repo"] ?? "").trim();
  if (!repoRaw.includes("/")) {
    err(res, 400, "LITE_BAD_INPUT", "repo query param required (owner/name)");
    return;
  }
  const repoFullName = normalizeRepoFullName(repoRaw);
  const conn = await getLiteConnection(repoFullName);
  if (!conn) {
    res.json({ ok: true, repo: repoFullName, connected: false });
    return;
  }
  const grant = await getGrantByRepoFullName(repoFullName);
  res.json({
    ok: true,
    ...liteStatusView(conn),
    grantVia: grant?.connectionVia ?? (grant ? "app" : undefined),
  });
}

export async function handleLiteRotate(req: Request, res: Response): Promise<void> {
  const repoRaw = String(req.body?.repo ?? req.body?.repoFullName ?? "").trim();
  if (!repoRaw.includes("/")) {
    err(res, 400, "LITE_BAD_INPUT", "repo required (owner/name)");
    return;
  }
  const repoFullName = normalizeRepoFullName(repoRaw);
  const conn = await getLiteConnection(repoFullName);
  if (!conn || conn.state === "revoked") {
    err(res, 404, "LITE_NOT_CONNECTED", `No live Connect Lite connection for ${repoFullName}.`);
    return;
  }
  if (!(await authorizeOwnerAction(req, conn, "rotate"))) {
    err(res, 403, "LITE_NOT_AUTHORIZED", "Rotation needs the GitHub session for the repo owner, or a signature from the connection's wallet.");
    return;
  }
  conn.keyVersion += 1;
  conn.rotatedAt = new Date().toISOString();
  let bearer: string | undefined;
  if (conn.credentialKind === "bearer") {
    bearer = newBearerToken();
    conn.bearerHash = hashBearerToken(bearer);
  }
  await saveLiteConnection(conn);
  const secret = conn.credentialKind === "hmac" ? liteSecretFor(conn) : bearer!;
  res.json({
    ok: true,
    connectionId: conn.connectionId,
    keyVersion: conn.keyVersion,
    secret,
    secretName: LITE_SECRET_NAME,
    note: "Update the repo's Actions secret now. The previous HMAC version keeps working for 24h; a rotated bearer replaces the old one immediately — re-commit the proof file if you use the bearer fallback.",
  });
}

export async function handleLiteDisconnect(req: Request, res: Response): Promise<void> {
  const repoRaw = String(req.body?.repo ?? req.body?.repoFullName ?? "").trim();
  if (!repoRaw.includes("/")) {
    err(res, 400, "LITE_BAD_INPUT", "repo required (owner/name)");
    return;
  }
  const repoFullName = normalizeRepoFullName(repoRaw);
  const conn = await getLiteConnection(repoFullName);
  if (!conn) {
    err(res, 404, "LITE_NOT_CONNECTED", `No Connect Lite connection for ${repoFullName}.`);
    return;
  }
  if (conn.state === "revoked") {
    res.json({ ok: true, ...liteStatusView(conn), alreadyRevoked: true });
    return;
  }
  if (!(await authorizeOwnerAction(req, conn, "disconnect"))) {
    err(res, 403, "LITE_NOT_AUTHORIZED", "Disconnect needs the GitHub session for the repo owner, or a signature from the connection's wallet.");
    return;
  }
  conn.state = "revoked";
  conn.revokedAt = new Date().toISOString();
  await saveLiteConnection(conn);
  res.json({
    ok: true,
    ...liteStatusView(conn),
    note: "Connection revoked. Existing grants keep their recorded state; no further lite events will be evaluated for this repo. The workflow and proof files can be deleted from the repo.",
  });
}

