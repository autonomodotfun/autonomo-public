// The desk's analysts, risk manager and portfolio manager: rules only, no network.
// Run: npx tsx --conditions=react-server --test src/lib/desk/decide.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { analyze, devAnalyst, holdersAnalyst, marketAnalyst, riskAnalyst, siteAnalyst } from "@/lib/desk/analysts";
import { bookValue, buyLimits, coolOff, decideBuy, markValue, priceExit, rank, reportExit, score, screen, type Book, type PoolToken, type Position } from "@/lib/desk/decide";
import { cleanReport, healthyMarket, TOKEN_A } from "@/lib/desk/desk-fixtures";
import { activeMandate, boundsOf, CAREFUL, CAREFUL_V2, FLOORS, LIMITS } from "@/lib/desk/mandate";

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

// ---------------------------------------------------------------- the Dec 4, 2026 review: Careful v2

test("the site analyst: a site that doesn't show the token or is days old is a minus, a young one says nothing", () => {
  const site = (over: object) => {
    const s = siteAnalyst(cleanReport({ site: { domain: "x.example", caution: "low", ageDays: 400, ...over } }));
    return [s.signal, s.confidence];
  };
  assert.deepEqual(site({}), ["bullish", 50]);
  assert.deepEqual(site({ showsToken: true }), ["bullish", 50]);
  assert.deepEqual(site({ showsToken: null }), ["bullish", 50]); // the page couldn't be read
  assert.deepEqual(site({ showsToken: false }), ["bearish", 60]);
  assert.deepEqual(site({ ageDays: 12, showsToken: false }), ["bearish", 60]); // days old and no address on it: it used to count as a small plus
  assert.deepEqual(site({ ageDays: 13 }), ["bearish", 50]);
  assert.deepEqual(site({ ageDays: 0 }), ["bearish", 50]);
  assert.deepEqual(site({ ageDays: 14 }), ["neutral", 30]);
  assert.deepEqual(site({ ageDays: 179 }), ["neutral", 30]);
  assert.deepEqual(site({ ageDays: null }), ["neutral", 30]);
  assert.deepEqual(site({ ageDays: 180 }), ["bullish", 50]);
  assert.deepEqual(site({ caution: "medium" }), ["neutral", 40]);
  assert.deepEqual(site({ caution: "medium", ageDays: 3 }), ["bearish", 50]);
  assert.deepEqual(site({ caution: "high", showsToken: false }), ["bearish", 60]);
  assert.match(siteAnalyst(cleanReport({ site: { domain: "x.example", showsToken: false } })).reasons[0], /^x\.example doesn't show this token's address$/);
});

test("the two mandates, and the one that runs", () => {
  assert.deepEqual([CAREFUL.tradeUsd, CAREFUL.maxOpenPositions, CAREFUL.dailyLossPercent, CAREFUL.againHours, CAREFUL.coolOffHours], [100, 10, -10, 24, 0]);
  assert.deepEqual([CAREFUL_V2.tradeUsd, CAREFUL_V2.maxOpenPositions, CAREFUL_V2.dailyLossPercent, CAREFUL_V2.againHours, CAREFUL_V2.coolOffHours], [50, 4, -5, 72, 6]);
  assert.deepEqual(CAREFUL_V2.floors, { liquidityUsd: 30_000, ageHours: 336, holders: 500 });
  // The exits, the weights and the score a buy needs didn't move.
  for (const k of ["stopLossPercent", "takeProfitPercent", "maxHoldHours", "buyScore", "vetoConfidence", "weights"] as const) assert.deepEqual(CAREFUL_V2[k], CAREFUL[k]);

  const was = process.env.DESK_MANDATE;
  try {
    delete process.env.DESK_MANDATE;
    assert.equal(activeMandate().id, "careful");
    process.env.DESK_MANDATE = " Careful-V2 ";
    assert.equal(activeMandate().id, "careful-v2");
    process.env.DESK_MANDATE = "careful_v2"; // not a mandate's id
    assert.equal(activeMandate().id, "careful");
  } finally {
    if (was === undefined) delete process.env.DESK_MANDATE;
    else process.env.DESK_MANDATE = was;
  }
});

test("a mandate can be stricter than the desk-wide floors and limits, never looser", () => {
  assert.deepEqual(boundsOf(CAREFUL), { floors: FLOORS, maxOpenPositions: 10, dailyLossPercent: -10 });
  assert.deepEqual(boundsOf(CAREFUL_V2), { floors: { liquidityUsd: 30_000, ageHours: 336, holders: 500 }, maxOpenPositions: 4, dailyLossPercent: -5 });
  const loose = { ...CAREFUL_V2, floors: { liquidityUsd: 1, ageHours: 0, holders: 0 }, maxOpenPositions: 50, dailyLossPercent: -40 };
  assert.deepEqual(boundsOf(loose), { floors: FLOORS, maxOpenPositions: LIMITS.maxOpenPositions, dailyLossPercent: LIMITS.dailyLossPercent });
});

test("Careful v2: $50 a trade, its own floors, any flag refuses, four positions and 5% a day", () => {
  const old = (over: Parameters<typeof cleanReport>[0] = {}) => cleanReport({ token: { address: TOKEN_A, ageHours: 600 }, ...over });
  const base = { mandate: CAREFUL_V2, book: empty, valueUsd: 1_000, dayStartValueUsd: 1_000 };
  const run = (report = old(), market = healthyMarket()) => decideBuy({ ...base, report, market, signals: analyze(report, market) });
  const buy = run();
  assert.equal(buy.action, "buy");
  if (buy.action === "buy") assert.deepEqual([buy.sizeUsd, buy.limits.boundBy], [50, "trade size"]);

  assert.match(run(old(), healthyMarket({ liquidityUsd: 29_000, volume24hUsd: 9_000 })).reasons[0], /^Pool liquidity under \$30,000$/);
  assert.match(run(old({ holders: { ...cleanReport().holders, count: 345 } })).reasons[0], /^345 holders, under the 500 floor$/);
  assert.match(run(cleanReport()).reasons[0], /^Less than 14 days old$/); // 200 hours
  assert.match(run(old(), healthyMarket({ change1h: 12 })).reasons[0], /^Up 12% in the last hour, over 10%$/);

  const flagged = old({ verdict: { light: "green", flags: [{ level: "caution", code: "price_crash", message: "The price is down 55.0% in 24 hours." }] } });
  assert.deepEqual(run(flagged, healthyMarket()).reasons, ["The report flags it; Careful v2 buys with no flag at all", "The price is down 55.0% in 24 hours."]);
  assert.equal(decideBuy({ ...base, mandate: CAREFUL, report: flagged, market: healthyMarket(), signals: analyze(flagged, healthyMarket()) }).action, "buy");

  const four: Book = { cashUsd: 800, positions: Array.from({ length: 4 }, () => position({ costUsd: 50 })) };
  assert.match(buyLimits(CAREFUL_V2, four, 1_000, healthyMarket(), null).refused ?? "", /^Already 4 open positions$/);
  assert.equal(buyLimits(CAREFUL, four, 1_000, healthyMarket(), null).refused, null);
  assert.match(buyLimits(CAREFUL_V2, empty, 950, healthyMarket(), 1_000).refused ?? "", /^Down 5% today/);
  assert.equal(buyLimits(CAREFUL_V2, empty, 951, healthyMarket(), 1_000).refused, null);
  assert.equal(buyLimits(CAREFUL, empty, 950, healthyMarket(), 1_000).refused, null);
});

test("the free filters: a day's volume from 0.1x to 1.5x the pool, no spike in the hour or the day, no crash", () => {
  const s = (over: Parameters<typeof healthyMarket>[0] = {}) => screen(CAREFUL_V2, healthyMarket(over));
  assert.equal(s(), null); // $12k a day in a $40k pool, +1% in the hour, +8% in the day
  assert.equal(s({ volume24hUsd: 4_000 }), null); // 0.1x
  assert.equal(s({ volume24hUsd: 60_000 }), null); // 1.5x
  assert.equal(s({ volume24hUsd: 2_000 }), "A day's volume is 0.05x the pool, under 0.1x");
  assert.equal(s({ volume24hUsd: 64_000 }), "A day's volume is 1.6x the pool, over 1.5x");
  assert.match(s({ volume24hUsd: null }) ?? "", /under 0\.1x$/);
  assert.equal(s({ change1h: 10 }), null);
  assert.equal(s({ change1h: 10.5 }), "Up 10.5% in the last hour, over 10%");
  assert.equal(s({ change1h: -25 }), null); // a falling hour isn't this filter's business: the day's fall is
  assert.equal(s({ change24h: 30 }), null);
  assert.equal(s({ change24h: 30.5 }), "Up 30.5% in 24 hours, over 30%");
  assert.equal(s({ change24h: -30 }), null);
  assert.equal(s({ change24h: -30.5 }), "Down 30.5% in 24 hours, over 30%");
  assert.equal(s({ change1h: null, change24h: null }), null);
  // The first Careful has no such filter.
  assert.equal(screen(CAREFUL, healthyMarket({ volume24hUsd: 400_000, change1h: 80, change24h: 300 })), null);
});

test("the order: the first Careful looks at the hottest, Careful v2 at the cheapest to trade, then the deepest pool", () => {
  const token = (name: string, market: Parameters<typeof healthyMarket>[0], over: Partial<PoolToken> = {}): PoolToken => ({ token: name, symbol: name, market: healthyMarket(market), ageHours: 600, eligibleSince: null, cost: null, ...over });
  const cost = (percent: number) => ({ cost: { percent, usd: 50, at: NOW } });
  const names = (list: PoolToken[]) => list.map((t) => t.token).join(" ");

  const pool = [
    token("deep", { liquidityUsd: 90_000 }),
    token("shallow", { liquidityUsd: 31_000 }),
    token("dear", { liquidityUsd: 200_000 }, cost(6)),
    token("cheap", { liquidityUsd: 35_000 }, cost(0.9)),
    token("fair", { liquidityUsd: 50_000 }, cost(2.5)),
    token("limit", { liquidityUsd: 45_000 }, cost(4)),
  ];
  assert.equal(names(rank(CAREFUL_V2, pool, NOW)), "cheap fair limit deep shallow dear");

  const hot = [
    token("calm", { liquidityUsd: 40_000, volume24hUsd: 12_000 }),
    token("busy", { liquidityUsd: 20_000, volume24hUsd: 60_000 }),
    token("unread", { liquidityUsd: 15_000, volume24hUsd: null }),
    token("new", { liquidityUsd: 12_000, volume24hUsd: 1_000 }, { eligibleSince: new Date(NOW.getTime() - 3_600_000) }),
    token("week", { liquidityUsd: 30_000, volume24hUsd: 45_000 }, { eligibleSince: new Date(NOW.getTime() - 7 * 24 * 3_600_000) }),
  ];
  assert.equal(names(rank(CAREFUL, hot, NOW)), "new busy week calm unread");
  assert.equal(names(hot), "calm busy unread new week"); // the list given isn't reordered
});

test("the pause after a stop loss", () => {
  const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);
  assert.equal(coolOff(CAREFUL_V2, null, NOW), null);
  assert.equal(coolOff(CAREFUL_V2, ago(0.25), NOW), "A stop loss 15 minutes ago: no new buys for 6 hours after one");
  assert.equal(coolOff(CAREFUL_V2, ago(2.5), NOW), "A stop loss 2.5 hours ago: no new buys for 6 hours after one");
  assert.equal(coolOff(CAREFUL_V2, ago(6), NOW), null);
  assert.equal(coolOff(CAREFUL, ago(0.25), NOW), null); // the first Careful has no pause
});
