// Offline tests for the round trip Token Report and Safe Swap measure (api/_roundtrip.js, _basepools.js, _testwallet.js). Three real runs of
// Dec 29, 2026 are replayed from their recorded requests: HOLIDAYS on Robinhood Chain, $2 into a pool with nobody else's money in it
// (fixtures/round-trip-holidays.json), and two on Base, $100 each: a Uniswap v2 pool paid in VVV that held $109 and a v4 pool paid in ZORA
// that held $0.37 (fixtures/round-trip-base-*.json).
// Run from the repo root: node --test official-apis/tools/test/roundtrip.test.mjs

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createPublicClient, custom, defineChain } from "viem";
import { basePools, LENDER, lenderOf, listed } from "../api/_basepools.js";
import { ownMoneyMostly, ownMoneyText, quotedAnswer, ranAnswer, roundTrips, stuckText } from "../api/_roundtrip.js";
import { poolId } from "../api/_depth.js";
import { USDG } from "../api/_lib.js";
import { ETH } from "../api/_pools.js";
import { lentRequest, WALLET } from "../api/_testwallet.js";

const recorded = (name) => JSON.parse(readFileSync(new URL(`./fixtures/round-trip-${name}.json`, import.meta.url), "utf8"));
const REC = recorded("holidays");
const chain = defineChain({ id: 4663, name: "rh", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: ["http://x"] } } });
const replay = (change = (_, r) => r, rec = REC) => {
  const request = async ({ method, params }) => {
    const key = method + JSON.stringify(params ?? [], (_, v) => (typeof v === "bigint" ? `0x${v.toString(16)}` : v));
    const r = change(method, rec.rpc[createHash("sha256").update(key).digest("hex").slice(0, 16)], params);
    if (r === undefined) throw new Error(`not recorded: ${key.slice(0, 160)}`);
    if (r?.error) throw Object.assign(new Error(r.error.message), r.error);
    return r;
  };
  return createPublicClient({ chain, transport: custom({ request }, { retryCount: 0 }) });
};
const deps = (change) => ({ client: replay(change), pairsOf: async () => REC.pairs, ethPriceOf: async () => REC.ethPrice, kyberFor: async () => ({ status: "none", why: "" }), now: () => REC.now * 1000 });
const TWO = { usd: 2, paid: USDG, amount: 2_000_000n };
/** KyberSwap answering every route with `out` (or that it has none). */
const kyberSays = (out) => {
  globalThis.fetch = async () => new Response(JSON.stringify(out === null ? { code: 4008, message: "route not found" } : { code: 0, data: { routeSummary: { amountOut: String(out) } } }), { status: out === null ? 400 : 200 });
};

test("a real run: $1.96 of $2 comes back, and none of it is anyone else's", async () => {
  kyberSays(null);
  const x = await roundTrips("robinhood", REC.token, { quotes: false, deps: deps() })(TWO);
  assert.deepEqual([x.from, x.paidIn, x.paidUsd, Number(x.backUsd.toFixed(4)), Number(x.percent.toFixed(2)), x.othersUsd, x.poolUsd, Number(x.buyLoss.toFixed(2)), x.stuck, x.trap], ["run", "USDG", 2, 1.9602, 1.99, 0, 0, 1.07, null, false]);
  assert.equal(ownMoneyMostly(x), true);
  assert.equal(ownMoneyText(x), "The pool holds no money from anyone else. Everything you'd get back from this buy is your own money, and you get it only if nobody sells before you.");
  // Another exchange with money to sell into counts as other people's.
  kyberSays(1_900_000);
  const elsewhere = await roundTrips("robinhood", REC.token, { quotes: false, deps: deps() })(TWO);
  assert.deepEqual([elsewhere.othersUsd, ownMoneyMostly(elsewhere)], [1.9, false]);
});

test("nothing that couldn't be run is an answer about the token", async () => {
  kyberSays(null);
  const down = (method, r) => (method === "eth_simulateV1" ? { error: { code: -32000, message: "down" } } : r);
  assert.equal(await roundTrips("robinhood", REC.token, { quotes: false, deps: deps(down) })(TWO), null);
  // The made-up wallet not being given its money makes every buy fail: not the token's doing.
  const broke = (method, r, params) => {
    if (method !== "eth_simulateV1") return r;
    return params[0].blockStateCalls.map((b) => ({ calls: b.calls.map((c) => (c.gas !== undefined ? { status: "0x1", gasUsed: "0x5208", returnData: `0x${"0".repeat(64)}`, logs: [] } : { status: "0x0", gasUsed: "0x5208", returnData: "0x", logs: [], error: { message: "execution reverted" } })) }));
  };
  assert.equal(await roundTrips("robinhood", REC.token, { quotes: false, deps: deps(broke) })(TWO), null);
  // Then the two quotes stand in, for what they know.
  const x = await roundTrips("robinhood", REC.token, { deps: deps(down) })(TWO);
  assert.deepEqual([x.from, x.noRoute, x.percent], ["quotes", "buy", null]);
});

const baseDeps = (rec, change) => ({ client: replay(change, rec), pairsOf: async () => rec.pairs, ethPriceOf: async () => rec.ethPrice, logsOf: async (f) => rec.logs[f.topics[1]] ?? [] });
const onBase = (rec, o = {}, change) => roundTrips("base", rec.token, { quotes: false, deps: { ...baseDeps(rec, change), ...o } })({ usd: 100 });

test("real runs on Base, in what the pool is paid in", async () => {
  kyberSays(null);
  // KyberSwap's two quotes said 65% for this one, and found no way to sell the next.
  const v2 = await onBase(recorded("base-v2"));
  assert.deepEqual([v2.from, v2.paidIn, Number(v2.percent.toFixed(2)), Number(v2.othersUsd.toFixed(2)), Math.round(v2.poolUsd), v2.stuck, ownMoneyMostly(v2)], ["run", "VVV", 0.31, 35.18, 109, null, true]);
  const v4 = await onBase(recorded("base-v4"));
  assert.deepEqual([v4.paidIn, Number(v4.percent.toFixed(2)), v4.othersUsd, Number(v4.poolUsd.toFixed(2)), ownMoneyMostly(v4)], ["ZORA", 1.98, 0, 0.37, true]);
});

test("on Base, what couldn't be run is left to the quotes", async () => {
  const rec = recorded("base-v4");
  kyberSays(null);
  // The pool's key found nowhere, a node that can't simulate, money that can't be lent.
  assert.equal(await onBase(rec, { logsOf: async () => [] }), null);
  assert.equal(await onBase(rec, {}, (method, r) => (method === "eth_simulateV1" ? { error: { code: -32000, message: "down" } } : r)), null);
  assert.equal(await onBase(rec, {}, (method, r, params) => (method === "eth_simulateV1" ? params[0].blockStateCalls.map((b) => ({ calls: b.calls.map(() => ({ status: "0x0", gasUsed: "0x5208", returnData: "0x", logs: [], error: {} })) })) : r)), null);
  let n = 0;
  globalThis.fetch = async (url) => {
    assert.match(String(url), /kyberswap\.com\/base\//);
    return new Response(JSON.stringify({ code: 0, data: { routeSummary: { amountOut: n++ ? "35000000" : "1000" } } }));
  };
  const x = await roundTrips("base", rec.token, { deps: { ...baseDeps(rec), pairsOf: async () => [] } })({ usd: 100 });
  assert.deepEqual([x.from, x.percent, x.upTo, x.othersUsd, x.paidIn, ownMoneyMostly(x)], ["quotes", null, 65, 35, "USDC", true]);
});

test("a heavy loss in the pools read on Base gives way to a cheaper way that KyberSwap finds", async () => {
  const rec = recorded("base-v2");
  const VVV = rec.pairs[0].quoteToken.address.toLowerCase();
  const lent = BigInt(Math.floor((100 / (rec.pairs[0].priceUsd / rec.pairs[0].priceNative)) * 1e6)) * 10n ** 12n;
  // What a sale leaves in the wallet is halved: any balance in the pool's money between nothing and all that was lent.
  const half = (method, r, params) =>
    method !== "eth_simulateV1" ? r : r.map((b, n) => ({ ...b, calls: b.calls.map((c, i) => {
      const asked = params[0].blockStateCalls[n].calls[i];
      const had = asked.to?.toLowerCase() === VVV && asked.data.startsWith("0x70a08231") ? BigInt(c.returnData) : 0n;
      return had > 0n && had < lent ? { ...c, returnData: `0x${(had / 2n).toString(16).padStart(64, "0")}` } : c;
    }) }));
  const quotes = (back) => {
    let n = 0;
    globalThis.fetch = async () => new Response(JSON.stringify({ code: 0, data: { routeSummary: { amountOut: n++ % 2 ? back : "1000" } } }));
  };
  const run = () => roundTrips("base", rec.token, { deps: baseDeps(rec, half) })({ usd: 100 });
  quotes("30000000");
  const dear = await run();
  assert.deepEqual([dear.from, Math.round(dear.percent)], ["run", 50], "quotes that say 70% know nothing better");
  quotes("96000000");
  const cheap = await run();
  assert.deepEqual([cheap.from, Math.round(cheap.percent), cheap.othersUsd], ["quotes", 4, 96]);
});

test("who lends the money for a buy on Base", () => {
  const pool = (version, lenderHolds) => ({ version, lenderHolds, id: "0x01" });
  assert.deepEqual([lenderOf(pool("v4"), 5n), lenderOf(pool("v3", 5n), 5n), lenderOf(pool("v3", 4n), 5n), lenderOf(pool("aero-cl", 0n), 5n), lenderOf(pool("v2", 0n), 5n)], [LENDER, LENDER, "0x01", "0x01", LENDER]);
});

test("which of a Base token's pools are read", async () => {
  const T = "0x00000000000000000000000000000000000ffff1";
  const [WETH_BASE, ZORA] = ["0x4200000000000000000000000000000000000006", "0x1111111111166b7fe7bd91427724b487980afc69"];
  const pool = (id, dexId, label, quote, side, usd = side * 4, o = {}) => ({ pairAddress: `0x${String(id).padStart(40, "0")}`, dexId, labels: label ? [label] : undefined, baseToken: { address: T }, quoteToken: { address: quote, symbol: "Q" }, priceUsd: "2", priceNative: "1", liquidity: { usd, quote: side }, volume: { h24: 1 }, ...o });
  const ids = (pairs, eth = 2_000) => listed(pairs, T, eth).map((p) => [p.id.slice(-1), p.version, p.quoteUsd]);
  assert.deepEqual(ids([pool(1, "uniswap", "v4", ZORA, 100), pool(2, "aerodrome", null, WETH_BASE, 1), pool(3, "aero", null, ZORA, 50)]), [["2", "aero", 2_000], ["1", "v4", 2], ["3", "aero", 2]], "the deepest first, by what a seller could be paid");
  assert.deepEqual(ids([pool(1, "uniswap", "v4", ZORA, 1_000), pool(2, "uniswap", "v3", ZORA, 10)]), [["1", "v4", 2]], "a crumb beside a real pool is left out");
  assert.deepEqual(ids([pool(1, "uniswap", "v2", ZORA, 100), pool(2, "alien-base", "v3", ZORA, 5_000)]), [], "mostly traded where we can't read");
  assert.deepEqual(ids([pool(1, "uniswap", "v2", ZORA, 100), pool(2, "alien-base", "v3", ZORA, 150)]), [["1", "v2", 2]]);
  assert.deepEqual(ids([{ ...pool(1, "uniswap", "v2", ZORA, 100), baseToken: { address: ZORA } }, pool(2, "uniswap", "v2", ZORA, 1, 4, { priceNative: "0" })]), [], "the other token's pools, and one without a price");

  // From a factory nobody named, or without the token in it, a pool isn't read; and one that keeps half of every trade isn't the token's market.
  const [FACTORY, OTHER] = ["0x33128a8fc17869897dce68ed026d694621f6fdfd", "0x00000000000000000000000000000000000000ee"];
  const chainSays = (o) => ({ readContract: async ({ functionName }) => ({ decimals: 18, factory: FACTORY, token0: T, token1: ZORA, fee: 10_000, ...o })[functionName] });
  const read = (o, pairs = [pool(1, "uniswap", "v3", ZORA, 100)]) => basePools(T, { pairs, ethPrice: 2_000, client: chainSays(o), block: 1n, logsOf: async () => [] });
  assert.deepEqual((await read({})).map((p) => [p.version, p.fee, p.quoteDecimals]), [["v3", 10_000, 18]]);
  assert.deepEqual([await read({ factory: OTHER }), await read({ token0: OTHER })], [[], []]);
  const key = { currency0: T, currency1: ZORA, fee: 500_000, tickSpacing: 10, hooks: ETH };
  const v4 = (hooks, lpFee) => basePools(T, { pairs: [pool(1, "uniswap", "v4", ZORA, 100, 400, { pairAddress: poolId({ ...key, hooks }) })], ethPrice: 2_000, block: 1n, logsOf: async () => [], client: { readContract: async ({ functionName }) => ({ decimals: 18, poolKeys: [T, ZORA, 500_000, 10, hooks], getSlot0: [1n, 0, 0, lpFee] })[functionName] } });
  assert.deepEqual([(await v4(ETH, 500_000)).length, (await v4(ETH, 100_000)).length, (await v4(OTHER, 500_000)).length], [0, 1, 1]);
});

test("the made-up wallet is lent its money in every simulation, and nothing else is touched", async () => {
  const sent = [];
  const lent = { status: "0x1" };
  const node = async (method, params) => (sent.push([method, params]), method === "eth_simulateV1" ? params[0].blockStateCalls.map((b) => ({ calls: b.calls.map((c, i) => (c.data?.startsWith("0xa9059cbb") ? lent : i)) })) : "0x1");
  const request = lentRequest(node, { token: USDG, amount: 5n, from: "0x00000000000000000000000000000000000000aa" });
  assert.equal(await request("eth_getBlockByNumber", ["latest", false]), "0x1");
  const out = await request("eth_simulateV1", [{ blockStateCalls: [{ calls: [{ a: 1 }] }, { calls: [{ b: 2 }] }], validation: false }, "0x1"]);
  assert.deepEqual(out, [{ calls: [1] }, { calls: [0] }], "the loan itself isn't in the answer");
  const [{ blockStateCalls: [first, second], validation }, at] = sent[1][1];
  assert.deepEqual([first.calls.length, first.calls[0].from, first.calls[0].to, first.calls[1], second, validation, at], [2, "0x00000000000000000000000000000000000000aa", USDG, { a: 1 }, { calls: [{ b: 2 }] }, false, "0x1"]);
  assert.deepEqual(first.stateOverrides, { [WALLET]: { balance: `0x${(10n ** 18n).toString(16)}` } });
  lent.status = "0x0";
  await assert.rejects(request("eth_simulateV1", [{ blockStateCalls: [{ calls: [] }] }, "0x1"]), /couldn't be lent/);
  // ETH needs no lender.
  sent.length = 0;
  await lentRequest(node, { token: ETH, amount: 7n })("eth_simulateV1", [{ blockStateCalls: [{ calls: [] }] }]);
  assert.deepEqual([sent[0][1][0].blockStateCalls[0].calls, sent[0][1][0].blockStateCalls[0].stateOverrides], [[], { [WALLET]: { balance: `0x${(10n ** 18n + 7n).toString(16)}` } }]);
});

test("a run says what is lost and whose money it is; quotes say only the second, and the most of the first", () => {
  const ran = ranAnswer({ usd: 100, paidIn: "ETH", back: { status: "ok", usd: 96.04 }, others: 0.57 });
  assert.deepEqual([Number(ran.percent.toFixed(2)), ran.othersUsd, ownMoneyMostly(ran)], [3.96, 0.57, true]);
  assert.equal(ranAnswer({ usd: 100, back: { status: "ok", usd: 96 }, others: 98 }).othersShare, 1, "never more than what comes back");
  assert.equal(ownMoneyMostly(ranAnswer({ usd: 100, back: { status: "ok", usd: 96 }, others: null })), false, "not known is not little");
  const no = ranAnswer({ usd: 100, back: { status: "reverts", reason: "Reverted: no" }, others: 0 });
  assert.deepEqual([no.percent, no.stuck, ownMoneyMostly(no)], [null, { sure: true, curveDone: false, reason: "Reverted: no" }, false]);
  assert.equal(ranAnswer({ usd: 100, back: { status: "reverts", open: true }, others: 0 }).stuck.sure, false);
  assert.match(stuckText(no.stuck), /^Selling this buy right back reverts: you might not be able to get out\. Reverted: no /);

  assert.deepEqual([quotedAnswer({ percent: 14 }, 100).percent, quotedAnswer({ percent: 15 }, 100).percent, quotedAnswer({ percent: 15 }, 100).upTo], [14, null, 15]);
  // A swap KyberSwap has no dollar value for still has a share, and the words do without the dollars.
  const bare = quotedAnswer({ percent: 80 });
  assert.deepEqual([bare.othersUsd, ownMoneyMostly(bare)], [null, true]);
  assert.equal(ownMoneyText(bare), "Most of what you'd get back from this buy is your own money, and you get it only if nobody sells before you.");
});
