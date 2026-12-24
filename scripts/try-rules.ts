// Acts as the agent: pays one valid invoice, then tries to break each rule.
// Needs only the agent key. The rule-breaking calls are simulated on the live
// chain (eth_call), so only the valid payment costs a fee.
import { artifacts } from "hardhat";
import { createPublicClient, createWalletClient, encodeFunctionData, http, parseEther, type Address } from "viem";

import { loadAgent } from "../lib/agent-key.js";
import { requireDeployment } from "../lib/deployments.js";
import { assertMarooTestnet, describeRevert, extractRevertData, FeeBudget, formatOKRW } from "../lib/maroo.js";
import { MAROO_TESTNET } from "../lib/network.js";
import { runScript } from "../lib/run.js";
import { sendGuarded } from "../lib/send.js";

const UNKNOWN_PAYEE: Address = "0x000000000000000000000000000000000000bEEF";

await runScript(async () => {
  const deployment = requireDeployment(MAROO_TESTNET.chainId);
  const account = loadAgent();
  const transport = http(MAROO_TESTNET.rpcUrl);
  const publicClient = createPublicClient({ chain: MAROO_TESTNET.chain, transport });
  const walletClient = createWalletClient({ account, chain: MAROO_TESTNET.chain, transport });
  await assertMarooTestnet(publicClient);

  const { abi } = await artifacts.readArtifact("InvoiceVault");
  const vault = { address: deployment.vault, abi } as const;
  const payee = deployment.owner;
  const [maxPayment, remaining] = await Promise.all([
    publicClient.readContract({ ...vault, functionName: "maxPayment" }),
    publicClient.readContract({ ...vault, functionName: "remainingToday" }),
  ]);

  // Spend enough that one more maximum payment no longer fits in the day.
  const amount = maxPayment - parseEther("1");
  if (amount <= 0n || remaining < amount || remaining - amount >= maxPayment) {
    throw new Error(
      `This check needs the default limits and an unused day (${formatOKRW(remaining)} left today). ` +
        "The daily limit resets at 00:00 UTC.",
    );
  }

  const pay = (to: Address, value: bigint, id: string) =>
    encodeFunctionData({ abi, functionName: "payInvoice", args: [to, value, id] });
  const invoiceId = `TEST-${Math.floor(Date.now() / 1000)}`;

  console.log(`Agent ${account.address} pays invoice ${invoiceId}: ${formatOKRW(amount)} to ${payee}`);
  const budget = new FeeBudget(parseEther("5"));
  await sendGuarded(
    { publicClient, walletClient, budget, errorAbi: abi },
    { label: "valid invoice", to: vault.address, data: pay(payee, amount, invoiceId) },
  );

  const attempts: [label: string, data: `0x${string}`, expected: string][] = [
    ["same invoice again", pay(payee, 1n, invoiceId), "InvoiceAlreadyPaid"],
    ["amount above the limit", pay(payee, maxPayment + 1n, "TEST-MAX"), "AmountAboveMax"],
    ["daily limit", pay(payee, maxPayment, "TEST-DAILY"), "DailyLimitExceeded"],
    ["unknown payee", pay(UNKNOWN_PAYEE, 1n, "TEST-PAYEE"), "PayeeNotAllowed"],
    ["disguised invoice ID", pay(payee, 1n, "test 1"), "InvalidInvoiceId"],
    ["agent takes the funds", encodeFunctionData({ abi, functionName: "withdraw", args: [1n] }), "OwnableUnauthorizedAccount"],
  ];
  let failed = 0;
  for (const [label, data, expected] of attempts) {
    const result = await publicClient.call({ account: account.address, to: vault.address, data }).then(
      () => "NOT BLOCKED",
      (error: unknown) => {
        const revert = extractRevertData(error);
        if (!revert) throw error; // an RPC problem is not a blocked payment
        return describeRevert(revert, abi)?.errorName ?? `unknown revert ${revert}`;
      },
    );
    const ok = result === expected;
    if (!ok) failed++;
    console.log(`${ok ? "✔" : "✖"} ${label}: ${result}${ok ? "" : ` (expected ${expected})`}`);
  }

  const [vaultBalance, left] = await Promise.all([
    publicClient.getBalance({ address: vault.address }),
    publicClient.readContract({ ...vault, functionName: "remainingToday" }),
  ]);
  console.log(`Vault holds ${formatOKRW(vaultBalance)}, ${formatOKRW(left)} left today`);
  if (failed) throw new Error(`${failed} rule(s) did not behave as expected.`);
});
