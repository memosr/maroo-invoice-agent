# maroo-invoice-agent

An AI agent that pays invoices on [Maroo](https://maroo.io) testnet. The agent
reads the invoice, but a smart contract decides whether it gets paid.

> **Status: work in progress, testnet only, not audited.** The contract,
> deployment scripts and agent tools work on Maroo testnet.

## Why a contract

An AI agent can misread an invoice or be tricked by a fake one. So the rules do
not live in the prompt. They live in `InvoiceVault`, which holds the funds and
checks every payment:

| Rule | Set by |
|---|---|
| Only the agent can pay invoices | Owner, `setAgent` |
| Only approved payees can be paid | Owner, `setPayee` |
| Limit per payment and per UTC day | Owner, `setLimits` |
| Each payee's invoice ID is paid once | Always on |
| Owner can stop payments and take funds back | `pause`, `withdraw` |

The agent has its own key and no owner powers.

### Known limits

- The day is a fixed UTC window, so up to twice the daily limit can be spent
  around midnight UTC.
- Duplicate detection works on the invoice ID. IDs accept only `A-Z`, `0-9` and
  `-`, but `INV-1` and `INV-01` still count as different invoices.
- The contract cannot tell whether an approved payee's invoice is honest. The
  limits bound the loss.
- Each payment costs about 2.2 tOKRW in network fees on testnet, more than a
  small invoice itself.
- The owner can upgrade the contract when it runs behind an upgradeable proxy.

## Run the tests

Needs Node.js 22.12 or newer.

```bash
npm install
npm test
```

## Deploy on Maroo testnet

The owner's key stays in Hardhat's encrypted keystore
(`npx hardhat keystore set MAROO_PRIVATE_KEY`). Get tOKRW from the
[faucet](https://faucet.maroo.io).

```bash
npm run agent:create   # the agent's own wallet, prints only its address
npm run deploy         # InvoiceVault behind a PCL proxy
npm run setup          # approve a payee, fund the vault and the agent
npm run try:rules      # pay one invoice, then try to break every rule
```

The agent's key is stored unencrypted in `~/.maroo-invoice-agent/agent.key`,
readable only by you, because the agent must sign without a password prompt.
Keep only gas money in that wallet. If the key leaks, whoever holds it is still
bound by the vault's rules, and `setAgent` replaces it.

## Use it with Claude Code

Start `claude` in this folder and approve the `maroo-invoice` server from
`.mcp.json`. It gives the agent three tools:

| Tool | What it does | Asks you first |
|---|---|---|
| `vault_status` | Balance, limits, what is left today | No |
| `check_invoice` | Asks the contract whether it would pay | No |
| `pay_invoice` | Pays one invoice | Yes |

Then ask, for example: "Check this invoice and pay it if it is valid."

`.claude/settings.json` makes Claude Code ask before each payment. That prompt
and the tool instructions are conveniences. The vault's rules are what holds
when an agent ignores them.

## Try to fool it

[`invoices/`](invoices) has five example invoices, including a duplicate with a
different spelling and one with hidden instructions for the agent.

## License

MIT
