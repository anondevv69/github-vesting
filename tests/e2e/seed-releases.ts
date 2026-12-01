/**
 * TEST-ONLY seed for the release-counting suite (run-releases.sh):
 * the relrepo grant with countMode "releases", linked wallets for
 * the release author (@testdev — the tag sender) and the two
 * reviewers, plus a pushes-mode grant RECORD for testowner/testrepo
 * (no on-chain lock needed: tag pushes to it are ignored before any
 * chain interaction, which is exactly the branch under test).
 */
import * as fs from "fs";
import * as path from "path";
import { privateKeyToAccount } from "viem/accounts";
import { saveGrant, type GrantRecord } from "../../src/lib/redis";
import { repoIdFromFullName } from "../../src/lib/repoId";
import { addLinkedWallet } from "../../src/lib/devWallets";
import { REVONE_KEY, REVTWO_KEY } from "./swarm-keys";

async function main() {
  const state = JSON.parse(fs.readFileSync(path.join(__dirname, "state-releases.json"), "utf8"));
  const repoId = repoIdFromFullName(state.repoFullName);

  const grant: GrantRecord = {
    repoId,
    repoFullName: state.repoFullName,
    platform: "github",
    recipient: state.recipient,
    token: state.ptk,
    chain: "base",
    totalLocked: (1000n * 10n ** 18n).toString(),
    totalPushesRequired: 10,
    pushesPerMilestone: 1,
    tokensPerMilestone: (100n * 10n ** 18n).toString(),
    verifiedPushCount: 0,
    lastPaidMilestone: 0,
    onChainTxHash: state.lockTx,
    installationId: 0,
    status: "active",
    streaming: false,
    countMode: "releases",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await saveGrant(grant);
  console.log("releases-mode grant saved for", state.repoFullName);

  // Pushes-mode control grant (record only) on testowner/testrepo.
  const pushesRepoId = repoIdFromFullName("testowner/testrepo");
  const pushesGrant: GrantRecord = {
    ...grant,
    repoId: pushesRepoId,
    repoFullName: "testowner/testrepo",
    countMode: "pushes",
  };
  await saveGrant(pushesGrant);
  console.log("pushes-mode control grant saved for testowner/testrepo");

  await addLinkedWallet("testdev", state.author, "signed");
  console.log("linked wallet for @testdev (release author)");

  const revone = privateKeyToAccount(REVONE_KEY).address;
  const revtwo = privateKeyToAccount(REVTWO_KEY).address;
  await addLinkedWallet("revone", revone, "signed");
  await addLinkedWallet("revtwo", revtwo, "signed");
  console.log("linked wallets for @revone/@revtwo saved");

  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
