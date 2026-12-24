// MCP server for the invoice agent, started by Claude Code (see .mcp.json).
// stdout belongs to the protocol: log to stderr only.
//
// Env (optional):
//   MAROO_FEE_CAP_OKRW   max total fees per session (default 15)
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createPublicClient, createWalletClient, http, parseEther } from "viem";

import { loadAgent } from "../lib/agent-key.js";
import { requireDeployment } from "../lib/deployments.js";
import { assertMarooTestnet, FeeBudget } from "../lib/maroo.js";
import { MAROO_TESTNET } from "../lib/network.js";
import { createVaultClient } from "../lib/vault.js";
import { createServer } from "./server.js";

try {
  const deployment = requireDeployment(MAROO_TESTNET.chainId);
  const transport = http(MAROO_TESTNET.rpcUrl);
  const publicClient = createPublicClient({ chain: MAROO_TESTNET.chain, transport });
  await assertMarooTestnet(publicClient);

  const vault = createVaultClient({
    address: deployment.vault,
    publicClient,
    walletClient: createWalletClient({ account: loadAgent(), chain: MAROO_TESTNET.chain, transport }),
    budget: new FeeBudget(parseEther(process.env.MAROO_FEE_CAP_OKRW ?? "15")),
    log: console.error,
  });
  const handle = serveStdio(() => createServer(vault));
  process.on("SIGINT", () => void handle.close());
  console.error(`maroo-invoice ready, vault ${deployment.vault}`);
} catch (error) {
  console.error(`✖ ${(error instanceof Error ? error.message : String(error)).split("\n")[0]}`);
  process.exit(1);
}
