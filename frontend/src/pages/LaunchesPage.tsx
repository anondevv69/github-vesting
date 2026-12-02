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
  priceUsd?: string | null;
  priceChange?: { h24?: number | null } | null;
  marketCap?: number | null;
  fdv?: number | null;
  liquidity?: { usd?: number | null } | null;
  url?: string;
  info?: { imageUrl?: string } | null;
};

type MarketStats = {
  priceUsd: number | null;
  change24h: number | null;
  marketCap: number | null;
  liquidityUsd: number | null;
  pairUrl: string | null;
  imageUrl: string | null;
};

/** Market data from DexScreener at read time: the most liquid pair for
 *  the token on its own chain. Fields DexScreener does not return stay
 *  null, and the page shows a plain dash for them. Nothing is stored. */
async function fetchMarketStats(launch: DirectoryLaunch): Promise<MarketStats | null> {
  try {
    const res = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${launch.token}`);
    if (!res.ok) return null;
    const data = (await res.json()) as { pairs?: DexPair[] | null };
    const pairs = (data.pairs ?? []).filter((p) => p.chainId === launch.chain);
    if (pairs.length === 0) return null;
    pairs.sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0));
    const best = pairs[0]!;
    const price = best.priceUsd != null ? Number(best.priceUsd) : NaN;
    return {
      priceUsd: Number.isFinite(price) && price > 0 ? price : null,
      change24h: typeof best.priceChange?.h24 === "number" ? best.priceChange.h24 : null,
      marketCap: best.marketCap ?? best.fdv ?? null,
      liquidityUsd: best.liquidity?.usd ?? null,
      pairUrl: best.url ?? null,
      imageUrl: best.info?.imageUrl ?? null,
    };
  } catch {
    return null;
  }
}

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

/** Expand a JS exponential string ("6.509e-7") into plain decimal. */
function expandDecimal(s: string): string {
  if (!/[eE]/.test(s)) return s;
  const [mantissa, expPart] = s.split(/[eE]/);
  const exp = Number(expPart);
  const negative = mantissa!.startsWith("-");
  const digits = mantissa!.replace("-", "").replace(".", "");
  const intLen = (mantissa!.replace("-", "").split(".")[0] ?? "").length;
  const point = intLen + exp;
  let out: string;
  if (point <= 0) out = "0." + "0".repeat(-point) + digits;
  else if (point >= digits.length) out = digits + "0".repeat(point - digits.length);
  else out = digits.slice(0, point) + "." + digits.slice(point);
  return (negative ? "-" : "") + out;
}

/** USD price at any scale: $1.23, $0.1234, $0.0000006509. */
function formatPrice(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n) || n <= 0) return "—";
  if (n >= 1)
    return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (n >= 0.01) return "$" + n.toFixed(4);
  return "$" + expandDecimal(n.toPrecision(4));
}

function formatChange(v: number | null | undefined): { text: string; cls: string } {
  if (v == null || !Number.isFinite(v)) return { text: "—", cls: "" };
  return {
    text: `${v > 0 ? "+" : ""}${v.toFixed(2)}%`,
    cls: v > 0 ? "launch-dir__chg--up" : v < 0 ? "launch-dir__chg--down" : "",
  };
}

function chainLabel(chain: string): string {
  if (chain === "base") return "Base";
  if (chain === "base-sepolia") return "Base Sepolia";
  if (chain === "robinhood") return "Robinhood Chain";
  return chain;
}

function TokenIcon({ imageUrl, symbol }: { imageUrl?: string | null; symbol: string }) {
  const [failed, setFailed] = useState(false);
  if (imageUrl && !failed) {
    return (
      <img
        className="launch-dir__icon"
        src={imageUrl}
        alt=""
        width={40}
        height={40}
        loading="lazy"
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <span className="launch-dir__icon launch-dir__icon--mono" aria-hidden>
      {symbol.slice(0, 4)}
    </span>
  );
}

function LaunchCard({
  launch,
  stats,
}: {
  launch: DirectoryLaunch;
  stats: MarketStats | null | undefined;
}) {
  const { progress } = launch;
  const pct =
    progress.totalMilestones > 0
      ? Math.floor((progress.milestonesCompleted / progress.totalMilestones) * 100)
      : 0;
  const change = formatChange(stats?.change24h);

  return (
    <article className="vesting-card launch-dir__card">
      <div className="launch-dir__head">
        <div className="launch-dir__id">
          <TokenIcon imageUrl={stats?.imageUrl} symbol={launch.tokenSymbol} />
          <h3>
            {launch.tokenName} <span className="muted">({launch.tokenSymbol})</span>
          </h3>
        </div>
        <span className="badge active">{chainLabel(launch.chain)}</span>
      </div>

      <div className="launch-dir__market">
        <div className="launch-dir__mstat">
          <span className="launch-dir__mstat-label">Price</span>
          <span className="launch-dir__mstat-value">{formatPrice(stats?.priceUsd)}</span>
        </div>
        <div className="launch-dir__mstat">
          <span className="launch-dir__mstat-label">24h</span>
          <span className={`launch-dir__mstat-value ${change.cls}`}>{change.text}</span>
        </div>
        <div className="launch-dir__mstat">
          <span className="launch-dir__mstat-label">Market cap</span>
          <span className="launch-dir__mstat-value">
            {stats?.marketCap == null ? "—" : usd.format(stats.marketCap)}
          </span>
        </div>
        <div className="launch-dir__mstat">
          <span className="launch-dir__mstat-label">Liquidity</span>
          <span className="launch-dir__mstat-value">
            {stats?.liquidityUsd == null ? "—" : usd.format(stats.liquidityUsd)}
          </span>
        </div>
      </div>
      <p className="launch-dir__src">
        Market data from DexScreener at read time
        {stats?.pairUrl && (
          <>
            {" · "}
            <a href={stats.pairUrl} target="_blank" rel="noreferrer">
              View the trading pair
            </a>
          </>
        )}
      </p>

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

const marketKey = (l: DirectoryLaunch) => `${l.chain}:${l.token}`;

export function LaunchesPage() {
  const [launches, setLaunches] = useState<DirectoryLaunch[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [market, setMarket] = useState<Record<string, MarketStats | null>>({});

  useEffect(() => {
    fetch(`${API_BASE}/api/launch/directory`)
      .then((r) => r.json() as Promise<{ ok: boolean; launches?: DirectoryLaunch[] }>)
      .then((d) => {
        if (!d.ok) throw new Error("directory not ok");
        const list = d.launches ?? [];
        setLaunches(list);
        for (const launch of list) {
          void fetchMarketStats(launch).then((stats) => {
            setMarket((m) => ({ ...m, [marketKey(launch)]: stats }));
          });
        }
      })
      .catch(() => setFailed(true));
  }, []);

  const loaded = launches !== null && !failed;
  const allMarketLoaded = loaded && launches.every((l) => marketKey(l) in market);
  const caps = loaded
    ? launches
        .map((l) => market[marketKey(l)]?.marketCap)
        .filter((v): v is number => v != null)
    : [];
  const combinedCap = caps.length > 0 ? caps.reduce((a, b) => a + b, 0) : null;
  const totalCompleted = loaded
    ? launches.reduce((a, l) => a + l.progress.milestonesCompleted, 0)
    : 0;
  const totalMilestones = loaded
    ? launches.reduce((a, l) => a + l.progress.totalMilestones, 0)
    : 0;
  const totalPct =
    totalMilestones > 0 ? Math.floor((totalCompleted / totalMilestones) * 100) : 0;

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
      {loaded && launches.length === 0 && (
        <p className="muted">No launches yet. The first token launched through Proof of Dev will list here.</p>
      )}

      {loaded && launches.length > 0 && (
        <section className="launch-dir__summary" aria-label="Directory summary">
          <div className="launch-dir__sum">
            <span className="launch-dir__sum-value">{launches.length}</span>
            <span className="launch-dir__sum-label">Launches listed</span>
          </div>
          <div className="launch-dir__sum">
            <span className="launch-dir__sum-value">
              {!allMarketLoaded ? "…" : combinedCap == null ? "—" : usd.format(combinedCap)}
            </span>
            <span className="launch-dir__sum-label">Combined market cap</span>
            <span className="launch-dir__sum-note">
              {!allMarketLoaded
                ? "Reading live pairs"
                : combinedCap == null
                  ? "No live pairs yet"
                  : caps.length < launches.length
                    ? `From the ${caps.length} of ${launches.length} entries with a live pair`
                    : "From DexScreener, at read time"}
            </span>
          </div>
          <div className="launch-dir__sum">
            <span className="launch-dir__sum-value">
              {totalCompleted} of {totalMilestones}
            </span>
            <span className="launch-dir__sum-label">Milestones unlocked</span>
            <div className="bar-outer launch-dir__sum-bar">
              <div className="bar-inner" style={{ width: `${totalPct}%` }} />
            </div>
          </div>
        </section>
      )}

      {loaded &&
        launches.map((launch) => (
          <LaunchCard
            key={marketKey(launch)}
            launch={launch}
            stats={market[marketKey(launch)]}
          />
        ))}

      {loaded && (
        <section className="vesting-card launch-cta launch-dir__cta">
          <h2>Launch yours</h2>
          <p>
            Launch a token through Proof of Dev and its supply locks at launch, on a schedule
            fixed up front. It unlocks only as you ship verified code to the repo the token
            names, and your share of the trading fees locks and unlocks the same way.
          </p>
          <p className="muted">
            Verification comes first, and a lock here can never be cancelled. That is the deal
            for every launch in this directory, and for yours.
          </p>
          <div className="agents-card__actions">
            <Link to="/launch/start" className="btn btn-sm">
              Start a launch
            </Link>
            <Link to="/about" className="btn btn-ghost btn-sm">
              How Proof of Dev works
            </Link>
          </div>
        </section>
      )}

      <VestingFooter />
    </div>
  );
}
