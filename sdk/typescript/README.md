# Autonomo SDK for TypeScript

One call for AI agents. Say what you need, and the SDK:

1. **Finds the right API** on [Autonomo](https://autonomo.fun), from your words and the kind of input you give
   (a token or wallet address, a transaction hash, a link).
2. **Uses the holder quota** when the wallet has one: calls to Autonomo's official APIs that the project pays for.
3. **Pays for it** with x402, in USDG or $AUTONOMO on Robinhood Chain, or USDC on Base, whichever the wallet can afford.
4. **Pays privately through [Gloam](https://gloam.trade)** when you ask, so the payment doesn't link to your wallet.
5. **Borrows from a [Borro](https://borro.markets) credit line** when the wallet is short of USDG.
6. **Keeps to your caps**: a most-per-call and a daily budget, checked before anything is signed.
7. **Returns the answer and a receipt**: which API, how it was paid, the amount and the transaction link.

```bash
npm install autonomo-sdk
```

Full examples for each way to pay: [autonomo.fun/docs/sdk](https://autonomo.fun/docs/sdk).

```ts
import { Autonomo } from "autonomo-sdk";

const autonomo = new Autonomo({ privateKey: process.env.AUTONOMO_WALLET_KEY });

const { data, receipt } = await autonomo.call("is this token safe", {
  input: "0x86b57bcb9d249cf096cf8e21426c9dc9cafdec49",
});
console.log(data);
console.log(receipt.route, receipt.amount, receipt.token, receipt.explorer);
```

Use a **new wallet just for the agent**, holding only what it may spend. A little USDG covers many calls (most APIs
cost a few cents). Paying in $AUTONOMO needs a little ETH once, for a Permit2 approval. Node 20 or later.

## Finding APIs without paying

```ts
const autonomo = new Autonomo(); // no key needed to look
await autonomo.find("wallet holdings"); // best matches first
await autonomo.quote("explain this transaction", { input: "0x…" }); // the API, the URL and every price
```

To skip the search, name the API: `autonomo.call("", { slug: "token-risk", path: "/risk/0x…" })`.

To see what the wallet can pay with, `await autonomo.balances()` returns what it holds on both chains: USDG,
$AUTONOMO and ETH on Robinhood Chain, and USDC on Base. It only reads.

## From the terminal

The package also installs a command, for people and for agents that run shell commands. `find`, `quote`, `spend` and
`--dry-run` need no wallet:

```bash
npx autonomo-sdk find "wallet holdings"
npx autonomo-sdk risk 0x86b57bcb9d249cf096cf8e21426c9dc9cafdec49 --dry-run   # the price, without paying
```

To pay, put the agent wallet's key in `AUTONOMO_WALLET_KEY`. It's never taken as a flag, so it stays out of your
shell history.

`launches 20 --min-holders 5` lists only tokens that at least 5 buyers still hold.

```bash
npx autonomo-sdk risk 0x86b57bcb9d249cf096cf8e21426c9dc9cafdec49
npx autonomo-sdk call "explain this transaction" 0x… --max 0.02 --daily 0.5 --json
```

| Command | |
| --- | --- |
| `find [words] [input]` | List APIs, best matches first |
| `quote <words> [input]` | The API a call would use, and its prices |
| `call <words> [input]` | Find the right API, pay for one call, print the answer |
| `price [token]`, `launches [n]`, `risk <token>`, `holders <token>`, `dev <token>`, `tx <hash>`, `payment <hash>`, `portfolio <wallet>`, `gas`, `read <link>`, `site <link or domain>`, `health <link>`, `jobs <words>` | Shortcuts for the official APIs |
| `spend` | Today's spending against your limits |
| `wallet` | What the wallet holds on Robinhood Chain and Base |
| `quota [wallet]` | The wallet's holder quota today: calls, used, left. Signs nothing |

`--chain base` (or `robinhood`) goes with the shortcuts that read a chain: `price` with a token, `launches`, `risk`,
`holders`, `dev`, `tx`, `payment`, `portfolio` and `gas`. Left out, they read Robinhood Chain, and Base when the
token, wallet or transaction is only there.

`--max` and `--daily` set the USDG limits (`--max-autonomo` and `--daily-autonomo` for $AUTONOMO), `--pay-with`
picks the token and `--borro <credit line>` borrows when the wallet is short. At a terminal it shows the price and
asks before paying; `--yes` skips the question, and scripts are never asked. The answer goes to stdout and the
receipt to stderr, so piping into `jq` works, and `--json` prints `{ data, receipt }` as one object. Exit codes: 0
done, 1 failed, 2 bad usage, 3 over a limit, 4 can't pay, 5 payment refused, 6 no such API.

A call the holder quota covers prints `Covered by this wallet's holder quota (7/10 calls left today), so nothing was
paid.` `--no-quota` (or `AUTONOMO_QUOTA=off`) pays for every call, and `--quota-holder <wallet>` (or
`AUTONOMO_QUOTA_HOLDER`) picks whose quota an agent several holders linked uses.

After `npm install -g autonomo-sdk` the command is `autonomo`. (`npx autonomo` is someone else's package.)

### Paying privately from the terminal

```bash
npx autonomo-sdk risk 0x86b57bcb9d249cf096cf8e21426c9dc9cafdec49 --private --dry-run   # the private price
npx autonomo-sdk risk 0x86b57bcb9d249cf096cf8e21426c9dc9cafdec49 --private             # pay from Gloam
```

`--private` pays from your private Gloam balance, so the payment doesn't link to a wallet. The command starts Gloam's
own server (`npx -y @gloamtrade/mcp`) on your machine for that one payment and stops it afterwards.

- Set Gloam up once: its key and limits go in `~/.gloam/agent.env` and USDG goes into its private balance (see
  [Pay privately with Gloam](https://autonomo.fun/docs/sdk#pay-privately-with-gloam)). The command never reads
  Gloam's key, and Gloam's server is never given `AUTONOMO_WALLET_KEY`.
- No `AUTONOMO_WALLET_KEY` is needed for private calls.
- The price includes Gloam's fee and counts against `--max` and `--daily`. It can't be combined with `--pay-with`
  or `--borro`.
- Paying can take a few minutes, since Gloam builds the payment's proofs on your machine.
- If Gloam paid but the API didn't answer, the error prints a payment header: run the same command again with
  `--retry-header <header>` to get the answer without paying twice.

## Limits

```ts
new Autonomo({
  privateKey,
  payWith: "auto", // or "usdg" / "autonomo" / "usdc" (USDC on Base)
  limits: {
    perCall: { usdg: "0.5", autonomo: "5000" }, // the defaults
    daily: { usdg: "5", autonomo: "10000" }, // per UTC day; Gloam and Borro count as USDG
  },
});
```

A call over a limit is refused before anything is signed, with the reason. Spending is kept in
`~/.autonomo/spend.json` (shared with the Python SDK); pass `spendStore: memoryStore()` or your own store to change
that.

## Runs with nobody watching

On a runner that starts fresh each time, such as GitHub Actions, the home folder is empty on every run, so the daily
limit would start again from zero. Keep the record somewhere that is saved between runs:

```bash
npx -y autonomo-sdk@0.3 risk 0x… --json --max 0.05 --daily 1 --spend-file memory/spend.json
```

`AUTONOMO_SPEND_FILE` does the same. A call is refused before it pays when the record can't be written. If writing
fails after a payment, you still get the answer, and the receipt has `spendRecorded: false`. The limit counts what this
record has seen, so two runs that each keep their own copy can both spend. The wallet's balance is the hard ceiling.

Without `AUTONOMO_WALLET_KEY`, the command uses the key in `AEON_X402_WALLET_PRIVATE_KEY`, the name x402 skill packs
share on Diel Cloud (formerly Aeon).

## Ref codes

`--ref CODE`, `AUTONOMO_REF` or `new Autonomo({ ref: "CODE" })` sends the ref code of whoever brought the call with each
paid one. Private calls can't carry it. How codes earn: [autonomo.fun/rewards](https://autonomo.fun/rewards).

## Holder quota

A wallet that held 1,000,000 Autonomo-token on average over the previous UTC day has 10 calls a day to Autonomo's
official APIs that the project pays for (5,000,000 or more: 50). A holder can link up to 3 agent wallets at
[autonomo.fun/quota](https://autonomo.fun/quota), and they share the holder's calls. Most calls count as one; a
dearer API counts for more (a Token Report counts as 5).

The SDK uses it on its own. Once a day the wallet signs a short message for a day pass (no transaction, no gas), and
each call carries the pass. A call the quota covers comes back with `route: "quota"` and `amount: "0"`, and doesn't
count against your limits. A call it can't cover (none left today, another provider's API) is paid as usual, and the
receipt's `quota` says why. Nothing about the quota can stop a call a payment would make.

```ts
await autonomo.quota(); // { calls: 10, used: 3, left: 7, holder: "0x…", … }: free, signs nothing

new Autonomo({ privateKey, quota: false }); // pay for every call
new Autonomo({ privateKey, quotaHolder: "0xHolder" }); // an agent several holders linked: whose calls to use
```

The day's pass is kept in `~/.autonomo/quota.json`, readable only by you; pass `quotaStore: memoryQuotaStore()` to
keep it in memory instead. Private calls (`private: true`) never use the quota, since the pass names the wallet.

## Private payments with Gloam

`private: true` pays from a private Gloam balance through Gloam's own MCP server, `@gloamtrade/mcp`, running on your
machine with its key and limits in `~/.gloam/agent.env`. The SDK calls its `gloam_fetch_paid` tool; Gloam cashes out
exactly the price through its relay and calls the API with it. The SDK holds no Gloam keys, and no wallet key is needed.
See the [SDK guide](https://autonomo.fun/docs/sdk) for the setup and a full example.

```ts
const autonomo = new Autonomo({
  gloam: {
    fetchPaid: async (args) => {
      // gloam: an MCP client for @gloamtrade/mcp. A private payment can take a few minutes, so wait up to 5.
      const out = await gloam.callTool({ name: "gloam_fetch_paid", arguments: args }, undefined, { timeout: 300_000 });
      return JSON.parse((out.content as Array<{ text: string }>)[0].text);
    },
  },
});
await autonomo.call("newest launches", { private: true });
```

A private call only ever pays through Gloam. If the API doesn't offer it, or Gloam isn't set up, it's refused, never
sent as a public payment. The price includes Gloam's cash-out fee (about 0.0105 USDG for a 0.01 call).

## Borrowing with Borro

```ts
const autonomo = new Autonomo({ privateKey, borro: { account: "0xYourCreditLine" } });
```

When the wallet can't afford a call, the SDK asks Borro's MCP server to prepare a borrow of just what it's short,
sends it from the wallet (this needs a little ETH for gas), waits for the USDG and pays. The line needs x402 bills
turned on; see [Pay with a Borro credit line](https://autonomo.fun/docs/borro). Borro's own daily limit still applies.

Borro's answer is checked before anything is signed. The SDK sends only one transaction: a `borrow` on your own credit
line, into this wallet, with no ETH attached, of no more than the call's price. Anything else in the answer, such as a
transfer, an approval or a second transaction, is refused with `borro_unsafe` and nothing is sent. The call's price is
still checked against your caps first.

## The receipt

| Field | |
| --- | --- |
| `api` | The API's slug and name |
| `route` | `usdg`, `autonomo`, `usdc`, `gloam`, `borro`, or `quota` when the holder quota covered the call |
| `amount`, `token`, `chain` | What was paid, and on which chain: `Robinhood Chain` or `Base` |
| `payer`, `payTo` | The wallet (or "private (Gloam)") and the API's payment address |
| `tx`, `explorer` | The payment transaction and its link on Blockscout, or on Basescan for Base |
| `borrowTxs`, `approveTx` | Borro borrows and the one-time Permit2 approval, when there were any |
| `spentToday` | Today's total against the daily budget |
| `quota` | When a day pass went with the call: `covered`, whose quota (`holder`), the calls `left`, and the `reason` it didn't cover the call |
| `rateUrl` | A link to say whether the answer was right: open it with `/good` or `/bad?why=stale` at the end, once, within 24 hours. Free and optional. Not there for private calls or calls the holder quota covered |

Errors are `AutonomoError` with a `code` such as `cannot_pay`, `over_limit`, `no_private_option`, `payment_refused`
or `api_error` (an API that failed on a call the holder quota covered: nothing paid, and the call doesn't count).
If an API fails after a payment is signed, the payment doesn't settle, so you aren't charged.
