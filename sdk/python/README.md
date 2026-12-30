# Autonomo SDK for Python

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
pip install autonomo-sdk
```

The same package is also on PyPI as `autonomo`. Either way, you import it as `autonomo`.

Full examples for each way to pay: [autonomo.fun/docs/sdk](https://autonomo.fun/docs/sdk).

```python
import os
from autonomo import Autonomo

autonomo = Autonomo(private_key=os.environ["AUTONOMO_WALLET_KEY"])

result = autonomo.call("is this token safe", input="0x86b57bcb9d249cf096cf8e21426c9dc9cafdec49")
print(result.data)
print(result.receipt.route, result.receipt.amount, result.receipt.token, result.receipt.explorer)
```

Use a **new wallet just for the agent**, holding only what it may spend. A little USDG covers many calls (most APIs
cost a few cents). Paying in $AUTONOMO needs a little ETH once, for a Permit2 approval.

## Finding APIs without paying

```python
autonomo = Autonomo()                      # no key needed to look
autonomo.find("wallet holdings")           # best matches first
autonomo.quote("explain this transaction", input="0x…")   # the API, the URL and every price
```

To skip the search, name the API: `autonomo.call(slug="token-risk", path="/risk/0x…")`.

To see what the wallet can pay with, `autonomo.balances()` returns what it holds on both chains: USDG, $AUTONOMO
and ETH on Robinhood Chain, and USDC on Base. It only reads.

## Limits

```python
Autonomo(
    private_key=...,
    pay_with="auto",                                  # or "usdg" / "autonomo" / "usdc" (USDC on Base)
    per_call={"usdg": "0.5", "autonomo": "5000"},     # the defaults
    daily={"usdg": "5", "autonomo": "10000"},         # per UTC day; Gloam and Borro count as USDG
)
```

A call over a limit is refused before anything is signed, with the reason. Spending is kept in
`~/.autonomo/spend.json` (shared with the TypeScript SDK); pass `spend_store=MemoryStore()` or your own store to change
that.

## Holder quota

A wallet that held 1,000,000 Autonomo-token on average over the previous UTC day has 10 calls a day to Autonomo's
official APIs that the project pays for (5,000,000 or more: 50). A holder can link up to 3 agent wallets at
[autonomo.fun/quota](https://autonomo.fun/quota), and they share the holder's calls. Most calls count as one; a
dearer API counts for more (a Token Report counts as 5).

The SDK uses it on its own. Once a day the wallet signs a short message for a day pass (no transaction, no gas), and
each call carries the pass. A call the quota covers comes back with `route == "quota"` and `amount == "0"`, and doesn't
count against your limits. A call it can't cover (none left today, another provider's API) is paid as usual, and the
receipt's `quota` says why. Nothing about the quota can stop a call a payment would make.

```python
autonomo.quota()   # {"calls": 10, "used": 3, "left": 7, "holder": "0x…", …}: free, signs nothing

Autonomo(private_key=..., quota=False)               # pay for every call
Autonomo(private_key=..., quota_holder="0xHolder")   # an agent several holders linked: whose calls to use
```

The day's pass is kept in `~/.autonomo/quota.json`, readable only by you and shared with the TypeScript SDK; pass
`quota_store=MemoryQuotaStore()` to keep it in memory instead. Private calls (`private=True`) never use the quota,
since the pass names the wallet. `find()` marks the APIs it covers with `official`.

## Private payments with Gloam

`private=True` pays from a private Gloam balance through Gloam's own MCP server, `@gloamtrade/mcp`, running on your
machine with its key and limits in `~/.gloam/agent.env`. The SDK calls its `gloam_fetch_paid` tool; Gloam cashes out
exactly the price through its relay and calls the API with it. The SDK holds no Gloam keys, and no wallet key is needed.
See the [SDK guide](https://autonomo.fun/docs/sdk) for the setup and a full example (it uses `pip install mcp`).

```python
def fetch_paid(args):   # runs gloam_fetch_paid on an MCP session with @gloamtrade/mcp
    call = gloam.call_tool("gloam_fetch_paid", args, read_timeout_seconds=timedelta(minutes=5))  # can take minutes
    out = asyncio.run_coroutine_threadsafe(call, loop).result()
    return json.loads(out.content[0].text)

autonomo = Autonomo(gloam_fetch_paid=fetch_paid)
autonomo.call("newest launches", private=True)
```

A private call only ever pays through Gloam. If the API doesn't offer it, or Gloam isn't set up, it's refused, never
sent as a public payment. The price includes Gloam's cash-out fee (about 0.0105 USDG for a 0.01 call).

## Borrowing with Borro

```python
autonomo = Autonomo(private_key=..., borro_account="0xYourCreditLine")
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
| `payer`, `pay_to` | The wallet (or "private (Gloam)") and the API's payment address |
| `tx`, `explorer` | The payment transaction and its link on Blockscout, or on Basescan for Base |
| `borrow_txs`, `approve_tx` | Borro borrows and the one-time Permit2 approval, when there were any |
| `spent_today` | Today's total against the daily budget |
| `quota` | When a day pass went with the call: `covered`, whose quota (`holder`), the calls `left`, and the `reason` it didn't cover the call |
| `rate_url` | A link to say whether the answer was right: open it with `/good` or `/bad?why=stale` at the end, once, within 24 hours. Free and optional. Not there for private calls or calls the holder quota covered |

Errors are `AutonomoError` with a `code` such as `cannot_pay`, `over_limit`, `no_private_option`, `payment_refused`
or `api_error` (an API that failed on a call the holder quota covered: nothing paid, and the call doesn't count).
If an API fails after a payment is signed, the payment doesn't settle, so you aren't charged.
