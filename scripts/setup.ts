// Owner step: approve a payee, fund the vault, give the agent gas money.
// Safe to run again: it only does what is still missing.
//
// Env (optional):
//   MAROO_PAYEE          payee to approve              (default: the owner's address)
//   MAROO_VAULT_BALANCE  top the vault up to, tOKRW    (default 20)
//   MAROO_AGENT_GAS      top the agent up to, tOKRW    (default 20)
//   MAROO_FEE_CAP_OKRW   max total fees for this run   (default 10)
import { artifacts, network } from "hardhat";
import { encodeFunctionData, getAddress, parseEther, type Address } from "viem";

import { requireDeployment } from "../lib/deployments.js";
import { assertMarooTestnet, FeeBudget, formatOKRW } from "../lib/maroo.js";
import { MAROO_TESTNET } from "../lib/network.js";
import { runScript } from "../lib/run.js";
import { sendGuarded } from "../lib/send.js";

await runScript(async () => {
  const deployment = requireDeployment(MAROO_TESTNET.chainId);
  const payee = getAddress(process.env.MAROO_PAYEE ?? deployment.owner);
  const budget = new FeeBudget(parseEther(process.env.MAROO_FEE_CAP_OKRW ?? "10"));

  const { viem } = await network.getOrCreate();
  const publicClient = await viem.getPublicClient();
  const [walletClient] = await viem.getWalletClients();
  await assertMarooTestnet(publicClient);

  const { abi } = await artifacts.readArtifact("InvoiceVault");
  const vault = await viem.getContractAt("InvoiceVault", deployment.vault);
  const ctx = { publicClient, walletClient, budget, errorAbi: abi };

  if (await vault.read.isPayee([payee])) {
    console.log(`Payee ${payee} is already approved`);
  } else {
    await sendGuarded(ctx, {
      label: `approve payee ${payee}`,
      to: deployment.vault,
      data: encodeFunctionData({ abi, functionName: "setPayee", args: [payee, true] }),
    });
  }

  async function topUp(label: string, to: Address, target: bigint) {
    const balance = await publicClient.getBalance({ address: to });
    if (balance >= target) return console.log(`${label} already holds ${formatOKRW(balance)}`);
    const value = target - balance;
    await sendGuarded(ctx, { label: `send ${formatOKRW(value)} to ${label}`, to, data: "0x", value });
  }
  await topUp("vault", deployment.vault, parseEther(process.env.MAROO_VAULT_BALANCE ?? "20"));
  await topUp("agent", deployment.agent, parseEther(process.env.MAROO_AGENT_GAS ?? "20"));

  console.log(`Total fees ${formatOKRW(budget.spentWei)}`);
  console.log("Next: npm run try:rules");
});
