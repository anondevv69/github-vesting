/**
 * TEST-ONLY time machine for run-settler-defer.sh: shifts the `ts`
 * of every COUNTED entry in a repo's push log back by N minutes.
 * The settlement claim judges the cooldown against the log tail's
 * timestamps, so ageing the tail is how a suite lets a deferred
 * push's cooldown "clear" without waiting 30 real minutes. The
 * entries' verdicts, order, and counts are untouched — only their
 * timestamps move. Usage:
 *   npx tsx tests/e2e/adjust-log-ts.ts [owner/repo] [minutesBack]
 */
import { getRedis, KEYS } from "../../src/lib/redis";
import { repoIdFromFullName } from "../../src/lib/repoId";

async function main() {
  const repo = process.argv[2] ?? "testowner/testrepo";
  const minutesBack = Number(process.argv[3] ?? "31");
  const repoId = repoIdFromFullName(repo);
  const redis = getRedis();
  const key = KEYS.pushLog(repoId);
  const raw = await redis.lrange(key, 0, -1);
  let shifted = 0;
  const out = raw.map((entry) => {
    try {
      const parsed = JSON.parse(entry) as { accepted?: boolean; ts?: number };
      if (parsed.accepted !== false && typeof parsed.ts === "number") {
        parsed.ts -= minutesBack * 60_000;
        shifted += 1;
        return JSON.stringify(parsed);
      }
    } catch { /* keep malformed entries verbatim */ }
    return entry;
  });
  await redis.del(key);
  if (out.length > 0) await redis.rpush(key, ...out);
  console.log(`shifted ${shifted} counted log entr${shifted === 1 ? "y" : "ies"} back ${minutesBack} min for ${repo}`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
