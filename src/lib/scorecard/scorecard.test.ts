// The scorecard's rules and arithmetic: which reports count, when a mark is due, which price is read, and the sums.
// Run: npx tsx --conditions=react-server --test src/lib/scorecard/scorecard.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { CRASH_PERCENT, dueMarks, MIN_READINGS, outcomeFromReport, pricesFrom, summarize, type OutcomeRow } from "@/lib/scorecard/scorecard";

const TOKEN = "0x00000000000000000000000000000000000000aa";
const OTHER = "0x00000000000000000000000000000000000000bb";
const POOL = `0x${"1".repeat(64)}`;
const NOW = Date.UTC(2026, 11, 4, 15, 30);
const HOUR = 3_600_000;

const report = (over: Record<string, unknown> = {}) => ({
  token: { address: TOKEN.toUpperCase().replace("0X", "0x"), symbol: "TKN", chain: "robinhood" },
  verdict: { light: "orange", flags: [{ level: "caution", code: "price_crash", message: "The price is down 35.0% in 24 hours." }] },
  price: { usd: 0.0002, exitLiquidityUsd: 20_000, pool: POOL, from: "DexScreener", venue: "uniswap v4" },
  cost: { forUsd: 100, roundTripLossPercent: 5.26 },
  ...over,
});

test("a sold report leaves one row: the token, the day, the light, its flags and the price", () => {
  assert.deepEqual(outcomeFromReport(report(), NOW), {
    chain: "robinhood",
    token: TOKEN,
    day: "2026-12-04",
    at: new Date(NOW),
    symbol: "TKN",
    light: "orange",
    flags: ["price_crash"],
    priceUsd: 0.0002,
    pool: POOL,
    exitUsd: 20_000,
    roundTripPct: 5.26,
  });
  // No cost block, no flags: still a row.
  const bare = outcomeFromReport(report({ cost: null, verdict: { light: "green", flags: [] } }), NOW)!;
  assert.equal(bare.roundTripPct, null);
  // The figures are for $10 when $100 has no way out: not what the column holds.
  assert.equal(outcomeFromReport(report({ cost: { forUsd: 10, roundTripLossPercent: 2.62 } }), NOW)!.roundTripPct, null);
  assert.deepEqual(bare.flags, []);
});

test("a report without a pool price doesn't count: a bonding curve, no price, or no light", () => {
  assert.equal(outcomeFromReport(report({ price: { usd: 0.0002, from: "bonding curve", venue: "bonding curve" } }), NOW), null);
  assert.equal(outcomeFromReport(report({ price: { usd: null, from: "DexScreener" } }), NOW), null);
  assert.equal(outcomeFromReport(report({ price: { usd: 0, from: "DexScreener" } }), NOW), null);
  assert.equal(outcomeFromReport(report({ price: null }), NOW), null);
  assert.equal(outcomeFromReport(report({ verdict: { light: "blue", flags: [] } }), NOW), null);
  assert.equal(outcomeFromReport(report({ token: { address: "0x12", chain: "robinhood" } }), NOW), null);
  assert.equal(outcomeFromReport(report({ token: { address: TOKEN, chain: "solana" } }), NOW), null);
  assert.equal(outcomeFromReport({ error: "checks_failed" }, NOW), null);
  assert.equal(outcomeFromReport(null, NOW), null);
});

test("what a report says about itself is cleaned before it is stored", () => {
  const row = outcomeFromReport(
    report({
      token: { address: TOKEN, symbol: "T\u0000K\nN<script>".padEnd(60, "x"), chain: "base" },
      verdict: { light: "red", flags: [{ code: "risk_high" }, { code: "DROP TABLE" }, { code: 7 }, {}] },
      price: { usd: 1, pool: "javascript:alert(1)", from: "DexScreener" },
    }),
    NOW,
  )!;
  assert.equal(row.chain, "base");
  assert.equal(row.symbol, "TKN<script>xxxxxxxxx");
  assert.deepEqual(row.flags, ["risk_high", "7"]);
  assert.equal(row.pool, null);
});

const state = (hoursAgo: number, read: Partial<Record<"read6hAt" | "read24hAt" | "read72hAt", Date>> = {}) => ({
  at: new Date(NOW - hoursAgo * HOUR),
  read6hAt: null,
  read24hAt: null,
  read72hAt: null,
  ...read,
});

test("a mark is due once its time has passed, and each is read once", () => {
  assert.deepEqual(dueMarks(state(5.9), NOW), []);
  assert.deepEqual(dueMarks(state(6), NOW), [{ key: "6h", fair: true }]);
  assert.deepEqual(dueMarks(state(6.5, { read6hAt: new Date(NOW) }), NOW), []);
  assert.deepEqual(dueMarks(state(24.2, { read6hAt: new Date(NOW) }), NOW), [{ key: "24h", fair: true }]);
  assert.deepEqual(dueMarks(state(73, { read6hAt: new Date(NOW), read24hAt: new Date(NOW) }), NOW), [{ key: "72h", fair: true }]);
});

test("a mark reached too late is closed without a price: an hour for 6 h, two for 24 h, four for 72 h", () => {
  assert.deepEqual(dueMarks(state(7), NOW), [{ key: "6h", fair: true }]);
  assert.deepEqual(dueMarks(state(7.1), NOW), [{ key: "6h", fair: false }]);
  // The cron was down for a day and a bit: the 6 hour mark is gone, the 24 hour one can still be read.
  assert.deepEqual(dueMarks(state(25), NOW), [{ key: "6h", fair: false }, { key: "24h", fair: true }]);
  assert.deepEqual(dueMarks(state(26.5), NOW), [{ key: "6h", fair: false }, { key: "24h", fair: false }]);
  assert.deepEqual(dueMarks(state(76, { read6hAt: new Date(NOW), read24hAt: new Date(NOW) }), NOW), [{ key: "72h", fair: true }]);
  assert.deepEqual(dueMarks(state(76.1, { read6hAt: new Date(NOW), read24hAt: new Date(NOW) }), NOW), [{ key: "72h", fair: false }]);
});

const pair = (token: string, over: Record<string, unknown> = {}) => ({
  baseToken: { address: token.toUpperCase().replace("0X", "0x") },
  quoteToken: { address: "0x0000000000000000000000000000000000000000" },
  pairAddress: POOL,
  priceUsd: "0.0001",
  priceNative: "0.00000005",
  liquidity: { usd: 40_000, quote: 10 },
  ...over,
});

test("the later price comes from the pool the report read, otherwise from the deepest one", () => {
  const small = pair(TOKEN, { priceUsd: "0.00011", liquidity: { usd: 900, quote: 0.2 } });
  const deep = pair(TOKEN, { pairAddress: `0x${"2".repeat(64)}`, priceUsd: "0.0001", liquidity: { usd: 40_000, quote: 10 } });
  // Nothing remembered: the deepest pool. ETH on the other side is worth the pair's own ETH price.
  assert.deepEqual(pricesFrom([small, deep]).get(TOKEN), { priceUsd: 0.0001, exitUsd: 20_000 });
  // The report read the small pool: its price is the one that compares like with like, whichever comes first.
  assert.equal(pricesFrom([small, deep], new Map([[TOKEN, POOL]])).get(TOKEN)!.priceUsd, 0.00011);
  assert.equal(pricesFrom([deep, small], new Map([[TOKEN, POOL]])).get(TOKEN)!.priceUsd, 0.00011);
  // That pool is gone: the deepest of what is left.
  assert.equal(pricesFrom([deep], new Map([[TOKEN, POOL]])).get(TOKEN)!.priceUsd, 0.0001);
});

test("a token with no pool has no price, and neither does an answer that isn't a list", () => {
  const prices = pricesFrom([pair(TOKEN)], new Map([[TOKEN, null], [OTHER, null]]));
  assert.equal(prices.has(OTHER), false);
  assert.equal(pricesFrom({ error: "rate limited" }).size, 0);
  assert.equal(pricesFrom([pair(TOKEN, { priceUsd: "0" })]).get(TOKEN)!.priceUsd, null);
  // Dollars on the other side count as they are, on either chain.
  const usdc = pair(TOKEN, { quoteToken: { address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" }, liquidity: { usd: 9_000, quote: 4_500 } });
  assert.equal(pricesFrom([usdc]).get(TOKEN)!.exitUsd, 4_500);
});

const row = (light: string, change: number | null, over: Partial<OutcomeRow> = {}): OutcomeRow => ({
  token: TOKEN,
  light,
  house: false,
  priceUsd: 1,
  at: new Date(NOW - 80 * HOUR),
  read6hAt: new Date(NOW),
  price6h: change === null ? null : 1 + change / 100,
  read24hAt: null,
  price24h: null,
  read72hAt: null,
  price72h: null,
  ...over,
});
const many = (light: string, changes: (number | null)[]) => changes.map((c, i) => row(light, c, { token: `0x${String(i).padStart(40, "0")}` }));

test("by light: how many readings, how many fell 30% or more, how many rose, and the middle change", () => {
  // 20 green readings: 2 crashes, 12 up. 20 red ones: 12 crashes, 4 up.
  const green = many("green", [-60, CRASH_PERCENT, ...Array(6).fill(-5), ...Array(12).fill(10)]);
  const red = many("red", [...Array(12).fill(-80), ...Array(4).fill(-10), ...Array(4).fill(25)]);
  const card = summarize([...green, ...red]);
  const [g, o, r] = card.lights;
  assert.deepEqual([g.light, o.light, r.light], ["green", "orange", "red"]);
  assert.deepEqual(g.marks["6h"], { read: 20, priced: 20, crashed: 0.1, rose: 0.6, medianPercent: 10 });
  assert.equal(r.marks["6h"].crashed, 0.6);
  assert.equal(r.marks["6h"].rose, 0.2);
  assert.equal(r.marks["6h"].medianPercent, -80);
  assert.deepEqual(o.marks["6h"], { read: 0, priced: 0, crashed: null, rose: null, medianPercent: null });
  // Marks not read yet count for nothing.
  assert.deepEqual(g.marks["24h"], { read: 0, priced: 0, crashed: null, rose: null, medianPercent: null });
  assert.equal(card.reports, 40);
  assert.equal(card.tokens, 20);
  assert.equal(g.reports, 20);
});

test("under 20 readings a light shows its count and no share: one token would swing it", () => {
  const card = summarize(many("green", Array(MIN_READINGS - 1).fill(-50)));
  assert.deepEqual(card.lights[0].marks["6h"], { read: 19, priced: 19, crashed: null, rose: null, medianPercent: null });
});

test("a mark read with no price is counted apart and left out of the shares", () => {
  const card = summarize(many("orange", [...Array(20).fill(-40), null, null, null]));
  const m = card.lights[1].marks["6h"];
  assert.equal(m.read, 23);
  assert.equal(m.priced, 20);
  assert.equal(m.crashed, 1);
});

test("the totals: reports, tokens, the house's own, and the first day counted", () => {
  const first = new Date(NOW - 200 * HOUR);
  const card = summarize([row("green", 5, { house: true, at: first }), row("green", 5), row("red", -90, { token: OTHER }), row("blue", 5), row("green", 5, { priceUsd: 0 })]);
  assert.equal(card.reports, 3);
  assert.equal(card.tokens, 2);
  assert.equal(card.house, 1);
  assert.equal(card.since, first.toISOString());
  assert.deepEqual(summarize([]), { reports: 0, tokens: 0, house: 0, since: null, lights: summarize([]).lights });
  assert.equal(summarize([]).lights.length, 3);
});

test("an even number of readings: the middle change is halfway between the two in the middle", () => {
  const card = summarize(many("green", [...Array(10).fill(-10), ...Array(10).fill(30)]));
  assert.equal(card.lights[0].marks["6h"].medianPercent, 10);
});
