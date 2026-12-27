// Offline tests for tokens traded against a Robinhood Stock Token (api/_stockpaid.js), in Pool Depth and Sell Check, and for the
// pools neither used to find (keyOf, leftOut in api/_depth.js). One real answer is replayed from its recorded requests
// (fixtures/sell-check-paid-in-nvda.json); the rest stands in for the chain.
// Run from the repo root: node --test official-apis/tools/test/stockpaid.test.mjs

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createPublicClient, custom, defineChain, encodeAbiParameters, pad, toHex } from "viem";
import { depthFor, describe, keyOf, leftOut, poolId, readPools, worthReading } from "../api/_depth.js";
import { checkExit, checksOf, runSale, trySoldOn, withSoldOn } from "../api/_sellcheck.js";
import { USDG, WETH } from "../api/_lib.js";
import { allPools, ETH, paidIn, UNISWAP } from "../api/_pools.js";
import { otherPairs, priceOf, soldOn, stocksPaid } from "../api/_stockpaid.js";
import { setStockTokensForTest, stockTokens } from "../api/_stocks.js";

const who = (n) => `0x${n.toString(16).padStart(40, "0")}`;
const NVDA = "0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec";
const [TOKEN, FAKE, WALLET] = [who(0xaa1), who(0xfa), who(0x71)];
const REC = JSON.parse(readFileSync(new URL("./fixtures/sell-check-paid-in-nvda.json", import.meta.url), "utf8"));

const replay = (change = (_, r) => r, others = null) => {
  const missed = [];
  const request = async ({ method, params }) => {
    const key = method + JSON.stringify(params ?? [], (_, v) => (typeof v === "bigint" ? `0x${v.toString(16)}` : v));
    const r = REC.rpc[createHash("sha256").update(key).digest("hex").slice(0, 16)];
    if (r === undefined && others?.(method, params)) return others(method, params);
    if (r === undefined) throw (missed.push(key.slice(0, 140)), new Error(`not recorded: ${key.slice(0, 140)}`));
    if (r?.error) throw Object.assign(new Error(r.error.message), r.error);
    return change(method, structuredClone(r), params);
  };
  const chain = defineChain({ id: 4663, name: "rh", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: ["http://x"] } } });
  return Object.assign(createPublicClient({ chain, transport: custom({ request }, { retryCount: 0 }) }), { missed });
};
const list = async () => ({ byAddress: new Map(Object.entries(REC.stocks).map(([address, symbol]) => [address, { address, symbol, name: "NVIDIA", decimals: 18 }])) });
const referencesOf = async () => new Map(Object.entries(REC.references));
const pairsOf = async (a) => REC.lists[a] ?? [];
const stockDeps = { list, referencesOf, pairsOf };
const real = (asked = {}, o = {}) => checkExit(REC.token, { wallet: REC.wallet, ...asked }, { client: replay(), pairsOf, ethPriceOf: async () => REC.ethPrice, launcherOf: async () => ({ known: true, creator: null }), db: null, stockDeps, ...o });
const byCode = (body) => Object.fromEntries(body.checks.map((c) => [c.code, c]));

// ---------------------------------------------------------------- a real one, replayed

test("a real token against NVDA, replayed: sold for NVDA, then that sold for USDG, both from the wallet", async () => {
  const client = replay();
  const { status, body } = await real({}, { client });
  assert.equal(status, 200);
  assert.deepEqual(client.missed, []);
  const [whole, run] = [body.parts.at(-1), body.simulated];
  assert.deepEqual([run.in, run.receives, whole.in, whole.receives], ["NVDA", whole.receives, "NVDA", run.receives]);
  assert.deepEqual([run.then.of, run.then.in, run.then.sold, run.then.receives_usd], ["NVDA", "USDG", run.receives, whole.sold_on.receives_usd]);
  assert.ok(whole.lost_in_all_pct >= 0 && Math.abs(whole.sold_on.receives_usd / whole.receives_usd - 1) < 0.01);
  assert.deepEqual(["sale", "token_tax", "size", "stock_token"].map((c) => byCode(body)[c].status), ["ok", "ok", "ok", "ok"]);
  assert.match(byCode(body).size.text, /selling the NVDA on included/);
  assert.deepEqual([body.paid_in_stock.symbol, body.paid_in_stock.price_usd > 100], ["NVDA", true]);
  assert.match(body.eligibility, /isn't offered everywhere/);
  assert.match(body.next.path, new RegExp(`token_out=${USDG}`));
});

test("the same sale when the wallet can't sell the NVDA on: a warning, and no dollars promised for it", async () => {
  // Every run with a second sale in it, whichever pool it goes through, fails at its last call.
  const refuse = (calls) => [{ calls: calls.map((_, i) => ({ status: i < calls.length - 1 ? "0x1" : "0x0", gasUsed: "0x5208", returnData: "0x", logs: [], ...(i < calls.length - 1 ? {} : { error: { message: "execution reverted", data: "0x" } }) })) }];
  const reads = (blocks) => blocks.map(({ calls }) => ({ calls: calls.map(() => ({ status: "0x1", gasUsed: "0x1", returnData: word(1n), logs: [] })) }));
  const answer = (method, params) => {
    const blocks = method === "eth_simulateV1" ? params[0].blockStateCalls : [{ calls: [] }];
    return blocks[0].calls.length > 4 && (blocks.length === 1 ? refuse(blocks[0].calls) : reads(blocks));
  };
  const client = replay((method, r, params) => answer(method, params) || r, (method, params) => method === "eth_simulateV1" && (answer(method, params) || reads(params[0].blockStateCalls)));
  const { body } = await real({}, { client });
  assert.deepEqual([byCode(body).sale.status, byCode(body).stock_token.status, body.verdict], ["ok", "warn", "look_first"]);
  assert.deepEqual([body.simulated.in, body.simulated.then, body.parts.at(-1).sold_on, body.parts.at(-1).lost_in_all_pct], ["NVDA", undefined, undefined, undefined]);
  assert.doesNotMatch(byCode(body).size.text, /selling the NVDA on/);
});

test("a Stock Token that can't be priced: refused, not answered from the pools that are left", async () => {
  const { status, body } = await real({}, { stockDeps: { ...stockDeps, list: async () => null } });
  assert.deepEqual([status, body.error], [503, "source_unavailable"]);
  const depth = await depthFor(REC.token, [10], replay(), { ethPriceOf: async () => REC.ethPrice, ...stockDeps, list: async () => null });
  assert.equal(depth.status, 503);
  assert.match(depth.body.message, /Stock Token this token is traded against/);
});

// ---------------------------------------------------------------- which tokens, and what they are worth

test("only Robinhood's own Stock Tokens count, by address", async () => {
  const ask = (addresses, o = {}) => stocksPaid(addresses, { block: 1n, ethPrice: 2_000, client: {}, ...stockDeps, pairsOf: async () => null, ...o });
  assert.deepEqual([(await ask([])).stocks.size, (await ask([FAKE])).stocks.size, (await ask([FAKE])).unread.size], [0, 0, 0]);
  // Without its pools, the reference prices it, and there is nowhere to sell it on.
  const { stocks, unread } = await ask([NVDA, FAKE]);
  assert.deepEqual([stocks.get(NVDA).usd, stocks.get(NVDA).from, stocks.get(NVDA).pools, unread.size], [REC.references[NVDA].usd, "the reference", [], 0]);
  // Neither pools nor reference, or no list: said, not guessed.
  assert.deepEqual([...(await ask([NVDA], { referencesOf: async () => new Map() })).unread], [NVDA]);
  assert.deepEqual([...(await ask([NVDA], { list: async () => null })).unread], [NVDA]);
  assert.deepEqual([...(await ask([NVDA], { pairsOf: async () => { throw new Error("down"); } })).unread], [NVDA]);
  // A Stock Token asked about itself: its pools against others aren't followed.
  assert.deepEqual((await ask([NVDA], { of: NVDA })).stocks.size, 0);
});

test("a Stock Token's price: its deepest pool near the reference; without one, two pools that agree; else none", () => {
  const p = (id, priceUsd, exitLiquidityUsd = 50_000, active = true) => ({ id, priceUsd, exitLiquidityUsd, active });
  const got = (pools, reference) => { const r = priceOf(pools, reference); return r && [r.usd, r.pools.map((x) => x.id)]; };
  assert.deepEqual(got([p("odd", 200), p("a", 101), p("b", 99, 3_000), p("thin", 100, 1_999), p("empty", 100, 9_000, false)], 100), [101, ["a", "b"]]);
  assert.deepEqual([got([p("a", 109.9)], 100), got([p("a", 110.1)], 100)], [[109.9, ["a"]], [100, []]]);
  assert.deepEqual([got([p("a", 100), p("b", 101.9)], null), got([p("a", 100), p("b", 102.1)], null), got([p("a", 100)], null), got([], null)], [[100, ["a", "b"]], null, null, null]);
});

// NVDA's own pools, made up: v2 ones against USDG, at `price` and with `usdg` dollars to sell into. `down` says which can't be read this time.
const made = (pools, down = () => false) => {
  const pairs = pools.map(({ n, usdg }) => ({ dexId: "uniswap", labels: ["v2"], pairAddress: who(n), baseToken: { address: NVDA }, quoteToken: { address: USDG, symbol: "USDG" }, liquidity: { quote: usdg, usd: 2 * usdg } }));
  const readContract = async ({ address, functionName }) => {
    const p = pools.find((x) => who(x.n) === address);
    if (down(p.n)) throw new Error("Too Many Requests");
    return { factory: UNISWAP.v2Factory, token0: NVDA, token1: USDG, getReserves: [BigInt(Math.round((p.usdg / p.price) * 1e6)) * 10n ** 12n, BigInt(p.usdg) * 10n ** 6n] }[functionName];
  };
  return { pairsOf: async () => pairs, client: { readContract } };
};
const priced = async (o) => { const r = await stocksPaid([NVDA], { block: 1n, ethPrice: 2_000, ...stockDeps, referencesOf: async () => new Map([[NVDA, { usd: 100 }]]), ...o }); const s = r.stocks.get(NVDA); return s ? [Math.round(s.usd), s.pools.map((p) => Number(BigInt(p.id)))] : [...r.unread]; };

test("one of a Stock Token's pools can't be read: the others say its price, once it was asked for a second time", async () => {
  const pools = [{ n: 1, price: 101, usdg: 900_000 }, { n: 2, price: 100, usdg: 500_000 }, { n: 3, price: 99, usdg: 50_000 }];
  assert.deepEqual(await priced(made(pools)), [101, [1, 2, 3]]);
  assert.deepEqual(await priced(made(pools, (n) => n === 1)), [100, [2, 3]]);
  // It answers the second time: nothing is missing.
  let asked = 0;
  assert.deepEqual(await priced(made(pools, (n) => n === 1 && asked++ < 1)), [101, [1, 2, 3]]);
  // None of them can be read: the reference alone would say it can't be sold on, which nobody knows.
  assert.deepEqual(await priced(made(pools, () => true)), [NVDA]);
  // Without a reference, the one that couldn't be read may be the one that disagrees, unless it is smaller than the two that agree.
  const none = { referencesOf: async () => new Map() };
  assert.deepEqual([await priced({ ...made(pools, (n) => n === 1), ...none }), await priced({ ...made(pools, (n) => n === 3), ...none })], [[NVDA], [101, [1, 2]]]);
});

test("its pools can't be listed: tried twice, then priced by the reference and marked", async () => {
  let asked = 0;
  const { stocks } = await stocksPaid([NVDA], { block: 1n, ethPrice: 2_000, client: {}, ...stockDeps, pairsOf: async () => (asked++, null) });
  assert.deepEqual([asked, stocks.get(NVDA).listless, stocks.get(NVDA).pools], [2, true, []]);
});

test("Robinhood's list, on a server that just started: everyone who asks at the same moment gets it", async (t) => {
  const asset = { tokenSymbol: "NVDA", deployments: [{ chainId: 4663, contractAddress: NVDA }] };
  let reads = 0;
  let works = true;
  t.mock.method(globalThis, "fetch", async () => { reads++; await new Promise((r) => setTimeout(r, 5)); if (!works) throw new Error("down"); return new Response(JSON.stringify({ assets: [asset] })); });
  t.after(() => setStockTokensForTest(null));
  setStockTokensForTest(null);
  const all = await Promise.all([1, 2, 3].map(() => stockTokens()));
  assert.deepEqual([all.map((l) => l?.byAddress.has(NVDA)), reads], [[true, true, true], 1]);
  // It fails: said to all of them, and not asked again at once.
  setStockTokensForTest(null);
  works = false;
  assert.deepEqual([await Promise.all([stockTokens(), stockTokens()]), await stockTokens(), reads], [[null, null], null, 2]);
});

test("what a token is traded against, its launch's own first; USDG, WETH, ETH and pools of other tokens left out", () => {
  const pair = (base, quote) => ({ baseToken: { address: base }, quoteToken: { address: quote } });
  const pairs = [pair(TOKEN, FAKE), pair(TOKEN, USDG), pair(TOKEN, WETH), pair(TOKEN, ETH), pair(FAKE, who(9)), pair(TOKEN, "not-an-address")];
  assert.deepEqual(otherPairs({ address: TOKEN, launch: { pairToken: NVDA.toUpperCase().replace("0X", "0x") } }, pairs), [NVDA, FAKE]);
  assert.deepEqual([otherPairs({ address: TOKEN, launch: { pairToken: ETH } }, null), otherPairs({ address: TOKEN, launch: null }, [])], [[], []]);
});

const STOCK = { address: NVDA, symbol: "NVDA", name: "NVIDIA", decimals: 18, usd: 100, from: "its deepest pool near the reference", pools: [] };
const stocks = new Map([[NVDA, STOCK]]);

test("a pool against a Stock Token has a price only where one is passed: every other API reads it as before", () => {
  assert.equal(paidIn(NVDA, 2_000), null);
  assert.deepEqual(paidIn(NVDA, 2_000, stocks), { decimals: 18, usd: 100, name: "NVDA" });
  assert.deepEqual([paidIn(USDG, null).usd, paidIn(ETH, 2_000, stocks).name], [1, "ETH"]);
  const pairs = [{ dexId: "uniswap", labels: ["v4"], pairAddress: `0x${"1".repeat(64)}`, baseToken: { address: TOKEN }, quoteToken: { address: NVDA, symbol: "NVDA" }, liquidity: { quote: 3 } }];
  assert.deepEqual([allPools(pairs, TOKEN, 2_000)[0].exitLiquidityUsd, allPools(pairs, TOKEN, 2_000, stocks)[0].exitLiquidityUsd], [null, 300]);
});

test("selling the Stock Token on: the best pool for each amount, or none", async () => {
  const pool = (n, reserves) => ({ id: who(n), version: "v2", quoteDecimals: 6, quoteUsd: 1, quoteName: "USDG", reserves });
  const deep = pool(1, { tokenReserve: 1_000n * 10n ** 18n, quoteReserve: 100_000n * 10n ** 6n });
  const rows = await soldOn({ ...STOCK, pools: [pool(2, { tokenReserve: 10n ** 18n, quoteReserve: 100n * 10n ** 6n }), deep] }, [100, 1_000], { block: 1n, client: {} });
  assert.deepEqual(rows.map((r) => [r.usd, r.available, r.in, r.pool]), [[100, true, "USDG", deep.id], [1_000, true, "USDG", deep.id]]);
  assert.ok(rows[0].cost_pct > 0.3 && rows[0].cost_pct < 0.5 && rows[1].cost_pct > rows[0].cost_pct);
  assert.deepEqual(await soldOn(STOCK, [100], { block: 1n, client: {} }), [{ usd: 100, available: false }]);
});

// ---------------------------------------------------------------- the second sale

const word = (n) => toHex(n, { size: 32 });
const POOL = { id: who(0x11), version: "curve", quote: NVDA, quoteName: "NVDA", quoteDecimals: 18, quoteUsd: 100 };
const LAST = { id: who(0x33), version: "v3", quote: USDG, quoteName: "USDG", quoteDecimals: 6, quoteUsd: 1, fee: 500 };
const simulator = (run) => {
  const seen = [];
  const request = async (method, params) => {
    if (method === "eth_getBlockByNumber") return { number: "0x64", timestamp: "0x65000000" };
    const [{ blockStateCalls }] = params;
    return blockStateCalls.map(({ calls }) => ({
      calls: calls.length && calls.every((c) => c.gas !== undefined) ? calls.map((c, i) => ({ status: "0x1", gasUsed: "0x1", returnData: word((blockStateCalls.length > 1 ? [500n, 90n] : [1_000n, 50n])[i]) })) : (seen.push(calls), run(calls)),
    }));
  };
  return { request, seen };
};
const good = (calls) => calls.map(() => ({ status: "0x1", gasUsed: "0x5208", returnData: "0x", logs: [] }));
const failAt = (at) => (calls) => (calls.length > at ? [...good(calls.slice(0, at)), { status: "0x0", gasUsed: "0x5208", returnData: "0x", error: { message: "execution reverted", data: "0x" } }] : good(calls));

test("the two sales run together: the token, then exactly what it brought, approved and sold in the Stock Token's pool", async () => {
  const { request, seen } = simulator(good);
  const sale = { status: "ok", pool: POOL, received: 77n, approval: "unlimited" };
  const r = await trySoldOn({ request, token: TOKEN, sale, amount: 500n, wallet: WALLET, pools: [LAST] });
  assert.deepEqual([r.status, r.pool.id, r.received], ["ok", LAST.id, 40n]);
  const calls = seen[0];
  assert.deepEqual(calls.map((c) => c.to).slice(0, 3), [TOKEN, POOL.id, NVDA]);
  assert.equal(calls.length, 5);
  assert.ok(calls[0].data.endsWith("f".repeat(64)), "approved the way that worked the first time");
  assert.ok(calls[2].data.endsWith(word(77n).slice(2)));
});

test("a second sale that is refused, or that couldn't be run, isn't taken for the first one failing", async () => {
  const sale = { status: "ok", pool: POOL, received: 77n, approval: "exact" };
  const ask = (run, pools = [LAST]) => trySoldOn({ request: simulator(run).request, token: TOKEN, sale, amount: 500n, wallet: WALLET, pools });
  assert.deepEqual([(await ask(failAt(4))).status, (await ask(failAt(2))).status, (await ask(good, [])).status], ["reverts", "reverts", "unread"]);
  assert.equal((await ask(() => { throw new Error("down"); })).status, "unread");
  // The first sale failing this time is no news about the second.
  assert.deepEqual(await ask(failAt(1)), { status: "unread", why: "The first sale didn't go through again." });
  // One pool refused and another that couldn't be asked: not known, rather than refused.
  const half = (calls) => { if (calls.at(-1).data.includes("000bb8")) throw new Error("down"); return failAt(4)(calls); };
  assert.equal((await ask(half)).status, "reverts");
  assert.equal((await ask(half, [LAST, { ...LAST, id: who(0x44), fee: 3_000 }])).status, "unread");
  // The next of its pools is tried.
  const other = { ...LAST, id: who(0x44), fee: 3_000 };
  const first = simulator((calls) => (calls.at(-1).data.includes("0001f4") ? failAt(4)(calls) : good(calls)));
  const r = await trySoldOn({ request: first.request, token: TOKEN, sale, amount: 500n, wallet: WALLET, pools: [LAST, other] });
  assert.deepEqual([r.status, r.pool.id], ["ok", other.id]);
  assert.equal((await runSale({ request: simulator(good).request, token: TOKEN, pool: POOL, amount: 500n, wallet: WALLET })).received, 40n);
});

test("a part with its second sale: the loss is on the dollars at the very end", () => {
  const row = { pct: 100, receives_usd: 95, lost_pct: 5 };
  assert.deepEqual(withSoldOn(row, { available: true, receives_usd: 94, in: "USDG", pool: "p" }, 100), { ...row, sold_on: { receives_usd: 94, in: "USDG", pool: "p" }, lost_in_all_pct: 6 });
  assert.equal(withSoldOn(row, { available: false }, 100), row);
  assert.equal(withSoldOn(row, null, 100), row);
});

const fine = {
  sale: { status: "ok" }, taken: 0, soldAll: true, whole: { fillable: true, lost_pct: 1 }, largestUsd: 900, maxCostPct: 5, creator: { known: true, creator: null }, flows: { hour: { bought_usd: 0, sold_usd: 0 } }, creatorHeld: null,
  drain: null, exitUsd: 10_000, wallet: WALLET, disagree: false, stock: STOCK, onward: { status: "ok", pool: LAST },
};
const found = (o) => checksOf({ ...fine, ...o }).filter((c) => !["ok", "skipped"].includes(c.status)).map((c) => `${c.code}:${c.status}`);

test("the checks: the Stock Token sold on or not, the loss at the end, and the pools that couldn't be read", () => {
  assert.deepEqual(found(), []);
  assert.deepEqual(found({ onward: { status: "reverts", reason: "It says no.", error: null } }), ["stock_token:warn"]);
  assert.deepEqual(found({ onward: { status: "unread", why: "Slow." } }), ["stock_token:unknown"]);
  assert.deepEqual(found({ sale: { status: "unread", why: "Slow." }, onward: null }), ["sale:unknown", "token_tax:unknown", "stock_token:unknown"]);
  assert.deepEqual(found({ sale: { status: "reverts", step: "swap", reason: "No.", sendable: false, quarter: false }, onward: null }), ["sale:stop"]);
  assert.deepEqual(found({ whole: { fillable: true, lost_pct: 4.9, lost_in_all_pct: 5.1 } }), ["size:warn"]);
  const kept = checksOf({ ...fine, taken: 3, whole: { fillable: true, lost_pct: 4, lost_in_all_pct: 4.1, token_keeps_pct: 3 } }).find((c) => c.code === "size");
  assert.match(kept.text, /loses 4\.1% .* fees, the 3% the token keeps and selling the \w+ on included\./);
  assert.deepEqual([found({ missed: { share: 0.5, dexes: [] } }), found({ missed: { share: 0.51, dexes: ["aero"] } })], [[], ["other_pools:unknown"]]);
  assert.equal(checksOf({ ...fine, stock: null, onward: null }).some((c) => c.code === "stock_token"), false);
});

// ---------------------------------------------------------------- pools that used to be missed

const KEY = { currency0: NVDA, currency1: who(0xffff), fee: 8_388_608, tickSpacing: 8, hooks: who(0x99) };
const INIT = { topics: ["0xdd", poolId(KEY), pad(KEY.currency0), pad(KEY.currency1)], data: encodeAbiParameters(["uint24", "int24", "address", "uint160", "int24"].map((type) => ({ type })), [KEY.fee, KEY.tickSpacing, KEY.hooks, 1n, 0]), blockNumber: "0x1" };

test("a pool made without Uniswap's PositionManager is found by its own Initialize event", async () => {
  const id = poolId(KEY);
  const asked = [];
  const client = { request: async (r) => (asked.push(r), [INIT]) };
  const zeros = async () => [ETH, ETH, 0, 0, ETH];
  assert.deepEqual(await keyOf(id, { read: zeros, client, block: 100n }), KEY);
  assert.deepEqual([asked[0].method, asked[0].params[0].topics[1]], ["eth_getLogs", id]);
  // Known to the PositionManager: no search.
  const known = async () => [KEY.currency0, KEY.currency1, KEY.fee, KEY.tickSpacing, KEY.hooks];
  assert.deepEqual([await keyOf(id, { read: known, client, block: 100n }), asked.length], [KEY, 1]);
  // Nothing found, or a search that fails: null, so the pool is left out and counted as such.
  assert.equal(await keyOf(id, { read: zeros, client: { request: async () => [] }, block: 100n }), null);
  assert.equal(await keyOf(id, { read: zeros, client: { request: async () => { throw new Error("down"); } }, block: 100n }), null);
});

test("an answer from what is left says how much of the trading it leaves out", () => {
  const p = (id, volume24hUsd, dex = "uniswap", liquidityUsd = 100) => ({ id, volume24hUsd, dex, liquidityUsd });
  assert.deepEqual(leftOut([p("a", 900, "aero"), p("b", 100)], [p("b")]), { share: 0.9, dexes: ["aero"] });
  assert.deepEqual(leftOut([p("a", 900), p("b", 100)], [p("a"), p("b")]), { share: 0, dexes: [] });
  assert.deepEqual(leftOut([p("a", null, "aero", 300), p("b", null)], [p("b")]), { share: 0.75, dexes: ["aero"] });
  assert.deepEqual(leftOut([], [p("b")]), { share: 0, dexes: [] });
});

test("a pool traded today counts even when its size isn't listed; one with neither doesn't", () => {
  const p = (o) => ({ quote: ETH, exitLiquidityUsd: null, volume24hUsd: null, ...o });
  const kept = worthReading([p({ id: 1, exitLiquidityUsd: 5 }), p({ id: 2, volume24hUsd: 900 }), p({ id: 3 }), p({ id: 4, volume24hUsd: 900, quote: FAKE }), p({ id: 5, volume24hUsd: 900, quote: NVDA })], 2_000, stocks);
  assert.deepEqual(kept.map((x) => x.id), [1, 2, 5]);
});

test("the real pool comes before a leftover one, by the day's volume when its size isn't listed", async () => {
  const token = { address: who(0xffff), decimals: 18, block: 100n, launch: null };
  const other = { currency0: ETH, currency1: token.address, fee: 3_000, tickSpacing: 60, hooks: ETH };
  const answers = { getSlot0: [2n ** 96n, 0, 0, 3_000], getLiquidity: 10n ** 18n };
  const client = { request: async () => [INIT], readContract: async ({ functionName, args }) => (functionName === "poolKeys" ? (poolId(other).startsWith(args[0]) ? [other.currency0, other.currency1, other.fee, other.tickSpacing, other.hooks] : [ETH, ETH, 0, 0, ETH]) : answers[functionName]) };
  const listed = (key, quote, o) => ({ id: poolId(key), quote, version: "v4", dex: "uniswap", uniswap: true, liquidityUsd: null, exitLiquidityUsd: null, volume24hUsd: null, ...o });
  const pools = await readPools(token, [listed(other, ETH, { exitLiquidityUsd: 3 }), listed(KEY, NVDA, { volume24hUsd: 19_687 })], 2_000, client, stocks);
  assert.deepEqual(pools.map((p) => [p.quoteName, p.quoteUsd]), [["NVDA", 100], ["ETH", 2_000]]);
});

// ---------------------------------------------------------------- Pool Depth's answer

test("Pool Depth on the real token: sizes in NVDA's dollars, and what selling the NVDA on costs", async () => {
  // Its other sizes weren't recorded: what is checked is how the answer is put together.
  const pool = { id: who(1), dex: "pons", version: "curve", quote: NVDA, quoteName: "NVDA", active: true, priceUsd: 0.01, exitLiquidityUsd: 900, liquidityUsd: null, hook: null, curve: { feeBps: 100, taxBps: 0, snipeBps: 0 }, launchpad: true };
  const m = { price: 0.01, quoted: [pool], small: new Map(), buy: [], sell: [], round_trip: [], max_size: {} };
  const token = { address: TOKEN, symbol: "T", name: "T", decimals: 18, block: 5n, blockTime: 1_800_000_000, launch: {} };
  const answer = (o) => describe({ token, listed: [], pools: [pool], m, ethPrice: 2_000, stocks, ...o });
  const sold = [{ usd: 100, available: true, receives_usd: 99.7, cost_pct: 0.3, in: "USDG", pool: who(3) }];
  const b = answer({ paid: [{ stock: STOCK, sold }] });
  assert.deepEqual([b.pools[0].pairedWith, b.paid_in_stock[0].symbol, b.paid_in_stock[0].price_usd, b.paid_in_stock[0].sold_on], ["NVDA", "NVDA", 100, sold]);
  assert.match(b.note, /pays in that Stock Token/);
  assert.match(b.eligibility, /isn't offered everywhere/);
  assert.ok(answer({ paid: [{ stock: STOCK, sold: [{ usd: 100, available: false }] }] }).flags.some((f) => f.code === "stock_not_sold_on"));
  assert.equal("paid_in_stock" in answer({}), false);
  // A listed pool it couldn't read, where most of the trading is.
  const away = { id: "0xaway", dex: "aero", version: null, quote: USDG, quoteSymbol: "USDG", uniswap: false, volume24hUsd: 5_000, liquidityUsd: 9_000, exitLiquidityUsd: 4_000 };
  assert.ok(answer({ listed: [away] }).flags.some((f) => f.code === "main_pools_not_quoted" && /100%.*aero/.test(f.text)));
  const unread = { ...away, dex: "uniswap", uniswap: true, quote: FAKE, quoteSymbol: "SPY", exitLiquidityUsd: null };
  const u = answer({ listed: [unread], unread: new Set([FAKE]) });
  assert.match(u.pools.at(-1).why, /SPY, whose price couldn't be read/);
  assert.match(u.note, /couldn't be priced right now/);
});
