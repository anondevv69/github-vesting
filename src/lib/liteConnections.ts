/**
 * Connect Lite — connection record store (design §9).
 *
 * A LiteConnection binds one public repo to the login + wallet that
 * proved ownership of it (proof nonce committed to the repo's
 * production branch). It is the lite path's replacement for the
 * GitHub App installation: it delivers no events itself (the
 * doorbell workflow + reconciliation sweep do that) — it is the
 * recorded, revocable fact that this repo speaks to the platform
 * through Connect Lite.
 *
 * Credential storage (§9.3): HMAC keys are DERIVED from
 * SESSION_SECRET on demand and never stored; bearer tokens are
 * stored only as their sha256 hash.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";
import { getRedis, KEYS } from "./redis";
import { env } from "./env";
import { normalizeRepoFullName } from "./repoId";

export type LiteConnectionState = "pending-proof" | "active" | "stale" | "revoked";

export type LiteStaleReason =
  | "bell-silence"
  | "proof-missing"
  | "repo-renamed"
  | "branch-renamed"
  | "repo-unreachable";

export type LiteConnection = {
  connectionId: string; // "ltc_" + 24 hex chars
  repoFullName: string; // lowercase owner/name at connect time
  githubRepoId: number; // numeric GitHub repo id — survives renames
  repoId: string; // platform repoId (repoIdFromFullName)
  githubLogin: string; // repo owner, lowercase
  wallet: string; // lock wallet, lowercase
  credentialKind: "hmac" | "bearer";
  keyVersion: number; // HMAC derivation version (§9.3)
  bearerHash?: string; // sha256 hex — bearer kind only
  proof: {
    nonce: string; // 32 hex chars, single-use
    filePath: ".proofofdev/connect.json";
    issuedAt: string; // ISO
    expiresAt: string; // issuedAt + 24h
    verifiedAt?: string;
    proofCommitSha?: string; // branch head the readback resolved at
  };
  workflowPath: ".github/workflows/proofofdev.yml";
  productionBranch: string;
  state: LiteConnectionState;
  staleReason?: LiteStaleReason;
  /** Production head at connect/start (§2.2) — the sweep's initial base. */
  startHeadSha?: string;
  /** App installation also present (§4.6 dual delivery). */
  dualDelivery?: boolean;
  lastBellAt?: string;
  lastBellRunId?: number;
  /** Free-text health note from the latest sweep (e.g. a rewrite). */
  lastSweepNote?: string;
  lastVerifiedEventSha?: string;
  lastSweepAt?: string;
  lastSweepHeadSha?: string;
  /** Consecutive sweeps that found the proof file missing (§8.4). */
  proofMissingSweeps?: number;
  /** Consecutive sweeps that could not reach the repo (§8.4). */
  unreachableSweeps?: number;
  bellCount: number;
  droppedBells: number; // rate-limited bells (§3.4) — a health signal
  createdAt: string;
  updatedAt: string;
  rotatedAt?: string;
  revokedAt?: string;
};

export const LITE_PROOF_TTL_SEC = 24 * 3600;

export function newConnectionId(): string {
  return `ltc_${randomBytes(12).toString("hex")}`;
}

export function newProofNonce(): string {
  return randomBytes(16).toString("hex");
}

export async function saveLiteConnection(conn: LiteConnection): Promise<void> {
  const redis = getRedis();
  const updated: LiteConnection = { ...conn, updatedAt: new Date().toISOString() };
  await redis.set(KEYS.liteConnection(updated.repoFullName), JSON.stringify(updated));
  await redis.set(KEYS.liteConnectionById(updated.connectionId), updated.repoFullName.toLowerCase());
  await redis.sadd(KEYS.liteConnectionIndex(), updated.repoFullName.toLowerCase());
}

export async function getLiteConnection(
  repoFullName: string,
): Promise<LiteConnection | null> {
  const raw = await getRedis().get(
    KEYS.liteConnection(normalizeRepoFullName(repoFullName)),
  );
  if (!raw) return null;
  try {
    return JSON.parse(raw) as LiteConnection;
  } catch {
    return null;
  }
}

export async function getLiteConnectionById(
  connectionId: string,
): Promise<LiteConnection | null> {
  const repo = await getRedis().get(KEYS.liteConnectionById(connectionId));
  if (!repo) return null;
  return getLiteConnection(repo);
}

export async function listLiteConnections(): Promise<LiteConnection[]> {
  const repos = await getRedis().smembers(KEYS.liteConnectionIndex());
  const out: LiteConnection[] = [];
  for (const repo of repos) {
    const conn = await getLiteConnection(repo);
    if (conn) out.push(conn);
  }
  return out;
}

/** Re-key a connection after a repo rename (§9.4): the record's
 *  storage key is the repo name itself, so a rename moves it. */
export async function rekeyLiteConnection(
  conn: LiteConnection,
  newRepoFullName: string,
): Promise<LiteConnection> {
  const redis = getRedis();
  const oldKey = KEYS.liteConnection(conn.repoFullName);
  const moved: LiteConnection = {
    ...conn,
    repoFullName: normalizeRepoFullName(newRepoFullName).toLowerCase(),
    updatedAt: new Date().toISOString(),
  };
  await redis.set(KEYS.liteConnection(moved.repoFullName), JSON.stringify(moved));
  await redis.del(oldKey);
  await redis.srem(KEYS.liteConnectionIndex(), conn.repoFullName.toLowerCase());
  await redis.sadd(KEYS.liteConnectionIndex(), moved.repoFullName.toLowerCase());
  await redis.set(KEYS.liteConnectionById(moved.connectionId), moved.repoFullName);
  return moved;
}

// ─── Credentials (§9.3) ──────────────────────────────────────────────────────

/** Derive the HMAC key for a connection + version. Never stored. */
export function deriveLiteHmacKey(connectionId: string, keyVersion: number): string {
  return createHmac("sha256", env.SESSION_SECRET)
    .update(`lite-bell:${connectionId}:v${keyVersion}`)
    .digest("hex");
}

/** The shown-once secret handed to the developer at start/rotate.
 *  It IS the derived key (hex), used verbatim as the HMAC key by the
 *  workflow (`openssl dgst -hmac "$SECRET"`) and by the verifier. */
export function liteSecretFor(conn: LiteConnection): string {
  return deriveLiteHmacKey(conn.connectionId, conn.keyVersion);
}

export function newBearerToken(): string {
  return `pod_lite_${randomBytes(24).toString("hex")}`;
}

export function hashBearerToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/**
 * Verify a bell's credential for this connection. HMAC: the
 * signature is checked against the current key version, and — for
 * 24h after a rotation — the previous version (§9.3). Bearer: the
 * presented token's sha256 must equal the stored hash.
 */
export function verifyBellCredential(
  conn: LiteConnection,
  args: { rawBody: Buffer; signatureHeader?: string; bearerToken?: string },
): boolean {
  if (conn.credentialKind === "bearer") {
    if (!args.bearerToken || !conn.bearerHash) return false;
    return safeEqualHex(hashBearerToken(args.bearerToken), conn.bearerHash);
  }
  const sig = (args.signatureHeader ?? "").replace(/^sha256=/, "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sig)) return false;
  const versions = [conn.keyVersion];
  if (conn.rotatedAt && Date.now() - Date.parse(conn.rotatedAt) < 24 * 3600_000) {
    versions.push(conn.keyVersion - 1);
  }
  for (const v of versions) {
    if (v < 1) continue;
    const key = Buffer.from(deriveLiteHmacKey(conn.connectionId, v), "utf8");
    const expected = createHmac("sha256", key).update(args.rawBody).digest("hex");
    if (safeEqualHex(expected, sig)) return true;
  }
  return false;
}

/** The public face of a connection (§11.3) — what status surfaces show. */
export function liteStatusView(conn: LiteConnection): Record<string, unknown> {
  return {
    connectionId: conn.connectionId,
    repo: conn.repoFullName,
    state: conn.state,
    ...(conn.staleReason ? { staleReason: conn.staleReason } : {}),
    credentialKind: conn.credentialKind,
    productionBranch: conn.productionBranch,
    ...(conn.lastBellAt ? { lastBellAt: conn.lastBellAt } : {}),
    ...(conn.lastVerifiedEventSha
      ? { lastVerifiedEventSha: conn.lastVerifiedEventSha }
      : {}),
    ...(conn.lastSweepAt ? { lastSweepAt: conn.lastSweepAt } : {}),
    bellCount: conn.bellCount,
    droppedBells: conn.droppedBells,
    ...(conn.dualDelivery ? { dualDelivery: true } : {}),
  };
}
