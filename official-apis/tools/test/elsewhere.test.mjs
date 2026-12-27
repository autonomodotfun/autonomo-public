// Robinhood Chain tokens the launchpad didn't launch (CASHCAT, PONS, Stock Tokens): their price from Token Lookup, and a
// day's volume over all their pools. Offline: the chain and DexScreener are answered here.
// Run from official-apis/tools: node --test test/elsewhere.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeFunctionData, encodeFunctionResult, erc20Abi, multicall3Abi, toHex } from "viem";

process.env.ROBINHOOD_RPC_URL = "https://provider.example/robinhood";
process.env.BASE_RPC_URL = "https://base.example/";
delete process.env.BLOCKSCOUT_KEY;
delete process.env.TOOLS_API_KEY;
const { USDG, WETH } = await import("../api/_lib.js");
const { dayTotals } = await import("../api/_pools.js");
const { busierThan, default: price, stocksIn } = await import("../api/price.js");

const a = (n) => `0x${n.toString(16).padStart(40, "0")}`;
const word = (v) => toHex(BigInt(v), { size: 32 }).slice(2);
const pool = (token, over = {}) => ({
  dexId: "uniswap", labels: ["v3"], pairAddress: a(0xaa1), baseToken: { address: token, symbol: "CAT" }, quoteToken: { address: WETH, symbol: "WETH" },
  priceUsd: "0.05", liquidity: { usd: 800_000, base: 1, quote: 170 }, volume: { h24: 22_000 }, txns: { h24: { buys: 64, sells: 71 } }, pairCreatedAt: Date.parse("2026-06-18T20:01:25Z"), url: "https://dexscreener.com/x", ...over,
});

test("a day's volume is every pool's, not the deepest one's; pools where the token is the quote are left out", () => {
  const T = a(0xca7);
  const pairs = [pool(T), pool(T, { volume: { h24: 370_000 }, txns: { h24: { buys: 885, sells: 852 } } }), pool(a(0x999), { quoteToken: { address: T }, volume: { h24: 5_000_000 } })];
  assert.deepEqual(dayTotals(pairs, T), { volumeUsd: 392_000, buys: 949, sells: 923, pools: 2, from: "2 pools on DexScreener" });
  // Unknown is not zero, and one pool that says nothing doesn't hide the others.
  assert.deepEqual(dayTotals([pool(T, { volume: undefined, txns: undefined })], T), { volumeUsd: null, buys: null, sells: null, pools: 1, from: "1 pool on DexScreener" });
  assert.equal(dayTotals([pool(T, { volume: {} }), pool(T)], T).volumeUsd, 22_000);
  assert.deepEqual(dayTotals(null, T), { volumeUsd: null, buys: null, sells: null, pools: 0, from: null });
  // DexScreener gives 30 at most: then the total is a floor, and says so.
  assert.match(dayTotals(Array.from({ length: 30 }, () => pool(T)), T).from, /at least this much/);
  assert.doesNotMatch(dayTotals(Array.from({ length: 29 }, () => pool(T)), T).from, /at least/);
});

/** Robinhood Chain and Base with nothing launched on them: ERC-20s in `tokens`, Chainlink at $2,000, and DexScreener's pools. */
function world({ tokens = [], pairs = [], onBase = [], moreOnBase = null }) {
  const known = (to, chain) => (chain === "base" ? onBase : tokens).includes(to.toLowerCase());
  const call = (to, data, chain) => {
    if (data.startsWith("0xfeaf968c")) return `0x${word(1)}${word(2_000n * 10n ** 8n)}${word(1)}${word(Math.floor(Date.now() / 1000))}${word(1)}`; // latestRoundData
    if (to.toLowerCase() === "0x71041dddad3595f9ced3dccfbe3d1f4b0a16bb70") return `0x${word(8)}`; // the feed's decimals
    if (!known(to, chain)) return null;
    const { functionName } = (() => { try { return decodeFunctionData({ abi: erc20Abi, data }); } catch { return {}; } })();
    if (!functionName) return null;
    const value = { name: "Cat", symbol: "CAT", decimals: 18, totalSupply: 1_000_000_000n * 10n ** 18n }[functionName];
    return value === undefined ? null : encodeFunctionResult({ abi: erc20Abi, functionName, result: value });
  };
  const answer = (p, chain) => {
    const ok = (result) => ({ jsonrpc: "2.0", id: p.id, result });
    const no = { jsonrpc: "2.0", id: p.id, error: { code: 3, message: "execution reverted" } };
    if (p.method === "eth_blockNumber") return ok("0x9000000");
    if (p.method === "eth_getLogs") return ok([]);
    if (p.method === "eth_getCode") return ok(known(p.params[0], chain) ? "0x60" : "0x");
    if (p.method !== "eth_call") return no;
    const [{ to, data }] = p.params;
    if (data.startsWith("0x82ad56cb")) {
      const { args: [calls] } = decodeFunctionData({ abi: multicall3Abi, data });
      return ok(encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result: calls.map((c) => { const r = call(c.target, c.callData, chain); return { success: r !== null, returnData: r ?? "0x" }; }) }));
    }
    const r = call(to, data, chain);
    return r === null ? no : ok(r);
  };
  return async (url, init) => {
    const { hostname, pathname } = new URL(String(url?.url ?? url));
    // tokens/v1 gives a token's main pool alone; token-pairs/v1 gives them all.
    if (pathname === `/token-pairs/v1/base/${onBase[0]}`) return moreOnBase ? Response.json(moreOnBase) : new Response("no", { status: 429 });
    if (hostname === "api.dexscreener.com") return pathname.includes("/robinhood/") ? (pairs === null ? new Response("no", { status: 500 }) : Response.json(pairs)) : Response.json(onBase.map((t) => pool(t, { priceUsd: "7", quoteToken: { address: "0x4200000000000000000000000000000000000006", symbol: "WETH" } })));
    const body = JSON.parse(init.body);
    const chain = hostname === "base.example" ? "base" : "robinhood";
    return Response.json(Array.isArray(body) ? body.map((p) => answer(p, chain)) : answer(body, chain));
  };
}
const ask = (query) => new Promise((done, fail) => {
  const res = { setHeader() {}, status: (status) => ({ json: (body) => done({ status, body }) }) };
  price({ method: "GET", headers: {}, query }, res).catch(fail);
});

test("a token from elsewhere is priced from the pool a seller could take the most out of", async (t) => {
  const T = a(0xca70);
  t.mock.method(globalThis, "fetch", world({ tokens: [T], pairs: [
    pool(T, { pairAddress: a(1), quoteToken: { address: a(0x5ca4), symbol: "SCAM" }, priceUsd: "99", liquidity: { usd: 9e9, quote: 9e9 } }), // a pool against a worthless token
    pool(T, { pairAddress: a(2), quoteToken: { address: USDG, symbol: "USDG" }, priceUsd: "0.06", liquidity: { usd: 100_000, quote: 50_000 }, volume: { h24: 370_000 } }),
    pool(T, { pairAddress: a(3) }),
  ] }));
  const { status, body } = await ask({ token: T });
  assert.equal(status, 200);
  assert.deepEqual([body.chain, body.priceUsd, body.priceEth, body.marketCapUsd, body.venue], ["Robinhood Chain", 0.05, 0.05 / 2_000, 50_000_000, "dexscreener"]);
  assert.deepEqual([body.pool.pair, body.pool.dex, body.pool.exitUsd, body.pool.createdAt], [a(3), "uniswap v3", 340_000, "2026-06-18T20:01:25.000Z"]);
  assert.equal(body.trades24h.volumeUsd, 22_000 + 370_000 + 22_000);
  assert.equal(body.thinPool, false);
});

test("a pool nobody could sell into is said to be thin, and DexScreener not answering is no answer, never no price", async (t) => {
  const thin = a(0xca71);
  t.mock.method(globalThis, "fetch", world({ tokens: [thin], pairs: [pool(thin, { liquidity: { usd: 900, quote: 0.2 } })] }));
  assert.equal((await ask({ token: thin })).body.thinPool, true);
  const mute = a(0xca72);
  t.mock.method(globalThis, "fetch", world({ tokens: [mute], pairs: null }));
  const { status, body } = await ask({ token: mute });
  assert.deepEqual([status, body.error], [503, "source_unavailable"]);
});

test("no pool with a price, or no such token, is a 404; a token that only trades on Base is still found there", async (t) => {
  const none = a(0xca73);
  t.mock.method(globalThis, "fetch", world({ tokens: [none], pairs: [] }));
  const one = await ask({ token: none });
  assert.deepEqual([one.status, one.body.error], [404, "not_found"]);
  assert.match(one.body.message, /no pool against USDG, WETH or ETH/);
  t.mock.method(globalThis, "fetch", world({}));
  assert.match((await ask({ token: a(0xca74) })).body.message, /No token found/);
  const based = a(0xca75);
  t.mock.method(globalThis, "fetch", world({ onBase: [based], moreOnBase: [pool(based), pool(based, { volume: { h24: 370_000 } })] }));
  const two = await ask({ token: based });
  assert.deepEqual([two.status, two.body.chain, two.body.priceUsd, two.body.trades24h.volumeUsd], [200, "Base", 7, 392_000]);
  const alone = a(0xca76);
  t.mock.method(globalThis, "fetch", world({ onBase: [alone] }));
  const { trades24h } = (await ask({ token: alone })).body;
  assert.deepEqual([trades24h.volumeUsd, trades24h.from], [22_000, "the main pool alone: the others couldn't be read"]);
});

test("a pool against a Stock Token counts at the share's price; one that values it otherwise doesn't", async () => {
  const [T, NVDA] = [a(0xca80), a(0x57)];
  const list = async () => ({ byAddress: new Map([[NVDA, { address: NVDA, symbol: "NVDA", decimals: 18 }]]) });
  const against = (quote, over = {}) => pool(T, { quoteToken: { address: quote, symbol: "NVDA" }, priceUsd: "0.00002213", priceNative: String(0.00002213 / 141), ...over });
  const refs = (usd) => async () => new Map(usd ? [[NVDA, { usd }]] : []);
  assert.deepEqual([...(await stocksIn([against(NVDA)], T, { list, referencesOf: refs(142) }))], [[NVDA, { decimals: 18, usd: 142, symbol: "NVDA" }]]);
  assert.equal((await stocksIn([against(NVDA)], T, { list, referencesOf: refs(280) })).size, 0, "the pool has it at half the share's price");
  assert.equal((await stocksIn([against(NVDA)], T, { list, referencesOf: refs(null) })).size, 0);
  assert.equal((await stocksIn([against(a(0x58))], T, { list, referencesOf: refs(142) })).size, 0, "a token that only calls itself NVDA");
  assert.equal((await stocksIn([against(NVDA)], T, { list: async () => null, referencesOf: refs(142) })).size, 0);
});

test("a thin pool gives no price when the token trades more in one that can't be priced", async (t) => {
  const T = a(0xca81);
  const thin = pool(T, { pairAddress: a(1), priceUsd: "0.00003208", liquidity: { usd: 4.96, quote: 0.00125 }, volume: { h24: 3 } });
  const other = pool(T, { pairAddress: a(2), labels: ["v4"], quoteToken: { address: a(0x59), symbol: "OTHER" }, priceUsd: "0.00002213", liquidity: { usd: 22_000, quote: 80 }, volume: { h24: 46_800 } });
  t.mock.method(globalThis, "fetch", world({ tokens: [T], pairs: [thin, other] }));
  const { status, body } = await ask({ token: T });
  assert.deepEqual([status, body.error, body.priceUsd, body.main_pool.pair], [404, "main_pool_unread", undefined, a(2)]);
  assert.match(body.message, /trades mainly against OTHER on uniswap v4/);
  const [deep, small] = [{ exitLiquidityUsd: 50_000, volume24hUsd: 1, liquidityUsd: 1 }, { exitLiquidityUsd: 2, volume24hUsd: 10, liquidityUsd: 4 }];
  const unread = { exitLiquidityUsd: null, volume24hUsd: 900, liquidityUsd: 9_000 };
  assert.deepEqual([busierThan(deep, [deep, unread]), busierThan(small, [small, unread]), busierThan(small, [small, { ...unread, volume24hUsd: 0 }])], [null, unread, null]);
});
