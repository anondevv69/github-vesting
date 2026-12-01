/**
 * TEST-ONLY seed for the Connect Lite suites: link the recipient
 * wallet (Hardhat #2, from state.json) to the GitHub login
 * "testowner" and create a GitHub OAuth session for that login,
 * printing the session id (the suites pass it as the
 * github_vesting_session cookie). Also mints 100 fresh PTK to the
 * recipient — deploy.ts locks its whole mint into its own grant,
 * and prepare-lock needs a balance (same trick as seed-gate.ts;
 * MockERC20.mint is permissionless, testnet-only token).
 */
import * as fs from "fs";
import * as path from "path";
import { createWalletClient, http, parseAbi, defineChain, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { addLinkedWallet } from "../../src/lib/devWallets";
import { createGithubSession } from "../../src/lib/githubSession";

const localBase = defineChain({
  id: 8453,
  name: "Local Base (E2E)",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["http://127.0.0.1:8545"] } },
});

async function main() {
  const state = JSON.parse(
    fs.readFileSync(path.join(__dirname, "state.json"), "utf8"),
  ) as { recipient: string; ptk: string };
  await addLinkedWallet("testowner", state.recipient, "signed");
  const sessionId = await createGithubSession({
    login: "testowner",
    id: 4242,
    name: "Test Owner",
    avatarUrl: "",
    accessToken: "fixture-token",
  });
  const account = privateKeyToAccount(
    "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  );
  const client = createWalletClient({
    account,
    chain: localBase,
    transport: http("http://127.0.0.1:8545"),
  });
  const hash = await client.writeContract({
    address: state.ptk as Address,
    abi: parseAbi(["function mint(address to, uint256 amount) external"]),
    functionName: "mint",
    args: [state.recipient as Address, 100n * 10n ** 18n],
  });
  console.log("minted 100 PTK -> recipient, tx:", hash);
  console.log(`SESSION_ID=${sessionId}`);
  console.log(`RECIPIENT=${state.recipient}`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
