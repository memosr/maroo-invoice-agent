# maroo-invoice-agent

An AI agent that pays invoices on [Maroo](https://maroo.io) testnet. The agent
reads the invoice, but a smart contract decides whether it gets paid.

> **Status: work in progress, testnet only, not audited.** The contract and its
> tests are done. Deployment and the agent tools come next.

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
- The owner can upgrade the contract when it runs behind an upgradeable proxy.

## Run the tests

Needs Node.js 22.12 or newer.

```bash
npm install
npm test
```

## License

MIT
