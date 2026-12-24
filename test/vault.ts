import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { artifacts, network } from "hardhat";
import { encodeFunctionData, getAddress, parseEther, toFunctionSelector, type Address } from "viem";

import { FeeBudget } from "../lib/maroo.js";
import { createVaultClient, normalizeInvoiceId, parseInvoice, vaultAbi } from "../lib/vault.js";
import { createServer } from "../mcp/server.js";

const PROXY = "@openzeppelin/contracts/proxy/transparent/TransparentUpgradeableProxy.sol:TransparentUpgradeableProxy";

describe("lib/vault input", () => {
  it("gives each invoice number one spelling", () => {
    for (const raw of ["INV-2026-7", "inv 2026/7", " Inv_2026.7 ", "#INV--2026-7"]) {
      assert.equal(normalizeInvoiceId(raw), "INV-2026-7");
    }
    for (const raw of ["", " - ", "FİŞ-7", "INV-１", "A".repeat(33)]) assert.throws(() => normalizeInvoiceId(raw));
  });

  it("refuses ambiguous amounts and mistyped addresses", () => {
    const payee = "0xaE523a5CD924D183f147cF25c6c747c8e72e644E";
    assert.equal(parseInvoice({ payee, amount: "2.5", invoiceId: "1" }).amount, parseEther("2.5"));
    for (const amount of ["1,5", "1.500,00", "-1", "1e3", "2 tOKRW", "", "0x10"]) {
      assert.throws(() => parseInvoice({ payee, amount, invoiceId: "1" }), /plain number/);
    }
    const typo = payee.replace("aE52", "Ae52");
    assert.throws(() => parseInvoice({ payee: typo, amount: "1", invoiceId: "1" }), /valid address/);
  });
});

describe("agent tools against the contract", async () => {
  const { viem } = await network.create();
  const publicClient = await viem.getPublicClient();
  const [owner, agent, payee, stranger] = await viem.getWalletClients();

  async function setup() {
    const implementation = await viem.deployContract("InvoiceVault");
    const init = encodeFunctionData({
      abi: implementation.abi,
      functionName: "initialize",
      args: [owner.account.address, agent.account.address, parseEther("5"), parseEther("8")],
    });
    const proxy = await viem.deployContract(PROXY, [implementation.address, owner.account.address, init]);
    const vault = await viem.getContractAt("InvoiceVault", proxy.address);
    await vault.write.setPayee([payee.account.address, true]);
    await owner.sendTransaction({ to: vault.address, value: parseEther("20") });

    const server = createServer(
      createVaultClient({
        address: vault.address,
        publicClient,
        walletClient: agent,
        budget: new FeeBudget(parseEther("10")),
        log: () => {},
      }),
    );
    const client = new Client({ name: "test", version: "0.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);

    async function call(name: string, args: Record<string, unknown> = {}) {
      const result = await client.callTool({ name, arguments: args });
      const [content] = result.content as { type: string; text: string }[];
      return { isError: result.isError ?? false, ...JSON.parse(content.text) };
    }
    const received = async (before: bigint) =>
      (await publicClient.getBalance({ address: payee.account.address })) - before;
    const before = await publicClient.getBalance({ address: payee.account.address });
    return { vault, call, received: () => received(before) };
  }
  const invoice = (over: Partial<{ payee: Address; amount: string; invoiceId: string }> = {}) => ({
    payee: getAddress(payee.account.address),
    amount: "2",
    invoiceId: "INV-1",
    ...over,
  });

  it("uses an ABI that matches the compiled contract", async () => {
    const { abi } = await artifacts.readArtifact("InvoiceVault");
    const signature = (item: { name: string; inputs: readonly { type: string }[] }) =>
      `${item.name}(${item.inputs.map((i) => i.type).join(",")})`;
    const compiled = new Set(
      abi.flatMap((i) => (i.type === "function" || i.type === "error" ? [`${i.type} ${toFunctionSelector(signature(i))}`] : [])),
    );
    for (const item of vaultAbi) {
      assert.ok(compiled.has(`${item.type} ${toFunctionSelector(signature(item))}`), `${item.type} ${item.name}`);
    }
  });

  it("reports the vault status", async () => {
    const { call } = await setup();
    const status = await call("vault_status");
    assert.equal(status.vaultBalance, "20 tOKRW");
    assert.equal(status.remainingToday, "8 tOKRW");
    assert.equal(status.agentIsActive, true);
  });

  it("checks without paying, then pays once", async () => {
    const { call, received } = await setup();
    assert.equal((await call("check_invoice", invoice())).payable, true);
    assert.equal(await received(), 0n);

    const paid = await call("pay_invoice", invoice());
    assert.equal(paid.paid, true);
    assert.equal(paid.isError, false);
    assert.equal(await received(), parseEther("2"));

    const again = await call("pay_invoice", invoice({ invoiceId: "inv 1" }));
    assert.deepEqual([again.isError, again.paid, again.rule], [true, false, "InvoiceAlreadyPaid"]);
    assert.equal(await received(), parseEther("2"));
  });

  it("explains each refusal and moves nothing", async () => {
    const { call, received, vault } = await setup();
    const cases = [
      [invoice({ payee: getAddress(stranger.account.address) }), "PayeeNotAllowed"],
      [invoice({ amount: "5.1" }), "AmountAboveMax"],
      [invoice({ amount: "0" }), "ZeroAmount"],
    ] as const;
    for (const [args, rule] of cases) {
      assert.equal((await call("check_invoice", args)).rule, rule);
      assert.equal((await call("pay_invoice", args)).rule, rule);
    }
    await vault.write.pause();
    assert.equal((await call("pay_invoice", invoice())).rule, "EnforcedPause");
    assert.equal(await received(), 0n);
  });

  it("keeps parallel payments within the daily limit", async () => {
    const { call, received } = await setup();
    const results = await Promise.all(["A", "B", "C"].map((id) => call("pay_invoice", invoice({ amount: "4", invoiceId: id }))));
    assert.deepEqual(results.map((r) => r.paid), [true, true, false]);
    assert.equal(results[2].rule, "DailyLimitExceeded");
    assert.equal(await received(), parseEther("8"));
  });
});
