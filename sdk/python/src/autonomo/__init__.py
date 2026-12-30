"""Autonomo SDK: one call that finds the right paid API on Autonomo, pays for it on Robinhood Chain or Base and returns
the answer with a receipt.

    from autonomo import Autonomo
    autonomo = Autonomo(private_key=os.environ["AUTONOMO_WALLET_KEY"])
    result = autonomo.call("is this token safe", input="0x…")
    result.data, result.receipt

How a call is paid, in order:
    private=True   Only through Gloam, from a private balance, so the payment doesn't link to the wallet. Never falls
                   back to a public payment, and never uses the holder quota.
    holder quota   A wallet that held 1,000,000 Autonomo-token on average the day before (or an agent wallet a holder
                   linked) has calls to Autonomo's official APIs that the project pays for. Once a UTC day the wallet
                   signs a short message (no transaction) for a day pass, and the call carries it: a call the quota
                   covers comes back answered, with nothing paid. On by default; quota=False pays for every call.
    otherwise      USDG, then $AUTONOMO on Robinhood Chain, then USDC on Base (or just the one set in pay_with), from the
                   wallet, whichever it can afford. The same key is the same wallet on both chains. If it can't afford
                   any and a Borro credit line is set, it borrows the USDG it's short and pays.
Every paying route checks the per-call cap and the daily budget before anything is signed or sent. USDG and USDC are
both dollars, so they share the dollar limits (per_call["usdg"] and daily["usdg"]). Calls the holder quota covers
don't count against them.
"""

from __future__ import annotations

import base64
import json
import os
import re
import secrets
import threading
import time
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from typing import Any, Callable, Literal, Optional, Protocol
from urllib.parse import quote as urlquote, urlparse

import httpx
from eth_account import Account
from eth_account.messages import encode_defunct
from eth_utils import to_checksum_address

__version__ = "0.2.0"
__all__ = [
    "Autonomo",
    "AutonomoError",
    "Api",
    "Receipt",
    "QuotaUse",
    "CallResult",
    "MemoryStore",
    "FileStore",
    "MemoryQuotaStore",
    "FileQuotaStore",
    "quota_message",
    "rank_apis",
    "find_transactions",
    "check_borrow",
]

NETWORK = "eip155:4663"
CHAIN_ID = 4663
EXPLORER = "https://robinhoodchain.blockscout.com"
BASE_NETWORK = "eip155:8453"
BASE_CHAIN_ID = 8453
BASE_EXPLORER = "https://basescan.org"
BASE_RPC = "https://mainnet.base.org"
PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3"
PERMIT2_PROXY = "0x402085c248EeA27D92E8b30b2C58ed07f9E20001"  # x402's exact-scheme Permit2 proxy
BORRO_MCP = "https://borro.markets/mcp"
MAX_UINT256 = 2**256 - 1

TokenName = Literal["usdg", "autonomo", "usdc"]
# "quota": the holder quota covered the call, so the wallet paid nothing (amount "0").
Route = Literal["usdg", "autonomo", "usdc", "gloam", "borro", "quota"]


@dataclass(frozen=True)
class Token:
    name: str
    symbol: str
    address: str
    decimals: int
    network: str = NETWORK
    chain_id: int = CHAIN_ID
    explorer: str = EXPLORER
    chain: str = "Robinhood Chain"


TOKENS = {
    "usdg": Token("usdg", "USDG", "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", 6),
    "autonomo": Token("autonomo", "AUTONOMO", "0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96", 18),
    "usdc": Token("usdc", "USDC", "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", 6, BASE_NETWORK, BASE_CHAIN_ID, BASE_EXPLORER, "Base"),
}
DEFAULT_PER_CALL = {"usdg": "0.5", "autonomo": "5000"}
DEFAULT_DAILY = {"usdg": "5", "autonomo": "10000"}
LIMITS = ("usdg", "autonomo")  # USDC on Base is held to the USDG (dollar) limits


def _limit_of(token: str) -> str:
    return "autonomo" if token == "autonomo" else "usdg"


def _label(token: Token) -> str:
    return "USDC on Base" if token.name == "usdc" else token.symbol


class AutonomoError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _fail(code: str, message: str):
    raise AutonomoError(code, message)


def _units(amount: str, decimals: int) -> int:
    return int(Decimal(amount) * (10**decimals))


def _fmt(amount: int, decimals: int) -> str:
    s = format(Decimal(amount) / (Decimal(10) ** decimals), "f")
    return s.rstrip("0").rstrip(".") if "." in s else s


def _today() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def _b64(obj: Any) -> str:
    return base64.b64encode(json.dumps(obj, separators=(",", ":")).encode()).decode()


def _unb64(h: Optional[str]) -> Optional[dict]:
    if not h:
        return None
    try:
        return json.loads(base64.b64decode(h))
    except Exception:
        return None


# ---------- Public types ----------


@dataclass
class Api:
    slug: str
    name: str
    description: str
    path: str
    price: dict
    verified: bool
    success_rate: Optional[float]
    paid_calls_30d: int
    # One of Autonomo's official APIs: the holder price and the holder quota apply to it.
    official: bool = False


@dataclass
class QuotaUse:
    """What the holder quota did for a call. On a receipt when a day pass went with the call."""

    # True when the quota covered the call: the wallet paid nothing.
    covered: bool
    # The wallet whose quota it is: this wallet, or the holder that linked it as an agent.
    holder: str
    # Calls left today out of the day's calls, e.g. "7/10", when the gateway said.
    left: Optional[str] = None
    # Why it didn't cover the call: used (none left today), too-few-left (this API counts for more calls than are
    # left), daily-limit (the day's limit for everyone is reached), not-covered (not an official API, or too dear), or
    # not-accepted (the pass wasn't valid; a new one is asked for next time).
    reason: Optional[str] = None


@dataclass
class Receipt:
    api: dict
    url: str
    route: str
    amount: str
    token: str
    payer: str
    pay_to: str
    tx: Optional[str]
    explorer: Optional[str]
    borrow_txs: list = field(default_factory=list)
    approve_tx: Optional[str] = None
    at: str = ""
    spent_today: str = ""
    chain: str = "Robinhood Chain"  # the chain the payment was made on: "Robinhood Chain" or "Base"
    # Paid at the holder price: half, because the wallet held $20 of Autonomo-token on average the day before.
    holder_price: bool = False
    # What the holder quota did, when a day pass went with the call.
    quota: Optional[QuotaUse] = None
    # Where to say whether the answer was right: open it with /good or /bad?why=... at the end, once, within 24 hours.
    # Free and optional. None when the call can't be rated (private calls and calls the holder quota covered).
    rate_url: Optional[str] = None

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class CallResult:
    data: Any
    receipt: Receipt


class SpendStore(Protocol):
    def get(self, day: str) -> dict: ...
    def add(self, day: str, token: str, amount: int) -> None: ...


class MemoryStore:
    """Keeps spending in memory only, for tests or short-lived agents."""

    def __init__(self):
        self.days: dict[str, dict[str, int]] = {}

    def get(self, day: str) -> dict:
        return dict(self.days.get(day, {}))

    def add(self, day: str, token: str, amount: int) -> None:
        d = self.days.setdefault(day, {})
        d[token] = d.get(token, 0) + amount


class FileStore:
    """Today's spending in a JSON file, ~/.autonomo/spend.json by default (shared with the TypeScript SDK)."""

    def __init__(self, path: Optional[str] = None):
        self.path = Path(path) if path else Path.home() / ".autonomo" / "spend.json"

    def _read(self) -> dict:
        try:
            return json.loads(self.path.read_text())
        except Exception:
            return {}

    def get(self, day: str) -> dict:
        s = self._read()
        if s.get("date") != day:
            return {}
        return {k: int(s.get(k, 0)) for k in ("usdg", "autonomo", "usdc")}

    def add(self, day: str, token: str, amount: int) -> None:
        s = self._read()
        cur = s if s.get("date") == day else {"date": day}
        cur[token] = str(int(cur.get(token, 0)) + amount)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps(cur))


# ---------- Holder quota ----------


def quota_message(wallet: str, day: str) -> str:
    """The message a wallet signs for its day pass, as Autonomo checks it."""
    return f"Autonomo quota · {wallet.lower()} · {day}"


class QuotaStore(Protocol):
    """Where day passes are kept. An entry is {pass, holder, calls} for a pass, or {none} with why there is none, and
    `until`: when it ends or when to ask again, in milliseconds since 1970. A pass lets calls use the holder's quota
    until then, so keep the store as private as the spending file."""

    def get(self, key: str) -> Optional[dict]: ...
    def set(self, key: str, entry: Optional[dict]) -> None: ...


def _now_ms() -> int:
    return int(time.time() * 1000)


def _next_utc_midnight(now_ms: int) -> int:
    return (now_ms // 86_400_000 + 1) * 86_400_000


class MemoryQuotaStore:
    """Keeps day passes in memory only, for tests or long-running agents."""

    def __init__(self):
        self.entries: dict[str, dict] = {}

    def get(self, key: str) -> Optional[dict]:
        return self.entries.get(key)

    def set(self, key: str, entry: Optional[dict]) -> None:
        if entry:
            self.entries[key] = entry
        else:
            self.entries.pop(key, None)


class FileQuotaStore:
    """Day passes in a JSON file, ~/.autonomo/quota.json by default, readable only by you. Shared with the TypeScript
    SDK and CLI, so one pass a day serves both."""

    def __init__(self, path: Optional[str] = None):
        self.path = Path(path) if path else Path.home() / ".autonomo" / "quota.json"

    def _read(self) -> dict:
        try:
            all_ = json.loads(self.path.read_text())
            return all_ if isinstance(all_, dict) else {}
        except Exception:
            return {}

    def get(self, key: str) -> Optional[dict]:
        entry = self._read().get(key)
        return entry if isinstance(entry, dict) else None

    def set(self, key: str, entry: Optional[dict]) -> None:
        now = _now_ms()
        keep = {k: e for k, e in self._read().items() if k != key and isinstance(e, dict) and (e.get("until") or 0) > now}
        if entry:
            keep[key] = entry
        self.path.parent.mkdir(parents=True, exist_ok=True)
        # The file holds passes, so only this user may read it.
        fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write(json.dumps(keep))
        try:
            os.chmod(self.path, 0o600)
        except OSError:
            pass


QUOTA_RETRY_SOON = 5 * 60_000  # the server couldn't answer
QUOTA_RETRY_LATER = 60 * 60_000  # no quota for this wallet: a holder may link it later in the day


def _is_quota_message_for(message: str, wallet: str, now_ms: int) -> bool:
    """Only a day-pass message of exactly this form, for this wallet, for a day within a day of now, is ever signed."""
    m = re.fullmatch(r"Autonomo quota · (0x[0-9a-f]{40}) · (\d{4}-\d{2}-\d{2})", message)
    if not m or m.group(1) != wallet.lower():
        return False
    try:
        day = datetime.strptime(m.group(2), "%Y-%m-%d").replace(tzinfo=timezone.utc)
    except ValueError:
        return False
    return abs(int(day.timestamp() * 1000) - (now_ms // 86_400_000) * 86_400_000) <= 86_400_000


def _quota_refusal_text(q: Optional[QuotaUse]) -> Optional[str]:
    """Why the holder quota didn't cover a call, in words, when that's worth telling a wallet that then can't pay."""
    if not q:
        return None
    left = f" ({q.left})" if q.left else ""
    if q.reason == "used":
        return f"the holder quota has no calls left today{left}"
    if q.reason == "too-few-left":
        return f"this API counts for more holder calls than are left today{left}"
    if q.reason == "daily-limit":
        return "the holder quota's limit for today is reached"
    return None


def _ms_of(iso: Any) -> Optional[int]:
    if not isinstance(iso, str):
        return None
    try:
        return int(datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp() * 1000)
    except ValueError:
        return None


# ---------- Finding the right API ----------


def _kind_of(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    if re.fullmatch(r"0x[0-9a-fA-F]{64}", value):
        return "tx"
    if re.fullmatch(r"0x[0-9a-fA-F]{40}", value):
        return "address"
    if re.match(r"https?://", value, re.I):
        return "url"
    return "text"


def _placeholders(path: str) -> list[str]:
    return [m.lower() for m in re.findall(r"<([^>]+)>", path)]


def _fits(path: str, kind: Optional[str]) -> bool:
    ph = _placeholders(path)
    if kind is None:
        return not ph
    if len(ph) != 1:
        return False
    p = ph[0]
    if kind == "tx":
        return bool(re.search(r"transaction|hash", p))
    if kind == "address":
        return "address" in p
    if kind == "url":
        return bool(re.search(r"url|link", p))
    return not re.search(r"address|hash|url|link", p)


def _fill(path: str, value: Optional[str]) -> str:
    if value is None:
        return path

    def repl(m: re.Match) -> str:
        return urlquote(value, safe="") if re.search(r"url|link", m.group(1), re.I) else value

    return re.sub(r"<([^>]+)>", repl, path, count=1)


def rank_apis(apis: list[Api], query: str, input: Optional[str] = None) -> list[Api]:
    """Ranks APIs for a query and input: word matches first, then a fitting path, then verified and the track record."""
    words = [w for w in re.split(r"[^a-z0-9$]+", query.lower()) if len(w) > 2]
    kind = _kind_of(input)
    scored = []
    for a in apis:
        if not _fits(a.path, kind):
            continue
        hay = f"{a.slug} {a.name} {a.description}".lower()
        hits = sum(1 for w in words if w in hay)
        if hits == 0 and words:
            continue
        rate = a.success_rate if a.success_rate is not None else 0.5
        trust = (1 if a.verified else 0) + rate + min(a.paid_calls_30d, 100) / 1000
        scored.append((hits, trust, a))
    scored.sort(key=lambda s: (-s[0], -s[1]))
    return [s[2] for s in scored]


# ---------- Typed data ----------


def eip3009_typed_data(auth: dict, asset: str, name: str, version: str, chain_id: int = CHAIN_ID) -> dict:
    return {
        "domain": {"name": name, "version": version, "chainId": chain_id, "verifyingContract": to_checksum_address(asset)},
        "types": {
            "TransferWithAuthorization": [
                {"name": "from", "type": "address"},
                {"name": "to", "type": "address"},
                {"name": "value", "type": "uint256"},
                {"name": "validAfter", "type": "uint256"},
                {"name": "validBefore", "type": "uint256"},
                {"name": "nonce", "type": "bytes32"},
            ]
        },
        "message": {
            "from": to_checksum_address(auth["from"]),
            "to": to_checksum_address(auth["to"]),
            "value": int(auth["value"]),
            "validAfter": int(auth["validAfter"]),
            "validBefore": int(auth["validBefore"]),
            "nonce": bytes.fromhex(auth["nonce"][2:]),
        },
    }


def permit2_typed_data(auth: dict) -> dict:
    return {
        "domain": {"name": "Permit2", "chainId": CHAIN_ID, "verifyingContract": PERMIT2},
        "types": {
            "PermitWitnessTransferFrom": [
                {"name": "permitted", "type": "TokenPermissions"},
                {"name": "spender", "type": "address"},
                {"name": "nonce", "type": "uint256"},
                {"name": "deadline", "type": "uint256"},
                {"name": "witness", "type": "Witness"},
            ],
            "TokenPermissions": [{"name": "token", "type": "address"}, {"name": "amount", "type": "uint256"}],
            "Witness": [{"name": "to", "type": "address"}, {"name": "validAfter", "type": "uint256"}],
        },
        "message": {
            "permitted": {"token": to_checksum_address(auth["permitted"]["token"]), "amount": int(auth["permitted"]["amount"])},
            "spender": to_checksum_address(auth["spender"]),
            "nonce": int(auth["nonce"]),
            "deadline": int(auth["deadline"]),
            "witness": {"to": to_checksum_address(auth["witness"]["to"]), "validAfter": int(auth["witness"]["validAfter"])},
        },
    }


def _sign_typed(key: str, typed: dict) -> str:
    signed = Account.sign_typed_data(key, domain_data=typed["domain"], message_types=typed["types"], message_data=typed["message"])
    return "0x" + bytes(signed.signature).hex()


def find_transactions(value: Any) -> list[dict]:
    """Every transaction ({to, data}) inside a tool result, in order, skipping the typed data to sign."""
    out: list[dict] = []

    def walk(v: Any) -> None:
        if isinstance(v, list):
            for x in v:
                walk(x)
            return
        if not isinstance(v, dict):
            return
        to, data = v.get("to"), v.get("data")
        if isinstance(to, str) and re.fullmatch(r"0x[0-9a-fA-F]{40}", to) and isinstance(data, str) and re.fullmatch(r"0x[0-9a-fA-F]+", data):
            out.append({"to": to, "data": data, "value": None if v.get("value") is None else str(v["value"])})
            return
        for k, x in v.items():
            if k != "typed_data":
                walk(x)

    walk(value)
    return out


BORROW_SELECTOR = "0x4b3fd148"  # borrow(uint256 amount, address to) on a Borro credit line


def check_borrow(txs: list[dict], line: str, wallet: str, most: int) -> dict:
    """The one transaction an honest Borro credit_bill answer holds: "one unsigned borrow of just what it is short, from
    the line to the wallet itself". Anything else is refused before it is signed: another target, ETH value, another
    function, another recipient, more than the call's price, or more than one transaction."""

    def refuse(why: str) -> None:
        _fail("borro_unsafe", f"Borro's answer wasn't a plain borrow from your line into this wallet ({why}), so nothing was signed or sent.")

    if not txs:
        refuse("it held no borrow transaction")
    if len(txs) > 1:
        refuse(f"it held {len(txs)} transactions, and a borrow is one")
    t = txs[0]
    if t["to"].lower() != line.lower():
        refuse(f"it goes to {t['to']}, not your credit line {line}")
    raw = t.get("value")
    try:
        value = 0 if raw in (None, "") else int(raw, 0) if isinstance(raw, str) else int(raw)
    except (TypeError, ValueError):
        refuse(f'its value "{raw}" isn\'t a number')
    if value != 0:
        refuse(f"it sends {value / 10**18} ETH")
    data = t["data"].lower()
    if not data.startswith(BORROW_SELECTOR):
        refuse(f"it calls {data[:10]}, not borrow")
    if len(data) != 10 + 128:
        refuse("its borrow arguments aren't an amount and a recipient")
    amount = int(data[10:74], 16)
    word = data[74:]
    if not word.startswith("0" * 24):
        refuse("its recipient isn't an address")
    to = "0x" + word[24:]
    if to != wallet.lower():
        refuse(f"it borrows into {to_checksum_address(to)}, not this wallet")
    if amount == 0:
        refuse("it borrows nothing")
    if amount > most:
        refuse(f"it borrows {_fmt(amount, 6)} USDG, more than the call's {_fmt(most, 6)}")
    return {"to": to_checksum_address(t["to"]), "data": data, "amount": amount}


# ---------- The client ----------

GloamFetchPaid = Callable[[dict], dict]
"""Runs Gloam's gloam_fetch_paid tool (from `npx -y @gloamtrade/mcp`) with these arguments ({url, maxAmount, prefer})
and returns its result: Gloam cashes out exactly the quoted USDG from your private balance through its relay, retries the
request with the payment, and answers {"status": "ok", "hash": ..., "body": ..., "httpStatus": ...}. The SDK holds no
Gloam keys."""


class Autonomo:
    def __init__(
        self,
        private_key: Optional[str] = None,
        pay_with: str = "auto",
        per_call: Optional[dict] = None,
        daily: Optional[dict] = None,
        gloam_fetch_paid: Optional[GloamFetchPaid] = None,
        borro_account: Optional[str] = None,
        borro_mcp_url: str = BORRO_MCP,
        spend_store: Optional[SpendStore] = None,
        base_url: str = "https://autonomo.fun",
        rpc_url: str = "https://rpc.mainnet.chain.robinhood.com",
        http: Optional[httpx.Client] = None,
        base_rpc_url: str = BASE_RPC,
        quota: bool = True,
        quota_holder: Optional[str] = None,
        quota_store: Optional[QuotaStore] = None,
    ):
        """`quota`: use the holder quota when the wallet has one (calls to Autonomo's official APIs that the project pays
        for). Calls it can't cover are paid as usual. `quota_holder`: for an agent wallet several holders linked, whose
        quota to use. `quota_store`: where the day's pass is kept, ~/.autonomo/quota.json by default."""
        key = (private_key or "").strip()
        if key and not re.fullmatch(r"0x[0-9a-fA-F]{64}", key):
            _fail("bad_key", "private_key should be 0x followed by 64 hex characters.")
        self._key = key or None
        self.address: Optional[str] = Account.from_key(key).address if key else None
        if pay_with not in ("auto", "usdg", "autonomo", "usdc"):
            _fail("bad_option", 'pay_with should be "auto", "usdg", "autonomo" or "usdc".')
        self.pay_with = pay_with
        pc = {**DEFAULT_PER_CALL, **(per_call or {})}
        dl = {**DEFAULT_DAILY, **(daily or {})}
        self.per_call = {t: _units(pc[t], TOKENS[t].decimals) for t in LIMITS}
        self.daily = {t: _units(dl[t], TOKENS[t].decimals) for t in LIMITS}
        self.gloam_fetch_paid = gloam_fetch_paid
        self.borro_account = to_checksum_address(borro_account) if borro_account else None
        self.borro_mcp_url = borro_mcp_url
        self.store: SpendStore = spend_store or FileStore()
        self.base = base_url.rstrip("/")
        self.rpc_url = rpc_url
        self.base_rpc_url = base_rpc_url
        self.http = http or httpx.Client(timeout=30, follow_redirects=False)
        self.use_quota = quota is not False
        holder = (quota_holder or "").strip()
        if holder and not re.fullmatch(r"0x[0-9a-fA-F]{40}", holder):
            _fail("bad_holder", "quota_holder should be a wallet address: 0x and 40 hex characters.")
        self.quota_holder: Optional[str] = to_checksum_address(holder) if holder else None
        self.quota_store: QuotaStore = quota_store or FileQuotaStore()
        self._quota_lock = threading.Lock()

    # ----- Public -----

    def balances(self) -> dict:
        """What the wallet holds on both chains, in whole tokens: USDG, $AUTONOMO and ETH on Robinhood Chain, and USDC on
        Base. Free, and it signs nothing. A chain that can't be read right now comes back as None."""
        if not self.address:
            _fail("no_wallet", "No wallet set. Pass private_key (a wallet just for this agent).")

        def robinhood() -> Optional[dict]:
            try:
                return {
                    "usdg": _fmt(self._balance(TOKENS["usdg"].address, self.address), 6),
                    "autonomo": _fmt(self._balance(TOKENS["autonomo"].address, self.address), 18),
                    "eth": _fmt(int(self._rpc("eth_getBalance", [self.address, "latest"]), 16), 18),
                }
            except Exception:
                return None

        def base() -> Optional[dict]:
            try:
                return {"usdc": _fmt(self._base_balance(TOKENS["usdc"].address, self.address), 6)}
            except Exception:
                return None

        return {"address": self.address, "robinhood": robinhood(), "base": base()}

    def find(self, query: str = "", input: Optional[str] = None) -> list[Api]:
        """Every Autonomo API, or the best matches for a query and input. Free."""
        res = self.http.get(f"{self.base}/api/v1/gateways", timeout=15)
        if res.status_code == 503:
            _fail("updating", "Autonomo is being updated right now. Try again in a few minutes.")
        if res.status_code != 200:
            _fail("http_error", f"/api/v1/gateways answered {res.status_code}.")
        apis = [
            Api(
                slug=g["slug"],
                name=g["name"],
                description=g.get("description") or "",
                path=g.get("usage") or "/",
                price=g.get("price") or {},
                verified=bool(g.get("verified")),
                success_rate=(g.get("trackRecord") or {}).get("successRate"),
                paid_calls_30d=(g.get("trackRecord") or {}).get("paidCalls") or 0,
                # Autonomo lists the holder price only on its official APIs.
                official=g.get("holderPrice") is not None,
            )
            for g in res.json()["data"]
        ]
        return rank_apis(apis, query, input) if (query or input is not None) else apis

    def quote(
        self, query: str = "", input: Optional[str] = None, slug: Optional[str] = None, path: Optional[str] = None, payer: Optional[str] = None
    ) -> dict:
        """What a call would cost, without paying. `payer` is the wallet to price it for when there is no key: a wallet
        that held $20 of Autonomo-token on average the day before is shown the holder price on official APIs, half."""
        api, url = self._resolve(query, input, slug, path)
        required = self._price_list(url, payer)
        offers = []
        for a in required["accepts"]:
            t = _token_by_asset(a["asset"], a.get("network"))
            offers.append(
                {
                    "scheme": a["scheme"],
                    "token": _label(t) if t else a["asset"],
                    "amount": _fmt(int(a["amount"]), t.decimals if t else 18),
                    "private": a["scheme"] == "gloam-cashout",
                }
            )
        return {"api": api, "url": url, "offers": offers, "holder_price": bool(required.get("_holder_price"))}

    def quota(self, wallet: Optional[str] = None) -> Optional[dict]:
        """The wallet's holder quota today: its calls, how many are used, and whose quota it is. Free, and it signs
        nothing. None when the holder quota is switched off on Autonomo. `wallet` defaults to this client's wallet."""
        who = wallet or self.address
        if not who:
            _fail("no_wallet", "No wallet set. Pass private_key, or the wallet to look up.")
        if not re.fullmatch(r"0x[0-9a-fA-F]{40}", who):
            _fail("bad_address", "The wallet should be 0x and 40 hex characters.")
        params = {"holder": self.quota_holder} if self.quota_holder else None
        res = self.http.get(f"{self.base}/api/v1/quota/{who}", params=params, timeout=15)
        if res.status_code == 404:
            return None
        try:
            body = res.json()
        except Exception:
            body = None
        d = body.get("data") if isinstance(body, dict) else None
        if not res.is_success or not isinstance(d, dict):
            err = body.get("error") if isinstance(body, dict) else None
            msg = body.get("message") if isinstance(body, dict) else None
            _fail(err if isinstance(err, str) else "http_error", msg if isinstance(msg, str) else f"The quota answered {res.status_code}.")
        out = {
            "wallet": d.get("wallet"),
            "holder": d.get("holder"),
            "day": d.get("day"),
            "calls": d.get("calls"),
            "used": d.get("used"),
            "left": d.get("left"),
            "average_tokens": d.get("averageTokens"),
            "measured_day": d.get("measuredDay"),
            "expires": d.get("expires"),
        }
        if isinstance(d.get("agents"), list):
            out["agents"] = [{"agent": a.get("agent"), "linked_at": a.get("linkedAt")} for a in d["agents"] if isinstance(a, dict)]
        if isinstance(d.get("linkedBy"), list):
            out["linked_by"] = list(d["linkedBy"])
        return out

    def call(
        self,
        query: str = "",
        input: Optional[str] = None,
        slug: Optional[str] = None,
        path: Optional[str] = None,
        private: bool = False,
        pay_with: Optional[str] = None,
    ) -> CallResult:
        """Finds the right API, pays for one call (or uses the holder quota) and returns its answer with a receipt."""
        if not private and not self._key:
            _fail("no_wallet", "No wallet set. Pass private_key (a wallet just for this agent).")
        api, url = self._resolve(query, input, slug, path)
        day = _today()

        # The holder quota first. The request that would ask for the price carries the day pass instead: a call the
        # quota covers comes back answered, and one it can't comes back with the price list, as without a pass.
        quota_use: Optional[QuotaUse] = None
        listed: Optional[dict] = None
        if not private and self.use_quota:
            # A quota problem never stops a call that a payment would make: without an answer here, it's paid as usual.
            try:
                tried = self._try_quota(url)
            except Exception:
                tried = None
            if tried and tried[0] == "served":
                return self._covered(tried[1], tried[2], api, url, day)
            if tried:
                listed, quota_use = tried[1], tried[2]
        required = listed if listed is not None else self._price_list(url)
        holder_price = bool(required.get("_holder_price"))
        spent = self.store.get(day)

        def spent_on(limit: str, by_token: dict) -> int:
            # USDG and USDC on Base are both dollars with 6 decimals, so they share one cap and one daily budget.
            return by_token.get("usdg", 0) + by_token.get("usdc", 0) if limit == "usdg" else by_token.get("autonomo", 0)

        def within(token: Token, amount: int) -> Optional[str]:
            limit = _limit_of(token.name)
            price = f"{_fmt(amount, token.decimals)} {token.symbol}"
            if amount > self.per_call[limit]:
                return f"{price} is above the per-call cap of {_fmt(self.per_call[limit], token.decimals)} {'USDG/USDC' if limit == 'usdg' else token.symbol}"
            so_far = spent_on(limit, spent)
            if so_far + amount > self.daily[limit]:
                unit = "dollar" if limit == "usdg" else token.symbol
                return f"{price} would pass today's {unit} budget ({_fmt(so_far, token.decimals)} of {_fmt(self.daily[limit], token.decimals)} spent)"
            return None

        def finish(route: str, token: Token, amount: int, res: httpx.Response, tx: Optional[str], extra: dict) -> CallResult:
            if res.status_code != 200:
                reason = (_unb64(res.headers.get("payment-required")) or {}).get("error")
                detail = ""
                try:
                    j = res.json()
                    detail = j.get("message") or j.get("error") or ""
                except Exception:
                    pass
                _fail(
                    "payment_refused",
                    f"Payment refused: {reason}" if reason else f"The API answered {res.status_code}{': ' + detail if detail else ''}. You aren't charged unless it settled.",
                )
            self.store.add(day, token.name, amount)
            limit = _limit_of(token.name)
            after = spent_on(limit, self.store.get(day))
            unit = "USDG and USDC" if limit == "usdg" else token.symbol
            try:
                data = res.json()
            except Exception:
                data = res.text
            receipt = Receipt(
                api={"slug": api.slug, "name": api.name},
                url=url,
                route=route,
                amount=_fmt(amount, token.decimals),
                token=token.symbol,
                payer="private (Gloam)" if route == "gloam" else self.address,
                pay_to=extra.get("pay_to", ""),
                tx=tx,
                explorer=f"{token.explorer}/tx/{tx}" if tx else None,
                borrow_txs=extra.get("borrow_txs", []),
                approve_tx=extra.get("approve_tx"),
                at=datetime.now(timezone.utc).isoformat(),
                spent_today=f"{_fmt(after, token.decimals)} of {_fmt(self.daily[limit], token.decimals)} {unit}",
                chain=token.chain,
                holder_price=holder_price and route != "gloam",
                quota=quota_use,
                rate_url=self._rate_url(res),
            )
            return CallResult(data=data, receipt=receipt)

        # Private: Gloam only.
        if private:
            if not self.gloam_fetch_paid:
                _fail("no_gloam", "private=True needs Gloam set up (gloam_fetch_paid=...).")
            offer = next((a for a in required["accepts"] if a["scheme"] == "gloam-cashout"), None)
            if not offer:
                _fail("no_private_option", f"{api.name} doesn't offer private payment.")
            amount = int(offer["amount"])
            why = within(TOKENS["usdg"], amount)
            if why:
                _fail("over_limit", f"Not paid: {why}.")
            # Gloam asks for its own quote, whose tag can differ by under 0.001 USDG; never more than the per-call cap.
            most = min(amount + 1000, self.per_call["usdg"])
            r = self.gloam_fetch_paid({"url": url, "maxAmount": float(_fmt(most, 6)), "prefer": "gloam-cashout"})
            if r.get("status") == "paid_not_served":
                self.store.add(day, "usdg", amount)
                _fail(
                    "paid_not_served",
                    f"Paid through Gloam, but the API didn't answer yet: {r.get('message', '')} Retry gloam_fetch_paid with this paymentHeader, don't pay again: {r.get('paymentHeader')}",
                )
            if r.get("status") != "ok":
                _fail("payment_refused", f"Gloam didn't pay: {r.get('message') or r.get('error') or r.get('code') or r.get('status')}")
            res = httpx.Response(r.get("httpStatus") or 200, content=(r.get("body") or "").encode())
            return finish("gloam", TOKENS["usdg"], amount, res, r.get("hash"), {"pay_to": to_checksum_address(offer["payTo"])})

        # Public: the wallet's tokens, then Borro.
        want = pay_with or self.pay_with
        if want not in ("auto", "usdg", "autonomo", "usdc"):
            _fail("bad_option", 'pay_with should be "auto", "usdg", "autonomo" or "usdc".')
        order = ["usdg", "autonomo", "usdc"] if want == "auto" else [want]
        reasons: list[str] = []
        quota_why = _quota_refusal_text(quota_use)
        if quota_why:
            reasons.append(quota_why)
        usdg_short: Optional[tuple[dict, int]] = None
        for name in order:
            token = TOKENS[name]
            offer = next(
                (a for a in required["accepts"] if a["scheme"] == "exact" and a["network"] == token.network and a["asset"].lower() == token.address.lower()),
                None,
            )
            if not offer:
                reasons.append(f"{api.name} doesn't take {_label(token)}")
                continue
            amount = int(offer["amount"])
            why = within(token, amount)
            if why:
                reasons.append(why)
                continue
            balance = self._base_balance(token.address, self.address) if token.chain_id == BASE_CHAIN_ID else self._balance(token.address, self.address)
            if balance < amount:
                where = " on Base" if token.name == "usdc" else ""
                reasons.append(f"the wallet holds {_fmt(balance, token.decimals)} {token.symbol}{where}, the call costs {_fmt(amount, token.decimals)}")
                if name == "usdg":
                    usdg_short = (offer, amount)
                continue
            res, tx, extra = self._pay_exact(url, required, offer, token.chain_id)
            return finish(name, token, amount, res, tx, extra)

        if self.borro_account and usdg_short:
            offer, amount = usdg_short
            borrow_txs = self._borrow(url, offer)
            res, tx, extra = self._pay_exact(url, required, offer)
            extra["borrow_txs"] = [f"{EXPLORER}/tx/{h}" for h in borrow_txs]
            return finish("borro", TOKENS["usdg"], amount, res, tx, extra)
        _fail("cannot_pay", f"Not paid: {'; '.join(reasons)}.")

    # ----- Internals -----

    def _gateway_url(self, slug: str, path: str) -> str:
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,63}", slug):
            _fail("bad_slug", "slug should look like token-risk.")
        p = path if path.startswith("/") else f"/{path}"
        if ".." in p or p.startswith("//") or re.search(r"[\s\\<>]", p):
            _fail("bad_path", f"The path {p} isn't a plain, filled-in path.")
        url = f"{self.base}/x/{slug}{p}"
        u, b = urlparse(url), urlparse(self.base)
        if (u.scheme, u.netloc) != (b.scheme, b.netloc) or not (u.path == f"/x/{slug}" or u.path.startswith(f"/x/{slug}/")):
            _fail("bad_path", "That path leaves the API.")
        return url

    def _resolve(self, query: str, input: Optional[str], slug: Optional[str], path: Optional[str]) -> tuple[Api, str]:
        if slug:
            api = next((a for a in self.find() if a.slug == slug), None)
            if not api:
                _fail("not_found", f"No Autonomo API called {slug}.")
        else:
            matches = self.find(query, input)
            if not matches:
                kind = _kind_of(input)
                _fail("not_found", f'No Autonomo API matches "{query}"' + (f" for a {kind}" if kind and kind != "text" else "") + ". Use find() to see them all.")
            api = matches[0]
        return api, self._gateway_url(api.slug, path or _fill(api.path, input))

    def _price_list(self, url: str, payer: Optional[str] = None) -> dict:
        # The paying wallet is named, so a wallet with the holder price is shown it. The gateway checks the wallet that
        # signs the payment, so naming one proves nothing on its own.
        who = payer or self.address
        headers = {"X-Autonomo-Payer": who} if who and re.fullmatch(r"0x[0-9a-fA-F]{40}", who) else {}
        return self._read_price_list(self.http.get(url, headers=headers, timeout=20), url)

    def _read_price_list(self, res: httpx.Response, url: str) -> dict:
        """The 402 price list in an answer, or a clear error when the answer isn't one."""
        required = _unb64(res.headers.get("payment-required"))
        if not required and res.status_code == 402:
            try:
                required = res.json()
            except Exception:
                required = None
        if res.status_code == 503:
            _fail("updating", "This API is paused or being updated. Try again later.")
        if res.status_code != 402 or not isinstance((required or {}).get("accepts"), list):
            _fail("no_price", f"Expected a 402 price list from {url}, got {res.status_code}.")
        holder = res.headers.get("x-autonomo-holder-price") == "half"
        # Kept beside the price list, never sent on: Borro gets a copy without it.
        return {**required, "_holder_price": holder} if holder else required

    # ----- Holder quota -----

    def _quota_key(self) -> str:
        return f"{self.address.lower()}|{(self.quota_holder or '').lower()}"

    def _try_quota(self, url: str) -> Optional[tuple]:
        """Sends the call with today's day pass, when the wallet has one. None without a pass. Otherwise either
        ("served", response, use) when the quota covered the call, or ("listed", price list, use) with the price list
        that came back instead and why the quota didn't cover it."""
        key = self._quota_key()
        entry = self._day_pass(key)
        if not entry:
            return None
        res = self.http.get(url, headers={"X-Autonomo-Payer": self.address, "X-Autonomo-Quota": entry["pass"]}, timeout=60)
        left = res.headers.get("x-autonomo-quota-left")
        holder = entry.get("holder") or self.address
        if res.status_code != 402:
            # Autonomo sends the calls left only with a call it served from the quota.
            if left is not None:
                return ("served", res, QuotaUse(covered=True, holder=holder, left=left))
            # Neither served nor a price list (the API is paused, say): ask for the price the usual way, which says why.
            return None
        reason = res.headers.get("x-autonomo-quota-reason")
        # A 402 with no reason: the pass itself wasn't accepted (a new day on Autonomo's clock, an agent since
        # unlinked). Forget it, so the next call asks for a new one.
        if not reason:
            try:
                self.quota_store.set(key, None)
            except Exception:
                pass
        return ("listed", self._read_price_list(res, url), QuotaUse(covered=False, holder=holder, left=left, reason=reason or "not-accepted"))

    def _covered(self, res: httpx.Response, use: QuotaUse, api: Api, url: str, day: str) -> CallResult:
        """The answer and receipt of a call the holder quota covered: nothing paid, nothing counted against the limits."""
        try:
            data = res.json()
        except Exception:
            data = res.text
        if not res.is_success:
            j = data if isinstance(data, dict) else {}
            detail = j.get("message") if isinstance(j.get("message"), str) else j.get("error") if isinstance(j.get("error"), str) else ""
            _fail(
                "api_error",
                f"{api.name} answered {res.status_code}{': ' + detail if detail else ''}. The holder quota covered the call, so nothing was paid and it doesn't count.",
            )
        spent = self.store.get(day)
        dollars = spent.get("usdg", 0) + spent.get("usdc", 0)
        receipt = Receipt(
            api={"slug": api.slug, "name": api.name},
            url=url,
            route="quota",
            amount="0",
            token=TOKENS["usdg"].symbol,
            payer=self.address,
            pay_to="",
            tx=None,
            explorer=None,
            at=datetime.now(timezone.utc).isoformat(),
            spent_today=f"{_fmt(dollars, 6)} of {_fmt(self.daily['usdg'], 6)} USDG and USDC",
            chain="Robinhood Chain",
            holder_price=False,
            quota=use,
        )
        return CallResult(data=data, receipt=receipt)

    def _day_pass(self, key: str) -> Optional[dict]:
        """Today's day pass: remembered, or asked for (once, however many threads want it). None when the wallet has
        none."""
        with self._quota_lock:
            try:
                saved = self.quota_store.get(key)
            except Exception:
                saved = None
            if isinstance(saved, dict) and _now_ms() < (saved.get("until") or 0):
                return saved if isinstance(saved.get("pass"), str) else None
            entry = self._ask_pass()
            try:
                self.quota_store.set(key, entry)
            except Exception:
                pass
            return entry if entry.get("pass") else None

    def _ask_pass(self) -> dict:
        """Signs today's message (no transaction) and asks Autonomo for the day pass. Never raises: no pass, no quota."""
        now = _now_ms()

        def later(none: str, ms: int) -> dict:
            return {"none": none, "until": min(now + ms, _next_utc_midnight(now))}

        own = self.address.lower()
        message = quota_message(own, _today())
        for attempt in range(2):
            try:
                signed = Account.sign_message(encode_defunct(text=message), self._key)
                payload = {"signature": "0x" + bytes(signed.signature).hex()}
                if self.quota_holder:
                    payload["holder"] = self.quota_holder
                res = self.http.post(f"{self.base}/api/v1/quota/{self.address}", json=payload, timeout=15)
                try:
                    body = res.json()
                except Exception:
                    body = None
            except Exception:
                return later("unavailable", QUOTA_RETRY_SOON)
            body = body if isinstance(body, dict) else {}
            d = body.get("data")
            if res.is_success and isinstance(d, dict) and isinstance(d.get("pass"), str):
                return {
                    "pass": d["pass"],
                    "holder": d["holder"] if isinstance(d.get("holder"), str) else own,
                    "calls": int(d.get("calls") or 0),
                    "until": _ms_of(d.get("expires")) or _next_utc_midnight(now),
                }
            # Near midnight this machine and Autonomo can disagree on the day. Sign the day Autonomo names, once, and
            # only a message of exactly this form, for this wallet, within a day of now.
            asked = body.get("messageToSign")
            if res.status_code == 401 and attempt == 0 and isinstance(asked, str) and asked != message and _is_quota_message_for(asked, own, now):
                message = asked
                continue
            error = body["error"] if isinstance(body.get("error"), str) else f"http_{res.status_code}"
            if res.status_code == 404:
                return later("off", QUOTA_RETRY_LATER)
            if res.status_code == 429 or res.status_code >= 500:
                return later(error, QUOTA_RETRY_SOON)
            return later(error, QUOTA_RETRY_LATER)
        return later("invalid_signature", QUOTA_RETRY_LATER)

    def _pay_exact(self, url: str, required: dict, offer: dict, chain_id: int = CHAIN_ID) -> tuple[httpx.Response, Optional[str], dict]:
        """Signs an x402 exact payment (EIP-3009 for USDG and USDC on Base, Permit2 for $AUTONOMO) and sends the request
        with it. `chain_id` is the chain the offer is paid on; a Permit2 approval is only ever sent on Robinhood Chain."""
        now = int(time.time())
        timeout = int(offer.get("maxTimeoutSeconds") or 300)
        extra_in = offer.get("extra") or {}
        approve_tx = None
        if extra_in.get("assetTransferMethod") == "permit2":
            if chain_id != CHAIN_ID:
                _fail("bad_offer", "A Permit2 payment is only expected on Robinhood Chain.")
            if self._allowance(offer["asset"], self.address, PERMIT2) < int(offer["amount"]):
                data = "0x095ea7b3" + _word(PERMIT2) + format(MAX_UINT256, "064x")
                approve_tx = f"{EXPLORER}/tx/{self._send({'to': to_checksum_address(offer['asset']), 'data': data})}"
            auth = {
                "from": self.address,
                "permitted": {"token": to_checksum_address(offer["asset"]), "amount": offer["amount"]},
                "spender": PERMIT2_PROXY,
                "nonce": str(int.from_bytes(secrets.token_bytes(32), "big")),
                "deadline": str(now + timeout),
                "witness": {"to": to_checksum_address(offer["payTo"]), "validAfter": "0"},
            }
            payload = {"signature": _sign_typed(self._key, permit2_typed_data(auth)), "permit2Authorization": auth}
        else:
            name, version = extra_in.get("name"), extra_in.get("version")
            if not name or not version:
                _fail("bad_offer", "The price list is missing the token's EIP-712 name and version.")
            auth = {
                "from": self.address,
                "to": to_checksum_address(offer["payTo"]),
                "value": offer["amount"],
                "validAfter": "0",
                "validBefore": str(now + timeout),
                "nonce": "0x" + secrets.token_hex(32),
            }
            payload = {"authorization": auth, "signature": _sign_typed(self._key, eip3009_typed_data(auth, offer["asset"], name, version, chain_id))}

        if required.get("x402Version") == 1:
            envelope = {"x402Version": 1, "scheme": offer["scheme"], "network": offer["network"], "payload": payload}
            headers = {"X-PAYMENT": _b64(envelope)}
        else:
            envelope = {"x402Version": required["x402Version"], "payload": payload, "resource": required.get("resource"), "accepted": offer}
            if required.get("extensions") is not None:
                envelope["extensions"] = required["extensions"]
            headers = {"PAYMENT-SIGNATURE": _b64(envelope)}
        res = self.http.get(url, headers=headers, timeout=60)
        settled = _unb64(res.headers.get("payment-response") or res.headers.get("x-payment-response")) or {}
        return res, settled.get("transaction"), {"approve_tx": approve_tx, "pay_to": to_checksum_address(offer["payTo"])}

    def _rate_url(self, res: httpx.Response) -> Optional[str]:
        """The link to rate a paid answer, from X-Autonomo-Feedback. Only Autonomo's own: no other address goes on a receipt."""
        link = res.headers.get("x-autonomo-feedback") or ""
        start = f"{self.base}/f/"
        return link if link.startswith(start) and re.fullmatch(r"[0-9A-Z]{10}", link[len(start) :]) else None

    def _borrow(self, url: str, offer: dict) -> list[str]:
        """Asks Borro for the borrow that covers what the wallet is short, sends it and waits for the USDG to land."""
        required = self._price_list(url)
        result = _mcp_call(
            self.http,
            self.borro_mcp_url,
            "credit_bill",
            {"wallet": self.address, "account": self.borro_account, "payment_required": _b64({k: v for k, v in required.items() if k != "_holder_price"}), "max_usdg": _fmt(self.per_call["usdg"], 6)},
        )
        need = int(offer["amount"])
        # Borro's answer is checked before anything is signed: it may only borrow, on this line, into this wallet, at most the price.
        tx = check_borrow(find_transactions(result), line=self.borro_account, wallet=self.address, most=need)
        h = self._send({"to": tx["to"], "data": tx["data"], "value": 0})
        for _ in range(20):
            if self._balance(TOKENS["usdg"].address, self.address) >= need:
                return [h]
            time.sleep(1)
        _fail(
            "borrow_failed",
            f"Borrowed {_fmt(tx['amount'], 6)} USDG on your Borro line ({EXPLORER}/tx/{h}), but it hasn't reached the wallet yet. The API isn't paid; try again shortly.",
        )

    # ----- Chain -----

    def _rpc(self, method: str, params: list, url: Optional[str] = None) -> Any:
        res = self.http.post(url or self.rpc_url, json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params}, timeout=20)
        body = res.json()
        if "error" in body:
            _fail("rpc_error", f"{method}: {body['error'].get('message')}")
        return body["result"]

    def _balance(self, token: str, owner: str) -> int:
        return int(self._rpc("eth_call", [{"to": token, "data": "0x70a08231" + _word(owner)}, "latest"]), 16)

    def _base_balance(self, token: str, owner: str) -> int:
        return int(self._rpc("eth_call", [{"to": token, "data": "0x70a08231" + _word(owner)}, "latest"], self.base_rpc_url), 16)

    def _allowance(self, token: str, owner: str, spender: str) -> int:
        return int(self._rpc("eth_call", [{"to": token, "data": "0xdd62ed3e" + _word(owner) + _word(spender)}, "latest"]), 16)

    def _send(self, tx: dict) -> str:
        """Signs and sends a transaction from the wallet, waits for it, and returns its hash. Needs a little ETH for gas."""
        value = int(tx.get("value") or 0, 0) if isinstance(tx.get("value"), str) else int(tx.get("value") or 0)
        base = {"from": self.address, "to": to_checksum_address(tx["to"]), "data": tx["data"], "value": hex(value)}
        gas = int(int(self._rpc("eth_estimateGas", [base]), 16) * 1.2)
        signed = Account.sign_transaction(
            {
                "to": base["to"],
                "data": tx["data"],
                "value": value,
                "gas": gas,
                "gasPrice": int(self._rpc("eth_gasPrice", []), 16),
                "nonce": int(self._rpc("eth_getTransactionCount", [self.address, "pending"]), 16),
                "chainId": CHAIN_ID,
            },
            self._key,
        )
        h = self._rpc("eth_sendRawTransaction", ["0x" + bytes(signed.raw_transaction).hex()])
        for _ in range(60):
            r = self._rpc("eth_getTransactionReceipt", [h])
            if r:
                if r.get("status") != "0x1":
                    _fail("tx_failed", f"Transaction failed: {EXPLORER}/tx/{h}")
                return h
            time.sleep(1)
        _fail("tx_timeout", f"Transaction not confirmed yet: {EXPLORER}/tx/{h}")


def _word(address: str) -> str:
    return address.lower().replace("0x", "").rjust(64, "0")


def _token_by_asset(asset: str, network: Optional[str] = None) -> Optional[Token]:
    return next((t for t in TOKENS.values() if t.address.lower() == asset.lower() and (network is None or t.network == network)), None)


def _mcp_call(http: httpx.Client, url: str, name: str, args: dict) -> Any:
    """Calls one tool on an MCP server over plain JSON-RPC and returns its result, parsed from JSON when it's JSON."""
    res = http.post(
        url,
        json={"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": args}},
        headers={"accept": "application/json, text/event-stream"},
        timeout=30,
    )
    text = res.text
    if text.startswith("event:") or text.startswith("data:"):
        text = "".join(line[5:] for line in text.splitlines() if line.startswith("data:"))
    try:
        body = json.loads(text)
    except Exception:
        _fail("borro_error", f"Borro answered {res.status_code}.")
    if body.get("error"):
        _fail("borro_error", f"Borro: {body['error'].get('message', 'error')}")
    result = body.get("result") or {}
    out = "".join(c.get("text", "") for c in result.get("content") or [])
    if result.get("isError"):
        _fail("borro_refused", f"Borro: {out}")
    if result.get("structuredContent") is not None:
        return result["structuredContent"]
    try:
        return json.loads(out)
    except Exception:
        return out
