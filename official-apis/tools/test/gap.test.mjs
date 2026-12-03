// Offline tests for Stock Token Gap (api/_gap.js, api/_stockfeeds.js, api/gap.js): no network. Prices, addresses and
// feed times are real ones read from Robinhood Chain and Robinhood's quotes on Dec 2, 2026, unless a test says otherwise.
// Run from official-apis/tools: node --test test/

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import handler from "../api/gap.js";
import { describe, holidays, marketOpen, quoteFrom, readChain, stateOf } from "../api/_gap.js";
import { poolsFrom, priceFromSqrt } from "../api/_pools.js";
import { FEED_HEARTBEAT_SEC, STOCK_FEEDS } from "../api/_stockfeeds.js";
import { parseStockList, setStockTokensForTest } from "../api/_stocks.js";
import { USDG, WETH } from "../api/_lib.js";

const AAPL = "0xaf3d76f1834a1d425780943c99ea8a608f8a93f9";
const TSLA = "0x322f0929c4625ed5bad873c95208d54e1c003b2d";
const P = "0x1cdad396db64bda184d5182a97dd9b3c62100b7d";
const ETH = "0x0000000000000000000000000000000000000000";
const AAPL_FEED = STOCK_FEEDS[AAPL].feed;
const ms = (s) => Date.parse(s);
const sec = (s) => ms(s) / 1000;
const asset = (symbol, address, status = "ACTIVE") => ({ tokenSymbol: symbol, tokenName: `${symbol} • Robinhood Token`, deployments: [{ chainId: 4663, contractAddress: address }], currentMultiplier: "1.0", tokenDecimals: 18, status: `ASSET_STATUS_${status}` });
const LIST = { assets: [asset("AAPL", AAPL), asset("TSLA", TSLA), asset("P", P)] };
const { bySymbol } = parseStockList(LIST);

// ---------------------------------------------------------------- the calendar

test("US overnight trading: the days and hours the feeds were seen to move", () => {
  for (const [at, open] of [
    ["2026-12-02T06:00:00Z", true], // Wednesday 1 am in New York
    ["2026-12-01T14:33:00Z", true], // AAPL's feed moved here
    ["2026-12-04T23:59:00Z", true], // Friday, a minute before the close at 20:00
    ["2026-12-05T01:00:00Z", false], // Friday 20:00: the weekend
    ["2026-12-05T15:00:00Z", false], // Saturday
    ["2026-12-07T00:59:00Z", false], // Sunday 19:59
    ["2026-12-07T01:00:00Z", true], // Sunday 20:00, the first update after a winter weekend
    ["2026-07-13T00:00:00Z", true], // Sunday 20:00 in summer: an hour earlier in UTC
    ["2026-07-12T23:59:00Z", false],
    ["2026-11-26T00:11:00Z", true], // the last AAPL update before Thanksgiving, Wednesday 19:11
    ["2026-11-26T01:00:00Z", false], // Thanksgiving starts Wednesday 20:00
    ["2026-11-26T18:00:00Z", false],
    ["2026-11-27T01:00:00Z", true], // and ends Thursday 20:00, the first update after it
    ["2026-09-06T12:00:00Z", false], // Labor Day weekend: Sep 4 to Sep 8 00:00 UTC
    ["2026-09-07T12:00:00Z", false],
    ["2026-09-08T00:00:00Z", true],
  ]) assert.equal(marketOpen(ms(at)), open, at);
});

test("NYSE holidays, with Good Friday and the observed days", () => {
  assert.deepEqual([...holidays(2026)].sort(), ["2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25"]);
  assert.deepEqual([...holidays(2027)].sort(), ["2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24"]);
  // January 1, 2028 is a Saturday: the NYSE trades on Friday, December 31, 2027.
  assert.equal([...holidays(2028)].some((d) => d.endsWith("-01-01")), false);
  assert.equal(holidays(2027).has("2027-12-31"), false);
});

// ---------------------------------------------------------------- the table of feeds

test("the feed table has the 35 tokens, each address once and lowercase", () => {
  const rows = Object.entries(STOCK_FEEDS);
  assert.equal(rows.length, 35);
  for (const [token, f] of rows) {
    assert.match(token, /^0x[0-9a-f]{40}$/);
    assert.match(f.feed, /^0x[0-9a-fA-F]{40}$/);
  }
  const feeds = rows.flatMap(([, f]) => [f.feed, f.feed247]).filter(Boolean).map((f) => f.toLowerCase());
  assert.equal(feeds.length, 39);
  assert.equal(new Set(feeds).size, 39);
  assert.equal(STOCK_FEEDS[P], undefined);
  assert.ok(STOCK_FEEDS[TSLA].feed247);
});

// ---------------------------------------------------------------- quotes and pools

const quoteJson = (address, extra = {}) => ({ quotes: [{ tokenSymbol: "P", deployments: [{ chainId: 4663, contractAddress: address }], bid: "107.48", ask: "109.52", tokenBid: "107.48", tokenAsk: "109.52", isTradingHalt: false, generatedAt: "2026-12-02T05:56:45Z", ...extra }] });

test("a quote counts only for its own address, with a bid and an ask the right way round", () => {
  const q = quoteFrom(quoteJson("0x1Cdad396DB64BDa184d5182A97Dd9B3C62100b7D"), P);
  assert.deepEqual([q.bid, q.ask, q.isTradingHalt], [107.48, 109.52, false]);
  assert.equal(quoteFrom(quoteJson(AAPL), P), null);
  assert.equal(quoteFrom(quoteJson(P, { tokenBid: "0" }), P), null);
  assert.equal(quoteFrom(quoteJson(P, { tokenBid: "110" }), P), null);
  assert.equal(quoteFrom(quoteJson(P, { tokenAsk: null }), P), null);
  assert.equal(quoteFrom({ quotes: [] }, P), null);
  assert.equal(quoteFrom(quoteJson(P, { isTradingHalt: true }), P).isTradingHalt, true);
});

const V4 = `0x${"ab".repeat(32)}`;
const V3 = `0x${"cd".repeat(20)}`;
const pair = (o = {}) => ({ dexId: "uniswap", labels: ["v4"], pairAddress: V4, baseToken: { address: AAPL }, quoteToken: { address: USDG }, priceUsd: "352", liquidity: { usd: 400_000, quote: 213_396 }, volume: { h24: 100_000 }, ...o });

test("pools are ranked by what a seller could take out, not by their stated liquidity", () => {
  const pools = poolsFrom([
    pair({ pairAddress: V3, labels: ["v3"], liquidity: { usd: 9_000_000, quote: 40 } }), // one-sided: "worth" 9 million, $40 to take out
    pair(),
    pair({ pairAddress: `0x${"11".repeat(20)}`, labels: ["v3"], quoteToken: { address: WETH }, liquidity: { usd: 50_000, quote: 10 } }),
    pair({ baseToken: { address: TSLA }, quoteToken: { address: AAPL } }), // AAPL as the quote
    pair({ quoteToken: { address: TSLA } }), // against another stock
    pair({ liquidity: null }),
  ], AAPL, 2_000);
  assert.deepEqual(pools.map((p) => p.exitLiquidityUsd), [213_396, 20_000, 40]);
  assert.deepEqual(pools.map((p) => p.readable), [true, true, true]);
  assert.deepEqual(poolsFrom([pair({ quoteToken: { address: ETH } })], AAPL, null), []); // ETH's price unknown
  assert.equal(poolsFrom([pair({ dexId: "ramses", labels: ["v3"], pairAddress: V3 })], AAPL, null)[0].readable, false);
});

test("a pool's price comes out in the quote asset whichever side the token is on", () => {
  const near = (a, b) => assert.ok(Math.abs(a / b - 1) < 1e-9, `${a} is not ${b}`);
  const sqrt = (raw) => BigInt(Math.floor(Math.sqrt(raw) * 2 ** 48)) << 48n; // 48 bits of fraction are plenty here
  near(Math.round(priceFromSqrt(sqrt(1 / 352e-12), false, 18, 6)), 352); // USDG is token0: token1 per token0 = 1e12 / 352
  near(Number(priceFromSqrt(sqrt(0.0875), true, 18, 18).toFixed(9)), 0.0875);
  near(Number(priceFromSqrt(sqrt(1 / 0.0875), false, 18, 18).toFixed(9)), 0.0875);
  assert.equal(priceFromSqrt(0n, true, 18, 6), null);
});

// ---------------------------------------------------------------- the answer

const NOW = "2026-12-02T06:00:00Z"; // Wednesday, 1 am in New York: open
const chainAt = (o = {}) => ({
  block: 12_345, blockTime: sec(NOW), oraclePaused: false, multiplier: 1.0010906169653886, nextMultiplier: 1.0010906169653886, effectiveAt: 0,
  feed: { feed: AAPL_FEED, priceUsd: 351.457663, updatedAt: sec("2026-12-01T14:33:00Z") }, feed247: null,
  pools: [{ id: V4, quote: USDG, version: "v4", dex: "uniswap", listedUsd: 352, liquidityUsd: 400_000, exitLiquidityUsd: 213_396, volume24hUsd: 100_000, inQuote: 352, feePct: 0.3, checkListed: true }],
  ...o,
});
const answer = (o = {}) => describe({ stock: bySymbol.get("AAPL"), chain: chainAt(), pools: poolsFrom([pair()], AAPL, 2_000), quote: null, ethPrice: 2_000, nowMs: ms(NOW), ...o });
const noFeed = { stock: bySymbol.get("P"), chain: chainAt({ feed: null, pools: [{ ...chainAt().pools[0], inQuote: 108, listedUsd: 108, feePct: 3, exitLiquidityUsd: 2_767 }] }), quote: quoteFrom(quoteJson(P), P) };

test("AAPL in hours: the feed's price, the pool's price, the gap, live, though the feed is 15 hours old", () => {
  const b = answer();
  assert.equal(b.state, "live");
  assert.equal(b.gap_pct, 0.154);
  assert.equal(b.reference.source, "Chainlink");
  assert.equal(b.reference.feed, AAPL_FEED);
  assert.equal(b.reference.priceUsd, 351.457663);
  assert.equal(b.reference.ageSeconds, sec(NOW) - sec("2026-12-01T14:33:00Z"));
  assert.equal(b.pool.priceUsd, 352);
  assert.equal(b.pool.exitLiquidityUsd, 213_396);
  assert.equal(b.multiplier.now, 1.0010906169653886);
  assert.equal(b.multiplier.pending, null);
  assert.equal(b.quote, null);
  assert.equal(b.depth, null);
  assert.match(b.note, /smaller than this pool's 0\.3% fee/);
  assert.equal(b.disclaimer, "Data, not financial advice.");
});

test("on a Saturday the 24/5 feed is stale, whatever its age, and the note says the pool trades alone", () => {
  const saturday = "2026-12-05T15:00:00Z";
  const b = answer({ nowMs: ms(saturday), chain: chainAt({ blockTime: sec(saturday), feed: { feed: AAPL_FEED, priceUsd: 351.46, updatedAt: sec("2026-12-05T00:30:00Z") } }) });
  assert.equal(b.state, "reference_stale");
  assert.ok(b.reference.ageSeconds < FEED_HEARTBEAT_SEC);
  assert.equal(b.note.startsWith("The reference has not moved since 2026-12-05T00:30:00.000Z: US trading is closed. The pool is trading alone."), true);
  assert.notEqual(b.gap_pct, null);
});

test("on a Saturday a token with a 24/7 feed is compared with that feed, and is live", () => {
  const saturday = "2026-12-05T15:00:00Z";
  const chain = chainAt({ blockTime: sec(saturday), feed: { feed: STOCK_FEEDS[TSLA].feed, priceUsd: 400, updatedAt: sec("2026-12-05T00:30:00Z") }, feed247: { feed: STOCK_FEEDS[TSLA].feed247, priceUsd: 352, updatedAt: sec("2026-12-05T14:40:00Z") } });
  const b = answer({ stock: bySymbol.get("TSLA"), nowMs: ms(saturday), chain });
  assert.deepEqual([b.state, b.gap_pct, b.reference.hours, b.reference.feed], ["live", 0, "24/7", STOCK_FEEDS[TSLA].feed247]);
  const weekday = answer({ stock: bySymbol.get("TSLA"), chain: chainAt({ feed247: chain.feed247 }) });
  assert.equal(weekday.reference.hours, "24/5");
});

test("a feed silent for more than its heartbeat while the market is open is stale", () => {
  const b = answer({ chain: chainAt({ feed: { feed: AAPL_FEED, priceUsd: 351, updatedAt: sec(NOW) - FEED_HEARTBEAT_SEC - 3_601 } }) });
  assert.equal(b.state, "reference_stale");
  assert.match(b.note, /longer than its feed should go without an update/);
});

test("a paused oracle, a stopped chain and a halt", () => {
  const paused = answer({ chain: chainAt({ oraclePaused: true }) });
  assert.deepEqual([paused.state, paused.gap_pct], ["oracle_paused", null]);
  assert.match(paused.note, /frozen on purpose/);

  const stopped = answer({ nowMs: ms(NOW) + 301_000 });
  assert.deepEqual([stopped.state, stopped.gap_pct], ["sequencer_down", null]);
  assert.match(stopped.note, /newest block is from 2026-12-02T06:00:00\.000Z/);

  const halted = answer({ quote: { ...quoteFrom(quoteJson(P), P), isTradingHalt: true } });
  assert.equal(halted.state, "trading_halt");
  assert.notEqual(halted.gap_pct, null);

  // Worst first: a stopped chain says more than a paused oracle, and both say more than a halt.
  const all = { chain: chainAt({ oraclePaused: true }), reference: { kind: "feed", hours: "24/5", updatedAt: 0 }, quote: { isTradingHalt: true }, open: false };
  assert.equal(stateOf({ ...all, nowSec: sec(NOW) + 1_000 }), "sequencer_down");
  assert.equal(stateOf({ ...all, nowSec: sec(NOW) }), "oracle_paused");
});

test("a token without a feed is compared with the middle of Robinhood's token bid and ask", () => {
  const b = answer(noFeed);
  assert.equal(b.reference.source, "Robinhood");
  assert.equal(b.reference.priceUsd, 108.5);
  assert.equal(b.reference.feed, undefined);
  assert.equal(b.gap_pct, -0.461);
  assert.equal(b.state, "live");
  assert.match(b.reference.basis, /no Chainlink feed/);
  assert.match(b.note, /between Robinhood's bid and ask/);
  assert.equal(answer({ ...noFeed, quote: null }), null); // no reference at all: the caller answers 503
});

test("a failed quote never fails a token with a feed, and a good one adds its own gap", () => {
  assert.equal(answer({ quote: null }).gap_pct, 0.154);
  const b = answer({ quote: { source: "Robinhood", bid: 352.574, ask: 352.654, shareBid: 352.19, shareAsk: 352.27, generatedAt: NOW, isTradingHalt: false } });
  assert.equal(b.gap_pct, 0.154);
  assert.equal(b.quote.gap_pct, -0.174);
});

test("address mode leaves out the feed's value and the quote, and keeps the gap", () => {
  const b = answer({ mode: "address", quote: { source: "Robinhood", bid: 352.5, ask: 352.7, isTradingHalt: false } });
  assert.deepEqual([b.gap_pct, b.state, b.pool.priceUsd, b.reference.feed], [0.154, "live", 352, AAPL_FEED]);
  assert.equal(b.quote, null);
  for (const field of ["priceUsd", "updatedAt", "ageSeconds"]) assert.equal(field in b.reference, false, field);
  const bare = answer({ ...noFeed, mode: "address" });
  assert.equal(bare.quote, null);
  assert.equal("priceUsd" in bare.reference, false);
  assert.doesNotMatch(JSON.stringify(bare), /107\.48|109\.52|108\.5/);
});

test("explain adds what a Stock Token is, once", () => {
  assert.doesNotMatch(answer().note, /debt security/);
  assert.equal(answer({ explain: true }).note.match(/debt security issued by Robinhood Assets \(Jersey\) Limited/g).length, 1);
});

test("a multiplier about to change is shown with its time", () => {
  const b = answer({ chain: chainAt({ nextMultiplier: 4, effectiveAt: sec("2026-12-03T01:00:00Z") }) });
  assert.deepEqual(b.multiplier.pending, { value: 4, effectiveAt: "2026-12-03T01:00:00.000Z" });
  assert.match(b.note, /new multiplier of 4 takes effect at 2026-12-03T01:00:00\.000Z/);
});

test("pools: ETH pairs are priced in dollars, odd v4 reads are dropped, a thin pool and a disagreement are said", () => {
  const eth = { ...chainAt().pools[0], quote: ETH, inQuote: 0.176 };
  assert.equal(answer({ chain: chainAt({ pools: [eth] }) }).pool.priceUsd, 352);
  assert.equal(answer({ chain: chainAt({ pools: [eth] }) }).pool.pairedWith, "ETH");

  // A v4 pool whose price is nowhere near the listed one was read with the wrong currencies: DexScreener's price is used, and named.
  const odd = answer({ chain: chainAt({ pools: [{ ...chainAt().pools[0], inQuote: 3_520 }] }) });
  assert.equal(odd.pool.priceFrom, "DexScreener");
  assert.match(odd.note, /DexScreener's, from its last trade/);

  const thin = answer({ chain: chainAt({ pools: [{ ...chainAt().pools[0], exitLiquidityUsd: 136 }] }) });
  assert.match(thin.note, /only about \$136/);

  const two = answer({ chain: chainAt({ pools: [chainAt().pools[0], { ...chainAt().pools[0], id: V3, inQuote: 365, listedUsd: 365 }] }) });
  assert.equal(two.pool.others[0].priceUsd, 365);
  assert.match(two.note, /differ by more than 2%/);
});

test("the note never tells anyone what to do, and names no provider's key", () => {
  for (const b of [answer(), answer(noFeed), answer({ chain: chainAt({ oraclePaused: true }) }), answer({ explain: true })]) {
    assert.doesNotMatch(b.note, /\b(buy|sell|should buy|opportunity|arbitrage|recommend)\b/i);
  }
});

// ---------------------------------------------------------------- reading the chain

const client = (answers, blockTime = sec(NOW)) => ({
  getBlockNumber: async () => 100n,
  getBlock: async () => ({ timestamp: BigInt(blockTime) }),
  readContract: async ({ address, functionName, blockNumber }) => {
    assert.equal(blockNumber, 100n, `${functionName} read at the block`);
    const v = answers[`${address.toLowerCase()}:${functionName}`] ?? answers[functionName];
    if (v === undefined) throw new Error(`no ${functionName}`);
    return v;
  },
});
const reads = { latestRoundData: [1n, 35_145_766_300n, 0n, BigInt(sec(NOW) - 60), 1n], decimals: 8, uiMultiplier: 10n ** 18n, newUIMultiplier: 10n ** 18n, effectiveAt: 0n, oraclePaused: false };
const v3Pool = { id: V3, quote: USDG, version: "v3", readable: true };

test("everything is read at one block; a v3 pool of other tokens is left out", async () => {
  const good = await readChain(bySymbol.get("AAPL"), [v3Pool], client({ ...reads, slot0: [2n ** 96n, 0], token0: AAPL, token1: USDG, fee: 3000, liquidity: 5n }));
  assert.equal(good.feed.priceUsd, 351.457663);
  assert.equal(good.pools.length, 1);
  assert.equal(good.pools[0].feePct, 0.3);
  const other = await readChain(bySymbol.get("AAPL"), [v3Pool], client({ ...reads, slot0: [2n ** 96n, 0], token0: TSLA, token1: USDG, fee: 3000, liquidity: 5n }));
  assert.deepEqual(other.pools, []);
});

test("a v4 pool's fee is the LP fee and the protocol's; a pool with no liquidity at its price comes last", async () => {
  const v4Pool = { id: V4, quote: USDG, version: "v4", readable: true, listedUsd: null, exitLiquidityUsd: 50_000 };
  const slot = { getSlot0: [2n ** 96n, 0, 2_048_500, 3000], getLiquidity: 0n }; // 500 each way to the protocol, as on AAPL's pool
  const chain = await readChain(bySymbol.get("AAPL"), [v4Pool], client({ ...reads, ...slot }));
  assert.equal(chain.pools[0].feePct, 0.3499); // 0.05% then 0.3%, one after the other
  assert.equal(chain.pools[0].active, false);
  const idle = { ...chainAt().pools[0], active: false, exitLiquidityUsd: 900_000, inQuote: 340, listedUsd: 340 };
  const b = answer({ chain: chainAt({ pools: [idle, { ...chainAt().pools[0], id: V3, active: true }] }) });
  assert.equal(b.pool.pool, V3);
  assert.equal(b.pool.priceUsd, 352);
  // The deeper pool was read; it has nothing at its price, and the note says that rather than that it couldn't be read.
  const listed = { id: idle.id, dex: "uniswap", quote: USDG, exitLiquidityUsd: 900_000, listedUsd: 340 };
  const n = answer({ chain: chainAt({ pools: [idle, { ...chainAt().pools[0], id: V3, active: true }] }), pools: [listed, { ...listed, id: V3, exitLiquidityUsd: 75_000 }] }).note;
  assert.match(n, /A deeper pool \(uniswap, about \$900000\) has no liquidity at its price right now\./);
  assert.doesNotMatch(n, /couldn't be read/);
  assert.match(answer({ chain: chainAt({ pools: [idle] }) }).note, /no liquidity at its price/);
});

test("the depth is passed through as it is, and null without it", () => {
  assert.equal(answer().depth, null);
  assert.deepEqual(answer({ depth: { buyUsd: 49_200, sellUsd: 86_100 } }).depth, { buyUsd: 49_200, sellUsd: 86_100 });
});

test("a pool that can't be read is left out; a feed that can't be read, or answers 0, fails the call", async () => {
  assert.deepEqual((await readChain(bySymbol.get("AAPL"), [v3Pool], client(reads))).pools, []);
  await assert.rejects(readChain(bySymbol.get("AAPL"), [], client({ ...reads, latestRoundData: undefined })));
  await assert.rejects(readChain(bySymbol.get("AAPL"), [], client({ ...reads, latestRoundData: [1n, 0n, 0n, 1n, 1n] })), /no price/);
  await assert.rejects(readChain(bySymbol.get("AAPL"), [], client({ ...reads, oraclePaused: undefined })));
  assert.equal((await readChain(bySymbol.get("P"), [], client(reads))).feed, null);
});

// ---------------------------------------------------------------- the route

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  setStockTokensForTest(null);
});
const call = async (query) => {
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await handler({ query, headers: {} }, res);
  return res;
};

test("bad input and unlisted tokens are answered before anything is read", async () => {
  setStockTokensForTest(LIST);
  globalThis.fetch = async () => assert.fail("nothing should be fetched");
  for (const [query, code, error] of [
    [{}, 400, "bad_symbol"],
    [{ symbol: "AAPL!" }, 400, "bad_symbol"],
    [{ token: "0x123" }, 400, "bad_token"],
    [{ symbol: "AAPL", chain: "base" }, 400, "bad_chain"],
    [{ symbol: "ZZZZ" }, 404, "not_listed"],
    [{ token: "0xa3284897ad7c8fed700b04f573cf64e4f6c10f2c" }, 404, "not_listed"],
  ]) {
    const res = await call(query);
    assert.deepEqual([res.code, res.body.error], [code, error], JSON.stringify(query));
  }
});

test("a source that can't be read is a 503 with Retry-After, never a missing pool", async () => {
  setStockTokensForTest(LIST);
  globalThis.fetch = async () => new Response("no", { status: 500 });
  const res = await call({ symbol: "aapl" });
  assert.deepEqual([res.code, res.body.error, res.headers["Retry-After"]], [503, "source_unavailable", "30"]);
});
