import {
  encodeFunctionData,
  formatEther,
  getAddress,
  isAddress,
  parseAbi,
  parseEther,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type Transport,
  type WalletClient,
} from "viem";

import { describeRevert, extractRevertData, formatOKRW, type FeeBudget } from "./maroo.js";
import { sendGuarded } from "./send.js";

/** What the agent needs from InvoiceVault. test/vault.ts checks it against the compiled contract. */
export const vaultAbi = parseAbi([
  "function payInvoice(address payee, uint256 amount, string invoiceId)",
  "function agent() view returns (address)",
  "function maxPayment() view returns (uint256)",
  "function dailyLimit() view returns (uint256)",
  "function remainingToday() view returns (uint256)",
  "function paused() view returns (bool)",
  "error NotAgent(address caller)",
  "error PayeeNotAllowed(address payee)",
  "error InvalidInvoiceId()",
  "error InvoiceAlreadyPaid(address payee, string invoiceId)",
  "error ZeroAmount()",
  "error AmountAboveMax(uint256 amount, uint256 maxPayment)",
  "error DailyLimitExceeded(uint256 amount, uint256 remaining)",
  "error InsufficientFunds(uint256 amount, uint256 balance)",
  "error TransferFailed()",
  "error EnforcedPause()",
]);

export type InvoiceInput = { payee: string; amount: string; invoiceId: string };
export type Invoice = { payee: Address; amount: bigint; invoiceId: string };
export type CheckResult = { payable: true } | { payable: false; rule: string; reason: string };

/**
 * One spelling per invoice number, so "inv 2026/7" and "INV-2026-7" are the
 * same invoice for the vault's duplicate check. Non-ASCII letters are refused
 * rather than dropped, because dropping them could merge different invoices.
 */
export function normalizeInvoiceId(raw: string): string {
  if (!/^[\x20-\x7e]*$/.test(raw)) throw new Error("The invoice ID contains unsupported characters.");
  const id = raw
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  if (id.length === 0 || id.length > 32) throw new Error("The invoice ID must have 1 to 32 letters, digits or dashes.");
  return id;
}

export function parseInvoice({ payee, amount, invoiceId }: InvoiceInput): Invoice {
  // Rejects a mixed-case address with a wrong checksum, which usually means a typo.
  if (!isAddress(payee)) throw new Error("The payee is not a valid address.");
  // Plain decimals only: "1,500" or "1.500,00" could be read two ways.
  if (!/^\d{1,12}(\.\d{1,18})?$/.test(amount)) {
    throw new Error('The amount must be a plain number such as "1500" or "2.5", without separators or currency.');
  }
  return { payee: getAddress(payee), amount: parseEther(amount), invoiceId: normalizeInvoiceId(invoiceId) };
}

function explain(errorName: string, args: readonly unknown[]): string {
  const okrw = (value: unknown) => formatOKRW(value as bigint);
  switch (errorName) {
    case "NotAgent":
      return "This wallet is not the vault's agent.";
    case "PayeeNotAllowed":
      return "The owner has not approved this payee.";
    case "InvoiceAlreadyPaid":
      return "This payee's invoice was already paid.";
    case "ZeroAmount":
      return "The amount is zero.";
    case "AmountAboveMax":
      return `${okrw(args[0])} is above the limit of ${okrw(args[1])} per invoice.`;
    case "DailyLimitExceeded":
      return `${okrw(args[0])} does not fit in today's limit, ${okrw(args[1])} is left. It resets at 00:00 UTC.`;
    case "InsufficientFunds":
      return `The vault holds only ${okrw(args[1])}.`;
    case "EnforcedPause":
      return "The owner has paused payments.";
    case "TransferFailed":
      return "The payee did not accept the transfer.";
    default:
      return `The chain rejected the payment: ${errorName}(${args.map(String).join(", ")}).`;
  }
}

export type VaultClientConfig = {
  address: Address;
  publicClient: PublicClient;
  walletClient: WalletClient<Transport, Chain, Account>;
  budget: FeeBudget;
  log?: (message: string) => void;
};

export function createVaultClient({ address, publicClient, walletClient, budget, log }: VaultClientConfig) {
  const agent = walletClient.account;
  const vault = { address, abi: vaultAbi } as const;
  let queue: Promise<unknown> = Promise.resolve();

  const encode = ({ payee, amount, invoiceId }: Invoice): Hex =>
    encodeFunctionData({ abi: vaultAbi, functionName: "payInvoice", args: [payee, amount, invoiceId] });

  async function status() {
    const [balance, gas, vaultAgent, maxPayment, dailyLimit, remainingToday, paused] = await Promise.all([
      publicClient.getBalance({ address }),
      publicClient.getBalance({ address: agent.address }),
      publicClient.readContract({ ...vault, functionName: "agent" }),
      publicClient.readContract({ ...vault, functionName: "maxPayment" }),
      publicClient.readContract({ ...vault, functionName: "dailyLimit" }),
      publicClient.readContract({ ...vault, functionName: "remainingToday" }),
      publicClient.readContract({ ...vault, functionName: "paused" }),
    ]);
    return {
      vault: address,
      vaultBalance: formatOKRW(balance),
      paused,
      maxPerInvoice: formatOKRW(maxPayment),
      dailyLimit: formatOKRW(dailyLimit),
      remainingToday: formatOKRW(remainingToday),
      agent: agent.address,
      agentIsActive: getAddress(vaultAgent) === getAddress(agent.address),
      agentGasBalance: formatOKRW(gas),
    };
  }

  /** Ask the live contract whether it would pay. Free, sends nothing. */
  async function check(invoice: Invoice): Promise<CheckResult> {
    try {
      await publicClient.call({ account: agent.address, to: address, data: encode(invoice) });
      return { payable: true };
    } catch (error) {
      const data = extractRevertData(error);
      if (!data) throw error; // an RPC problem is not an answer
      const revert = describeRevert(data, vaultAbi);
      if (!revert) return { payable: false, rule: "Unknown", reason: `The chain rejected the payment (${data}).` };
      return { payable: false, rule: revert.errorName, reason: explain(revert.errorName, revert.args) };
    }
  }

  async function payNow(invoice: Invoice) {
    const checked = await check(invoice);
    if (!checked.payable) return { paid: false as const, ...checked };
    const receipt = await sendGuarded(
      { publicClient, walletClient, budget, errorAbi: vaultAbi, log },
      { label: `invoice ${invoice.invoiceId}`, to: address, data: encode(invoice) },
    );
    return {
      paid: true as const,
      transaction: receipt.transactionHash,
      fee: formatOKRW(receipt.gasUsed * receipt.effectiveGasPrice),
    };
  }

  /** Payments run one at a time, so parallel calls cannot reuse a nonce. */
  function pay(invoice: Invoice): ReturnType<typeof payNow> {
    const result = queue.then(() => payNow(invoice));
    queue = result.catch(() => undefined);
    return result;
  }

  return { status, check, pay };
}

export type VaultClient = ReturnType<typeof createVaultClient>;

export function describeInvoice({ payee, amount, invoiceId }: Invoice) {
  return { payee, amount: `${formatEther(amount)} tOKRW`, invoiceId };
}
