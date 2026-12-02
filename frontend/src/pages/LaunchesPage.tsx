import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { VestingNav } from "../components/VestingNav";
import { VestingFooter } from "../components/VestingFooter";
import { shortAddr } from "../lib/format";
import { lockPathFromRepo } from "../lib/repoId";

const API_BASE = import.meta.env.VITE_API_URL ?? "http://localhost:3000";

type DirectoryGrant = {
  grantId: string | null;
  escrowVersion: number | null;
  status: string;
  countMode: "pushes" | "releases";
  counted: number;
  totalPushesRequired: number;
  milestonesCompleted: number;
  totalMilestones: number;
  progressPct: number;
  totalLockedFormatted: string;
  createdAt: string;
};

type DirectoryLaunch = {
  token: string;
  tokenName: string;
  tokenSymbol: string;
  chain: string;
  explorerTokenUrl: string | null;
  repoFullName: string;
  repoUrl: string | null;
  githubOwner: string | null;
  devX: string | null;
  feeRecipients: { recipient: string; shareBps: number }[];
  repoPushCount: number;
  progress: {
    counted: number;
    totalPushesRequired: number;
    milestonesCompleted: number;
    totalMilestones: number;
    activeGrants: number;
  };
  grants: DirectoryGrant[];
  createdAt: string;
};

type DexPair = {
  chainId?: string;
  marketCap?: number | null;
  fdv?: number | null;
  liquidity?: { usd?: number | null } | null;
};

/** Market cap from DexScreener at read time: the most liquid pair for
 *  the token on its own chain. Null when DexScreener has no usable
 *  pair, in which case the card shows a plain dash. */
async function fetchMarketCap(launch: DirectoryLaunch): Promise<number | null> {
  try {
    const res = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${launch.token}`);
    if (!res.ok) return null;
    const data = (await res.json()) as { pairs?: DexPair[] | null };
    const pairs = (data.pairs ?? []).filter((p) => p.chainId === launch.chain);
    if (pairs.length === 0) return null;
    pairs.sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0));
    const best = pairs[0]!;
    return best.marketCap ?? best.fdv ?? null;
  } catch {
    return null;
  }
}

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

function chainLabel(chain: string): string {
  if (chain === "base") return "Base";
  if (chain === "base-sepolia") return "Base Sepolia";
  if (chain === "robinhood") return "Robinhood Chain";
  return chain;
}

function LaunchCard({ launch }: { launch: DirectoryLaunch }) {
  const [marketCap, setMarketCap] = useState<number | null | undefined>(undefined);

  useEffect(() => {
    let live = true;
    void fetchMarketCap(launch).then((v) => {
      if (live) setMarketCap(v);
    });
    return () => {
      live = false;
    };
  }, [launch]);

  const { progress } = launch;
  const pct =
    progress.totalMilestones > 0
      ? Math.floor((progress.milestonesCompleted / progress.totalMilestones) * 100)
      : 0;

  return (
    <article className="vesting-card launch-dir__card">
      <div className="launch-dir__head">
        <h3>
          {launch.tokenName} <span className="muted">({launch.tokenSymbol})</span>
        </h3>
        <span className="badge active">{chainLabel(launch.chain)}</span>
      </div>

      <dl className="launch-pod__facts">
        <div>
          <dt>Contract</dt>
          <dd>
            {launch.explorerTokenUrl ? (
              <a
                href={launch.explorerTokenUrl}
                target="_blank"
                rel="noreferrer"
                className="launch-pod__address"
              >
                {launch.token}
              </a>
            ) : (
              <span className="launch-pod__address">{launch.token}</span>
            )}
          </dd>
        </div>
        <div>
          <dt>Market cap</dt>
          <dd>{marketCap == null ? "—" : usd.format(marketCap)}</dd>
        </div>
        <div>
          <dt>Repo</dt>
          <dd>
            {launch.repoUrl ? (
              <a href={launch.repoUrl} target="_blank" rel="noreferrer">
                {launch.repoFullName}
              </a>
            ) : (
              launch.repoFullName
            )}
            {" · "}
            <Link to={lockPathFromRepo(launch.repoFullName)}>lock page</Link>
          </dd>
        </div>
        <div>
          <dt>Dev</dt>
          <dd>
            {launch.githubOwner && (
              <Link to={`/dev/${launch.githubOwner}`}>@{launch.githubOwner}</Link>
            )}
            {launch.devX && (
              <>
                {" · "}
                <a href={`https://x.com/${launch.devX}`} target="_blank" rel="noreferrer">
                  @{launch.devX} on X
                </a>
              </>
            )}
          </dd>
        </div>
        <div>
          <dt>Fees</dt>
          <dd>
            Creator slice:{" "}
            {launch.feeRecipients
              .map((r) => `${(r.shareBps / 100).toFixed(r.shareBps % 100 === 0 ? 0 : 1)}% to ${shortAddr(r.recipient)}`)
              .join(" · ")}
          </dd>
        </div>
      </dl>

      <div className="bar-outer">
        <div className="bar-inner" style={{ width: `${pct}%` }} />
      </div>
      <p className="progress-label">
        {progress.milestonesCompleted} of {progress.totalMilestones} milestones unlocked across{" "}
        {progress.activeGrants} active grant{progress.activeGrants === 1 ? "" : "s"} · repo count
        at {launch.repoPushCount}
      </p>

      <ul className="launch-dir__grants">
        {launch.grants.map((g, i) => (
          <li key={g.grantId ?? `${launch.token}-${i}`}>
            <span>
              {g.escrowVersion ? `Escrow v${g.escrowVersion} grant` : "Grant"}: {g.counted} of{" "}
              {g.totalPushesRequired} {g.countMode === "releases" ? "releases" : "pushes"} counted
              · {g.totalLockedFormatted} {launch.tokenSymbol} locked
            </span>
            <span className={`badge ${g.status}`}>{g.status}</span>
          </li>
        ))}
      </ul>
    </article>
  );
}

export function LaunchesPage() {
  const [launches, setLaunches] = useState<DirectoryLaunch[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    fetch(`${API_BASE}/api/launch/directory`)
      .then((r) => r.json() as Promise<{ ok: boolean; launches?: DirectoryLaunch[] }>)
      .then((d) => {
        if (!d.ok) throw new Error("directory not ok");
        setLaunches(d.launches ?? []);
      })
      .catch(() => setFailed(true));
  }, []);

  return (
    <div className="vesting-page vesting-page--wide">
      <VestingNav />

      <header>
        <h1>Launches</h1>
        <p className="muted">
          Every token launched through Proof of Dev, the repo it is locked against, and the
          progress unlocking it. A token lists here only when the platform holds its lock and the
          launch reads back from the Bankr factory, so test tokens and plain locks never appear.
          POD, the platform token, is the founding entry, and the directory grows as new launches
          onboard.
        </p>
      </header>

      {failed && <p className="muted">The launch directory could not be loaded. Try again shortly.</p>}
      {!failed && launches === null && <p className="muted">Loading launches…</p>}
      {!failed && launches !== null && launches.length === 0 && (
        <p className="muted">No launches yet. The first token launched through Proof of Dev will list here.</p>
      )}
      {!failed &&
        launches !== null &&
        launches.map((launch) => <LaunchCard key={`${launch.chain}:${launch.token}`} launch={launch} />)}

      <VestingFooter />
    </div>
  );
}
