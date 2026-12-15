# LangChain tools for Autonomo

Give a [LangChain](https://python.langchain.com) or LangGraph agent [Autonomo](https://autonomo.fun)'s paid APIs.
The agent finds the right API for its task, checks the price and pays for the call itself with x402, in USDG or
$AUTONOMO on Robinhood Chain, or USDC on Base. Spending caps are checked before anything is signed.

```bash
pip install langchain-autonomo
```

```python
import os
from langchain.agents import create_agent
from langchain_autonomo import AutonomoToolkit

toolkit = AutonomoToolkit(private_key=os.environ["AUTONOMO_WALLET_KEY"])
agent = create_agent("anthropic:claude-sonnet-5-5", toolkit.get_tools())

agent.invoke({"messages": [("user", "Is this token safe? 0x86b57bcb9d249cf096cf8e21426c9dc9cafdec49")]})
```

The agent searches with `autonomo_find_apis`, picks Token Risk, pays for it with `autonomo_call_api` and answers
from the report. No code was written for Token Risk; an API listed on Autonomo tomorrow works the same way.

Use a **new wallet just for the agent**, holding only what it may spend. Most APIs cost a few cents. A wallet with a
[holder quota](#holder-quota) pays nothing for its calls to Autonomo's official APIs until today's are used up.

## The tools

| Tool | | Pays |
| --- | --- | --- |
| `autonomo_find_apis` | The best APIs for a task, or all of them: what each does, its path, price and track record | No |
| `autonomo_get_price` | What one call would cost, and the exact URL | No |
| `autonomo_holder_quota` | This wallet's holder quota today: the calls the project pays for, used and left | No |
| `autonomo_call_api` | Calls the API, pays for it (or uses the holder quota) and returns the answer with a receipt | Yes |

Without a wallet key, `get_tools()` gives only the first two. The holder quota tool comes with the key, unless
`quota=False`.

## Limits

```python
AutonomoToolkit(
    private_key=...,
    per_call={"usdg": "0.5", "autonomo": "5000"},    # the most one call may cost (the defaults)
    daily={"usdg": "5", "autonomo": "10000"},        # per UTC day, kept in ~/.autonomo/spend.json
    max_calls=10,                                    # paid calls through this toolkit, then it stops (None: no limit);
                                                     # covered calls don't count
    max_output_chars=20_000,                         # longer answers are cut before they reach the model
)
```

A call over a limit is refused before anything is signed, and the agent is told why, so it can choose a cheaper API or
answer with what it has. If an API fails, the payment doesn't settle, so the agent isn't charged.

## Holder quota

A wallet that held 1,000,000 Autonomo-token on average over the previous UTC day has 10 calls a day to Autonomo's
official APIs that the project pays for (5,000,000 or more: 50). A holder can link up to 3 agent wallets at
[autonomo.fun/quota](https://autonomo.fun/quota), and they share the holder's calls. Most calls count as one; a
dearer API counts for more (a Token Report counts as 5).

The toolkit uses it on its own. Once a day the wallet signs a short message for a day pass (no transaction, no gas),
and calls to the official APIs (`official: true` in `autonomo_find_apis`) use it first. A covered call comes back with
`route: "quota"` and `amount: "0"`, and counts toward neither `max_calls` nor the spending limits;
`toolkit.covered_calls` counts them. A call the quota can't cover (none left today, another creator's API) is paid as
usual, and the receipt's `quota` says why.

```python
AutonomoToolkit(private_key=..., quota=False)                # pay for every call
AutonomoToolkit(private_key=..., quota_holder="0xHolder")    # an agent several holders linked: whose calls to use
```

The day's pass is kept in `~/.autonomo/quota.json`, readable only by you. Private calls never use the quota.

## Gloam, Borro and other options

The toolkit runs on the [Autonomo SDK](https://pypi.org/project/autonomo-sdk/). To pay privately through
[Gloam](https://gloam.trade), borrow from a [Borro](https://borro.markets) credit line, or set anything else the SDK
takes, make the client yourself and pass it in:

```python
from autonomo import Autonomo

client = Autonomo(private_key=..., borro_account="0xYourCreditLine")
toolkit = AutonomoToolkit(client, max_calls=5)
```

With Gloam set up, the agent can ask for `private: true`. A private call only ever pays through Gloam, never as a
public payment.

Full guide: [autonomo.fun/docs/langchain](https://autonomo.fun/docs/langchain).

## Tests

They run offline against a fake Autonomo and pay nothing:

```bash
pip install -e . pytest && pytest
```
