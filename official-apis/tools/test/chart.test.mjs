// Offline tests for Token Chart (api/_chart.js, api/_chartstore.js, api/_chartindex.js, api/chart.js, api/chart-index.js):
// no network. The database is a real Postgres running in memory (PGlite), so the SQL is the SQL production runs. The
// whole flow (index, pending pools, backfill, chart) runs against a fake Robinhood Chain and a fake Chainlink feed on
// Base, served through a stubbed fetch that answers like the public RPC does: logs carry a blockTimestamp of 0, and a
// search may span 10M blocks (100,000 when a topic lists several values).
// Run from the repo root: npm run test:tools

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { decodeFunctionData, encodeAbiParameters, encodeFunctionResult, pad, parseAbi, parseAbiParameters, toFunctionSelector, toHex } from "viem";
import handler, { chartFor, discoverPools, keepFor } from "../api/chart.js";
import indexHandler from "../api/chart-index.js";
import {
  addLater, bucket, candlesOf, CURVE_BUY, CURVE_SELL, ema, indicatorsOf, intervalOf, limitOf, macd, markDust, mergePools, POOL_MANAGER, rollUp, rsi,
  sma, tradesFrom, V4_INITIALIZE, V4_SWAP, validFrom, vwap, warmUp,
} from "../api/_chart.js";
import { runIndex } from "../api/_chartindex.js";
import {
  addPools, discoveredAt, ensureSchema, getState, guardCursor, guardPool, pendingPools, poolsById, poolsOfToken, pruneCandles, raced, readChart, resetSchemaFlag,
  retryPending, setDiscovered, setFirstTrades, setState, settle, writeCandles,
} from "../api/_chartstore.js";
import { coverNotes, coverOf, frozen, frozenRefusal, offMain, refusal, tooLittle, tradingOf } from "../api/_chartcover.js";
import { LATE_MS, watchChartRun } from "../api/_chartwatch.js";
import { poolId } from "../api/_depth.js";
import { FACTORY, FACTORY_V3, USDG } from "../api/_lib.js";
import { ETH } from "../api/_pools.js";
import { emptyDb } from "./pg.mjs";

const near = (a, b, share, what) => assert.ok(Math.abs(a / b - 1) <= share, `${what ?? ""} ${a} is not within ${share * 100}% of ${b}`);

async function memoryDb() {
  resetSchemaFlag();
  const db = await emptyDb();
  await ensureSchema(db);
  return db;
}

// ---------------------------------------------------------------- input

test("interval, limit and indicators: defaults, the menu and its limits", () => {
  assert.equal(intervalOf(undefined), "1h");
  assert.equal(intervalOf(" 4H "), "4h");
  for (const bad of ["2h", "1w", "60", "1M"]) assert.equal(intervalOf(bad), null, bad);
  assert.equal(limitOf(""), 200);
  assert.equal(limitOf("500"), 500);
  for (const bad of ["0", "501", "1.5", "-3", "abc", "1e2"]) assert.equal(limitOf(bad), null, bad);
  assert.deepEqual(indicatorsOf(""), []);
  assert.deepEqual(indicatorsOf("RSI, ema20,rsi"), ["rsi", "ema20"]);
  for (const bad of ["ema1", "sma201", "bollinger", "rsi14", "sma2,sma3,sma4,sma5,sma6,sma7,sma8"]) assert.equal(indicatorsOf(bad), null, bad);
});

test("the warm-up is the longest any indicator asked for needs, and a day of candles for VWAP", () => {
  assert.equal(warmUp(["rsi", "ema20"], "1h"), 80);
  assert.equal(warmUp(["sma50", "macd"], "1m"), 113);
  assert.equal(warmUp(["vwap"], "1h"), 23);
  assert.equal(warmUp(["vwap"], "1m"), 1439);
  assert.equal(warmUp([], "1h"), 0);
  assert.equal(validFrom("vwap"), 0);
});

// ---------------------------------------------------------------- trades and candles

const TOKEN = "0x1111111111111111111111111111111111111111";
const swapData = (a0, a1) => encodeAbiParameters(parseAbiParameters("int128, int128, uint160, uint128, int24, uint24"), [a0, a1, 2n ** 96n, 10n ** 18n, 0, 3000]);
const E18 = 10n ** 18n;

test("trades from v4 swaps and curve trades, in dollars at the ETH price of their own time", () => {
  const pools = new Map([
    ["0xaa", { n: 1, venue: "uniswap-v4", tokenIs0: false, tokenDecimals: 18, quoteDecimals: 18, quoteUsd: "eth" }],
    ["0xbb", { n: 2, venue: "uniswap-v4", tokenIs0: true, tokenDecimals: 6, quoteDecimals: 6, quoteUsd: 1 }],
    ["0xcc", { n: 3, venue: "curve", tokenIs0: false, tokenDecimals: 18, quoteDecimals: 18, quoteUsd: "eth" }],
  ]);
  const log = (topics, data, block, extra = {}) => ({ topics, data, blockNumber: toHex(block), logIndex: "0x1", blockTimestamp: "0x0", ...extra });
  const logs = [
    log([V4_SWAP, "0xaa"], swapData(-(E18 / 100n), 1000n * E18), 30), // 0.01 ETH in, 1,000 tokens out
    log([V4_SWAP, "0xbb"], swapData(-(5n * 10n ** 6n), 10n * 10n ** 6n), 10), // 5 tokens in, 10 USDG out
    log([CURVE_BUY], encodeAbiParameters(parseAbiParameters("uint256, uint256, uint256, uint256"), [E18 / 50n, 500n * E18, 0n, 0n]), 20, { address: "0xCC" }),
    log([CURVE_SELL], encodeAbiParameters(parseAbiParameters("uint256, uint256, uint256, uint256"), [100n * E18, E18 / 1000n, 0n, 0n]), 21, { address: "0xcc" }),
    log([V4_SWAP, "0xdd"], swapData(1n, 1n), 22), // a pool not known: left out
    log([V4_SWAP, "0xaa"], swapData(0n, 5n), 23), // nothing paid: left out
    log([V4_SWAP, "0xaa"], swapData(-(E18 / 100n), 1000n * E18), 31, { blockTimestamp: "0x64" }), // a real stamp is used
  ];
  const ethAt = (time) => (time < 1_000 ? 3_000 : 3_100);
  const trades = tradesFrom(logs, pools, ethAt, (block) => 990 + Number(block));
  assert.deepEqual(trades.map((t) => [t.pool, t.time, t.block]), [[2, 1000, 10], [3, 1010, 20], [3, 1011, 21], [1, 1020, 30], [1, 100, 31]]);
  near(trades[0].price, 2, 1e-12, "USDG pool");
  near(trades[0].usd, 10, 1e-12);
  near(trades[1].price, (0.02 / 500) * 3_100, 1e-12, "curve buy");
  near(trades[2].price, (0.001 / 100) * 3_100, 1e-12, "curve sell");
  near(trades[3].price, (0.01 / 1000) * 3_100, 1e-12, "v4 swap");
  near(trades[4].usd, 0.01 * 3_000, 1e-12, "priced at its own time");
});

const trade = (pool, time, price, usd) => ({ pool, time, price, usd });

test("candles per pool and period, a dust trade far from the median left out of the prices but not the volume", () => {
  const rows = candlesOf(markDust([trade(1, 60, 1, 10), trade(1, 70, 1.2, 10), trade(1, 80, 30, 0.5), trade(1, 90, 0.9, 10), trade(2, 65, 5, 1), trade(1, 125, 1.1, 4)]), 60);
  assert.deepEqual(rows, [
    { pool: 1, t: 60, open: 1, high: 1.2, low: 0.9, close: 0.9, volume: 30.5, trades: 4 },
    { pool: 2, t: 60, open: 5, high: 5, low: 5, close: 5, volume: 1, trades: 1 },
    { pool: 1, t: 120, open: 1.1, high: 1.1, low: 1.1, close: 1.1, volume: 4, trades: 1 },
  ]);
  // A trade over $1 is a real price, however far it is.
  assert.equal(candlesOf(markDust([trade(1, 0, 1, 10), trade(1, 1, 30, 2), trade(1, 2, 1, 10)]), 60)[0].high, 30);
});

test("a lone dust trade is checked against the pool's last good price, so how trades are batched doesn't matter", () => {
  // Alone in its batch: the price stored before it is the reference.
  const [alone] = candlesOf(markDust([trade(1, 0, 40, 0.3)], new Map([[1, 2]])), 3_600);
  assert.deepEqual([alone.open, alone.high, alone.close, alone.volume], [2, 2, 2, 0.3]);
  // Two trades in a minute aren't enough for a median: the last good one before decides.
  const marked = markDust([trade(1, 0, 2, 5), trade(1, 120, 2.1, 5), trade(1, 130, 25, 0.2)]);
  assert.deepEqual(marked.map((t) => t.dust), [false, false, true]);
  // Read backward (a backfill), the reference is the next good price after: the stored one, then the trades read.
  const back = markDust([trade(1, 0, 0.1, 0.5), trade(1, 60, 3, 5), trade(1, 120, 0.2, 0.5)], new Map([[1, 3]]), true);
  assert.deepEqual(back.map((t) => t.dust), [true, false, true]);
  // With nothing to go by, the first trade counts.
  assert.equal(markDust([trade(9, 0, 1_000, 0.1)])[0].dust, false);
});

test("minute candles roll up into longer ones, and later trades add on", () => {
  const minutes = candlesOf(markDust([trade(1, 0, 1, 1), trade(1, 61, 3, 2), trade(1, 299, 2, 3), trade(1, 300, 5, 1)]), 60);
  assert.deepEqual(rollUp(minutes, 300), [
    { pool: 1, t: 0, open: 1, high: 3, low: 1, close: 2, volume: 6, trades: 3 },
    { pool: 1, t: 300, open: 5, high: 5, low: 5, close: 5, volume: 1, trades: 1 },
  ]);
  const later = addLater(minutes, [{ pool: 1, t: 300, open: 6, high: 7, low: 4, close: 4.5, volume: 2, trades: 2 }, { pool: 1, t: 360, open: 1, high: 1, low: 1, close: 1, volume: 1, trades: 1 }]);
  assert.deepEqual(later.at(-2), { pool: 1, t: 300, open: 5, high: 7, low: 4, close: 4.5, volume: 3, trades: 3 });
  assert.equal(later.length, minutes.length + 1);
});

test("pools merge weighted by volume; a period without trades repeats the last close", () => {
  const rows = [
    { pool: 1, t: 0, open: 1, high: 2, low: 1, close: 2, volume: 30, trades: 3 },
    { pool: 2, t: 0, open: 2, high: 2, low: 1.5, close: 1.5, volume: 10, trades: 1 },
    { pool: 1, t: 120, open: 3, high: 3, low: 3, close: 3, volume: 5, trades: 1 },
  ];
  const s = mergePools(rows, 60, 0, 180);
  assert.equal(s.length, 4);
  assert.deepEqual(s[0], { t: 0, open: 1.25, high: 2, low: 1.125, close: 1.875, volume: 40, trades: 4 });
  assert.deepEqual(s[1], { t: 60, open: 1.875, high: 1.875, low: 1.875, close: 1.875, volume: 0, trades: 0 });
  assert.deepEqual(s.at(-1), { t: 180, open: 3, high: 3, low: 3, close: 3, volume: 0, trades: 0 });
  // With a close from before the window, the series starts at the window and carries it until the first trade.
  assert.deepEqual(mergePools([rows[2]], 60, 0, 120, 7).map((c) => c.close), [7, 7, 3]);
  assert.deepEqual(mergePools([], 60, 0, 120), []);
});

// ---------------------------------------------------------------- indicators

test("EMA matches StockCharts' published EMA(10) table, started from the SMA", () => {
  // StockCharts' "Moving Averages - Simple and Exponential" worked example (Intel closes).
  const closes = [22.27, 22.19, 22.08, 22.17, 22.18, 22.13, 22.23, 22.43, 22.24, 22.29, 22.15, 22.39, 22.38, 22.61, 23.36, 24.05, 23.75, 23.83, 23.95, 23.63, 23.82, 23.87, 23.65, 23.19, 23.1, 23.33, 22.68, 23.1, 22.4, 22.17];
  const published = [22.22, 22.21, 22.24, 22.27, 22.33, 22.52, 22.8, 22.97, 23.13, 23.28, 23.34, 23.43, 23.51, 23.54, 23.47, 23.4, 23.39, 23.26, 23.23, 23.08, 22.92];
  const e = ema(closes, 10);
  assert.deepEqual(e.slice(0, 9), new Array(9).fill(null));
  e.slice(9).forEach((v, i) => assert.ok(Math.abs(v - published[i]) < 0.01, `EMA at ${i + 9}: ${v} vs ${published[i]}`));
  near(sma(closes, 10)[9], 22.221, 1e-9);
});

test("RSI is Wilder's: simple averages of the first 14 changes, then smoothed by 13/14", () => {
  const closes = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28, 46.0];
  const r = rsi(closes);
  assert.deepEqual(r.slice(0, 14), new Array(14).fill(null));
  // By hand: gains 3.34 and losses 1.40 over the first 14 changes; then a change of -0.28.
  near(r[14], 100 - 100 / (1 + 3.34 / 1.4), 1e-9, "first");
  const [gain, loss] = [(3.34 / 14) * (13 / 14), ((1.4 / 14) * 13 + 0.28) / 14];
  near(r[15], 100 - 100 / (1 + gain / loss), 1e-9, "second");
  assert.equal(rsi([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]).at(-1), 100);
  assert.equal(rsi(new Array(15).fill(3)).at(-1), 50);
});

test("MACD is EMA 12 less EMA 26 with an EMA 9 signal; VWAP starts each UTC day", () => {
  const closes = Array.from({ length: 60 }, (_, i) => 10 + Math.sin(i / 4) + i / 20);
  const m = macd(closes);
  const [fast, slow] = [ema(closes, 12), ema(closes, 26)];
  assert.equal(m[24], null);
  near(m[40].macd, fast[40] - slow[40], 1e-12);
  const signal = ema(m.map((x) => x?.macd ?? null), 9);
  near(m[59].signal, signal[59], 1e-12);
  near(m[59].histogram, m[59].macd - m[59].signal, 1e-12);
  assert.equal(m[30].signal, null);
  const c = (t, high, low, close, volume) => ({ t, high, low, close, volume });
  const v = vwap([c(86_400 - 3_600, 3, 3, 3, 1), c(86_400, 2, 1, 1.5, 2), c(86_400 + 3_600, 4, 2, 3, 2), c(86_400 + 7_200, 9, 9, 9, 0)], 3_600);
  assert.deepEqual(v, [3, 1.5, (1.5 * 2 + 3 * 2) / 4, (1.5 * 2 + 3 * 2) / 4]);
});

// ---------------------------------------------------------------- the database

test("candles written forward keep the stored open, written backward keep the stored close", async () => {
  const db = await memoryDb();
  const read = async () => (await db.query(`select open, high, low, close, volume_usd, trades from chart_1m where pool = 1 and t = 60`))[0];
  await db.query(...writeCandles("1m", [{ pool: 1, t: 60, open: 2, high: 3, low: 2, close: 2.5, volume: 10, trades: 2 }], true));
  await db.query(...writeCandles("1m", [{ pool: 1, t: 60, open: 2.6, high: 4, low: 2.4, close: 3.5, volume: 5, trades: 1 }], true));
  assert.deepEqual(await read(), { open: 2, high: 4, low: 2, close: 3.5, volume_usd: 15, trades: 3 });
  await db.query(...writeCandles("1m", [{ pool: 1, t: 60, open: 1, high: 1.5, low: 1, close: 1.5, volume: 1, trades: 1 }], false));
  assert.deepEqual(await read(), { open: 1, high: 4, low: 1, close: 3.5, volume_usd: 16, trades: 4 });
  assert.equal(writeCandles("1m", [], true), null);
});

test("a write is undone when another writer moved the cursor or a pool's history first", async () => {
  const db = await memoryDb();
  await db.tx([setState("cursor", 100)]);
  const write = writeCandles("1h", [{ pool: 1, t: 0, open: 1, high: 1, low: 1, close: 1, volume: 1, trades: 1 }], true);
  await assert.rejects(db.tx([...guardCursor("99"), write, setState("cursor", 200)]), raced);
  assert.equal(await getState(db, "cursor"), "100");
  assert.equal((await db.query(`select count(*)::int as n from chart_1h`))[0].n, 0);
  await db.tx([...guardCursor("100"), write, setState("cursor", 200)]);
  assert.equal(await getState(db, "cursor"), "200");
  const [p] = await addPools(db, [{ id: "0xaa", venue: "uniswap-v4", token: TOKEN, quote: ETH, historyFrom: 500 }]);
  await assert.rejects(db.tx(guardPool(p.n, 400)), raced);
  await db.tx(guardPool(p.n, 500));
});

test("pending pools: tried oldest first, again after an hour, and settled with the trades they missed wanted", async () => {
  const db = await memoryDb();
  const now = 10_000_000;
  await db.tx([setState("start_block", 1_000), setState("cursor", 5_000)]);
  await addPools(db, [{ id: "0xp1", venue: "pending" }, { id: "0xp2", venue: "pending" }, { id: "0xp3", venue: "pending" }]);
  assert.deepEqual((await pendingPools(db, 10, now)).map((p) => p.id), ["0xp1", "0xp2", "0xp3"]);
  await db.tx(settle([
    { id: "0xp1", venue: "uniswap-v4", token: TOKEN, quote: ETH, tokenDecimals: 18, quoteDecimals: 18, tokenIs0: false, fee: 3000, hooks: ETH, createdBlock: 700 },
    { id: "0xp2", venue: "other", fee: 500, hooks: ETH, createdBlock: 800 },
    { id: "0xp3", venue: "pending" },
  ], now));
  const [p1] = await poolsOfToken(db, TOKEN);
  assert.deepEqual([p1.id, p1.historyFrom, p1.wantFrom, p1.createdBlock, p1.tokenDecimals], ["0xp1", 5_001, 1_000, 700, 18]);
  assert.deepEqual(await pendingPools(db, 10, now + 1_000), []);
  assert.deepEqual((await pendingPools(db, 10, now + 3_600_001)).map((p) => p.id), ["0xp3"]);
  await db.query(...retryPending(["0xp3"]));
  assert.deepEqual((await pendingPools(db, 10, now + 1_000)).map((p) => p.id), ["0xp3"]);
  // Settling again changes nothing: only pending rows are settled.
  await db.tx(settle([{ id: "0xp1", venue: "other" }], now));
  assert.equal((await poolsOfToken(db, TOKEN)).length, 1);
});

test("a chart's read: candles from a time on, the close before it and the cursor, in one snapshot; old candles pruned", async () => {
  const db = await memoryDb();
  const c = (pool, t, close) => ({ pool, t, open: close, high: close, low: close, close, volume: 1, trades: 1 });
  await db.tx([writeCandles("1h", [c(1, 0, 5), c(1, 3_600, 6), c(2, 7_200, 7), c(3, 7_200, 99)], true), setState("cursor", 42)]);
  const r = await readChart(db, "1h", [1, 2], 3_600);
  assert.deepEqual(r.rows.map((x) => [x.pool, x.t, x.close]), [[1, 3_600, 6], [2, 7_200, 7]]);
  assert.deepEqual([r.seed, r.cursor], [5, 42]);
  await db.tx(pruneCandles(35 * 86_400_000 + 7_200_000));
  assert.deepEqual((await db.query(`select t from chart_1h order by t`)).map((x) => Number(x.t)), [7_200, 7_200]);
});

test("a pool's first trade is written only when it is new or earlier", async () => {
  const db = await memoryDb();
  const [a, b] = await addPools(db, [{ id: "0xaa", venue: "other" }, { id: "0xbb", venue: "other" }]);
  const rows = async () => (await db.query(`select first_trade, ctid::text from chart_pools order by n`)).map((r) => [Number(r.first_trade), r.ctid]);
  await db.query(...setFirstTrades(new Map([[a.n, 500], [b.n, 500]])));
  const before = await rows();
  await db.query(...setFirstTrades(new Map([[a.n, 900], [b.n, 300]])));
  const after = await rows();
  assert.deepEqual(after.map((r) => r[0]), [500, 300]);
  assert.equal(after[0][1], before[0][1], "the row that keeps its first trade isn't rewritten");
});

test("the index's watch: one message once it hasn't kept up for three runs, whatever the reason, and one when it is back", async () => {
  const min = 60_000;
  const good = { run: { behind: 0 } };
  const cases = [
    ["runs that fail", { error: "RPC Request failed." }, /Last up to date 45 minutes ago\. Last error: RPC Request failed\./],
    ["runs that can't keep up", { run: { behind: 50_000 } }, /Last up to date 45 minutes ago\. The last run ended 50000 blocks behind/],
    ["runs that never report", null, /Last up to date 60 minutes ago\. The last runs ended without a word/],
  ];
  const db = await memoryDb();
  for (const [what, outcome, says] of cases) {
    await db.query(`delete from chart_state`);
    const sent = [];
    const at = (now, o) => watchChartRun(db, o, { now, send: async (title, lines) => sent.push([title, lines.join(" ")]) });
    const run = async (now, o) => [await at(now, { started: true }), o && (await at(now, o))];
    await run(0, good);
    await run(15 * min, outcome);
    await run(30 * min, outcome);
    assert.deepEqual(sent, [], `${what}: two stay quiet`);
    for (const m of [45, 60, 75, 90]) await run(m * min, outcome);
    assert.equal(sent.length, 1, `${what}: one message, not one per run`);
    assert.match(sent[0].join(" "), says);
    await run(105 * min, { run: { skipped: "Another run holds the lock." } });
    assert.equal(sent.length, 1);
    await run(120 * min, good);
    await run(135 * min, good);
    assert.deepEqual(sent.map((s) => s[0]), ["Token Chart's index has stopped keeping up", "Token Chart's index is back"]);
  }
  assert.ok(LATE_MS > 30 * min);
});

test("the watch on a database that has none yet counts from its first run", async () => {
  const db = await memoryDb();
  assert.equal(await watchChartRun(db, { started: true }, { now: 5_000, send: assert.fail }), null);
  assert.equal(await getState(db, "caught_up_at"), "5000");
});

// ---------------------------------------------------------------- the whole flow, on a fake chain

const L = 20_000_000n; // the newest block: a search over the whole chain spans more than the 10M one may
const NOW = Math.floor(Date.now() / 1000);
const timeAt = (b) => NOW - Math.floor(Number(L - BigInt(b)) / 10); // a block every 0.1 s
const blockAt = (t) => L - BigInt(NOW - t) * 10n;
const BASE_L = 50_000_000n;
const baseTime = (b) => NOW - Number(BASE_L - BigInt(b));
const baseBlock = (t) => BASE_L - BigInt(NOW - t);

const TOK2 = "0x2222222222222222222222222222222222222222";
const KEY1 = { currency0: ETH, currency1: TOKEN, fee: 3000, tickSpacing: 60, hooks: ETH }; // made through the PositionManager
const KEY2 = { currency0: TOK2, currency1: USDG, fee: 500, tickSpacing: 10, hooks: "0x3333333333333333333333333333333333333333" }; // not
const P1 = poolId(KEY1).toLowerCase();
const P2 = poolId(KEY2).toLowerCase();
const AGGREGATOR = "0x4444444444444444444444444444444444444444";
const FEED = "0x71041dddad3595f9ced3dccfbe3d1f4b0a16bb70";
const ANSWER_UPDATED = "0x0559884fd3a460db3073b7fc896cc77986f16e378210ded43186175bf646fc5f";
const word = (n) => pad(toHex(n), { size: 32 });

// ETH: $3,000, then $3,100 for the last 25 minutes; a round every 20 minutes.
const rounds = Array.from({ length: 91 }, (_, i) => NOW - (90 - i) * 1_200).map((t) => ({ t, usd: t < NOW - 1_500 ? 3_000 : 3_100 }));
const baseLogs = rounds.map((r, i) => ({ address: AGGREGATOR, topics: [ANSWER_UPDATED, word(BigInt(r.usd * 1e8)), word(BigInt(i + 1))], data: word(BigInt(r.t)), blockNumber: toHex(baseBlock(r.t)), logIndex: "0x0", transactionHash: word(BigInt(i)) }));

let logIndex = 0;
const swap = (id, t, a0, a1) => ({ address: POOL_MANAGER, topics: [V4_SWAP, id, word(7n)], data: swapData(a0, a1), blockNumber: toHex(blockAt(t)), logIndex: toHex(logIndex++), transactionHash: word(BigInt(logIndex)), blockTimestamp: "0x0" });
const init = (id, key, block) => ({
  address: POOL_MANAGER, topics: [V4_INITIALIZE, id, pad(key.currency0), pad(key.currency1)],
  data: encodeAbiParameters(parseAbiParameters("uint24, int24, address, uint160, int24"), [key.fee, key.tickSpacing, key.hooks, 2n ** 96n, 0]),
  blockNumber: toHex(block), logIndex: "0x0", transactionHash: word(block), blockTimestamp: "0x0",
});
const tD = bucket(NOW - 1_000, 60) + 5;
const rhLogs = [
  init(P2, KEY2, 3_000_000n),
  init(P1, KEY1, 5_000_000n),
  swap(P1, NOW - 10_800, -(E18 / 100n), 1_500n * E18), // $0.02, before the index starts
  swap(P1, NOW - 7_200, -(E18 / 100n), 1_000n * E18), // $0.03, before too
  swap(P1, NOW - 3_000, E18 / 100n, -(1_000n * E18)), // $0.03, indexed
  swap(P2, NOW - 2_500, 100n * E18, -(50n * 10n ** 6n)), // $0.50, while P2 is pending
  swap(P1, tD, -(E18 / 50n), 2_000n * E18), // $0.031 at ETH $3,100
  swap(P1, tD + 10, -(3n * E18 / 10_000n), E18), // $0.93 for one token: dust
  swap(P1, tD + 20, -(E18 / 50n), 2_000n * E18), // $0.031
  { ...swap(P1, NOW, -(E18 / 100n), 1_000n * E18) }, // $0.031, after the indexer's cursor: read by the chart itself
];

const fakeAbi = parseAbi([
  "struct Call { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call[] calls) payable returns (Result[] returnData)",
  "function poolKeys(bytes25 id) view returns (address, address, uint24, int24, address)",
  "function decimals() view returns (uint8)",
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)",
  "function phaseId() view returns (uint16)",
  "function phaseAggregators(uint16) view returns (address)",
]);
function answerCall(to, data) {
  // Pons launched nothing here: both factories answer a record of zeros, and the V3 one reverts on every other question.
  if ([FACTORY, FACTORY_V3].includes(to.toLowerCase())) {
    if (data.startsWith(toFunctionSelector("getLaunchedToken(address)"))) return `0x${"0".repeat(64 * 32)}`;
    throw new Error("execution reverted");
  }
  const { functionName, args } = decodeFunctionData({ abi: fakeAbi, data });
  if (functionName === "aggregate3") {
    const results = args[0].map((c) => {
      try {
        return { success: true, returnData: answerCall(c.target, c.callData) };
      } catch {
        return { success: false, returnData: "0x" };
      }
    });
    return encodeFunctionResult({ abi: fakeAbi, functionName, result: results });
  }
  const last = rounds.at(-1);
  const result = {
    poolKeys: () => (args[0].toLowerCase() === P1.slice(0, 52) ? [KEY1.currency0, KEY1.currency1, KEY1.fee, KEY1.tickSpacing, KEY1.hooks] : [ETH, ETH, 0, 0, ETH]),
    decimals: () => 18,
    name: () => "Token",
    symbol: () => "TOK",
    latestRoundData: () => (to.toLowerCase() === FEED ? [91n, BigInt(last.usd * 1e8), BigInt(last.t), BigInt(last.t), 91n] : assert.fail("not the feed")),
    phaseId: () => 1,
    phaseAggregators: () => AGGREGATOR,
  }[functionName]();
  return encodeFunctionResult({ abi: fakeAbi, functionName, result });
}
function logsFor(chain, filter) {
  const [from, to] = [BigInt(filter.fromBlock), BigInt(filter.toBlock)];
  if (chain === "rh") {
    const cap = (filter.topics ?? []).some((t) => Array.isArray(t) && t.length > 1) ? 100_000n : 10_000_000n;
    if (to - from + 1n > cap) throw Object.assign(new Error(`query spans ${to - from + 1n} blocks (${from} to ${to}), but only ${cap} are allowed for this request; narrow the block range`), { code: -32000 });
  }
  const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  return (chain === "rh" ? rhLogs : baseLogs).filter((l) => {
    const b = BigInt(l.blockNumber);
    if (b < from || b > to || (filter.address && !same(filter.address, l.address))) return false;
    return (filter.topics ?? []).every((f, i) => f === null || f === undefined || (Array.isArray(f) ? f.some((x) => same(x, l.topics[i])) : same(f, l.topics[i])));
  });
}
function rpc(chain, { method, params }) {
  const latest = chain === "rh" ? L : BASE_L;
  if (method === "eth_blockNumber") return toHex(latest);
  if (method === "eth_getBlockByNumber") {
    const n = params[0] === "latest" ? latest : BigInt(params[0]);
    return { number: toHex(n), timestamp: toHex(chain === "rh" ? timeAt(n) : baseTime(n)), hash: word(n), parentHash: word(n - 1n), transactions: [] };
  }
  if (method === "eth_getLogs") return logsFor(chain, params[0]);
  if (method === "eth_call") return answerCall(params[0].to, params[0].data);
  throw new Error(`unexpected ${method}`);
}
const fakeChain = async (url, init) => {
  const chain = String(url).includes("robinhood") ? "rh" : "base";
  const body = JSON.parse(init.body);
  const one = (req) => {
    try {
      return { jsonrpc: "2.0", id: req.id, result: rpc(chain, req) };
    } catch (e) {
      return { jsonrpc: "2.0", id: req.id, error: { code: e.code ?? 3, message: e.message } };
    }
  };
  return new Response(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)), { status: 200, headers: { "content-type": "application/json" } });
};

/** A pool as DexScreener lists it. */
const NVDA = "0xd0601ce1000000000000000000000000000000aa";
const listed = (id, quote, symbol, volume, more = {}) => ({ dexId: "uniswap", labels: ["v4"], pairAddress: id, baseToken: { address: TOKEN }, quoteToken: { address: quote, symbol }, volume: { h24: volume }, liquidity: { usd: 100 }, ...more });
const onlyHere = { pairs: [listed(P1, ETH, "ETH", 100)], pair: null };

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("index, pending pool, backfill and chart, end to end on a fake chain", async () => {
  globalThis.fetch = fakeChain;
  const db = await memoryDb();

  // First run: the hour before it, in pages. P1's key comes from the PositionManager; P2's doesn't, so it waits.
  const first = await runIndex(db, { budgetMs: 30_000, now: Date.now() });
  assert.deepEqual([first.pages, first.trades, first.newPools, first.pending, first.behind], [13, 4, 1, 1, 0]);
  const start = Number(await getState(db, "start_block"));
  assert.equal(start, Number(L - 2n - 36_000n));
  const [p1] = await poolsOfToken(db, TOKEN);
  assert.deepEqual([p1.id, p1.historyFrom, p1.tokenIs0], [P1, start, false]);
  // The minute with the dust trade: its price left out, its volume counted. Times came from the blocks, not the logs.
  const [minute] = await db.query(`select open, high, low, close, volume_usd, trades from chart_1m where pool = $1 and t = $2`, [p1.n, bucket(tD, 60)]);
  near(minute.high, 0.031, 1e-6, "high");
  near(minute.low, 0.031, 1e-6, "low");
  near(minute.volume_usd, 62 + 0.93 + 62, 1e-6, "volume");
  assert.equal(minute.trades, 3);

  // Second run: P2's Initialize is found (the search learns the 10M cap and walks back), and the trade it made while
  // pending is read back.
  const second = await runIndex(db, { budgetMs: 30_000, now: Date.now() });
  assert.equal(second.settled, 1);
  assert.equal(second.backfilled.length, 1);
  assert.equal(second.backfilled[0].pool, P2);
  const [p2] = await poolsOfToken(db, TOK2);
  assert.deepEqual([p2.createdBlock, p2.historyFrom, p2.tokenIs0, p2.quote], [3_000_000, start, true, USDG]);
  const [g] = await db.query(`select close, volume_usd from chart_1m where pool = $1`, [p2.n]);
  near(g.close, 0.5, 1e-6, "P2 price");
  near(g.volume_usd, 50, 1e-6, "P2 volume");

  // A chart of 4 hours: P1's older trades are read back for it, and the newest trade, after the cursor, is in.
  const r = await chartFor(db, { token: TOKEN, interval: "1h", limit: 4, names: ["sma2"], now: NOW * 1000, discover: async () => [], trading: async () => onlyHere });
  assert.equal(r.status, 200);
  const b = r.body;
  assert.deepEqual([b.chain, b.block, b.interval, b.token.symbol, b.candles.length], ["robinhood", Number(L), "1h", "TOK", 4]);
  const last = bucket(NOW, 3_600);
  assert.deepEqual(b.candles.map((c) => Date.parse(c.time) / 1000), [last - 10_800, last - 7_200, last - 3_600, last]);
  assert.deepEqual([b.candles[0].open, b.candles[0].close, b.candles[0].volume_usd, b.candles[0].trades], [0.02, 0.02, 30, 1]);
  assert.deepEqual([b.candles[1].open, b.candles[1].close, b.candles[1].volume_usd], [0.03, 0.03, 30]);
  assert.equal(b.candles[3].close, 0.031);
  assert.ok(b.candles.every((c) => c.high < 0.05), "no dust wick");
  near(b.candles.reduce((s, c) => s + c.volume_usd, 0), 30 + 30 + 30 + 62 + 0.93 + 62 + 31, 1e-6, "all the volume");
  assert.deepEqual(b.pools, [{ pool: P1, venue: "uniswap-v4", paired_with: "ETH", volume_usd: b.pools[0].volume_usd, volume_share: 1 }]);
  assert.deepEqual(b.indicators.sma2.slice(0, 2), [null, 0.025]);
  assert.deepEqual([b.coverage.complete, b.coverage.volume_read_percent, b.coverage.not_read, b.coverage.note], [true, 100, [], undefined]);
  assert.equal(b.coverage.first_trade, null); // the pool's history isn't read back to its creation
  const [after] = await poolsOfToken(db, TOKEN);
  assert.equal(after.createdBlock, 5_000_000);
  assert.ok(after.historyFrom < start);

  // The same chart of a token that also trades elsewhere: the candles as before, never called complete.
  const chart = (pairs, pair = null, limit = 4) => chartFor(db, { token: TOKEN, interval: "1h", limit, names: [], now: NOW * 1000, discover: async () => [], trading: async () => ({ pairs, pair }) });
  const some = (await chart([listed(P1, ETH, "ETH", 30), listed("0xaa", USDG, "USDG", 970, { dexId: "aero", labels: [] })])).body;
  assert.deepEqual(some.candles, b.candles);
  assert.deepEqual([some.coverage.complete, some.coverage.volume_read_percent, some.coverage.first_trade], [false, 3, null]);
  assert.deepEqual(some.coverage.not_read, [{ paired_with: "USDG", exchange: "aero", pools: 1, volume_24h_usd: 970 }]);
  assert.match(some.coverage.note, /^This token also trades where Token Chart doesn't read \(not_read\)\. The candles hold 3% of its volume/);
  // Its pools couldn't be listed: the chart stands, and doesn't say it is complete.
  const blind = (await chart(null)).body.coverage;
  assert.deepEqual([blind.complete, blind.volume_read_percent, blind.not_read], [false, null, null]);

  // NI on Dec 27, 2026: all its trading against NVDA. No chart, and nothing is charged.
  const ni = await chart([listed(P1, ETH, "ETH", 0), listed("0xbb", NVDA, "NVDA", 46_833)]);
  assert.deepEqual([ni.status, ni.body.error, ni.body.not_read[0].paired_with], [404, "main_pool_unread", "NVDA"]);
  assert.match(ni.body.message, /^TOK trades mainly against NVDA on uniswap v4, which Token Chart doesn't read\./);
  // Its launch is paired with NVDA and still on the curve, which DexScreener doesn't list; and the same without the list.
  assert.equal((await chart([listed(P1, ETH, "ETH", 5)], { address: NVDA, symbol: "NVDA" })).body.error, "main_pool_unread");
  assert.equal((await chart(null, { address: NVDA, symbol: "NVDA" })).status, 503);
  // Its main pool is one the index reads and doesn't have yet: later, and its pools are looked up again.
  await db.tx([setDiscovered(TOKEN, NOW * 1000)]);
  const soon = await chart([listed(P1, ETH, "ETH", 0), listed("0xcc", ETH, "ETH", 900)]);
  assert.deepEqual([soon.status, await discoveredAt(db, TOKEN)], [503, 0]);
});

test("a token without a single trade isn't sold an empty chart", async () => {
  globalThis.fetch = fakeChain;
  const db = await memoryDb();
  await db.tx([setState("start_block", L - 36_000n), setState("cursor", L - 1n)]);
  await addPools(db, [{ id: word(99n), venue: "uniswap-v4", token: TOKEN, quote: ETH, tokenDecimals: 18, quoteDecimals: 18, tokenIs0: false, fee: 3000, hooks: ETH, createdBlock: Number(L) - 30_000, historyFrom: Number(L) - 36_000 }]);
  const r = await chartFor(db, { token: TOKEN, interval: "1m", limit: 5, names: [], now: NOW * 1000, discover: async () => [], trading: async () => ({ pairs: [], pair: null }) });
  assert.deepEqual([r.status, r.body.error], [404, "no_trades"]);
  // Its older trades aren't read yet (no time for it here): that isn't "too little trading", whatever pool is the main one.
  await db.query(`update chart_pools set history_from = $1`, [Number(L) - 10]);
  for (const pairs of [[], [listed(word(99n), ETH, "ETH", 30), listed("0xaa", USDG, "USDG", 970)]]) {
    const later = await chartFor(db, { token: TOKEN, interval: "1m", limit: 5, names: [], now: NOW * 1000, backfillMs: -1, discover: async () => [], trading: async () => ({ pairs, pair: null }) });
    assert.deepEqual([later.status, later.body.error], [503, "source_unavailable"]);
  }
});

test("a chart that stands still while the token moves in a pool that isn't read is refused", () => {
  // CLAWDE on Dec 27, 2026: four hours at one price here, while its pool against ANT traded lower.
  const own = (over = {}) => coverOf({ pairs: [listed(P1, ETH, "ETH", 300), { ...listed("0xbb", NVDA, "ANT", 9_000), priceUsd: "0.0012", ...over }], pair: null }, TOKEN, new Set([P1]));
  const candles = (quiet) => [{ t: NOW - (quiet + 1) * 3_600, close: 0.00125653, trades: 3 }, ...Array.from({ length: quiet }, (_, i) => ({ t: NOW - (quiet - i) * 3_600, close: 0.00125653, trades: 0 }))];
  assert.equal(offMain(own(), 0.00125653), 4.7);
  assert.equal(frozen(own(), candles(4), 3_600, NOW), true);
  assert.equal(frozen(own(), candles(0), 3_600, NOW), false, "it traded within the hour");
  assert.equal(frozen(own({ priceUsd: "0.00125" }), candles(4), 3_600, NOW), false, "quiet, at the main pool's price");
  assert.equal(frozen(own({ priceUsd: null }), candles(4), 3_600, NOW), false, "the main pool's price isn't known");
  const { status, body } = frozenRefusal(own(), "CLAWDE", 0.00125653);
  assert.deepEqual([status, body.error, body.main_pool_price_usd], [404, "main_pool_unread", 0.0012]);
  assert.match(body.message, /^CLAWDE trades mainly against ANT .* last price is 4\.7% above the main pool's/);
});

test("what a chart covers: the share read, the rest by pair, and when that is too little", () => {
  const read = new Set([P1]);
  const cover = (pairs, pair) => coverOf({ pairs, pair }, TOKEN, read);
  // PONS keeps its chart at 3%; under 1% there is none, unless the main pool is one that is read.
  const pons = cover([listed(P1, ETH, "ETH", 30), listed("0xaa", USDG, "USDG", 970)]);
  assert.deepEqual([pons.percent, tooLittle(pons), tooLittle(pons, 12), tooLittle(pons, 0)], [3, false, false, true]);
  const thin = cover([listed(P1, ETH, "ETH", 5), listed("0xaa", USDG, "USDG", 995)]);
  assert.deepEqual([thin.percent, tooLittle(thin)], [0.5, true]);
  assert.match(refusal(thin, "ABC").body.message, /0\.5% of its volume/);
  const many = cover([listed(P1, ETH, "ETH", 9), ...Array.from({ length: 200 }, (_, i) => listed(`0x${i}a`, USDG, "USDG", 8))]);
  assert.deepEqual([many.percent < 1, many.main, tooLittle(many, 0)], [true, null, false], "its main pool is read");
  // A quiet day: the deepest pool is the main one. Pools where the token is the other side say nothing of its trading.
  const quiet = cover([listed(P1, ETH, "ETH", 0, { liquidity: { usd: 5 } }), listed("0xbb", NVDA, "NVDA", 0, { liquidity: { usd: 22_000 } }), { ...listed("0xdd", TOKEN, "TOK", 9e9), baseToken: { address: TOK2 } }]);
  assert.deepEqual([quiet.percent, quiet.main.paired_with, quiet.notRead.length, tooLittle(quiet), tooLittle(quiet, 0), tooLittle(quiet, 3)], [null, "NVDA", 1, false, true, false]);
  assert.equal(coverNotes(cover([]), true).length, 0);
  assert.equal(coverNotes(quiet, false).length, 2);
});

test("where a token trades is asked once in five minutes, and again when it couldn't be listed", async () => {
  let asked = 0;
  const at = (now, pairs) => tradingOf("0xabc", { now, pairsOf: async () => (asked++, pairs), pairOf: async () => null });
  assert.equal((await at(1_000, null)).pairs, null);
  assert.deepEqual((await at(1_000, [])).pairs, []);
  assert.deepEqual((await at(200_000, null)).pairs, []);
  assert.equal(asked, 2);
  assert.equal((await at(302_000, null)).pairs, null);
});

test("a run reads the pools of its own pages, never the whole list, and looks up no pool twice", async () => {
  const db = await memoryDb();
  const strangers = Array.from({ length: 400 }, (_, i) => ({ id: `0x${(i + 1).toString(16).padStart(64, "0")}`, venue: "other" }));
  await addPools(db, strangers);
  const read = [];
  const watched = {
    ...db,
    query: async (text, params) => {
      const rows = await db.query(text, params);
      if (/^\s*select[\s\S]*from chart_pools/.test(text)) read.push(...rows.map((r) => r.id));
      return rows;
    },
  };
  let keysAsked = 0;
  globalThis.fetch = async (url, init) => {
    if (init.body.includes(toFunctionSelector("poolKeys(bytes25)").slice(2))) keysAsked++;
    return fakeChain(url, init);
  };
  const run = await runIndex(watched, { budgetMs: 30_000, now: Date.now() });
  assert.deepEqual([run.pages, run.trades, run.newPools, run.pending, run.behind], [13, 4, 1, 1, 0], "the same run as with an empty list");
  assert.deepEqual([...new Set(read)].sort(), [P1, P2].sort(), "only the pools that traded were read");
  assert.equal(keysAsked, 2, "P1 and P2 trade on several pages, and were each looked up on the first");
  assert.equal((await poolsById(db, [strangers[0].id, "0xnone"])).size, 1);
  assert.equal((await poolsById(db, [])).size, 0);
});

test("a token Pons didn't launch gets its chart: its pools are found though the V3 factory refuses its hook", async () => {
  globalThis.fetch = async (url, init) =>
    String(url).includes("dexscreener") ? Response.json([{ baseToken: { address: TOKEN }, labels: ["v4"], pairAddress: P1 }]) : fakeChain(url, init);
  const db = await memoryDb();
  await db.tx([setState("start_block", L - 36_000n), setState("cursor", L - 36_001n)]);
  const pools = await discoverPools(db, TOKEN, L);
  assert.deepEqual(pools.map?.((p) => p.id), [P1], JSON.stringify(pools));
  const r = await chartFor(db, { token: TOKEN, interval: "1h", limit: 1, names: [], now: NOW * 1000 });
  assert.equal(r.status, 200);
  assert.equal(r.body.candles.at(-1).close, 0.031);
});

// ---------------------------------------------------------------- the routes

const call = async (fn, req) => {
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await fn({ headers: {}, ...req }, res);
  return res;
};

test("bad input is a 400 before anything is read; without its database Token Chart is a 503", async () => {
  globalThis.fetch = async () => assert.fail("nothing should be fetched");
  const saved = process.env.CHART_DATABASE_URL;
  delete process.env.CHART_DATABASE_URL;
  try {
    for (const [query, error] of [
      [{ token: TOKEN, chain: "base" }, "bad_chain"],
      [{ token: "0x123" }, "bad_token"],
      [{ token: USDG }, "bad_token"],
      [{ token: TOKEN, interval: "2h" }, "bad_interval"],
      [{ token: TOKEN, limit: "501" }, "bad_limit"],
      [{ token: TOKEN, indicators: "bollinger" }, "bad_indicators"],
    ]) {
      const res = await call(handler, { query });
      assert.deepEqual([res.code, res.body.error], [400, error], JSON.stringify(query));
    }
    const res = await call(handler, { query: { token: TOKEN, chain: "robinhood" } });
    assert.deepEqual([res.code, res.body.error, res.headers["Retry-After"]], [503, "source_unavailable", "30"]);
  } finally {
    if (saved !== undefined) process.env.CHART_DATABASE_URL = saved;
  }
});

test("only Vercel's cron, with the secret, runs the indexer", async () => {
  const saved = process.env.CRON_SECRET;
  try {
    delete process.env.CRON_SECRET;
    assert.equal((await call(indexHandler, { headers: { authorization: "Bearer " } })).code, 401);
    process.env.CRON_SECRET = "s3cret";
    assert.equal((await call(indexHandler, { headers: { authorization: "Bearer wrong!" } })).code, 401);
    const ok = await call(indexHandler, { headers: { authorization: "Bearer s3cret" } });
    if (!process.env.CHART_DATABASE_URL) assert.deepEqual([ok.code, ok.body.skipped], [200, "CHART_DATABASE_URL isn't set."]);
  } finally {
    if (saved === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = saved;
  }
});

test("an answer is kept until its candle closes, and never over a minute", () => {
  assert.equal(keepFor("1m", 60_000 * 10 + 15_000), 45_000);
  assert.equal(keepFor("1h", 3_600_000 * 5 + 1_000), 60_000);
  assert.equal(keepFor("5m", 300_000 * 3 + 290_000), 10_000);
});
