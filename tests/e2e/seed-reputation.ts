/**
 * TEST-ONLY seed for the reputation suite (run-reputation.sh): the
 * swarm-window grant + reviewer wallet links (via seed-swarm-window),
 * PLUS linked wallets for @revthree/@revfour/@revfive and SEEDED
 * reputation stats for the two veterans (@revone, @revthree:
 * 10 upheld reviews → weight 1.5). Stats are written straight to the
 * reputation key — the same record getReviewerStats reads.
 * Run AFTER seed-swarm-window.ts, with the server's test env.
 */
import { privateKeyToAccount } from "viem/accounts";
import { getRedis, KEYS } from "../../src/lib/redis";
import { addLinkedWallet } from "../../src/lib/devWallets";
import { REVTHREE_KEY, REVFOUR_KEY, REVFIVE_KEY } from "./swarm-keys";

async function seedStats(login: string, stats: Record<string, number>) {
  const redis = getRedis();
  await redis.set(
    KEYS.swarmReviewerStats(login),
    JSON.stringify({ ...stats, updatedAt: new Date().toISOString() }),
  );
}

async function main() {
  const extras: Array<[string, string]> = [
    ["revthree", REVTHREE_KEY],
    ["revfour", REVFOUR_KEY],
    ["revfive", REVFIVE_KEY],
  ];
  for (const [login, key] of extras) {
    const wallet = privateKeyToAccount(key as `0x${string}`).address;
    await addLinkedWallet(login, wallet, "signed");
    console.log(`linked wallet for @${login}:`, wallet);
  }

  const veteran = { reviews: 10, upheld: 10, overruled: 0, contradicted: 0 };
  await seedStats("revone", veteran);
  await seedStats("revthree", veteran);
  console.log("seeded veteran reputation (10 upheld → weight 1.5) for @revone + @revthree");

  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
