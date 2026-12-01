/**
 * TEST-ONLY balance reader for a state file. Usage:
 *   tsx tests/e2e/balances-ptk.ts <stateFile> <label>
 * Prints the grant recipient's PTK balance from that state file.
 */
import * as fs from "fs";
import * as path from "path";
import { createPublicClient, http, parseAbi, formatUnits, type Address } from "viem";
import { base } from "viem/chains";

const ERC20 = parseAbi(["function balanceOf(address) view returns (uint256)"]);

async function main() {
  const stateFile = process.argv[2] ?? "state.json";
  const label = process.argv[3] ?? "balances";
  const state = JSON.parse(fs.readFileSync(path.join(__dirname, stateFile), "utf8"));
  const client = createPublicClient({ chain: base, transport: http("http://127.0.0.1:8545") });
  const bal = await client.readContract({
    address: state.ptk as Address,
    abi: ERC20,
    functionName: "balanceOf",
    args: [state.recipient as Address],
  });
  console.log(`[${label}] recipient PTK=${formatUnits(bal, 18)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
