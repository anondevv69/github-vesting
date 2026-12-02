/**
 * §41 — V3 baseline auto-sync (Gregory ordered 2026-12-02).
 *
 * THE BUG (three strikes, all documented in the report): a
 * GitEscrowV3 grant's startPushCount is stamped on-chain from the
 * escrow's knownPushCount for the repo (GitEscrowV3.lock). The
 * counted-push path advances knownPushCount only as a best-effort
 * side effect of counting (reportCount obligation / release-carried
 * totals — and only when the repo already carries a V3 grant). A
 * repo whose backend counter ran ahead — pushes counted under a
 * legacy grant, or before any V3 grant existed — therefore stamps
 * a new V3 lock's baseline BELOW the true count, and the grant
 * over-vests: milestones earned = repoTotal − startPushCount.
 *   §33: pod-money-test needed a manual oracle reportCount pre-sync.
 *   §34: Gregory's own V3 POD lock needed the same manual sync.
 *   §37.6: a releases-mode grant stamped 0 against a counter of 3
 *          and its FIRST counted release completed the whole grant.
 *
 * THE FIX: no operator step, ever. Every path that leads to a V3
 * lock calls ensureV3BaselineSynced BEFORE the lock transaction is
 * signed/broadcast (prepare-lock — which the agent one-shot and the
 * MCP share — plus both verification-token issuers, verify-github
 * and lite verify, which are the pre-broadcast touchpoints for the
 * web flows), and registration re-checks + heals after the lock
 * lands. The sync reads the backend repo counter and the escrow's
 * knownPushCount; when known lags, the backend's own oracle signer
 * calls reportCount(counter) — the same machinery the counted-push
 * path uses (src/oracle/releaseOracle.ts).
 *
 * CONTRACT FACTS relied on (contracts/GitEscrowV3.sol):
 *   - reportCount is oracle-only and MONOTONE (line ~340): a total
 *     at or below the current known total is a silent no-op — it
 *     never reverts and never regresses the counter. Duplicate or
 *     racing syncs are therefore harmless on-chain; the read-first
 *     check exists to avoid wasting oracle gas on a no-op send.
 *   - lock() stamps startPushCount = knownPushCount[repoId] at the
 *     moment the lock transaction executes (line ~180).
 *
 * RACE SAFETY: calls for the same repo are serialised in-process
 * (a promise chain per repo), and the read-check-send sequence
 * inside the critical section means a second caller observes the
 * first caller's result instead of sending a duplicate. A push
 * counting mid-flow only ever moves the counter (and, via the
 * counted-push path, knownPushCount) forward — the stamp a lock
 * takes is knownPushCount at ITS execution time, which the
 * confirm-time verification in register.ts then judges.
 *
 * This module NEVER throws: a failed sync returns a reason and the
 * caller's flow continues (prepare stays build-only; registration
 * still records the grant) — the confirm-time baseline assessment
 * is the loud backstop, not a silent sync.
 */

import {
  createPublicClient,
  createWalletClient,
  http,
  parseAbi,
  type Address,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { env } from "./env";
import {
  escrowVersionOf,
  getVestingChainConfig,
  type VestingChainKey,
} from "./chains";
import { getRedis, KEYS } from "./redis";
import { repoPushTotal } from "./grantsHelper";
import {
  normalizeRepo,
  repoIdFromPlatform,
  repoIdToBytes32,
  type RepoPlatform,
} from "./repoId";
import { BUILDER_DATA_SUFFIX } from "./builderCode";

const V3_SYNC_ABI = parseAbi([
  "function knownPushCount(bytes32 repoId) view returns (uint256)",
  "function reportCount(bytes32 repoId, uint256 totalVerifiedPushes) external",
]);

export type BaselineSyncResult = {
  /** True when the chain's configured escrow is GitEscrowV3 and the
   *  sync logic ran (read, and send when needed). False when the
   *  sync does not apply (non-V3 escrow) or could not run — see
   *  `reason`. */
  applied: boolean;
  /** A reportCount transaction was actually sent by this call. */
  synced: boolean;
  /** The backend repo counter observed at sync time. */
  counter: number | null;
  /** Escrow knownPushCount before / after this call. */
  knownBefore: number | null;
  knownAfter: number | null;
  txHash?: string;
  reason?: string;
};

const NOT_APPLIED: BaselineSyncResult = {
  applied: false,
  synced: false,
  counter: null,
  knownBefore: null,
  knownAfter: null,
};

/**
 * Grace window for the confirm-time comparison (seconds). The
 * multi-lock design accepts a seconds-wide residual window between
 * a push counting and its reportCount landing; a deficit caused
 * only by pushes counted inside this window before the lock is
 * that accepted race, not the stale-baseline bug (whose lagging
 * pushes are hours to days old in every observed strike).
 */
export const BASELINE_LOCK_GRACE_SEC = 120;

function oracleClients(chain: VestingChainKey) {
  const account = privateKeyToAccount(env.ORACLE_PRIVATE_KEY as `0x${string}`);
  const cfg = getVestingChainConfig(chain);
  const publicClient = createPublicClient({ chain: cfg.chain, transport: http(cfg.rpcUrl) });
  const walletClient = createWalletClient({
    account,
    chain: cfg.chain,
    transport: http(cfg.rpcUrl),
    dataSuffix: BUILDER_DATA_SUFFIX,
  });
  return { publicClient, walletClient, account, cfg };
}

const inFlight = new Map<string, Promise<BaselineSyncResult>>();

/**
 * Guarantee the chain escrow's knownPushCount has caught up with
 * the backend's repo counter before a V3 lock is prepared/signed.
 * Idempotent; serialised per repo in-process; never throws.
 */
export function ensureV3BaselineSynced(args: {
  chain: VestingChainKey;
  repoFullName: string;
  platform?: RepoPlatform;
}): Promise<BaselineSyncResult> {
  const platform = args.platform ?? "github";
  const key = `${args.chain}:${platform}:${normalizeRepo(args.repoFullName, platform).toLowerCase()}`;
  const existing = inFlight.get(key);
  if (existing) return existing;
  const p = (async () => {
    try {
      return await runBaselineSync(args.chain, args.repoFullName, platform);
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, p);
  return p;
}

async function runBaselineSync(
  chain: VestingChainKey,
  repoFullName: string,
  platform: RepoPlatform,
): Promise<BaselineSyncResult> {
  try {
    const cfg = getVestingChainConfig(chain);
    const escrow = cfg.escrowAddress;
    if (!escrow) {
      return { ...NOT_APPLIED, reason: `no escrow configured for ${chain}` };
    }
    if (escrowVersionOf(chain, escrow) !== 3) {
      return { ...NOT_APPLIED, reason: "configured escrow is not GitEscrowV3" };
    }

    const repoId = repoIdFromPlatform(platform, repoFullName);
    const counter = await repoPushTotal(repoId);
    const { publicClient, walletClient, account } = oracleClients(chain);
    const repoIdBytes = repoIdToBytes32(repoId);

    const knownBefore = Number(
      await publicClient.readContract({
        address: escrow as Address,
        abi: V3_SYNC_ABI,
        functionName: "knownPushCount",
        args: [repoIdBytes],
      }),
    );

    if (knownBefore >= counter) {
      return {
        applied: true,
        synced: false,
        counter,
        knownBefore,
        knownAfter: knownBefore,
        reason:
          knownBefore === counter
            ? "already in sync"
            : "escrow counter ahead of backend counter (safe direction)",
      };
    }

    const hash = await walletClient.writeContract({
      address: escrow as Address,
      abi: V3_SYNC_ABI,
      functionName: "reportCount",
      args: [repoIdBytes, BigInt(counter)],
      account,
    });
    await publicClient.waitForTransactionReceipt({ hash });
    const knownAfter = Number(
      await publicClient.readContract({
        address: escrow as Address,
        abi: V3_SYNC_ABI,
        functionName: "knownPushCount",
        args: [repoIdBytes],
      }),
    );
    console.log(
      `[baselineSync] reportCount(${repoFullName}, ${counter}) → V3 escrow (tx: ${hash}); known ${knownBefore} → ${knownAfter}`,
    );
    return {
      applied: true,
      synced: true,
      counter,
      knownBefore,
      knownAfter,
      txHash: hash,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[baselineSync] sync failed for ${repoFullName}: ${msg}`);
    return { ...NOT_APPLIED, reason: msg };
  }
}

/**
 * The repo counter AS IT STOOD when a lock transaction landed:
 * counted (accepted) push-log entries timestamped at or before
 * `lockTimestampSec − BASELINE_LOCK_GRACE_SEC`. The grace excludes
 * the design's accepted seconds-wide race (a push whose count and
 * whose reportCount straddle the lock) from the comparison; the
 * stale-baseline bug's lagging pushes are far older.
 *
 * The push log is capped (the newest 200 entries are retained), so
 * on a hyperactive repo this count can UNDERSTATE the true counter
 * at lock time — which can only suppress a warning, never
 * fabricate one.
 */
export async function counterAtLockTime(
  repoId: string,
  lockTimestampSec: number,
): Promise<number> {
  const redis = getRedis();
  const raw = await redis.lrange(KEYS.pushLog(repoId), 0, -1);
  const cutoffMs = (lockTimestampSec - BASELINE_LOCK_GRACE_SEC) * 1000;
  let n = 0;
  for (const entry of raw) {
    try {
      const e = JSON.parse(entry) as { ts?: unknown; accepted?: unknown };
      if (e.accepted === true && typeof e.ts === "number" && e.ts <= cutoffMs) n++;
    } catch {
      // A malformed log entry is not evidence of a counted push.
    }
  }
  return n;
}

export type BaselineAssessment = {
  verdict: "exact" | "ahead" | "behind";
  note?: string;
  warning?: string;
};

/**
 * Judge a V3 grant's stamped baseline against the repo counter at
 * lock time (§41 confirm-time verification):
 *   stamp == counterAtLock → exact.
 *   stamp >  counterAtLock → ahead: the safe direction — pushes
 *     counted around the lock are excluded from this grant. A push
 *     counted between prepare and lock whose report landed first
 *     lands here. Informational only.
 *   stamp <  counterAtLock → behind: the §33/§34/§37.6 bug — the
 *     grant will over-vest. Surfaced loudly (grant record +
 *     registration/confirm responses), never silently.
 */
export function assessV3Baseline(
  repoFullName: string,
  startPushCount: number,
  counterAtLock: number,
): BaselineAssessment {
  if (startPushCount < counterAtLock) {
    return {
      verdict: "behind",
      warning:
        `V3 baseline warning for ${repoFullName}: the lock stamped startPushCount ${startPushCount}, ` +
        `BELOW the repo's counted total at lock time (${counterAtLock}). This grant will over-vest — ` +
        `up to ${counterAtLock - startPushCount} already-counted push(es) will pay milestones again. ` +
        `The prepare-time baseline auto-sync should have prevented this; investigate the oracle reportCount path.`,
    };
  }
  if (startPushCount > counterAtLock) {
    return {
      verdict: "ahead",
      note:
        `Baseline note for ${repoFullName}: the lock stamped startPushCount ${startPushCount}, ahead of the ` +
        `counted total at lock time (${counterAtLock}) — the safe direction: pushes counted around the lock ` +
        `(including any counted between prepare and lock whose report landed first) are excluded from this grant.`,
    };
  }
  return {
    verdict: "exact",
    note: `Baseline for ${repoFullName}: startPushCount ${startPushCount} equals the counted total at lock time.`,
  };
}
