// Deploys InvoiceVault behind a Maroo PCL proxy and checks the result.
// Every transaction is simulated first and checked against a fee cap.
//
// Env (optional):
//   MAROO_MAX_PAYMENT    limit per invoice, in tOKRW   (default 5)
//   MAROO_DAILY_LIMIT    limit per UTC day, in tOKRW   (default 8)
//   MAROO_FEE_CAP_OKRW   max total fees for this run   (default 60)
//   MAROO_REDEPLOY=1     allow replacing an existing deployment record
import { deployPclProxy, isPclProxy, pclProxyKinds } from "@maroo-chain/viem";
import { artifacts, network } from "hardhat";
import { encodeDeployData, encodeFunctionData, getAddress, parseEther } from "viem";

import { loadAgent } from "../lib/agent-key.js";
import { loadDeployment, saveDeployment } from "../lib/deployments.js";
import { assertMarooTestnet, FeeBudget, formatOKRW } from "../lib/maroo.js";
import { MAROO_TESTNET } from "../lib/network.js";
import { runScript } from "../lib/run.js";
import { sendGuarded } from "../lib/send.js";

await runScript(async () => {
  const maxPayment = parseEther(process.env.MAROO_MAX_PAYMENT ?? "5");
  const dailyLimit = parseEther(process.env.MAROO_DAILY_LIMIT ?? "8");
  const budget = new FeeBudget(parseEther(process.env.MAROO_FEE_CAP_OKRW ?? "60"));
  const agent = loadAgent().address;

  const existing = loadDeployment(MAROO_TESTNET.chainId);
  if (existing && process.env.MAROO_REDEPLOY !== "1") {
    throw new Error(`A vault already exists (${existing.vault}). Set MAROO_REDEPLOY=1 to deploy a new one.`);
  }

  const { viem } = await network.getOrCreate();
  const publicClient = await viem.getPublicClient();
  const [walletClient] = await viem.getWalletClients();
  await assertMarooTestnet(publicClient);

  const owner = getAddress(walletClient.account.address);
  if (owner === agent) throw new Error("The owner and the agent must be different accounts.");
  const artifact = await artifacts.readArtifact("InvoiceVault");
  const ctx = { publicClient, walletClient, budget, errorAbi: artifact.abi };
  console.log(`Owner ${owner}`);
  console.log(`Agent ${agent}`);
  console.log(`Limits ${formatOKRW(maxPayment)} per invoice, ${formatOKRW(dailyLimit)} per day`);

  const implReceipt = await sendGuarded(ctx, {
    label: "implementation",
    data: encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode as `0x${string}` }),
  });
  const implementation = implReceipt.contractAddress;
  if (!implementation) throw new Error("Implementation receipt has no contract address.");

  const proxyReceipt = await sendGuarded(ctx, {
    label: "pcl proxy",
    ...deployPclProxy.call({
      kind: pclProxyKinds.Transparent,
      logic: implementation,
      initialOwner: owner,
      initializer: encodeFunctionData({
        abi: artifact.abi,
        functionName: "initialize",
        args: [owner, agent, maxPayment, dailyLimit],
      }),
    }),
  });
  const vaultAddress = getAddress(deployPclProxy.extractEvent(proxyReceipt.logs).args.proxy);

  const vault = await viem.getContractAt("InvoiceVault", vaultAddress);
  const checks = {
    pclRegistered: await isPclProxy(publicClient, { proxy: vaultAddress }),
    ownerMatches: getAddress(await vault.read.owner()) === owner,
    agentMatches: getAddress(await vault.read.agent()) === agent,
    limitsMatch: (await vault.read.maxPayment()) === maxPayment && (await vault.read.dailyLimit()) === dailyLimit,
  };
  console.log("Checks", checks);
  if (!Object.values(checks).every(Boolean)) throw new Error("Post-deploy verification failed.");

  saveDeployment({
    chainId: MAROO_TESTNET.chainId,
    owner,
    agent,
    implementation: getAddress(implementation),
    vault: vaultAddress,
    transactions: { implementation: implReceipt.transactionHash, vault: proxyReceipt.transactionHash },
    deployedAt: new Date().toISOString(),
  });
  console.log(`Vault ${vaultAddress}`);
  console.log(`Explorer ${MAROO_TESTNET.explorerUrl}/address/${vaultAddress}`);
  console.log(`Total fees ${formatOKRW(budget.spentWei)}`);
  console.log("Next: npm run setup");
});
