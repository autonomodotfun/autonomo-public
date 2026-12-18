"""LangChain tools for Autonomo: let an agent find a paid API on Autonomo, see its price and pay for a call.

    from langchain_autonomo import AutonomoToolkit

    tools = AutonomoToolkit(private_key=os.environ["AUTONOMO_WALLET_KEY"]).get_tools()

The payments are made by the Autonomo SDK (`autonomo` on PyPI), with its per-call and daily caps. On top of those,
the toolkit stops after `max_calls` paid calls, so a looping agent can't keep paying. A wallet with a holder quota (its
own, or a holder's that linked it) gets its calls to Autonomo's official APIs covered first, paying nothing.
"""

from __future__ import annotations

import json
import threading
from typing import Any, Optional

from autonomo import Api, Autonomo, AutonomoError
from langchain_core.tools import BaseTool, BaseToolkit, ToolException
from pydantic import BaseModel, ConfigDict, Field, PrivateAttr

__all__ = ["AutonomoToolkit", "FindApisTool", "GetPriceTool", "HolderQuotaTool", "CallApiTool"]
__version__ = "0.2.0"

DEFAULT_MAX_CALLS = 10
DEFAULT_MAX_OUTPUT_CHARS = 20_000
FIND_LIMIT = 15


class _Session:
    """What one toolkit has paid for, shared by its tools."""

    def __init__(self, max_calls: Optional[int]):
        self.max_calls = max_calls
        self.paid = 0
        self.covered = 0
        self.lock = threading.Lock()

    def reserve(self) -> None:
        with self.lock:
            if self.max_calls is not None and self.paid >= self.max_calls:
                raise ToolException(
                    f"over_limit: this agent already made {self.paid} paid calls, its limit (max_calls). Don't call again; answer with what you have."
                )
            self.paid += 1

    def release(self) -> None:
        with self.lock:
            self.paid -= 1

    def covered_call(self) -> None:
        """The holder quota covered a reserved call: nothing was paid, so it gives its place back."""
        with self.lock:
            self.paid -= 1
            self.covered += 1


def _api_dict(a: Api) -> dict:
    return {
        "slug": a.slug,
        "name": a.name,
        "description": a.description,
        "path": a.path,
        "price": a.price,
        "verified": a.verified,
        "official": a.official,
        "success_rate_30d": a.success_rate,
        "paid_calls_30d": a.paid_calls_30d,
    }


def _clip(text: str, limit: int) -> str:
    if len(text) <= limit:
        return text
    return text[:limit] + f"\n[cut: the answer was {len(text)} characters, the first {limit} are shown]"


def _err(e: AutonomoError) -> ToolException:
    return ToolException(f"{e.code}: {e}")


# ---------- Inputs ----------


class FindApisInput(BaseModel):
    query: str = Field(default="", description='What you need, in a few words, e.g. "is this token safe" or "wallet holdings". Empty lists every API.')
    input: Optional[str] = Field(
        default=None, description="The value you'll pass, if any: a token or wallet address, a transaction hash or a link. Only APIs that take it are shown."
    )


class PriceInput(BaseModel):
    slug: Optional[str] = Field(default=None, description="The API's slug from autonomo_find_apis, e.g. token-risk.")
    path: Optional[str] = Field(
        default=None,
        description="The API's path with every <placeholder> filled in, e.g. /risk/0x86b5...ec49. Leave empty to use the API's example path filled with input.",
    )
    query: str = Field(default="", description="Used only without a slug: what you need, to pick the best API.")
    input: Optional[str] = Field(default=None, description="The address, transaction hash, link or text to put in the path's <placeholder>.")


class QuotaInput(BaseModel):
    pass


class CallInput(PriceInput):
    private: bool = Field(default=False, description="Pay privately through Gloam. Only works when Gloam is set up; never falls back to a public payment.")


# ---------- Tools ----------


class _AutonomoTool(BaseTool):
    model_config = ConfigDict(arbitrary_types_allowed=True)
    client: Autonomo = Field(exclude=True)
    handle_tool_error: bool = True


class FindApisTool(_AutonomoTool):
    name: str = "autonomo_find_apis"
    description: str = (
        "Search Autonomo's paid APIs: crypto data on Robinhood Chain (token risk and prices, wallets, transactions, new launches) "
        "and more, such as reading web pages. Free. Returns the best matches with each API's slug, what it does, its path "
        "(with <placeholders> to fill), its price in USDG and $AUTONOMO, or USDC on Base, and its track record. Prefer verified APIs. "
        "official: true marks Autonomo's own APIs, the ones a holder quota covers."
    )
    args_schema: type[BaseModel] = FindApisInput

    def _run(self, query: str = "", input: Optional[str] = None, **_: Any) -> str:
        try:
            apis = self.client.find(query, input)
        except AutonomoError as e:
            raise _err(e)
        if not apis:
            return json.dumps({"apis": [], "note": "No API matches. Try other words, or an empty query to list them all."})
        return json.dumps({"apis": [_api_dict(a) for a in apis[:FIND_LIMIT]]})


class GetPriceTool(_AutonomoTool):
    name: str = "autonomo_get_price"
    description: str = (
        "See what one call to an Autonomo API costs, without paying: the exact URL and every way to pay it. Free. "
        "Give the slug and path from autonomo_find_apis, or a query and input to pick the API."
    )
    args_schema: type[BaseModel] = PriceInput

    def _run(self, slug: Optional[str] = None, path: Optional[str] = None, query: str = "", input: Optional[str] = None, **_: Any) -> str:
        try:
            q = self.client.quote(query, input=input, slug=slug, path=path)
        except AutonomoError as e:
            raise _err(e)
        return json.dumps({"api": {"slug": q["api"].slug, "name": q["api"].name}, "url": q["url"], "offers": q["offers"]})


class HolderQuotaTool(_AutonomoTool):
    name: str = "autonomo_holder_quota"
    description: str = (
        "See this agent wallet's holder quota today: how many calls to Autonomo's official APIs the project pays for, and "
        "how many are left. Free, and it signs nothing. A wallet has one when it held 1,000,000 Autonomo-token on average "
        "the day before, or when a holder linked it as an agent."
    )
    args_schema: type[BaseModel] = QuotaInput

    def _run(self, **_: Any) -> str:
        try:
            q = self.client.quota()
        except AutonomoError as e:
            raise _err(e)
        if q is None:
            return json.dumps({"quota": None, "note": "The holder quota is switched off on Autonomo right now, so every call is paid."})
        if not q["calls"]:
            note = "This wallet has no holder quota today, so every call is paid."
        elif not q["left"]:
            note = "Today's calls are used up, so calls are paid until the next UTC day."
        else:
            note = "Calls to Autonomo's official APIs (official: true) use these first and cost nothing. Most count as one call; a dearer API counts for more."
        keep = ("wallet", "holder", "day", "calls", "used", "left")
        return json.dumps({"quota": {k: q[k] for k in keep}, "note": note})


_CALL_DESCRIPTION = (
    "Call an Autonomo API and pay for it from this agent's wallet, then return its answer and a receipt with the "
    "payment's transaction link. Give the slug and path from autonomo_find_apis (best), or a query and input. "
    "The price is checked against the spending limits before anything is signed; failed calls aren't charged. "
)
_CALL_PAYS = "Each call costs money, so call only what the task needs."
_CALL_QUOTA = (
    "When this wallet has a holder quota, calls to Autonomo's official APIs use it first and cost nothing until today's "
    "calls are used up (the receipt's route is then quota). Other calls cost money, so call only what the task needs."
)


class CallApiTool(_AutonomoTool):
    name: str = "autonomo_call_api"
    description: str = _CALL_DESCRIPTION + _CALL_PAYS
    args_schema: type[BaseModel] = CallInput
    max_output_chars: int = DEFAULT_MAX_OUTPUT_CHARS
    _session: _Session = PrivateAttr()

    def __init__(self, session: Optional[_Session] = None, **kwargs: Any):
        super().__init__(**kwargs)
        self._session = session or _Session(DEFAULT_MAX_CALLS)

    def _run(
        self,
        slug: Optional[str] = None,
        path: Optional[str] = None,
        query: str = "",
        input: Optional[str] = None,
        private: bool = False,
        **_: Any,
    ) -> str:
        self._session.reserve()
        try:
            result = self.client.call(query, input=input, slug=slug, path=path, private=private)
        except AutonomoError as e:
            # A call paid but not answered (paid_not_served) still counts. Anything else gives its place back, such as an
            # API that failed on a call the holder quota covered (api_error).
            if e.code != "paid_not_served":
                self._session.release()
            raise _err(e)
        except Exception:
            self._session.release()
            raise
        if result.receipt.route == "quota":
            self._session.covered_call()
        text = result.data if isinstance(result.data, str) else json.dumps(result.data)
        # A long answer is cut to fit the model's context; the payment was for the whole answer either way.
        data = _clip(text, self.max_output_chars) if len(text) > self.max_output_chars else result.data
        return json.dumps({"receipt": result.receipt.to_dict(), "data": data})


# ---------- The toolkit ----------


class AutonomoToolkit(BaseToolkit):
    """Autonomo's tools for a LangChain or LangGraph agent.

    Pass a wallet key (a new wallet just for the agent) to let it pay, or an `Autonomo` client you set up yourself, for
    example with Gloam or Borro. Without either, only the free tools are given: finding APIs and their prices.
    """

    model_config = ConfigDict(arbitrary_types_allowed=True)
    client: Autonomo = Field(exclude=True)
    max_calls: Optional[int] = DEFAULT_MAX_CALLS
    max_output_chars: int = DEFAULT_MAX_OUTPUT_CHARS
    _session: _Session = PrivateAttr()

    def __init__(
        self,
        client: Optional[Autonomo] = None,
        *,
        private_key: Optional[str] = None,
        pay_with: str = "auto",
        per_call: Optional[dict] = None,
        daily: Optional[dict] = None,
        max_calls: Optional[int] = DEFAULT_MAX_CALLS,
        max_output_chars: int = DEFAULT_MAX_OUTPUT_CHARS,
        **sdk_options: Any,
    ):
        if client is not None and (private_key or per_call or daily or sdk_options or pay_with != "auto"):
            raise ValueError("Pass either an Autonomo client or the options to make one, not both.")
        if client is None:
            client = Autonomo(private_key=private_key, pay_with=pay_with, per_call=per_call, daily=daily, **sdk_options)
        if max_calls is not None and max_calls < 0:
            raise ValueError("max_calls should be 0 or more, or None for no limit.")
        super().__init__(client=client, max_calls=max_calls, max_output_chars=max_output_chars)
        self._session = _Session(max_calls)

    @property
    def can_pay(self) -> bool:
        """True when the toolkit gives the paying tool: a wallet key or Gloam is set, and max_calls isn't 0."""
        return bool(self.client.address or self.client.gloam_fetch_paid) and self.max_calls != 0

    @property
    def quota_on(self) -> bool:
        """True when calls use the holder quota first: a wallet key is set (it signs the day pass) and quota isn't False."""
        return bool(self.client.address) and getattr(self.client, "use_quota", False)

    @property
    def paid_calls(self) -> int:
        """Paid calls made through this toolkit's tools so far."""
        return self._session.paid

    @property
    def covered_calls(self) -> int:
        """Calls the holder quota covered so far: nothing was paid for them, and they don't count toward max_calls."""
        return self._session.covered

    def get_tools(self) -> list[BaseTool]:
        tools: list[BaseTool] = [FindApisTool(client=self.client), GetPriceTool(client=self.client)]
        if self.can_pay:
            if self.quota_on:
                tools.append(HolderQuotaTool(client=self.client))
            description = _CALL_DESCRIPTION + (_CALL_QUOTA if self.quota_on else _CALL_PAYS)
            tools.append(CallApiTool(client=self.client, session=self._session, max_output_chars=self.max_output_chars, description=description))
        return tools
