// Verifies the InvoiceVault implementation's source on Maroo's explorer.
// The PCL proxy is created by the chain itself and has no source to verify.
// Must use the build profile it was deployed with, or the bytecode differs.
import hre, { network } from "hardhat";

import { requireDeployment } from "../lib/deployments.js";
import { assertMarooTestnet } from "../lib/maroo.js";
import { MAROO_TESTNET } from "../lib/network.js";
import { runScript } from "../lib/run.js";

await runScript(async () => {
  if (hre.globalOptions.buildProfile !== "production") {
    throw new Error("Use npm run verify, so the build profile matches the deployment.");
  }
  const { implementation } = requireDeployment(MAROO_TESTNET.chainId);
  const { viem } = await network.getOrCreate();
  await assertMarooTestnet(await viem.getPublicClient());

  await hre.tasks.getTask(["verify", "blockscout"]).run({
    address: implementation,
    contract: "contracts/InvoiceVault.sol:InvoiceVault",
    constructorArgs: [],
  });
});
