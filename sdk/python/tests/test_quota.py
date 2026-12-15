"""Offline tests for the holder quota: a fake Autonomo that checks the day-pass signature as the real one does, and
serves calls from a quota. No network, no payments. Run with `pytest`."""

import base64
import json
import os
import stat
import time
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from eth_account import Account
from eth_account.messages import encode_defunct

from autonomo import Autonomo, AutonomoError, FileQuotaStore, MemoryQuotaStore, MemoryStore, quota_message

KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"  # a throwaway test key
ME = Account.from_key(KEY).address
HOLDER = "0x1111111111111111111111111111111111111111"
OTHER_HOLDER = "0x2222222222222222222222222222222222222222"
USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168"
PAY_TO = "0x00000000000000000000000000000000000000aa"
TOKEN = "0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96"
DAY = timedelta(days=1)


def day_name(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%d")


def today() -> str:
    return day_name(datetime.now(timezone.utc))


# The official API gets a holder price in the gateway list; "other-api" is someone else's and isn't covered.
LIST = [
    {"slug": "token-risk", "name": "Token Risk", "description": "Rug-risk check", "usage": "/risk/<token contract address>", "verified": True, "price": {"usdg": 0.01}, "holderPrice": {"usdg": 0.005}},
    {"slug": "other-api", "name": "Other API", "description": "Someone else's API", "usage": "/thing", "verified": True, "price": {"usdg": 0.01}},
]


class Gateway:
    """A fake Autonomo with the holder quota. `calls` a day, `used` already; `no_quota` answers 403 for the pass;
    `server_day` is the day Autonomo's clock says; `rotate` makes the first pass it gave out stop working; `upstream` is
    the status the API answers a covered call with; `asked` is the messageToSign a hostile server sends; `usdg` is what
    every token balance reads."""

    def __init__(self, calls=10, used=0, no_quota=False, off=False, server_day=None, rotate=False, upstream=200, asked=None, usdg=1_000_000, linked_by=(), agents=()):
        self.calls, self.used, self.no_quota, self.off = calls, used, no_quota, off
        self.server_day = server_day or today()
        self.rotate, self.upstream, self.asked, self.usdg = rotate, upstream, asked, usdg
        self.linked_by, self.agents = list(linked_by), list(agents)
        self.posts, self.gets, self.paid, self.signed_messages = [], [], [], []
        self.status_reads = 0
        self.passes = 0
        self.good = None

    def expires(self) -> str:
        return (datetime.strptime(self.server_day, "%Y-%m-%d").replace(tzinfo=timezone.utc) + DAY).isoformat().replace("+00:00", "Z")

    def holder_of(self, wallet, named):
        return named or (self.linked_by[0] if len(self.linked_by) == 1 else wallet)

    def price_list(self, extra=None):
        accepts = [{"scheme": "exact", "network": "eip155:4663", "asset": USDG, "amount": "10000", "payTo": PAY_TO, "maxTimeoutSeconds": 300, "extra": {"name": "Global Dollar", "version": "1"}}]
        headers = {"payment-required": base64.b64encode(json.dumps({"x402Version": 2, "accepts": accepts}).encode()).decode(), **(extra or {})}
        return httpx.Response(402, json={}, headers=headers)

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if request.url.host == "rpc.test":
            body = json.loads(request.content)
            return httpx.Response(200, json={"jsonrpc": "2.0", "id": body["id"], "result": hex(self.usdg if body["method"] == "eth_call" else 0)})
        path = request.url.path
        if path == "/api/v1/gateways":
            return httpx.Response(200, json={"data": LIST})
        if path.startswith("/api/v1/quota/"):
            if self.off:
                return httpx.Response(404, json={"error": "not_found"})
            wallet = path.rsplit("/", 1)[1].lower()
            if request.method == "GET":
                self.status_reads += 1
                holder = self.holder_of(wallet, request.url.params.get("holder"))
                data = {
                    "wallet": wallet,
                    "holder": holder,
                    "day": self.server_day,
                    "calls": 0 if self.no_quota else self.calls,
                    "used": self.used,
                    "left": 0 if self.no_quota else self.calls - self.used,
                    "averageTokens": 12 if self.no_quota else 2_000_000,
                    "measuredDay": day_name(datetime.strptime(self.server_day, "%Y-%m-%d") - DAY),
                    "expires": self.expires(),
                    "agents": [{"agent": a, "linkedAt": "2026-12-12T10:00:00.000Z"} for a in self.agents],
                    "linkedBy": self.linked_by,
                }
                return httpx.Response(200, json={"data": data})
            body = json.loads(request.content)
            self.posts.append(body)
            message = quota_message(wallet, self.server_day)
            try:
                signer = Account.recover_message(encode_defunct(text=message), signature=body["signature"]).lower()
            except Exception:
                signer = None
            if self.asked is not None or signer != wallet:
                return httpx.Response(401, json={"error": "invalid_signature", "messageToSign": self.asked if self.asked is not None else message})
            self.signed_messages.append(message)
            if self.no_quota:
                return httpx.Response(403, json={"error": "no_quota", "message": "This wallet held 12 on average."})
            holder = self.holder_of(wallet, (body.get("holder") or "").lower() or None)
            self.passes += 1
            p = f"pass-{self.passes}"
            self.good = None if self.rotate and self.passes == 1 else p
            data = {"wallet": wallet, "holder": holder, "day": self.server_day, "calls": self.calls, "used": self.used, "left": self.calls - self.used, "pass": p, "header": "x-autonomo-quota", "expires": self.expires()}
            return httpx.Response(200, json={"data": data})
        # A gateway call.
        self.gets.append(request)
        if request.headers.get("payment-signature"):
            self.paid.append(request)
            receipt = base64.b64encode(json.dumps({"success": True, "transaction": "0x" + "cd" * 32}).encode()).decode()
            return httpx.Response(200, json={"paid": True}, headers={"payment-response": receipt})
        given = request.headers.get("x-autonomo-quota")
        if not given or given != self.good:
            return self.price_list()

        def left():
            return {"x-autonomo-quota-left": f"{max(0, self.calls - self.used)}/{self.calls}"}

        if not path.startswith("/x/token-risk/"):
            return self.price_list({**left(), "x-autonomo-quota-reason": "not-covered"})
        if self.calls - self.used <= 0:
            return self.price_list({**left(), "x-autonomo-quota-reason": "used"})
        if self.upstream >= 400:
            return httpx.Response(self.upstream, json={"error": "not_found", "message": "No such token."}, headers=left())
        self.used += 1
        return httpx.Response(200, json={"score": 7}, headers=left())


RISK = {"slug": "token-risk", "path": f"/risk/{TOKEN}"}


def sdk(g: Gateway, **opts) -> Autonomo:
    return Autonomo(
        private_key=KEY,
        pay_with="usdg",
        http=httpx.Client(transport=httpx.MockTransport(g)),
        rpc_url="https://rpc.test/",
        base_url="https://autonomo.test",
        spend_store=opts.pop("spend_store", None) or MemoryStore(),
        quota_store=opts.pop("quota_store", None) or MemoryQuotaStore(),
        **opts,
    )


def test_a_covered_call_pays_nothing_counts_nothing_and_the_pass_is_asked_for_once_a_day():
    g = Gateway()
    spend = MemoryStore()
    # A per-call cap below the price: covered calls don't need it.
    a = sdk(g, spend_store=spend, per_call={"usdg": "0.001"})
    first = a.call("risk", **RISK)
    second = a.call("risk", **RISK)
    assert first.data == {"score": 7}
    r = first.receipt
    assert (r.route, r.amount, r.tx, r.explorer, r.payer) == ("quota", "0", None, None, ME)
    assert r.quota.covered is True and r.quota.holder == ME.lower() and r.quota.left == "9/10" and r.quota.reason is None
    assert second.receipt.quota.left == "8/10"
    assert len(g.posts) == 1, "one day pass for both calls"
    assert len(g.gets) == 2, "no separate price request"
    assert g.paid == [], "nothing signed for a payment"
    assert spend.get(today()) == {}, "nothing spent"
    assert r.spent_today == "0 of 5 USDG and USDC"
    assert r.to_dict()["quota"] == {"covered": True, "holder": ME.lower(), "left": "9/10", "reason": None}


def test_calls_made_at_the_same_time_share_one_day_pass():
    from concurrent.futures import ThreadPoolExecutor

    g = Gateway()
    a = sdk(g)
    with ThreadPoolExecutor(3) as pool:
        routes = [r.receipt.route for r in pool.map(lambda _: a.call("risk", **RISK), range(3))]
    assert routes == ["quota"] * 3
    assert len(g.posts) == 1


def test_a_call_the_quota_cant_cover_is_paid_as_usual_without_the_pass_and_the_receipt_says_why():
    g = Gateway(used=10)
    r = sdk(g).call("risk", **RISK).receipt
    assert (r.route, r.amount) == ("usdg", "0.01")
    assert (r.quota.covered, r.quota.holder, r.quota.left, r.quota.reason) == (False, ME.lower(), "0/10", "used")
    assert len(g.paid) == 1
    assert g.paid[0].headers.get("x-autonomo-quota") is None, "the payment goes without the pass"
    assert len(g.gets) == 2, "the refused call's 402 was the price list"


def test_another_providers_api_isnt_covered_and_is_paid():
    g = Gateway()
    r = sdk(g).call("thing", slug="other-api", path="/thing").receipt
    assert r.route == "usdg" and r.quota.reason == "not-covered"


def test_a_wallet_with_no_quota_asks_again_only_after_an_hour_and_pays():
    g = Gateway(no_quota=True)
    store = MemoryQuotaStore()
    a = sdk(g, quota_store=store)
    one = a.call("risk", **RISK)
    a.call("risk", **RISK)
    assert len(g.posts) == 1
    assert one.receipt.route == "usdg"
    assert one.receipt.quota is None, "no pass went with the call"
    saved = store.get(f"{ME.lower()}|")
    assert saved["none"] == "no_quota"
    now = int(time.time() * 1000)
    assert saved["until"] > now + 59 * 60_000 or saved["until"] == (now // 86_400_000 + 1) * 86_400_000


def test_quota_false_and_private_calls_never_sign_the_message_or_send_a_pass():
    g = Gateway()
    sdk(g, quota=False).call("risk", **RISK)
    assert g.posts == []
    assert all(r.headers.get("x-autonomo-quota") is None for r in g.gets)
    h = Gateway()
    # No Gloam option in the fake's price list, so it stops there, but it never asked for a pass first.
    with pytest.raises(AutonomoError) as e:
        sdk(h, gloam_fetch_paid=lambda args: {"status": "ok", "httpStatus": 200, "body": "{}"}).call("risk", private=True, **RISK)
    assert e.value.code == "no_private_option"
    assert h.posts == []


def test_a_pass_that_stops_working_is_dropped_and_the_next_call_gets_a_new_one():
    g = Gateway(rotate=True)
    a = sdk(g)
    one = a.call("risk", **RISK)
    assert one.receipt.route == "usdg" and one.receipt.quota.reason == "not-accepted"
    two = a.call("risk", **RISK)
    assert len(g.posts) == 2
    assert two.receipt.route == "quota"


def test_an_api_error_on_a_covered_call_pays_nothing_and_says_so():
    g = Gateway(upstream=404)
    with pytest.raises(AutonomoError) as e:
        sdk(g).call("risk", **RISK)
    assert e.value.code == "api_error"
    assert "answered 404: No such token" in str(e.value) and "nothing was paid" in str(e.value)
    assert g.paid == []


def test_near_midnight_it_signs_the_day_autonomo_names_once():
    tomorrow = day_name(datetime.now(timezone.utc) + DAY)
    g = Gateway(server_day=tomorrow)
    r = sdk(g).call("risk", **RISK).receipt
    assert r.route == "quota"
    assert len(g.posts) == 2
    assert g.signed_messages[0] == quota_message(ME, tomorrow)


@pytest.mark.parametrize(
    "asked",
    [
        "Sign in to evil.example",
        quota_message(HOLDER, today()),
        quota_message(ME, day_name(datetime.now(timezone.utc) + 5 * DAY)),
        quota_message(ME, today()) + " and more",
    ],
)
def test_it_never_signs_another_message_a_server_asks_for(asked):
    g = Gateway(asked=asked)
    r = sdk(g).call("risk", **RISK).receipt
    assert len(g.posts) == 1
    assert r.route == "usdg", "paid as usual"


def test_an_agent_several_holders_linked_says_whose_quota_to_use():
    g = Gateway(linked_by=[HOLDER, OTHER_HOLDER])
    r = sdk(g, quota_holder=OTHER_HOLDER).call("risk", **RISK).receipt
    assert g.posts[0]["holder"] == OTHER_HOLDER
    assert r.quota.holder == OTHER_HOLDER
    with pytest.raises(AutonomoError) as e:
        sdk(g, quota_holder="0x123")
    assert e.value.code == "bad_holder"


def test_a_wallet_that_cant_pay_after_the_quota_is_used_up_hears_both_reasons():
    g = Gateway(used=10, usdg=0)
    with pytest.raises(AutonomoError) as e:
        sdk(g).call("risk", **RISK)
    assert e.value.code == "cannot_pay"
    assert "holder quota has no calls left today (0/10)" in str(e.value)
    assert "the wallet holds 0 USDG" in str(e.value)


def test_quota_reads_the_days_calls_without_signing_and_is_none_while_the_quota_is_off():
    g = Gateway(used=3, agents=[OTHER_HOLDER])
    q = sdk(g).quota()
    assert (q["wallet"], q["calls"], q["used"], q["left"], q["average_tokens"]) == (ME.lower(), 10, 3, 7, 2_000_000)
    assert q["agents"] == [{"agent": OTHER_HOLDER, "linked_at": "2026-12-12T10:00:00.000Z"}] and q["linked_by"] == []
    assert g.posts == []
    keyless = Autonomo(http=httpx.Client(transport=httpx.MockTransport(g)), base_url="https://autonomo.test", quota_store=MemoryQuotaStore())
    assert keyless.quota(HOLDER)["wallet"] == HOLDER
    with pytest.raises(AutonomoError) as e:
        keyless.quota()
    assert e.value.code == "no_wallet"
    with pytest.raises(AutonomoError) as e:
        keyless.quota("0x123")
    assert e.value.code == "bad_address"
    assert sdk(Gateway(off=True)).quota() is None


def test_quota_names_the_holder_for_an_agent_several_linked():
    g = Gateway(linked_by=[HOLDER, OTHER_HOLDER])
    assert sdk(g, quota_holder=OTHER_HOLDER).quota()["holder"] == OTHER_HOLDER


def test_find_marks_the_official_apis():
    apis = {a.slug: a.official for a in sdk(Gateway()).find()}
    assert apis == {"token-risk": True, "other-api": False}


def test_the_file_store_keeps_passes_for_this_user_only_and_drops_ended_ones(tmp_path):
    path = tmp_path / "quota.json"
    store = FileQuotaStore(str(path))
    now = int(time.time() * 1000)
    store.set("old|", {"pass": "p0", "until": now - 1})
    store.set("me|", {"pass": "p1", "holder": ME, "calls": 10, "until": now + 60_000})
    assert store.get("me|")["pass"] == "p1"
    assert store.get("old|") is None, "an ended pass is dropped on the next write"
    if os.name == "posix":
        assert stat.S_IMODE(path.stat().st_mode) == 0o600
    store.set("me|", None)
    assert json.loads(path.read_text()) == {}


def test_the_default_store_is_the_file_the_typescript_sdk_uses():
    # The same file, keys and fields as the TypeScript SDK and CLI, so one pass a day serves both.
    g = Gateway()
    a = Autonomo(private_key=KEY, pay_with="usdg", http=httpx.Client(transport=httpx.MockTransport(g)), rpc_url="https://rpc.test/", base_url="https://autonomo.test", spend_store=MemoryStore())
    a.call("risk", **RISK)
    saved = json.loads((FileQuotaStore().path).read_text())
    entry = saved[f"{ME.lower()}|"]
    assert set(entry) == {"pass", "holder", "calls", "until"}
    assert entry["pass"] == "pass-1" and isinstance(entry["until"], int)
    # A pass the TypeScript SDK saved is used as it is: no new signature.
    h = Gateway()
    h.good = "pass-from-ts"
    FileQuotaStore().set(f"{ME.lower()}|", {"pass": "pass-from-ts", "holder": ME.lower(), "calls": 10, "until": int(time.time() * 1000) + 60_000})
    b = Autonomo(private_key=KEY, pay_with="usdg", http=httpx.Client(transport=httpx.MockTransport(h)), rpc_url="https://rpc.test/", base_url="https://autonomo.test", spend_store=MemoryStore())
    assert b.call("risk", **RISK).receipt.route == "quota"
    assert h.posts == []


def test_the_message_matches_the_typescript_sdk():
    assert quota_message(ME, "2026-12-13") == f"Autonomo quota · {ME.lower()} · 2026-12-13"
