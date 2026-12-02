/**
 * GET /api/launch/directory — the public Launches directory (§42).
 *
 * One entry per token that was actually LAUNCHED and then locked on
 * this platform. A token earns its entry from evidence, never from a
 * curated list:
 *
 *   1. The platform holds at least one grant for the token against a
 *      repo (the lock half of a launch).
 *   2. The token resolves to a real pool on the Bankr v4 factory for
 *      its chain, with a non-empty creator fee bucket — the same
 *      launch-use read launch recognition relies on
 *      (readLaunchFeeRecipients). A token with no factory pool is not
 *      a launch on this launchpad, whatever grants reference it, and
 *      is withheld: test tokens and plain lock-only tokens never list.
 *
 * Token name / symbol / decimals are read from the token contract at
 * request time. The dev's X handle is the repo owner's GitHub profile
 * twitter_username, read from the GitHub API and cached for an hour;
 * when the profile lists none, the field is null and the site omits
 * the element — a handle is never guessed or self-asserted here.
 * Market data is NOT served by this endpoint: the site reads
 * DexScreener directly at page-read time, so the number a visitor
 * sees is never a stored or stale figure.
 *
 * Lock progress aggregates the repo's ACTIVE grants for the token
 * (milestones completed of total milestones), with every grant's own
 * progress carried in the entry for inspection.
 */

import type { Request, Response } from "express";
import { createPublicClient, http, parseAbi, type Address } from "viem";
import { listAllGrants, listGrantsForRepo, type GrantRecord } from "../lib/redis";
import { buildGrantEntries, formatTokenAmount, repoPushTotal } from "../lib/grantsHelper";
import { readLaunchFeeRecipients } from "../lib/launchRecognition";
import { getVestingChainConfig, type VestingChainKey } from "../lib/chains";
import { splitRepo } from "../lib/repoId";

const ERC20_METADATA_ABI = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
]);

// The directory is a discovery surface hit by every site visitor; the
// assembled payload is cached briefly so a burst of page loads does
// not repeat the factory and token reads. 60s is short enough that a
// new launch or a counted push shows up within a minute.
const DIRECTORY_TTL_MS = 60_000;
let directoryCache: { at: number; payload: unknown } | null = null;

// GitHub profile lookups are cached for an hour per owner: handles
// change rarely, and the unauthenticated GitHub rate budget is shared.
const X_TTL_MS = 60 * 60_000;
const xCache = new Map<string, { at: number; handle: string | null }>();

async function fetchGithubTwitterUsername(owner: string): Promise<string | null> {
  const key = owner.toLowerCase();
  const hit = xCache.get(key);
  if (hit && Date.now() - hit.at < X_TTL_MS) return hit.handle;
  let handle: string | null = null;
  try {
    const res = await fetch(`https://api.github.com/users/${encodeURIComponent(owner)}`, {
      headers: {
        "User-Agent": "proofofdev-directory",
        Accept: "application/vnd.github+json",
      },
      signal: AbortSignal.timeout(5_000),
    });
    if (res.ok) {
      const profile = (await res.json()) as { twitter_username?: unknown };
      const raw = typeof profile.twitter_username === "string" ? profile.twitter_username.trim() : "";
      handle = raw ? raw.replace(/^@/, "") : null;
    }
  } catch {
    handle = null;
  }
  xCache.set(key, { at: Date.now(), handle });
  return handle;
}

async function readTokenMetadata(chain: VestingChainKey, token: string) {
  const cfg = getVestingChainConfig(chain);
  const client = createPublicClient({ chain: cfg.chain, transport: http(cfg.rpcUrl) });
  const address = token as Address;
  const [name, symbol, decimals] = await Promise.all([
    client.readContract({ address, abi: ERC20_METADATA_ABI, functionName: "name" }),
    client.readContract({ address, abi: ERC20_METADATA_ABI, functionName: "symbol" }),
    client.readContract({ address, abi: ERC20_METADATA_ABI, functionName: "decimals" }),
  ]);
  return { name, symbol, decimals };
}

type DirectoryGrant = {
  grantId: string | null;
  escrowVersion: number | null;
  status: GrantRecord["status"];
  countMode: "pushes" | "releases";
  counted: number;
  totalPushesRequired: number;
  milestonesCompleted: number;
  totalMilestones: number;
  progressPct: number;
  totalLocked: string;
  totalLockedFormatted: string;
  createdAt: string;
};

async function buildDirectory() {
  const all = await listAllGrants();

  // Distinct repos first, then the repo's own grant list (the same
  // records the lock page serves), grouped by token.
  const repoIds = [...new Set(all.map((g) => g.repoId))];
  const groups = new Map<
    string,
    { chain: VestingChainKey; token: string; repoFullName: string; platform: GrantRecord["platform"]; repoId: string; grants: GrantRecord[] }
  >();
  for (const repoId of repoIds) {
    const repoGrants = await listGrantsForRepo(repoId);
    const byKey = new Map<string, GrantRecord>();
    for (const g of repoGrants) {
      const key = g.grantId ?? g.repoFullName;
      const prev = byKey.get(key);
      if (!prev || g.updatedAt > prev.updatedAt) byKey.set(key, g);
    }
    for (const g of byKey.values()) {
      if (g.status === "cancelled") continue;
      const groupKey = `${g.chain}:${g.token.toLowerCase()}:${g.repoFullName.toLowerCase()}`;
      const group = groups.get(groupKey) ?? {
        chain: g.chain as VestingChainKey,
        token: g.token,
        repoFullName: g.repoFullName,
        platform: g.platform ?? "github",
        repoId: g.repoId,
        grants: [],
      };
      group.grants.push(g);
      groups.set(groupKey, group);
    }
  }

  const launches = [];
  for (const group of groups.values()) {
    // Launch evidence: a real Bankr factory pool with a creator fee
    // bucket. Null means NOT a launch on this launchpad — withheld.
    const feeRecipients = await readLaunchFeeRecipients(group.chain, group.token);
    if (!feeRecipients) continue;

    let metadata: { name: string; symbol: string; decimals: number };
    try {
      metadata = await readTokenMetadata(group.chain, group.token);
    } catch (err) {
      console.error("[launch-directory] token metadata read failed", group.token, err);
      continue;
    }

    const entries = await buildGrantEntries(group.repoId, group.grants);
    const grants: DirectoryGrant[] = group.grants.map((g, i) => {
      const progress = entries[i]?.progress;
      return {
        grantId: g.grantId ?? null,
        escrowVersion: g.escrowVersion ?? null,
        status: g.status,
        countMode: g.countMode ?? "pushes",
        counted: progress?.verifiedPushCount ?? g.verifiedPushCount,
        totalPushesRequired: g.totalPushesRequired,
        milestonesCompleted: progress?.milestonesCompleted ?? g.lastPaidMilestone,
        totalMilestones: progress?.totalMilestones ?? Math.floor(g.totalPushesRequired / g.pushesPerMilestone),
        progressPct: progress?.progressPct ?? 0,
        totalLocked: g.totalLocked,
        totalLockedFormatted: formatTokenAmount(g.totalLocked),
        createdAt: g.createdAt,
      };
    });

    const active = grants.filter((g) => g.status === "active");
    const aggregateOf = (list: DirectoryGrant[]) => ({
      counted: list.reduce((acc, g) => acc + g.counted, 0),
      totalPushesRequired: list.reduce((acc, g) => acc + g.totalPushesRequired, 0),
      milestonesCompleted: list.reduce((acc, g) => acc + g.milestonesCompleted, 0),
      totalMilestones: list.reduce((acc, g) => acc + g.totalMilestones, 0),
      activeGrants: list.length,
    });

    const [owner] = splitRepo(group.repoFullName, group.platform);
    const isGithub = group.platform === "github";
    const cfg = getVestingChainConfig(group.chain);
    const explorerBase = cfg.chain.blockExplorers?.default.url.replace(/\/$/, "");

    launches.push({
      token: group.token,
      tokenName: metadata.name,
      tokenSymbol: metadata.symbol,
      tokenDecimals: metadata.decimals,
      chain: group.chain,
      chainId: cfg.chainId,
      explorerTokenUrl: explorerBase ? `${explorerBase}/token/${group.token}` : null,
      repoFullName: group.repoFullName,
      repoUrl: isGithub ? `https://github.com/${group.repoFullName}` : null,
      githubOwner: isGithub ? owner : null,
      devX: isGithub ? await fetchGithubTwitterUsername(owner) : null,
      launchVerified: group.grants.some((g) => g.launchVerified === true),
      feeRecipients,
      repoPushCount: await repoPushTotal(group.repoId),
      progress: aggregateOf(active),
      grants,
      createdAt: group.grants.reduce(
        (earliest, g) => (g.createdAt < earliest ? g.createdAt : earliest),
        group.grants[0]!.createdAt,
      ),
    });
  }

  launches.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { ok: true, count: launches.length, launches };
}

export async function handleLaunchDirectory(_req: Request, res: Response): Promise<void> {
  if (directoryCache && Date.now() - directoryCache.at < DIRECTORY_TTL_MS) {
    res.json(directoryCache.payload);
    return;
  }
  try {
    const payload = await buildDirectory();
    directoryCache = { at: Date.now(), payload };
    res.json(payload);
  } catch (err) {
    console.error("[launch-directory]", err);
    res.status(500).json({ ok: false, error: "Failed to load launch directory" });
  }
}
