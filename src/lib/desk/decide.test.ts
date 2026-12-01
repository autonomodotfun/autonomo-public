// The desk's analysts, risk manager and portfolio manager: rules only, no network.
// Run: npx tsx --conditions=react-server --test src/lib/desk/decide.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { analyze, devAnalyst, holdersAnalyst, marketAnalyst, riskAnalyst, siteAnalyst } from "@/lib/desk/analysts";
import { bookValue, buyLimits, decideBuy, markValue, priceExit, reportExit, score, type Book, type Position } from "@/lib/desk/decide";
import { cleanReport, healthyMarket, TOKEN_A } from "@/lib/desk/desk-fixtures";
import { CAREFUL, LIMITS } from "@/lib/desk/mandate";

const NOW = new Date("2026-12-01T12:00:00Z");
const empty: Book = { cashUsd: 1_000, positions: [] };
const position = (over: Partial<Position> = {}): Position => ({
  token: TOKEN_A,
  symbol: "CLEAN",
  tokens: 100_000,
  costUsd: 100,
  entryPriceUsd: 0.001,
  openedAt: new Date("2026-11-30T12:00:00Z"),
  entry: { light: "green", riskLevel: "low" },
  ...over,
});

test("each analyst reads its block: a clean token is bullish everywhere it can be", () => {
  const s = analyze(cleanReport(), healthyMarket());
  assert.deepEqual(Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.signal])), { risk: "bullish", holders: "bullish", dev: "bullish", site: "bullish", market: "bullish" });
  assert.ok(score(s, CAREFUL) >= CAREFUL.buyScore, String(score(s, CAREFUL)));
  for (const v of Object.values(s)) assert.ok(v.reasons.length > 0);
});

test("the risk analyst: red light and high risk are sure bearish, medium is neutral", () => {
  assert.deepEqual([riskAnalyst(cleanReport({ verdict: { light: "red", facts: ["One wallet holds 33.7% of the supply."] } })).signal, riskAnalyst(cleanReport({ verdict: { light: "red" } })).confidence], ["bearish", 95]);
  assert.equal(riskAnalyst(cleanReport({ risk: { level: "high", flags: [] } })).confidence, 90);
  assert.equal(riskAnalyst(cleanReport({ risk: { level: "medium", flags: [] } })).signal, "neutral");
  assert.equal(riskAnalyst(cleanReport({ risk: null })).signal, "neutral");
});

test("the holders analyst uses Safe Swap's limits: a block is bearish, two cautions bearish, one neutral", () => {
  const h = (over: object) => holdersAnalyst(cleanReport({ holders: { ...cleanReport().holders, ...over } }));
  assert.deepEqual([h({ largestWalletPercent: 16 }).signal, h({ largestWalletPercent: 16 }).confidence], ["bearish", 85]);
  assert.equal(h({ largestWalletPercent: 9, top10WalletsPercent: 26 }).signal, "bearish");
  assert.equal(h({ largestWalletPercent: 9 }).signal, "neutral");
  assert.match(h({ largestWalletPercent: 9 }).reasons[0], /^The largest wallet holds 9\.0%/);
  assert.equal(h({ largestWalletPercent: 5, top10WalletsPercent: 20 }).confidence, 55);
});

test("the dev analyst: moves since the last report, selling what was bought, a big bag, serial launches", () => {
  const d = (over: object) => devAnalyst(cleanReport({ dev: { ...cleanReport().dev, ...over } }));
  assert.equal(d({ movesSince: { outPercent: 2, soldPercent: 2, sentPercent: 0, complete: true } }).confidence, 85);
  assert.equal(d({ boughtPercent: 4, soldPercent: 3 }).confidence, 70);
  assert.equal(d({ holdsPercent: 12 }).signal, "bearish");
  assert.equal(d({ otherLaunches: 5 }).signal, "bearish");
  assert.equal(d({ holdsPercent: 6 }).signal, "neutral");
  assert.equal(d({ lockedPercent: 5 }).confidence, 60);
  assert.equal(devAnalyst(cleanReport({ dev: null })).signal, "neutral");
});

test("the site and market analysts", () => {
  assert.equal(siteAnalyst(cleanReport({ site: null })).signal, "neutral");
  assert.equal(siteAnalyst(cleanReport({ site: { domain: "x.example", caution: "high" } })).signal, "bearish");
  assert.equal(marketAnalyst(healthyMarket({ exitUsd: 3_000 })).signal, "bearish");
  assert.equal(marketAnalyst(healthyMarket({ change24h: -40 })).signal, "bearish");
  assert.equal(marketAnalyst(healthyMarket({ change24h: 150 })).signal, "neutral");
  assert.equal(marketAnalyst(healthyMarket({ volume24hUsd: 100 })).signal, "neutral");
  assert.equal(marketAnalyst(null).signal, "neutral");
});

test("a clean token is bought, cut down to the tightest limit", () => {
  const d = decideBuy({ mandate: CAREFUL, report: cleanReport(), signals: analyze(cleanReport(), healthyMarket()), market: healthyMarket(), book: empty, valueUsd: 1_000, dayStartValueUsd: 1_000 });
  assert.equal(d.action, "buy");
  if (d.action !== "buy") return;
  assert.equal(d.sizeUsd, 100); // the trade size; 1% of a $40k pool is $400, 20% of $1,000 is $200
  assert.equal(d.limits.boundBy, "trade size");
  // A $5k pool allows $50; a $1.5k pool $15, under the minimum trade.
  assert.equal(buyLimits(CAREFUL, empty, 1_000, healthyMarket({ liquidityUsd: 5_000 }), null).limits.maxUsd, 50);
  const pool = buyLimits(CAREFUL, empty, 1_000, healthyMarket({ liquidityUsd: 1_500 }), null);
  assert.equal(pool.limits.boundBy, "1% of the pool");
  assert.match(pool.refused ?? "", /under the \$20 minimum/);
});

test("the floors, the green-only rule, a veto and a low score each refuse", () => {
  const base = { mandate: CAREFUL, book: empty, valueUsd: 1_000, dayStartValueUsd: 1_000 };
  const run = (report = cleanReport(), market = healthyMarket()) => decideBuy({ ...base, report, market, signals: analyze(report, market) });
  assert.match(run(cleanReport(), healthyMarket({ liquidityUsd: 9_000 })).reasons[0], /liquidity under \$10,000/);
  assert.match(run(cleanReport({ holders: { ...cleanReport().holders, count: 60 } })).reasons[0], /60 holders, under the 100 floor/);
  assert.match(run(cleanReport({ token: { address: TOKEN_A, ageHours: 3 } })).reasons[0], /Less than 6 hours old/);
  assert.match(run(cleanReport({ verdict: { light: "orange" } })).reasons[0], /orange; Careful buys green only/);
  const vetoed = run(cleanReport({ dev: { ...cleanReport().dev, boughtPercent: 4, soldPercent: 3 } }));
  assert.match(vetoed.reasons[0], /^Dev analyst: The creator bought/);
  const lukewarm = run(cleanReport({ site: null, holders: { ...cleanReport().holders, largestWalletPercent: 9 } }), healthyMarket({ volume24hUsd: 100 }));
  assert.match(lukewarm.reasons[0], /under the 0.35 a buy needs/);
});

test("the risk manager's hard limits: open positions, daily loss, cash reserve", () => {
  const full: Book = { cashUsd: 500, positions: Array.from({ length: LIMITS.maxOpenPositions }, () => position()) };
  assert.match(buyLimits(CAREFUL, full, 1_000, healthyMarket(), null).refused ?? "", /10 open positions/);
  assert.match(buyLimits(CAREFUL, empty, 880, healthyMarket(), 1_000).refused ?? "", /Down 12% today/);
  const low: Book = { cashUsd: 210, positions: [position({ costUsd: 800 })] };
  const r = buyLimits(CAREFUL, low, 1_000, healthyMarket(), 1_000);
  assert.equal(r.limits.boundBy, "cash reserve");
  assert.equal(r.limits.maxUsd, 10);
  assert.ok(r.refused);
});

test("positions are worth what they could be sold for", () => {
  assert.equal(markValue(100_000, 0.001, null), 100);
  assert.equal(Math.round(markValue(100_000, 0.001, 100)), 50); // $100 into a pool with $100 on the other side
  assert.equal(markValue(0, 0.001, 1_000), 0);
  assert.equal(Math.round(bookValue({ cashUsd: 900, positions: [position()] }, new Map([[TOKEN_A, healthyMarket({ priceUsd: 0.0011, exitUsd: 1e9 })]]))), 1_010);
  assert.equal(bookValue({ cashUsd: 900, positions: [position()] }, new Map()), 1_000); // no price yet: at cost
});

test("exits: stop loss, take profit and the time limit from free prices; creator sells, worse risk and a negative score from a report", () => {
  assert.match(priceExit(CAREFUL, position(), healthyMarket({ priceUsd: 0.00089 }), NOW) ?? "", /^Stop loss: -11/);
  assert.match(priceExit(CAREFUL, position(), healthyMarket({ priceUsd: 0.00126 }), NOW) ?? "", /^Take profit: \+26/);
  assert.equal(priceExit(CAREFUL, position(), healthyMarket(), NOW), null);
  assert.match(priceExit(CAREFUL, position({ openedAt: new Date("2026-11-20T00:00:00Z") }), healthyMarket(), NOW) ?? "", /^Time limit: held 11 days/);

  const exit = (report = cleanReport()) => reportExit(CAREFUL, position(), report, analyze(report, healthyMarket()));
  assert.equal(exit(), null);
  assert.match(exit(cleanReport({ dev: { ...cleanReport().dev, movesSince: { outPercent: 3, soldPercent: 3, sentPercent: 0, complete: true } } })) ?? "", /^Creator sells: 3%/);
  assert.match(exit(cleanReport({ verdict: { light: "orange" } })) ?? "", /light went from green to orange/);
  assert.match(exit(cleanReport({ risk: { level: "medium", flags: [] } })) ?? "", /from low to medium risk/);
  const sour = cleanReport({ holders: { ...cleanReport().holders, largestWalletPercent: 16 }, site: { domain: "x.example", caution: "high" } });
  assert.match(reportExit(CAREFUL, position(), sour, analyze(sour, healthyMarket({ change24h: -35 }))) ?? "", /^Score turned negative/);
});
