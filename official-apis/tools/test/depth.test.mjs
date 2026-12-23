// Offline tests for Pool Depth (api/_depth.js, api/_pools.js, api/depth.js): no network. The curve trades, pool keys and
// fees are real ones read from Robinhood Chain on Dec 2, 2026; the pools that are measured are plain constant-product ones.
// Run from official-apis/tools: node --test test/

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { decodeFunctionData, encodeAbiParameters, encodeFunctionResult, parseAbi } from "viem";
import handler, { sizesOf } from "../api/depth.js";
import { amountOf, curveOut, curveRoom, DEFAULT_SIZES, depthFor, depthUnder2, describe, measure, poolId, quoterFor, readPools, readToken, refused, units, v2Out } from "../api/_depth.js";
import { ETH, UNISWAP, v4Keeps } from "../api/_pools.js";
import { USDG, WETH } from "../api/_lib.js";

const AAPL = "0xaf3d76f1834a1d425780943c99ea8a608f8a93f9";
const V4_ID = "0xc748f4671a867db48b552f6b7650bf3255e05f80f00e3f7aad1b17ccb7898fdb"; // AAPL/USDG
const V4_KEY = { currency0: USDG, currency1: AAPL, fee: 3000, tickSpacing: 60, hooks: ETH };
const V3_ID = "0xaae0d815ee56e4092a5e5c2911e676fea50b2d6d"; // AAPL/USDG
const near = (a, b, share, what) => assert.ok(Math.abs(a / b - 1) <= share, `${what ?? ""} ${a} is not within ${share * 100}% of ${b}`);

// ---------------------------------------------------------------- the launchpad's curve, against real trades

const curve = (quoteReserve, tokenReserve, sellable, realQuote, feeBps, taxBps, snipeBps = 0) => ({ quoteReserve, tokenReserve, sellable, realQuote, feeBps, taxBps, snipeBps });

test("the curve's formula gives what real buys and sells gave, to the last unit", () => {
  for (const [tx, c, side, amountIn, out] of [
    ["0x6a96d6c2", curve(3058493612774260421n, 549290014202817496744745238n, 263575728488531782459030953n, 1378493612774260421n, 100, 200), "buy", 1980000000000000n, 344713600163817690133212n],
    ["0xd723838e", curve(3236039013n, 999987947532978676893671895n, 714273661818692962607957610n, 39013n, 100, 0), "buy", 30000000n, 9094309717801526812866002n], // paired with USDG
    ["0x25dfb1ea", curve(4046260656457538728n, 415198165080848644428210494n, 129483879366562930142496209n, 2366260656457538728n, 100, 190), "sell", 25317776211176440098139839n, 225806798656492832n],
    ["0xb9392399", curve(1705067076358380001n, 985298480801167580218411717n, 699584195086881865932697432n, 25067076358380001n, 100, 188), "sell", 7271821418855995395750665n, 12131990744500416n],
  ]) assert.equal(curveOut(c, side, amountIn), out, tx);
});

test("a curve refuses a buy past its last token and a sell past the ETH it holds, and is closed once sold out", () => {
  const c = curve(2n * 10n ** 18n, 10n ** 27n, 7n * 10n ** 26n, 10n ** 17n, 100, 200);
  const room = curveRoom(c);
  assert.ok(curveOut(c, "buy", room) <= c.sellable);
  near(Number(curveOut(c, "buy", room)), Number(c.sellable), 1e-9);
  assert.equal(curveOut(c, "buy", room + room / 1000n), null);
  const most = (c.realQuote * c.tokenReserve) / (c.quoteReserve - c.realQuote);
  assert.ok(curveOut(c, "sell", most) > 0n);
  assert.equal(curveOut(c, "sell", most + most / 1000n), null);
  assert.equal(curveOut({ ...c, sellable: 0n }, "buy", 10n ** 15n), null);
  assert.equal(curveRoom({ ...c, sellable: 0n }), 0n);
});

test("the opening tax comes off a buy, never a sell, and leaves the buyer 1%", () => {
  const c = curve(2n * 10n ** 18n, 10n ** 27n, 7n * 10n ** 26n, 10n ** 18n, 100, 200);
  const taxed = { ...c, snipeBps: 9900 };
  near(Number(curveOut(taxed, "buy", 10n ** 15n)), Number(curveOut(c, "buy", 10n ** 15n)) / 97, 0.001);
  assert.equal(curveOut(taxed, "sell", 10n ** 24n), curveOut(c, "sell", 10n ** 24n));
});

test("v2: the 0.3% fee and the constant product", () => {
  assert.equal(v2Out({ quoteReserve: 1000n, tokenReserve: 1000n }, "buy", 100n), 90n); // 99.7 * 1000 / 1099.7
  assert.equal(v2Out({ quoteReserve: 10n ** 21n, tokenReserve: 10n ** 24n }, "sell", 10n ** 21n), 996006981039903216n);
  assert.equal(v2Out({ quoteReserve: 0n, tokenReserve: 5n }, "buy", 1n), null);
});

// ---------------------------------------------------------------- amounts, keys, fees

test("amounts in smallest units and back", () => {
  assert.equal(units(100, 6), 100_000_000n);
  assert.equal(units(0.25, 18), 250_000_000_000_000_000n);
  assert.equal(amountOf(1_500_000n, 6), 1.5);
});

test("a v4 pool's key hashes to its id", () => {
  assert.equal(poolId(V4_KEY), V4_ID);
  assert.notEqual(poolId({ ...V4_KEY, fee: 500 }), V4_ID);
});

test("a v4 pool's fee: the LP's and the protocol's, per direction", () => {
  assert.deepEqual(v4Keeps(0, 3000, true), { buy: 0.997, sell: 0.997 });
  assert.deepEqual(v4Keeps(2_048_500, 3000, false), { buy: 0.996501, sell: 0.996501 }); // AAPL: 500 each way
  // 1000 from currency0 to currency1 only: the sell side when the token is currency0.
  assert.deepEqual(v4Keeps(1000, 0, true), { buy: 1, sell: 0.999 });
  assert.deepEqual(v4Keeps(1000, 0, false), { buy: 0.999, sell: 1 });
});

// ---------------------------------------------------------------- refusals against failures

const err = (props) => {
  const e = Object.assign(new Error("x"), props);
  e.walk = (f) => (f(e) ? e : null);
  return e;
};

test("a contract that refuses is told apart from a chain that can't be read", () => {
  assert.equal(refused(err({ name: "ExecutionRevertedError" })), true);
  assert.equal(refused(err({ name: "ContractFunctionZeroDataError" })), true);
  assert.equal(refused(err({ code: 3 })), true);
  assert.equal(refused(err({ details: "out of gas: 50000000" })), true);
  assert.equal(refused(err({ name: "HttpRequestError", details: "Too Many Requests" })), false);
  assert.equal(refused(new Error("plain")), false);
});

const quoterAbi = parseAbi([
  "struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }",
  "struct QuoteV4 { PoolKey poolKey; bool zeroForOne; uint128 exactAmount; bytes hookData; }",
  "function quoteExactInputSingle(QuoteV4 params) returns (uint256 amountOut, uint256 gasEstimate)",
]);
const v3QuoterAbi = parseAbi([
  "struct QuoteV3 { address tokenIn; address tokenOut; uint256 amountIn; uint24 fee; uint160 sqrtPriceLimitX96; }",
  "function quoteExactInputSingle(QuoteV3 params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 ticksCrossed, uint256 gasEstimate)",
]);
const multicallAbi = parseAbi(["struct Call { address target; bool allowFailure; bytes callData; }", "struct Result { bool success; bytes returnData; }", "function aggregate3(Call[] calls) payable returns (Result[] returnData)"]);
const TOKEN = { address: AAPL, decimals: 18, symbol: "AAPL", name: "Apple • Robinhood Token", block: 128_006_740n, blockTime: 1_796_198_709, launch: null };
const v4 = { id: V4_ID, version: "v4", quote: USDG, key: V4_KEY };
const v3 = { id: V3_ID, version: "v3", quote: USDG, fee: 500 };
const answered = (n) => encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [n, 100_000n]);
const answeredV3 = (n, after) => encodeAbiParameters([{ type: "uint256" }, { type: "uint160" }, { type: "uint32" }, { type: "uint256" }], [n, after, 0, 100_000n]);

// UnexpectedRevertBytes(NotEnoughLiquidity(pool id)), as the real quoter answered for P on Dec 2, 2026.
const RAN_OUT = `0x6190b2b0${"20".padStart(64, "0")}${"24".padStart(64, "0")}7a5ed734${V4_ID.slice(2)}${"0".repeat(56)}`;

test("quotes go eight to a call, at the token's block; one that fails there is asked again alone", async () => {
  const seen = [];
  const client = {
    call: async ({ to, data, blockNumber }) => {
      assert.equal(blockNumber, TOKEN.block);
      if (to === UNISWAP.v4Quoter) {
        const [q] = decodeFunctionData({ abi: quoterAbi, data }).args;
        seen.push(["alone", q.exactAmount]);
        if (q.exactAmount === 5n) return { data: answered(50n) };
        throw err({ name: "ExecutionRevertedError" });
      }
      const [calls] = decodeFunctionData({ abi: multicallAbi, data }).args;
      seen.push(["together", calls.length]);
      const results = calls.map((c) => {
        const [q] = decodeFunctionData({ abi: quoterAbi, data: c.callData }).args;
        if (q.exactAmount === 9n) return { success: false, returnData: RAN_OUT };
        return q.exactAmount === 5n || q.exactAmount === 7n ? { success: false, returnData: "0x" } : { success: true, returnData: answered(q.exactAmount * 2n) };
      });
      return { data: encodeFunctionResult({ abi: multicallAbi, functionName: "aggregate3", result: results }) };
    },
  };
  const out = await quoterFor(TOKEN, client)(Array.from({ length: 10 }, (_, i) => ({ pool: v4, side: "buy", amountIn: BigInt(i) })));
  // 0 isn't asked at all; 5 works alone; 7 is refused alone too; 9's pool ran dry, which more gas won't change.
  assert.deepEqual(out, [null, 2n, 4n, 6n, 8n, 50n, 12n, null, 16n, null]);
  assert.deepEqual(seen.filter(([k]) => k === "together").map(([, n]) => n).sort(), [1, 8]);
  assert.deepEqual(seen.filter(([k]) => k === "alone").map(([, n]) => n).sort(), [5n, 7n]);
});

test("a pool that burns all its gas is asked twice alone, and the other pools' quotes don't share its calls", async () => {
  const hog = { ...v4, id: "0xhog" };
  let alone = 0;
  const run = async (aloneAnswer) => {
    alone = 0;
    const client = {
      call: async ({ to, data }) => {
        if (to === UNISWAP.v4Quoter) {
          alone++;
          return aloneAnswer(decodeFunctionData({ abi: quoterAbi, data }).args[0].exactAmount);
        }
        const [calls] = decodeFunctionData({ abi: multicallAbi, data }).args;
        if (calls.some((c) => c.target.toLowerCase() === UNISWAP.v4Quoter)) throw err({ details: "out of gas" });
        return { data: encodeFunctionResult({ abi: multicallAbi, functionName: "aggregate3", result: calls.map(() => ({ success: true, returnData: answeredV3(9n, 2n ** 96n) })) }) };
      },
    };
    return quoterFor(TOKEN, client)([hog, v3].flatMap((pool) => [1n, 2n, 3n, 4n, 5n].map((amountIn) => ({ pool, side: "sell", amountIn }))));
  };
  assert.deepEqual(await run(() => { throw err({ name: "ExecutionRevertedError" }); }), [null, null, null, null, null, 9n, 9n, 9n, 9n, 9n]);
  assert.equal(alone, 2);
  // Either answering means the rest are asked too.
  assert.deepEqual((await run((n) => { if (n < 3n) throw err({ name: "ExecutionRevertedError" }); return { data: answered(n) }; })).slice(0, 5), [null, null, 3n, 4n, 5n]);
  assert.equal(alone, 5);
});

test("a chain that can't be read throws; it is never a pool that refuses", async () => {
  const down = { call: async () => { throw err({ name: "HttpRequestError", details: "Too Many Requests" }); } };
  await assert.rejects(quoterFor(TOKEN, down)([{ pool: v4, side: "buy", amountIn: 5n }]));
});

test("a buy puts the paired token in and a sell the token, whichever currency it is; a drained v3 pool is no quote", async () => {
  const asked = [];
  const client = {
    call: async ({ data }) => {
      const [calls] = decodeFunctionData({ abi: multicallAbi, data }).args;
      const results = calls.map((c) => {
        if (c.target.toLowerCase() === UNISWAP.v4Quoter) {
          asked.push(decodeFunctionData({ abi: quoterAbi, data: c.callData }).args[0].zeroForOne);
          return { success: true, returnData: answered(1n) };
        }
        const [q] = decodeFunctionData({ abi: v3QuoterAbi, data: c.callData }).args;
        asked.push([q.tokenIn.toLowerCase(), q.tokenOut.toLowerCase()]);
        return { success: true, returnData: answeredV3(9n, q.amountIn > 100n ? 4295128740n : 2n ** 96n) };
      });
      return { data: encodeFunctionResult({ abi: multicallAbi, functionName: "aggregate3", result: results }) };
    },
  };
  const ask = (pool, side, amountIn = 5n) => ({ pool, side, amountIn });
  const out = await quoterFor(TOKEN, client)([ask(v4, "buy"), ask(v4, "sell"), ask(v3, "buy"), ask(v3, "sell"), ask(v3, "sell", 101n)]);
  assert.deepEqual(asked.slice(0, 2), [true, false]); // AAPL is currency1
  assert.deepEqual(asked.slice(2, 4), [[USDG, AAPL], [AAPL, USDG]]);
  assert.deepEqual(out, [1n, 1n, 9n, 9n, null]);
});

// ---------------------------------------------------------------- measuring, on constant-product pools

// A pool worth `usd` a side at `priceUsd`, taking `fee` of what goes in. A hook's fee is hidden: `keeps` null.
const pool = (id, usd, { priceUsd = 2, fee = 0.003, quote = USDG, hook = null, active = true, ...more } = {}) => ({
  id, dex: "uniswap", version: "v3", quote, quoteSymbol: "USDG", uniswap: true, active, hook, feePct: fee * 100, keeps: hook ? null : { buy: 1 - fee, sell: 1 - fee },
  quoteDecimals: quote === USDG ? 6 : 18, quoteUsd: quote === USDG ? 1 : 1700, priceUsd, exitLiquidityUsd: usd, liquidityUsd: 2 * usd,
  sim: { fee, q: usd / (quote === USDG ? 1 : 1700), t: usd / priceUsd }, ...more,
});
const simulate = ({ pool: p, side, amountIn }) => {
  if (p.refuses?.includes(side)) return null;
  const [inn, out, dIn, dOut] = side === "buy" ? [p.sim.q, p.sim.t, p.quoteDecimals, 18] : [p.sim.t, p.sim.q, 18, p.quoteDecimals];
  const x = amountOf(amountIn, dIn) * (1 - p.sim.fee);
  return units((out * x) / (inn + x), dOut);
};
const quote = async (requests) => requests.map(simulate);
const T = { ...TOKEN, launch: null };

test("sizes: the impact grows, the cost is the impact and the fee, and the best pool is named per size", async () => {
  const deep = pool("0xdeep", 100_000);
  const cheap = pool("0xcheap", 5_000, { fee: 0.0005 });
  const m = await measure(T, [deep, cheap], [10, 100, 1000, 5000], quote);
  assert.deepEqual(m.buy.map((r) => r.pool), ["0xcheap", "0xdeep", "0xdeep", "0xdeep"]);
  for (const side of ["buy", "sell"]) {
    const only = (await measure(T, [deep], [10, 100, 1000, 5000], quote))[side];
    for (let i = 1; i < only.length; i++) assert.ok(only[i].impact_pct > only[i - 1].impact_pct);
    // 1000 into 100,000: 997 / 100,997 = 0.987% of the way, on top of the 0.3% fee.
    assert.equal(only[2].impact_pct, 0.987);
    assert.equal(only[2].cost_pct, 1.284);
  }
  const buy = m.buy[2];
  near(buy.tokens, 500 * (1 - 0.01284), 0.0001);
  near(buy.avgPrice, 1000 / buy.tokens, 0.00001);
  const sell = m.sell[2];
  assert.equal(sell.tokens, 500);
  near(sell.receivesUsd, 1000 * (1 - 0.01284), 0.0001);
  near(sell.avgPrice, sell.receivesUsd / 500, 0.00001);
});

test("the largest size under each impact is found within 1%, per side, and says where", async () => {
  const p = pool("0xdeep", 80_000);
  const m = await measure(T, [p, pool("0xsmall", 8_000)], DEFAULT_SIZES, quote);
  for (const [limit, key] of [[2, "under2pct"], [5, "under5pct"]]) {
    const exact = (80_000 * limit) / (100 - limit) / 0.997;
    for (const side of ["buy", "sell"]) {
      const got = m.max_size[side][key];
      assert.ok(got.usd <= exact * 1.005, `${side} ${key} ${got.usd} over ${exact}`);
      near(got.usd, exact, 0.015, `${side} ${key}`);
      assert.equal(got.pool, "0xdeep");
      assert.equal(got.capped, undefined);
    }
  }
});

test("a pool with far more behind it than was searched says the number is a floor", async () => {
  const flat = pool("0xflat", 1_000);
  const m = await measure(T, [flat], [100], async (rs) => rs.map((r) => units((r.side === "buy" ? r.usd / 2 : r.usd) * 0.997, r.side === "buy" ? 18 : 6)));
  assert.equal(m.max_size.buy.under2pct.capped, true);
  assert.equal(m.max_size.sell.under2pct.capped, true);
});

test("a hook's take is measured with a very small quote, and is a cost rather than an impact", async () => {
  const hooked = pool("0xhook", 100_000, { fee: 0.03, hook: "0xabc" });
  const m = await measure(T, [hooked], [100], quote);
  near(m.buy[0].cost_pct, 3.094, 0.001);
  assert.ok(m.buy[0].impact_pct > 0.08 && m.buy[0].impact_pct < 0.11);
  near(m.round_trip[0].fees_pct, 5.91, 0.001);
});

test("a round trip loses both sides' fees and impact; the pool to sell in may be another", async () => {
  const m = await measure(T, [pool("0xa", 100_000)], [1000], quote);
  const r = m.round_trip[0];
  // 1.284% on the way in, then about the same on 987.16 dollars of tokens.
  near(r.loss_pct, 2.539, 0.005);
  near(r.backUsd, 1000 * (1 - r.loss_pct / 100), 0.0001);
  assert.equal(r.fees_pct, 0.599);
  const twoPools = await measure(T, [pool("0xa", 100_000), pool("0xb", 90_000, { priceUsd: 1.9 })], [1000], quote);
  assert.deepEqual([twoPools.round_trip[0].buyPool, twoPools.round_trip[0].sellPool], ["0xb", "0xa"]);
});

test("a token no pool will take back: sell is unavailable, and flagged", async () => {
  const m = await measure(T, [pool("0xa", 100_000, { refuses: ["sell"] })], [100, 500], quote);
  assert.equal(m.sell, "unavailable");
  assert.equal(m.max_size.sell.under2pct, null);
  assert.deepEqual(m.round_trip.map((r) => r.loss_pct), [null, null]);
  assert.equal(m.buy[0].available, true);
  const b = answer({ m });
  assert.deepEqual(b.flags.map((f) => [f.severity, f.code]), [["high", "sell_unavailable"]]);
});

test("a size past what any pool fills is marked, while smaller ones still answer", async () => {
  const m = await measure(T, [pool("0xa", 1_000)], [100, 5000], async (rs) => rs.map((r) => (r.usd > 1_000 ? null : simulate(r))));
  assert.equal(m.buy[0].available, true);
  assert.deepEqual([m.buy[1].available, m.sell[1].available], [false, false]);
  assert.match(m.sell[1].why, /pay out/);
});

test("the price is the deepest live pool's: a pool far off it is quoted but not searched", async () => {
  const off = pool("0xoff", 60_000, { priceUsd: 2.4 });
  const m = await measure(T, [pool("0xa", 100_000), off], [100], quote);
  assert.equal(m.price, 2);
  assert.deepEqual(m.quoted.map((p) => p.id), ["0xa", "0xoff"]);
  assert.equal(m.sell[0].pool, "0xoff"); // it pays more for the token, and that is said
  assert.ok(m.sell[0].cost_pct < 0);
  near(m.sell[0].impact_pct, 0.199, 0.005); // 50 tokens into 25,000: the size's effect, apart from the price difference
  // Half the price and twice the tokens: it would take the largest sell, at a price nobody would call 2% away.
  const cheap = pool("0xcheap", 90_000, { priceUsd: 1 });
  assert.equal((await measure(T, [pool("0xa", 100_000), cheap], [100], quote)).max_size.sell.under2pct.pool, "0xa");
  assert.ok(answer({ m, pools: [pool("0xa", 100_000), off] }).flags.some((f) => f.code === "pools_disagree"));
});

test("pools holding under 1% of the deepest aren't quoted, unless it is the launchpad's own", async () => {
  const pools = [pool("0xa", 100_000), pool("0xb", 900), pool("0xc", 800, { launchpad: true })];
  const m = await measure(T, pools, [100], quote);
  assert.deepEqual(m.quoted.map((p) => p.id), ["0xa", "0xc"]);
  const rows = answer({ m, pools }).pools;
  assert.deepEqual(rows.map((p) => p.quoted), [true, false, true]);
  assert.match(rows[1].why, /under 1%/);
});

test("an empty curve is not a token that can't be sold: it has nothing to pay with yet", async () => {
  const c = curve(1_680_000_000_000_000_000n, 10n ** 27n, 714_285_714_285_714_285_714_285_714n, 0n, 100, 200);
  const p = { id: "0xcurve", dex: "pons", version: "curve", quote: ETH, launchpad: true, active: true, hook: null, curve: c, keeps: { buy: 0.97, sell: 0.97 }, quoteDecimals: 18, quoteUsd: 1700, priceUsd: (1.68 / 1e9) * 1700, exitLiquidityUsd: 0, liquidityUsd: null, roomUsd: amountOf(curveRoom(c), 18) * 1700 };
  const token = { ...T, launch: { exists: true } };
  const m = await measure(token, [p], [100], quoterFor(token, { call: async () => assert.fail("a curve needs no call") }));
  assert.equal(m.buy[0].available, true);
  assert.notEqual(m.sell, "unavailable");
  assert.equal(m.sell[0].available, false);
  const b = answer({ m, token, pools: [p] });
  assert.ok(b.flags.some((f) => f.code === "curve_empty"));
  assert.ok(!b.flags.some((f) => f.code === "sell_unavailable"));
  assert.equal(b.pools[0].feePct, 3);
  assert.equal(b.transfer_tax_pct, 0);
  // Before anyone has bought, selling back exactly what a buy gave can't be quoted on the curve as it is.
  assert.equal(b.round_trip[0].loss_pct, null);
  assert.equal(b.round_trip[0].fees_pct, 5.91);
});

// ---------------------------------------------------------------- the answer

const PLAIN = pool("0xa", 100_000);
let plainMeasure;
function answer({ m = plainMeasure, token = T, pools = [PLAIN], listed = pools, ethPrice = 1700 } = {}) {
  return describe({ token, listed, pools, m, ethPrice });
}

test("the answer: what it carries, and that a transfer tax it can't see is never 0", async () => {
  plainMeasure = await measure(T, [PLAIN], DEFAULT_SIZES, quote);
  const b = answer();
  for (const key of ["chain", "block", "as_of", "price", "pools", "buy", "sell", "round_trip", "max_size", "flags"]) assert.ok(b[key] !== undefined, key);
  assert.equal(b.chain, "robinhood");
  assert.equal(b.block, 128_006_740);
  assert.equal(b.as_of, new Date(1_796_198_709_000).toISOString());
  assert.equal(b.disclaimer, "Data, not financial advice.");
  assert.equal(b.transfer_tax_pct, null);
  assert.equal(b.transfer_tax, "not checked");
  assert.match(b.note, /Routes through several pools aren't searched/);
  assert.match(b.note, /a transfer tax or a block on selling would not show here/);
  assert.deepEqual(b.flags, []);
  const launchpad = answer({ token: { ...T, launch: { exists: true } } });
  assert.equal(launchpad.transfer_tax_pct, 0);
  assert.doesNotMatch(launchpad.note, /transfer tax/);
});

test("pools that can't be quoted are listed with the reason", async () => {
  const listed = [
    PLAIN,
    { id: "0xspy", dex: "uniswap", version: "v3", quote: "0x1111111111111111111111111111111111111111", quoteSymbol: "SPY", uniswap: true, liquidityUsd: 900, exitLiquidityUsd: null },
    { id: "0xother", dex: "pancakeswap", version: "v3", quote: USDG, quoteSymbol: "USDG", uniswap: false, liquidityUsd: 900, exitLiquidityUsd: 450 },
    { id: "0xempty", dex: "uniswap", version: "v3", quote: USDG, quoteSymbol: "USDG", uniswap: true, liquidityUsd: 0, exitLiquidityUsd: null },
  ];
  const b = answer({ listed });
  assert.deepEqual(b.pools.slice(1).map((p) => p.why), ["paired with SPY, which isn't USDG, WETH or ETH", "not a Uniswap pool", "nothing on its USDG or ETH side"]);
  assert.equal(b.poolsFound, 4);
  assert.match(answer({ listed: null }).note, /DexScreener didn't answer/);
});

test("pools with nothing at their price, thin ones and an opening tax are flagged", async () => {
  const dead = pool("0xdead", 33_000, { active: false, refuses: ["buy", "sell"] });
  const m = await measure(T, [dead], [100], quote);
  assert.deepEqual(answer({ m, pools: [dead] }).flags.map((f) => f.code), ["sell_unavailable", "buy_unavailable", "no_active_liquidity"]);
  const thin = pool("0xthin", 400);
  assert.deepEqual(answer({ m: await measure(T, [thin], [100], quote), pools: [thin] }).flags.map((f) => f.code), ["thin_pool"]);
});

// Facts only: nothing here may read as a suggestion to trade.
test("nothing in an answer tells anyone what to do", async () => {
  const dead = pool("0xdead", 33_000, { active: false, refuses: ["buy", "sell"] });
  for (const b of [answer(), answer({ m: await measure(T, [dead], [100], quote), pools: [dead] })]) {
    const text = [b.note, b.transfer_tax, ...b.flags.map((f) => f.text), ...b.pools.map((p) => p.why ?? "")].join(" ");
    assert.doesNotMatch(text, /\b(should|avoid|don't buy|do not buy|safe to|recommend|good time|bad time|opportunity)\b/i);
  }
});

// ---------------------------------------------------------------- reading tokens and pools

const launch = (over = {}) => ({ token: AAPL, curve: "0x10740330c1b6cd59baf89f011afc6b7594e9f4ad", deployer: ETH, creatorFeeRecipient: ETH, pairToken: ETH, graduationThreshold: 0n, poolFee: 8388608, tickSpacing: 200, creatorTaxBps: 0, buybackEnabled: false, phase: 2, sweptQuote: 0n, sweptTokens: 0n, sweptAt: 0n, exists: true, ...over });
const reads = {
  decimals: 18, symbol: "AAPL", name: "Apple • Robinhood Token", getLaunchedToken: launch({ exists: false }), hookOf: ETH,
  getSlot0: [2n ** 96n, 0, 2_048_500, 3000], getLiquidity: 10n ** 18n, poolKeys: [V4_KEY.currency0, V4_KEY.currency1, 3000, 60, ETH],
  factory: UNISWAP.v3Factory, token0: USDG, token1: AAPL, fee: 500, slot0: [2n ** 96n, 0], liquidity: 5n,
};
const client = (answers) => ({
  getBlockNumber: async () => 100n,
  getBlock: async () => ({ timestamp: 1_796_198_709n }),
  readContract: async ({ functionName, blockNumber }) => {
    assert.equal(blockNumber, 100n);
    const v = answers[functionName];
    if (v === undefined) throw err({ name: "ContractFunctionRevertedError" });
    if (v instanceof Error) throw v;
    return v;
  },
});
const listedV4 = { id: V4_ID, quote: USDG, version: "v4", dex: "uniswap", uniswap: true, exitLiquidityUsd: 212_000, liquidityUsd: 260_000 };
const listedV3 = { ...listedV4, id: V3_ID, version: "v3", exitLiquidityUsd: 75_000 };

test("no token at the address is null; a chain that can't be read throws", async () => {
  assert.equal(await readToken(AAPL, client({ ...reads, decimals: undefined })), null);
  await assert.rejects(readToken(AAPL, client({ ...reads, decimals: err({ name: "HttpRequestError" }) })));
  const t = await readToken(AAPL, client(reads));
  assert.deepEqual([t.symbol, t.decimals, t.block, t.launch], ["AAPL", 18, 100n, null]);
});

test("a pool counts only if it is what it says: the key hashes to the id, the factory is Uniswap's, the pair is right", async () => {
  const token = await readToken(AAPL, client(reads));
  const ids = async (pools, answers = reads) => (await readPools(token, pools, 1700, client(answers))).map((p) => p.id);
  assert.deepEqual(await ids([{ ...listedV3 }, { ...listedV4 }]), [V4_ID, V3_ID]);
  assert.deepEqual(await ids([{ ...listedV4 }], { ...reads, poolKeys: [USDG, AAPL, 500, 60, ETH] }), []);
  assert.deepEqual(await ids([{ ...listedV3 }], { ...reads, factory: "0x2222222222222222222222222222222222222222" }), []);
  assert.deepEqual(await ids([{ ...listedV3 }], { ...reads, token1: WETH }), []);
  assert.deepEqual(await ids([{ ...listedV3 }], { ...reads, token0: WETH }), []); // the token, but not against USDG
  assert.deepEqual(await ids([{ ...listedV3, version: "v2" }], { ...reads, factory: UNISWAP.v2Factory, getReserves: [10n ** 9n, 0n] }), []);
  assert.deepEqual(await ids([{ ...listedV4, uniswap: false }]), []);
});

test("a pool with no liquidity at its price comes after the live ones, however much it is listed as holding", async () => {
  const token = await readToken(AAPL, client(reads));
  const pools = await readPools(token, [{ ...listedV4 }, { ...listedV3 }], 1700, client({ ...reads, getLiquidity: 0n }));
  assert.deepEqual(pools.map((p) => [p.id, p.active]), [[V3_ID, true], [V4_ID, false]]);
});

test("a launchpad token's pool is worked out from the chain, with or without DexScreener", async () => {
  const token = await readToken(AAPL, client({ ...reads, getLaunchedToken: launch() }));
  const hook = "0x3333333333333333333333333333333333333333";
  const answers = { ...reads, memeHook: hook, getSlot0: [2n ** 96n, 0, 0, 0], getLiquidity: 3n * 10n ** 18n };
  const [p] = await readPools(token, [], 1700, client(answers));
  assert.equal(p.id, poolId({ currency0: ETH, currency1: AAPL, fee: 8388608, tickSpacing: 200, hooks: hook }));
  assert.deepEqual([p.launchpad, p.hook, p.keeps, p.quote], [true, hook, null, ETH]);
  assert.equal(p.exitLiquidityUsd, 3 * 1700); // one full-range position, price 1: what it holds is its liquidity
  // Already listed: the same pool once, with what DexScreener says it holds.
  const [again, ...rest] = await readPools(token, [{ id: p.id, quote: ETH, version: "v4", dex: "uniswap", uniswap: true, exitLiquidityUsd: 900, liquidityUsd: 1800 }], 1700, client(answers));
  assert.equal(rest.length, 0);
  assert.deepEqual([again.launchpad, again.exitLiquidityUsd], [true, 900]);
});

test("a token still on its curve has the curve, until it is sold out", async () => {
  const token = await readToken(AAPL, client({ ...reads, getLaunchedToken: launch({ phase: 0 }) }));
  const onCurve = { ...reads, getReserves: [1_831_208_705_111_355_054n, 917_426_831_420_528_868_209_146_937n], sellableTokens: 631_712_545_706_243_153_923_432_652n, realQuoteReserve: 151_208_705_111_355_054n, feeBps: 100n, creatorTaxBps: 200n, currentSnipeTaxBps: 500n, graduated: false };
  const [p] = await readPools(token, [], 1700, client(onCurve));
  assert.equal(p.version, "curve");
  near(p.exitLiquidityUsd, 0.151208705 * 1700, 1e-6);
  near(p.keeps.buy, 0.92, 1e-9);
  near(p.keeps.sell, 0.97, 1e-9);
  near(p.priceUsd, (1.831208705 / 917_426_831.42) * 1700, 1e-6);
  assert.ok(p.roomUsd > 0);
  assert.deepEqual(await readPools(token, [], 1700, client({ ...onCurve, graduated: true })), []);
  const b = answer({ m: await measure(token, [p], [10], quoterFor(token, {})), token, pools: [p] });
  assert.ok(b.flags.some((f) => f.code === "snipe_tax" && /5%/.test(f.text)));
});

// ---------------------------------------------------------------- the whole call, with the network replaced

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const pairRow = { chainId: "robinhood", dexId: "uniswap", pairAddress: V4_ID, labels: ["v4"], baseToken: { address: AAPL, symbol: "AAPL" }, quoteToken: { address: USDG, symbol: "USDG" }, priceUsd: "352", liquidity: { usd: 260_000, base: 130, quote: 212_000 }, volume: { h24: 1000 } };
const network = ({ pairs = [pairRow] } = {}) => async (url) => {
  const u = String(url);
  if (u.includes("token-pairs")) return pairs === null ? new Response("no", { status: 500 }) : json(pairs);
  return json({ pairs: [], ethereum: { usd: 1700 } });
};

test("no pool is a 404 no_pool, no token a 404 not_found, and DexScreener down a 503", async () => {
  globalThis.fetch = network({ pairs: [] });
  const none = await depthFor(AAPL, [100], client(reads));
  assert.deepEqual([none.status, none.body.error], [404, "no_pool"]);
  const missing = await depthFor(AAPL, [100], client({ ...reads, decimals: undefined }));
  assert.deepEqual([missing.status, missing.body.error], [404, "not_found"]);
  globalThis.fetch = network({ pairs: null });
  const down = await depthFor(AAPL, [100], client(reads));
  assert.deepEqual([down.status, down.body.error], [503, "source_unavailable"]);
});

test("for Stock Token Gap: the largest buy and sell under 2%, or null without a pool", async () => {
  const stock = { address: AAPL, decimals: 18 };
  assert.equal(await depthUnder2(stock, [], 1700, 100n, client(reads)), null);
  // A pool of 212,000 a side at price 1 (in smallest units), quoted as a constant product.
  const t = 212_000n * 10n ** 6n;
  const c = {
    ...client(reads),
    call: async ({ data }) => {
      const [calls] = decodeFunctionData({ abi: multicallAbi, data }).args;
      const results = calls.map((x) => {
        const [q] = decodeFunctionData({ abi: quoterAbi, data: x.callData }).args;
        const inn = (q.exactAmount * 996_501n) / 1_000_000n;
        return { success: true, returnData: answered((t * inn) / (t + inn)) };
      });
      return { data: encodeFunctionResult({ abi: multicallAbi, functionName: "aggregate3", result: results }) };
    },
  };
  const d = await depthUnder2(stock, [pairRow], 1700, 100n, c);
  near(d.buyUsd, (212_000 * 2) / 98 / 0.996501, 0.03);
  near(d.sellUsd, (212_000 * 2) / 98 / 0.996501, 0.03);
  assert.equal(d.under, "2% price impact");
});

// ---------------------------------------------------------------- the route

const call = async (query) => {
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await handler({ query, headers: {} }, res);
  return res;
};

test("sizes: defaults, order, repeats and limits", () => {
  assert.deepEqual(sizesOf(undefined), DEFAULT_SIZES);
  assert.deepEqual(sizesOf(" "), DEFAULT_SIZES);
  assert.deepEqual(sizesOf("500, 100,100"), [100, 500]);
  assert.deepEqual(sizesOf("10,50000,12.5"), [10, 12.5, 50_000]);
  for (const bad of ["9", "50001", "100,,500", "1e3", "-100", "abc", "100;500", "10,20,30,40,50,60,70", "12.345"]) assert.equal(sizesOf(bad), null, bad);
});

test("bad input is answered before anything is read", async () => {
  globalThis.fetch = async () => assert.fail("nothing should be fetched");
  for (const [query, error] of [
    [{}, "bad_token"],
    [{ token: "AAPL" }, "bad_token"],
    [{ token: USDG }, "bad_token"],
    [{ token: WETH }, "bad_token"],
    [{ token: ETH }, "bad_token"],
    [{ token: AAPL, chain: "base" }, "bad_chain"],
    [{ token: AAPL, sizes: "5" }, "bad_sizes"],
  ]) {
    const res = await call(query);
    assert.deepEqual([res.code, res.body.error], [400, error], JSON.stringify(query));
  }
});

test("a chain that can't be read is a 503 with Retry-After, and never names the RPC", async () => {
  globalThis.fetch = async () => new Response("no", { status: 500 });
  const logged = [];
  const log = console.error;
  console.error = (...a) => logged.push(a.join(" "));
  const res = await call({ token: AAPL });
  console.error = log;
  assert.deepEqual([res.code, res.body.error, res.headers["Retry-After"]], [503, "source_unavailable", "30"]);
  assert.doesNotMatch([JSON.stringify(res.body), ...logged].join(" "), /https?:\/\//);
});
