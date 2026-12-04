// The free cost check: two KyberSwap routes, there and back, read from a fake KyberSwap. No network.
// Run: npx tsx --conditions=react-server --test src/lib/desk/cost.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { roundTripCost } from "@/lib/desk/cost";
import { TOKEN_A } from "@/lib/desk/desk-fixtures";
import { USDG_TOKEN } from "@/lib/desk/desk-run";

const WALLET = "0x2222222222222222222222222222222222222222";
const route = (amountOut: string) => Response.json({ code: 0, message: "successfully", data: { routeSummary: { amountOut } } });
const noRoute = () => Response.json({ code: 4008, message: "route not found" });

/** A KyberSwap that answers the buy leg with `buy` and the leg back with `back`, and keeps what it was asked. */
function kyber(buy: () => Response, back: () => Response) {
  const asked: { url: URL; headers: Record<string, string> }[] = [];
  const fetcher = async (url: string, init: RequestInit) => {
    const u = new URL(url);
    asked.push({ url: u, headers: init.headers as Record<string, string> });
    return u.searchParams.get("tokenIn") === USDG_TOKEN ? buy() : back();
  };
  return { asked, fetcher };
}

test("the round trip: USDG into the token and straight back; what doesn't return is the cost", async () => {
  const k = kyber(() => route("48000000000000000000000"), () => route("46100000"));
  assert.deepEqual(await roundTripCost(TOKEN_A, 50, WALLET, k.fetcher), { ok: true, percent: 7.8 });

  const [buy, back] = k.asked.map((a) => Object.fromEntries(a.url.searchParams));
  assert.equal(k.asked[0].url.origin + k.asked[0].url.pathname, "https://aggregator-api.kyberswap.com/robinhood/api/v1/routes");
  assert.deepEqual(buy, { tokenIn: USDG_TOKEN, tokenOut: TOKEN_A, amountIn: "50000000", origin: WALLET });
  assert.deepEqual(back, { tokenIn: TOKEN_A, tokenOut: USDG_TOKEN, amountIn: "48000000000000000000000", origin: WALLET }); // exactly what the buy would give
  assert.ok(k.asked[0].headers["x-client-id"]);

  // Without a wallet, no origin is sent. A route that pays back more than went in costs nothing.
  const gain = kyber(() => route("1000"), () => route("50000001"));
  assert.deepEqual(await roundTripCost(TOKEN_A, 50, null, gain.fetcher), { ok: true, percent: 0 });
  assert.equal(gain.asked[0].url.searchParams.has("origin"), false);

  const small = kyber(() => route("1000"), () => route("49165000"));
  assert.deepEqual(await roundTripCost(TOKEN_A, 50, null, small.fetcher), { ok: true, percent: 1.67 });
});

test("no route either way is an answer; an outage or a broken answer isn't one", async () => {
  const cantBuy = kyber(noRoute, () => route("1"));
  assert.deepEqual(await roundTripCost(TOKEN_A, 50, null, cantBuy.fetcher), { ok: false, noRoute: true, error: "KyberSwap has no route to buy it" });
  assert.equal(cantBuy.asked.length, 1);

  const cantSell = kyber(() => route("1000"), noRoute);
  assert.deepEqual(await roundTripCost(TOKEN_A, 50, null, cantSell.fetcher), { ok: false, noRoute: true, error: "KyberSwap has no route to sell it back" });

  const nothing = kyber(() => route("0"), () => route("1"));
  assert.equal((await roundTripCost(TOKEN_A, 50, null, nothing.fetcher)).ok, false);

  const down = kyber(() => new Response("bad gateway", { status: 502 }), () => route("1"));
  assert.deepEqual(await roundTripCost(TOKEN_A, 50, null, down.fetcher), { ok: false, error: "KyberSwap answered 502" });

  const limited = kyber(() => Response.json({ message: "slow down" }, { status: 429 }), () => route("1"));
  assert.deepEqual(await roundTripCost(TOKEN_A, 50, null, limited.fetcher), { ok: false, error: "KyberSwap answered 429" });

  const timeout = async () => {
    throw new DOMException("The operation timed out.", "TimeoutError");
  };
  assert.deepEqual(await roundTripCost(TOKEN_A, 50, null, timeout), { ok: false, error: "KyberSwap didn't answer (TimeoutError)" });

  const broken = kyber(() => Response.json({ code: 0, data: { routeSummary: {} } }), () => route("1"));
  assert.deepEqual(await roundTripCost(TOKEN_A, 50, null, broken.fetcher), { ok: false, error: "KyberSwap's route has no amount" });

  assert.equal((await roundTripCost(TOKEN_A, 0, null, down.fetcher)).ok, false);
});
