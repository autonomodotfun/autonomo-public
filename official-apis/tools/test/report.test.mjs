// Offline tests for Token Report (api/report.js): no network. The four checks' answers, DexScreener's pools and the
// ETH price are handed in as they would come back.
// Run from official-apis/tools: node --test test/

import assert from "node:assert/strict";
import { test } from "node:test";
import handler, { buildReport, builderOf, costOf, dexPairs, HEY_INTEGRATION, heyCard, lightOf, measureCost, movesSince, priceBlock, readSince, showsTokenOf, websiteOf } from "../api/report.js";
import { quotedAnswer } from "../api/_roundtrip.js";
import { KyberError, roundTrip } from "../api/swap.js";

const TOKEN = "0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96";
const CREATOR = "0x1111111111111111111111111111111111111111";
const NOW = Date.UTC(2026, 11, 1, 12);
const ETH = 2_000;

const holders = (summary = {}, extra = {}) => ({
  status: 200,
  body: {
    token: { address: TOKEN, name: "Test", symbol: "TST", holders: 640 },
    summary: { largestWalletPercent: 3, top10WalletsPercent: 14, linkedGroupsPercent: 0, snipersBoughtPercent: 2, snipersStillHoldPercent: 0.5, unknownContractsPercent: 4, poolLaunchBurnPercent: 30, ...summary },
    topHolders: [
      { address: "0xpool", name: "PoolManager", percent: 30, kind: "pool" },
      { address: CREATOR, name: null, percent: 1, kind: "wallet", isCreator: true },
    ],
    linkedGroups: [],
    snipers: { count: 4, boughtPercent: 2, stillHoldPercent: 0.5, buyers: [] },
    sameBlockBuyers: [],
    flags: [{ severity: "info", text: "Nothing stands out" }],
    explorer: `https://robinhoodchain.blockscout.com/token/${TOKEN}`,
    ...extra,
  },
});
const moves = [
  { time: "2026-11-28T10:00:00.000Z", type: "bought", tokens: 200, percent: 4, tx: "0xa" },
  { time: "2026-11-30T10:00:00.000Z", type: "sold", tokens: 50, percent: 1, tx: "0xb" },
  { time: "2026-12-01T08:00:00.000Z", type: "sent", tokens: 25, percent: 0.5, tx: "0xc" },
];
const dev = (supply = {}, extra = {}) => ({
  status: 200,
  body: {
    creator: { address: CREATOR, foundFrom: "launchpad launch event" },
    flags: [{ code: "creator_sold", severity: "warn", text: "The creator sold 1.00% of the supply", evidence: ["0xb"] }],
    supply: { holdsPercent: 1, boughtPercent: 4, soldPercent: 1, sentPercent: 0.5, burnedPercent: 0, lockedPercent: 0, ...supply },
    tokenMoves: { count: moves.length, list: moves },
    otherLaunches: { count: 0, tokens: [], outcomes: [] },
    ...extra,
  },
});
const risk = (level = "low", market = {}) => ({
  status: 200,
  body: {
    name: "Test",
    symbol: "TST",
    risk: { level, score: 1, flags: [{ severity: "info", text: "No scam pattern found in the checks that ran" }] },
    launch: { launchedAt: "2026-11-20T00:00:00.000Z", creator: CREATOR },
    market: { priceUsd: 0.0002, priceEth: 1e-7, graduated: true, marketCapUsd: 200_000, ...market },
  },
});
const pair = (over = {}) => ({
  dexId: "uniswap",
  labels: ["v4"],
  pairAddress: "0xPOOL",
  baseToken: { address: TOKEN },
  quoteToken: { address: "0x0000000000000000000000000000000000000000", symbol: "ETH" },
  priceUsd: "0.00019",
  marketCap: 190_000,
  liquidity: { usd: 40_000, base: 100_000_000, quote: 10 },
  priceChange: { h1: -2, h24: 12 },
  volume: { h24: 30_000 },
  txns: { h24: { buys: 120, sells: 90 } },
  url: "https://dexscreener.com/robinhood/0xpool",
  info: { websites: [{ label: "Website", url: "https://test.example/" }] },
  ...over,
});
const site = (caution = "low") => ({
  status: 200,
  body: { domain: "test.example", caution, summary: caution === "low" ? "Nothing stands out about test.example." : "Be careful with test.example: the domain was registered 3 days ago, and 1 more warning.", flags: [], registration: { ageDays: 400 }, site: { answers: true } },
});
const report = (over = {}) =>
  buildReport({ token: TOKEN, risk: risk(), holders: holders(), dev: dev(), site: site(), siteUrl: "https://test.example/", pairs: [pair()], ethPrice: ETH, now: NOW, ...over });

test("a healthy token is green, with every block filled and three facts in one line", () => {
  const { status, body } = report();
  assert.equal(status, 200);
  assert.equal(body.verdict.light, "green");
  assert.deepEqual(body.verdict.flags, []);
  assert.equal(body.verdict.facts.length, 3);
  assert.equal(body.verdict.line, body.verdict.facts.join(" "));
  assert.match(body.verdict.facts[0], /about \$20\.0k out of the pool/); // 10 ETH on the other side, at $2,000
  assert.deepEqual(body.token, { address: TOKEN, name: "Test", symbol: "TST", chain: "robinhood", launchedAt: "2026-11-20T00:00:00.000Z", ageHours: 276, creator: CREATOR });
  assert.equal(body.price.liquidityUsd, 40_000);
  assert.equal(body.price.exitLiquidityUsd, 20_000);
  assert.equal(body.price.change24hPercent, 12);
  assert.equal(body.price.venue, "uniswap v4");
  assert.equal(body.risk.level, "low");
  assert.equal(body.holders.count, 640);
  assert.equal(body.holders.top.length, 2);
  assert.equal(body.dev.soldPercent, 1);
  assert.equal(body.dev.movesSince, undefined);
  assert.equal(body.site.domain, "test.example");
  assert.equal(body.siteNote, undefined);
  assert.match(body.disclaimer, /not financial advice/);
});

test("the light follows Safe Swap's thresholds: any block is red, two cautions orange, one soft caution green", () => {
  assert.equal(report({ holders: holders({ largestWalletPercent: 16 }) }).body.verdict.light, "red");
  assert.equal(report({ risk: risk("high") }).body.verdict.light, "red");
  const two = report({ holders: holders({ largestWalletPercent: 9, top10WalletsPercent: 26 }) }).body.verdict;
  assert.equal(two.light, "orange");
  assert.deepEqual(two.flags.map((f) => f.code), ["whale", "concentrated"]);
  // The flags lead the line, the plain facts fill the rest.
  assert.match(two.facts[0], /One wallet holds 9\.0%/);
  assert.match(two.facts[2], /out of the pool/);
  assert.equal(report({ risk: risk("medium") }).body.verdict.light, "green");
});

test("thin liquidity, a 24 hour crash and a risky website each caution", () => {
  const thin = report({ pairs: [pair({ liquidity: { usd: 1_500, quote: 0.2 } })] }).body.verdict;
  assert.deepEqual(thin.flags.map((f) => f.code), ["thin_liquidity"]);
  assert.equal(thin.light, "green");
  const all = report({ pairs: [pair({ liquidity: { usd: 1_500, quote: 0.2 }, priceChange: { h24: -60 } })], site: site("high") }).body.verdict;
  assert.deepEqual(all.flags.map((f) => f.code), ["thin_liquidity", "price_crash", "site_warning"]);
  assert.equal(all.light, "orange");
});

test("a crash, a site that warns and a site without the token each turn the light orange on their own", () => {
  const crash = report({ pairs: [pair({ priceChange: { h24: -35 } })] }).body.verdict;
  assert.deepEqual(crash.flags.map((f) => f.code), ["price_crash"]);
  assert.equal(crash.light, "orange");
  assert.match(crash.facts[0], /down 35\.0% in 24 hours/);
  // The crash starts at 30% down in a day.
  assert.equal(report({ pairs: [pair({ priceChange: { h24: -30 } })] }).body.verdict.light, "orange");
  assert.deepEqual(report({ pairs: [pair({ priceChange: { h24: -29.9 } })] }).body.verdict.flags, []);

  const warned = report({ site: site("high") }).body.verdict;
  assert.deepEqual(warned.flags.map((f) => f.code), ["site_warning"]);
  assert.equal(warned.light, "orange");

  // The softer cautions still need company: one alone keeps the light green, as in Safe Swap.
  assert.equal(report({ holders: holders({ largestWalletPercent: 9 }) }).body.verdict.light, "green");
  assert.equal(report({ risk: risk("medium") }).body.verdict.light, "green");

  assert.equal(lightOf([]), "green");
  assert.equal(lightOf([{ level: "caution", code: "whale" }]), "green");
  assert.equal(lightOf([{ level: "caution", code: "whale" }, { level: "caution", code: "very_new" }]), "orange");
  assert.equal(lightOf([{ level: "caution", code: "site_does_not_show_token" }]), "orange");
  assert.equal(lightOf([{ level: "caution", code: "price_crash" }, { level: "block", code: "risk_high" }]), "red");
});

test("the line leads with the caution that turned the light, ahead of the softer ones", () => {
  const v = report({ holders: holders({ largestWalletPercent: 9, top10WalletsPercent: 26 }), pairs: [pair({ liquidity: { usd: 1_500, quote: 0.2 }, priceChange: { h24: -40 } })] }).body.verdict;
  assert.equal(v.light, "orange");
  assert.deepEqual(v.flags.map((f) => f.code), ["whale", "concentrated", "thin_liquidity", "price_crash"]);
  assert.match(v.facts[0], /down 40\.0% in 24 hours/);
  assert.match(v.facts[1], /One wallet holds 9\.0%/);
});

// Round trips as _roundtrip.js answers them: run, or read from quotes.
const run = (percent, dollars = 100, extra = {}) => ({ from: "run", paidIn: "USDG", paidUsd: dollars, percent, backUsd: dollars * (1 - percent / 100), othersUsd: dollars * (1 - percent / 100), othersShare: 1, poolUsd: 5_000, stuck: null, trap: false, ...extra });
const both = (large, small = null) => ({ ...(large ?? { paidIn: "USDG" }), small, at: NOW - 5_000 });
const stuck = (dollars, more = {}) => run(0, dollars, { percent: null, backUsd: null, othersUsd: null, othersShare: null, stuck: { sure: true, curveDone: false, reason: "Reverted: no", ...more } });
const said = (body) => body.verdict.flags.map((f) => [f.level, f.code]);

test("the cost block: what $100 there and back loses, with its date, and what $10 loses beside it", () => {
  const body = report({ cost: both(run(5.2649), run(3.1, 10)) }).body;
  const small = { usd: 10, roundTripLossPercent: 3.1, roundTripLossUsd: 0.31, exitMoneyUsd: 9.69 };
  const large = { usd: 100, roundTripLossPercent: 5.26, roundTripLossUsd: 5.26, exitMoneyUsd: 94.74 };
  assert.deepEqual(body.cost, { forUsd: 100, roundTripLossPercent: 5.26, roundTripLossUsd: 5.26, exitMoneyUsd: 94.74, poolMoneyUsd: 5_000, sizes: [small, large], paidIn: "USDG", source: "simulation", measuredAt: new Date(NOW - 5_000).toISOString() });
  assert.deepEqual(costOf(both(run(5.2649))).cost.sizes, [large], "without the small one");
  assert.deepEqual([body.costNote, body.verdict.flags, body.verdict.light], [undefined, [], "green"]);
});

test("the cost is judged as Safe Swap judges a round trip: 15% cautions, 35% blocks", () => {
  const heavy = report({ cost: both(run(20)) }).body;
  assert.deepEqual(said(heavy), [["caution", "round_trip"]]);
  assert.match(heavy.verdict.flags[0].message, /Buying \$100 of it and selling right away would lose about 20\.0% \(tax and fees\)/);
  assert.equal(heavy.verdict.light, "green"); // one soft caution alone
  assert.equal(report({ cost: both(run(40), run(40, 10)) }).body.verdict.light, "red");
  assert.deepEqual(said(report({ cost: both(run(14.9)) }).body), []);
  const sized = report({ cost: both(run(40), run(4, 10)) }).body;
  assert.deepEqual([said(sized), sized.verdict.light], [[["caution", "round_trip_at_size"]], "orange"]);
});

test("a pool with little money but the buyer's own: a small loss, and a warning of its own", () => {
  // LEZ on Dec 28, 2026: "would lose about 99.4%" here, 3.96% in Trade Check.
  const lez = report({ cost: both(run(3.96, 100, { othersUsd: 0.1, othersShare: 0.001, poolUsd: 0.57 }), run(3.96, 10, { othersUsd: 0.09, othersShare: 0.009, poolUsd: 0.57 })) }).body;
  assert.deepEqual([lez.cost.roundTripLossPercent, lez.cost.exitMoneyUsd, lez.cost.poolMoneyUsd, said(lez), lez.verdict.light], [3.96, 0.1, 0.57, [["caution", "exit_money"]], "orange"]);
  assert.equal(lez.verdict.flags[0].message, "The pool holds only about $0.57 from anyone else. Most of what you'd get back from even a $10 buy is your own money, and you get it only if nobody sells before you: other people's money would pay only about $0.09 for the same tokens.");
  // Money enough for $10 and not for $100: said for the larger one.
  const frog = report({ cost: both(run(2, 100, { othersUsd: 38, othersShare: 0.39, poolUsd: 63 }), run(2, 10)) }).body;
  assert.deepEqual([said(frog), frog.verdict.light], [[["caution", "exit_money_at_size"]], "orange"]);
  assert.match(frog.verdict.flags[0].message, /^The pool holds only about \$63\.00 from anyone else\. Most of what you'd get back from a \$100 buy /);
});

test("a sale that reverts blocks, unless only the larger one does", () => {
  const trap = report({ cost: both(stuck(100), stuck(10)) }).body;
  assert.deepEqual([trap.cost, said(trap), trap.verdict.light], [null, [["block", "sale_reverts"]], "red"]);
  assert.match(trap.costNote, /for \$100, selling it right back reverts when it is run/);
  assert.match(trap.verdict.flags[0].message, /^Selling a \$10 buy right back reverts: you might not be able to get out\. Reverted: no A few honest tokens/);
  const limited = report({ cost: both(stuck(100), run(2, 10)) }).body;
  assert.deepEqual([limited.cost.forUsd, limited.cost.sizes[1].reverts, said(limited), limited.verdict.light], [10, "sell", [["caution", "sale_reverts_at_size"]], "orange"]);
  assert.match(limited.costNote, /^The figures are for \$10\. For \$100, selling it right back reverts/);
  // A pool with code of its own may have refused for another reason, and the launch curve's last tokens are no sign against the token.
  assert.deepEqual(said(report({ cost: both(stuck(100, { sure: false }), stuck(10, { sure: false })) }).body), [["caution", "sale_reverts"]]);
  const last = report({ cost: both(stuck(100, { sure: false, curveDone: true }), run(2, 10)) }).body;
  assert.deepEqual([said(last), last.costNote], [[], "The figures are for $10. For $100, it would take the last tokens of the launch curve, where selling stops until its Uniswap pool opens."]);
  assert.deepEqual(said(report({ cost: both(run(2, 100, { trap: true }), run(2, 10, { trap: true })) }).body), [["caution", "main_pool_refuses"]]);
});

test("read from quotes, a loss is only given while it is small: past that it is the most it can be", () => {
  const q = (percent, dollars) => quotedAnswer({ percent, paidIn: "USDC" }, dollars);
  const fine = report({ cost: both(q(5.26, 100), q(3, 10)) }).body;
  assert.deepEqual([fine.cost.roundTripLossPercent, fine.cost.source, fine.cost.paidIn, fine.cost.poolMoneyUsd, said(fine)], [5.26, "KyberSwap", "USDC", null, []]);
  // SNOOPY on Dec 28, 2026: 97.8% on $100 by the quotes, 4.6% on $10. The first is about whose money is in the pool, not about a loss.
  const snoopy = report({ cost: both(q(97.8, 100), q(4.6, 10)) }).body;
  assert.deepEqual([snoopy.cost.forUsd, snoopy.cost.sizes[1].roundTripLossPercent, snoopy.cost.sizes[1].roundTripLossAtMostPercent, snoopy.cost.sizes[1].exitMoneyUsd], [10, null, 97.8, 2.2]);
  assert.deepEqual([said(snoopy), snoopy.verdict.light], [[["caution", "exit_money_at_size"]], "orange"]);
  assert.match(snoopy.costNote, /For \$100, the most it can lose is 97\.8%\. That comes from quotes, which don't count the buyer's own money/);
  const some = report({ cost: both(q(30, 100), q(28, 10)) }).body;
  assert.deepEqual([some.cost.roundTripLossPercent, some.cost.roundTripLossAtMostPercent, said(some)], [null, 30, [["caution", "round_trip"]]]);
  assert.match(some.verdict.flags[0].message, /could lose up to about 30\.0%/);
  // From 35%, where a loss that was run blocks, one that may be that large turns the light on its own.
  const heavy = report({ cost: both(q(40, 100), q(38, 10)) }).body;
  assert.deepEqual([said(heavy), heavy.verdict.light, some.verdict.light], [[["caution", "round_trip_unsure"]], "orange", "green"]);
  assert.deepEqual(said(report({ cost: both(null, q(40, 10)) }).body), [["caution", "round_trip_unsure"]], "for the small one alone too");
  // No route to sell for either size, and nothing run: that may be the token.
  const none = report({ cost: both(quotedAnswer({ noRoute: "sell" }, 100), quotedAnswer({ noRoute: "sell" }, 10)) }).body;
  assert.deepEqual([none.cost, said(none), none.verdict.light], [null, [["block", "no_sell_route"]], "red"]);
  assert.match(none.verdict.flags[0].message, /for \$100 or for \$10, and a sale couldn't be run: you might not be able to get out/);
  assert.match(report({ cost: both(quotedAnswer({ noRoute: "sell" }, 100)) }).body.verdict.flags[0].message, /for \$100, and a smaller sale couldn't be tried/);
  assert.deepEqual(said(report({ cost: both(quotedAnswer({ noRoute: "sell" }, 100), q(2.7, 10)) }).body), [["caution", "exit_money_at_size"]]);
});

test("no cost is never a flag: no route to buy, or a measure that didn't come back", () => {
  const none = report({ cost: both(quotedAnswer({ noRoute: "buy" }, 100)) }).body;
  assert.deepEqual([none.cost, none.verdict.flags], [null, []]);
  assert.match(none.costNote, /no route to buy it/);
  assert.match(costOf(both(quotedAnswer({ noRoute: "buy" }, 100)), { venue: "bonding curve" }).costNote, /still on its bonding curve/);
  const missing = report({ cost: null }).body;
  assert.deepEqual([missing.cost, missing.verdict.flags], [null, []]);
  assert.match(missing.costNote, /couldn't be measured/);
  // Only $10 could be measured: its figures, said as such, and no flag for a size nobody measured.
  const half = report({ cost: both(null, run(3, 10)) }).body;
  assert.deepEqual([half.cost.forUsd, half.cost.roundTripLossPercent, half.verdict.flags], [10, 3, []]);
  assert.match(half.costNote, /For \$100, it couldn't be measured this time/);
  // The buy itself reverts: no sign about the sale, so a note.
  const shut = report({ cost: both({ from: "run", paidIn: "ETH", percent: null, othersUsd: null, stuck: null, buyReverts: "Trading isn't open." }) }).body;
  assert.deepEqual([shut.cost, shut.verdict.flags], [null, []]);
  assert.match(shut.costNote, /the buy reverts when it is run \(Trading isn't open\)/);
});

test("a round trip is two routes: the dollars in, and what comes back", async () => {
  const USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";
  const calls = [];
  const routes = (outs) => async (tokenIn, tokenOut, amountIn, taker, base) => {
    calls.push({ tokenIn, tokenOut, amountIn: String(amountIn), taker, base });
    const out = outs.shift();
    if (out instanceof Error) throw out;
    return { routeSummary: { amountOut: out } };
  };
  const ok = await roundTrip("robinhood", TOKEN, 100, routes(["5000000000000000000000", "94740000"]));
  assert.equal(ok.paidIn, "USDG");
  assert.equal(Number(ok.percent.toFixed(2)), 5.26);
  assert.deepEqual(calls.map((c) => [c.tokenIn, c.tokenOut, c.amountIn, c.taker]), [[USDG, TOKEN, "100000000", undefined], [TOKEN, USDG, "5000000000000000000000", undefined]]);
  // More back than went in is no loss, not a negative one.
  assert.equal((await roundTrip("robinhood", TOKEN, 100, routes(["1", "100500000"]))).percent, 0);
  assert.deepEqual(await roundTrip("robinhood", TOKEN, 100, routes([new KyberError("no route")])), { noRoute: "buy", paidIn: "USDG" });
  assert.deepEqual(await roundTrip("robinhood", TOKEN, 100, routes(["0"])), { noRoute: "buy", paidIn: "USDG" });
  assert.deepEqual(await roundTrip("robinhood", TOKEN, 100, routes(["1000", new KyberError("no route")])), { noRoute: "sell", paidIn: "USDG" });
  // KyberSwap not answering, or an answer with no amount, is never read as "no route".
  await assert.rejects(roundTrip("robinhood", TOKEN, 100, routes([new Error("KyberSwap didn't answer (TimeoutError)")])));
  await assert.rejects(roundTrip("robinhood", TOKEN, 100, routes(["1000", undefined])));
  await assert.rejects(roundTrip("solana", TOKEN, 100, routes([])));
  // On Base the dollars are USDC, on KyberSwap's Base address.
  calls.length = 0;
  assert.equal((await roundTrip("base", TOKEN, 100, routes(["1000", "99000000"]))).paidIn, "USDC");
  assert.equal(calls[0].tokenIn, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
  assert.match(calls[0].base, /kyberswap\.com\/base\//);
});

test("the cost is measured once a minute per token, for both sizes, and a failed measure is no cost", async () => {
  const asked = [];
  const trips = () => async ({ usd }) => (asked.push(usd), { from: "run", percent: usd / 25, paidIn: "USDG" });
  const a = await measureCost("robinhood", "0xcost1", trips, NOW);
  assert.deepEqual([a.percent, a.small.percent, asked], [4, 0.4, [100, 10]]);
  assert.ok(a.at > 0);
  assert.equal(await measureCost("robinhood", "0xcost1", trips, NOW + 30_000), a);
  assert.equal(asked.length, 2);
  await measureCost("robinhood", "0xcost1", trips, NOW + 61_000);
  assert.equal(asked.length, 4);
  await measureCost("base", "0xcost1", trips, NOW);
  assert.equal(asked.length, 6); // the same address on another chain is another token
  // A failure isn't kept: the next report measures again.
  let failed = 0;
  const down = () => async () => { failed++; throw new Error("KyberSwap answered 503"); };
  assert.equal(await measureCost("robinhood", "0xcost2", down, NOW), null);
  assert.equal(await measureCost("robinhood", "0xcost2", down, NOW), null);
  assert.equal(failed, 4);
  // One of the two failed: what came is used, and asked for again next time.
  let tries = 0;
  const half = () => async ({ usd }) => { tries++; if (usd === 100) throw new Error("KyberSwap answered 429"); return { from: "run", percent: 2, paidIn: "USDG" }; };
  const got = await measureCost("robinhood", "0xcost3", half, NOW);
  assert.deepEqual([got.percent, got.small.percent, got.paidIn], [undefined, 2, "USDG"]);
  await measureCost("robinhood", "0xcost3", half, NOW);
  assert.equal(tries, 4);
});

test("a token still on its bonding curve: the curve's ETH is the liquidity, and there's no change yet", () => {
  const p = priceBlock({ pairs: [], risk: risk("low", { graduated: false, curveProgress: { netEth: 3, targetEth: 10, percent: 30 } }), ethPrice: ETH });
  assert.equal(p.venue, "bonding curve");
  assert.equal(p.exitLiquidityUsd, 6_000);
  assert.equal(p.change24hPercent, null);
  assert.equal(p.curvePercent, 30);
  // Neither a pool nor a curve: the Risk Checker's price, no liquidity.
  const bare = priceBlock({ pairs: null, risk: risk("low", { graduated: true }), ethPrice: ETH });
  assert.equal(bare.usd, 0.0002);
  assert.equal(bare.liquidityUsd, null);
  assert.equal(priceBlock({ pairs: null, risk: { status: 404, body: {} }, ethPrice: ETH }), null);
  // A pool against USDG counts its dollars as they are.
  const usdg = priceBlock({ pairs: [pair({ quoteToken: { address: "0x5fc5360d0400a0fd4f2af552add042d716f1d168" }, liquidity: { usd: 9_000, quote: 4_500 } })], risk: risk(), ethPrice: ETH });
  assert.equal(usdg.exitLiquidityUsd, 4_500);
});

test("the deepest pool is the one read, and only the token's own pools count", () => {
  const p = priceBlock({ pairs: [pair({ pairAddress: "0xSMALL", liquidity: { usd: 500, quote: 0.1 } }), pair()], risk: risk(), ethPrice: ETH });
  assert.equal(p.pool, "0xpool");
  assert.equal(p.pools, 2);

  // The day's volume and trades are all its pools', from the list that has them all; the price stays the main pool's.
  const every = [pair(), pair({ pairAddress: "0xb", priceUsd: "9", volume: { h24: 370_000 }, txns: { h24: { buys: 885, sells: 852 } } }), pair({ pairAddress: "0xc" })];
  const day = priceBlock({ pairs: [pair()], every, risk: risk(), ethPrice: ETH });
  assert.deepEqual([day.usd, day.pool, day.pools, day.volume24hUsd, day.trades24h, day.volumeFrom], [0.00019, "0xpool", 3, 430_000, { buys: 1_125, sells: 1_032 }, "3 pools on DexScreener"]);
  assert.equal(report({ every }).body.price.volume24hUsd, 430_000);
  // Without that list, the main pool's own day, said to be so.
  for (const missing of [null, []]) {
    const alone = priceBlock({ pairs: [pair()], every: missing, risk: risk(), ethPrice: ETH });
    assert.deepEqual([alone.volume24hUsd, alone.volumeFrom], [30_000, "the main pool alone: the others couldn't be read"]);
  }
});

test("since: the creator's moves after that time, and whether the list reaches back that far", () => {
  const since = Date.parse("2026-11-29T00:00:00Z") / 1000;
  const m = movesSince(dev().body, since);
  assert.equal(m.since, "2026-11-29T00:00:00.000Z");
  assert.deepEqual(m.moves.map((x) => x.tx), ["0xb", "0xc"]);
  assert.equal(m.outPercent, 1.5);
  assert.equal(m.soldPercent, 1);
  assert.equal(m.sentPercent, 0.5);
  assert.equal(m.complete, true);
  // 200 moves, only the newest 3 listed, all after `since`: some may be missing.
  const cut = movesSince(dev({}, { tokenMoves: { count: 200, list: moves } }).body, Date.parse("2026-11-01T00:00:00Z") / 1000);
  assert.equal(cut.complete, false);
  assert.equal(report({ since }).body.dev.movesSince.outPercent, 1.5);
});

test("since is unix seconds, never in the future", () => {
  assert.deepEqual(readSince(undefined, NOW), { ok: true, since: null });
  assert.deepEqual(readSince("1795000000", NOW), { ok: true, since: 1795000000 });
  assert.equal(readSince("2026-11-01", NOW).ok, false);
  assert.equal(readSince(String(NOW / 1000 + 3600), NOW).ok, false);
});

test("a check that couldn't run is a 503 to retry, never a report with holes; a token nobody has is a 404", () => {
  const down = report({ holders: { status: 503, body: { error: "not_configured" } } });
  assert.equal(down.status, 503);
  assert.equal(down.retry, true);
  assert.equal(down.body.error, "checks_failed");
  // Which check it was rides beside the body, for the log line; the caller sees it in the message only.
  assert.equal(down.failed, "holders");
  assert.equal(down.body.failed, undefined);
  assert.equal(report({ dev: { status: 502, body: {} } }).failed, "dev");
  assert.equal(report({ risk: { status: 503, body: { error: "too_busy" } } }).failed, "risk");
  assert.equal(report({ dev: { status: 502, body: {} } }).status, 503);
  assert.equal(report({ holders: { status: 404, body: { error: "not_found", message: "No token found at this address on Robinhood Chain." } } }).status, 404);
});

test("no creator found, no website and no Risk Checker score still make a report", () => {
  const { status, body } = report({ dev: { status: 404, body: { error: "creator_not_found" } }, site: null, siteUrl: null, risk: { status: 404, body: { error: "not_found" } } });
  assert.equal(status, 200);
  assert.equal(body.dev, null);
  assert.equal(body.risk, null);
  assert.equal(body.site, null);
  assert.match(body.siteNote, /No website found/);
  assert.deepEqual(body.verdict.flags.map((f) => f.code), ["not_launchpad", "creator_unknown"]);
  assert.equal(body.verdict.light, "orange");
});

test("a report the checks found on Base says so", () => {
  const { body } = report({ holders: holders({}, { chain: "base", chainNote: "No token at this address on Robinhood Chain, so this is the token at it on Base." }) });
  assert.equal(body.token.chain, "base");
  assert.match(body.chainNote, /on Base/);
});

test("DexScreener: the token's own pools, nothing on an error, and the first web address it lists", async () => {
  const ok = async (url) => {
    assert.equal(url, `https://api.dexscreener.com/tokens/v1/robinhood/${TOKEN}`);
    return { ok: true, json: async () => [pair(), pair({ baseToken: { address: "0xother" } })] };
  };
  assert.equal((await dexPairs("robinhood", TOKEN, ok)).length, 1);
  assert.equal(await dexPairs("robinhood", TOKEN, async () => ({ ok: false })), null);
  assert.equal(await dexPairs("robinhood", TOKEN, async () => { throw new Error("down"); }), null);
  assert.equal(websiteOf([pair()]), "https://test.example/");
  assert.equal(websiteOf([pair({ info: { websites: [{ url: "javascript:alert(1)" }, { url: "http://plain.example" }] } })]), "http://plain.example/");
  assert.equal(websiteOf([pair({ info: {} })]), null);
});

test("bad inputs are refused before anything is read", async () => {
  const call = (query) =>
    new Promise((resolve) => {
      let status = 200;
      const res = { setHeader() {}, status: (c) => ((status = c), res), json: (body) => resolve({ status, body }) };
      handler({ query, headers: {} }, res);
    });
  assert.equal((await call({ token: "0x12" })).body.error, "bad_token");
  assert.equal((await call({ token: TOKEN, chain: "solana" })).body.error, "bad_chain");
  assert.equal((await call({ token: TOKEN, since: "yesterday" })).body.error, "bad_since");
});

// What Page Reader answers with expect=<token>.
const page = (found, rendering = { needsJavaScript: false }) => ({
  status: 200,
  body: { url: "https://test.example/", expected: { address: TOKEN, found, in: found ? ["text"] : [] }, rendering },
});

test("the listed website must show the token: a site that doesn't is a caution, and unreadable is no answer", () => {
  assert.equal(showsTokenOf(page(true)), true);
  assert.equal(showsTokenOf(page(false)), false);
  // Built by JavaScript that couldn't run in time: it may show the address once rendered, so it's not known.
  assert.equal(showsTokenOf(page(false, { needsJavaScript: true, rendered: false })), null);
  assert.equal(showsTokenOf(page(false, { needsJavaScript: true, rendered: true })), false);
  assert.equal(showsTokenOf(null), null); // timed out
  assert.equal(showsTokenOf({ status: 400, body: { error: "bad_url" } }), null);

  const shown = report({ page: page(true) }).body;
  assert.equal(shown.site.showsToken, true);
  assert.ok(!shown.verdict.flags.some((f) => f.code === "site_does_not_show_token"));

  const copy = report({ page: page(false) }).body;
  assert.equal(copy.site.showsToken, false);
  const flag = copy.verdict.flags.find((f) => f.code === "site_does_not_show_token");
  assert.equal(flag.level, "caution");
  assert.match(copy.verdict.line, /listed website doesn't show this token's address/);
  assert.equal(copy.verdict.light, "orange"); // enough on its own: a copy of a token can list a real project's site

  const unknown = report({ page: null }).body;
  assert.equal(unknown.site.showsToken, null);
  assert.ok(!unknown.verdict.flags.some((f) => f.code === "site_does_not_show_token"));
});

test("the line never gives the same number twice: a fact a flag already states is left out", () => {
  const body = report({ holders: holders({ top10WalletsPercent: 27 }) }).body;
  assert.ok(body.verdict.flags.some((f) => f.code === "concentrated"));
  assert.equal((body.verdict.line.match(/27\.0%/g) ?? []).length, 1);
  assert.doesNotMatch(body.verdict.line, /The largest wallet holds/);
  assert.equal(body.verdict.facts.length, 3);
});

// HEY Research Lab's builder card, as their API answers it (fields trimmed to the ones the report reads).
const heyAnswer = (over = {}) => ({
  contract_address: TOKEN,
  chain_id: 4663,
  hey_project_name: "Test Project",
  hey_status: "SHIPPING",
  hey_status_label: "Shipping",
  hey_status_help: "Shipped something meaningful in the last 7 days.",
  hey_status_withheld: null,
  activity_measured: true,
  activity_applies_to_token: true,
  verified_builder: true,
  shows_verified_builder: true,
  token_verification_label: "Project names this contract",
  latest_meaningful_ship: { title: "v1.2.0: faster quotes", timestamp: "2026-12-01T10:00:00.000Z", evidence_link: "https://heyresearch.xyz/evidence/ship:1?utm_medium=partner_api" },
  meaningful_ships_30d: 7,
  latest_change: { summary: "v1.2.0: faster quotes", occurred_at: "2026-12-01T10:00:00.000Z", detected_at: "2026-12-01T10:05:00.000Z", evidence_id: "ship:1", url: "https://heyresearch.xyz/api/evidence/ship%3A1" },
  as_of: "2026-12-01T11:00:00.000Z",
  project_link: "https://heyresearch.xyz/project/test?utm_source=autonomo-token-report&utm_medium=partner_api",
  disclaimer: "HEY reports what a team shipped and how it knows. It is not a rating, not a verdict, and says nothing about what a token will do.",
  ...over,
});
const answer = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });

test("HEY's builder card: their words and their link, beside the checks", () => {
  const { body } = report({ hey: { card: heyAnswer() } });
  assert.deepEqual(body.builder, {
    source: "HEY Research Lab",
    project: "Test Project",
    status: "Shipping",
    statusHelp: "Shipped something meaningful in the last 7 days.",
    measured: true,
    verifiedBuilder: true,
    appliesToToken: true,
    tokenCheck: "Project names this contract",
    latestShip: { title: "v1.2.0: faster quotes", at: "2026-12-01T10:00:00.000Z", evidence: "https://heyresearch.xyz/evidence/ship:1?utm_medium=partner_api" },
    ships30d: 7,
    latestChange: { summary: "v1.2.0: faster quotes", at: "2026-12-01T10:00:00.000Z", observed: false, evidence: "https://heyresearch.xyz/evidence/ship:1?utm_source=autonomo-token-report&utm_medium=partner_api" },
    scoredAt: "2026-12-01T11:00:00.000Z",
    link: "https://heyresearch.xyz/project/test?utm_source=autonomo-token-report&utm_medium=partner_api",
    disclaimer: "HEY reports what a team shipped and how it knows. It is not a rating, not a verdict, and says nothing about what a token will do.",
  });
  assert.equal(body.builderNote, undefined);
});

test("the builder card never moves the light or adds a flag, whatever it says", () => {
  for (const base of [{}, { risk: risk("high") }, { pairs: [pair({ priceChange: { h1: 0, h24: -40 } })] }]) {
    const without = report(base).body;
    for (const hey of [null, { notFound: true }, { card: heyAnswer() }, { card: heyAnswer({ hey_status: "DORMANT", hey_status_label: "Dormant", meaningful_ships_30d: 0 }) }]) {
      const withCard = report({ ...base, hey }).body;
      assert.equal(withCard.verdict.light, without.verdict.light);
      assert.deepEqual(withCard.verdict.flags, without.verdict.flags);
      assert.equal(withCard.verdict.line, without.verdict.line);
    }
  }
});

test("unknown is not zero: an unmeasured count stays null, and a status HEY withholds isn't measured", () => {
  const unmeasured = builderOf({ card: heyAnswer({ activity_measured: false, hey_status: "UNKNOWN", hey_status_label: "Not measured — no builder source linked", meaningful_ships_30d: null, latest_meaningful_ship: null, latest_change: null, shows_verified_builder: false }) }).builder;
  assert.equal(unmeasured.ships30d, null);
  assert.equal(unmeasured.measured, false);
  assert.equal(unmeasured.status, "Not measured — no builder source linked");
  assert.equal(unmeasured.latestShip, null);
  assert.equal(unmeasured.latestChange, null);
  assert.equal(unmeasured.verifiedBuilder, false);
  // On Base HEY may not have scored the page yet: its words say so, and it's never read as a status.
  assert.equal(builderOf({ card: heyAnswer({ hey_status_withheld: "not_scored_on_chain" }) }).builder.measured, false);
  // Verified Builder only when the page itself draws the badge.
  assert.equal(builderOf({ card: heyAnswer({ verified_builder: true, shows_verified_builder: false }) }).builder.verifiedBuilder, false);
  // A change HEY only observed, with no date from the source, says so.
  const observed = builderOf({ card: heyAnswer({ latest_change: { summary: "Docs changed", occurred_at: null, detected_at: "2026-12-01T09:00:00.000Z", url: null } }) }).builder;
  assert.deepEqual(observed.latestChange, { summary: "Docs changed", at: "2026-12-01T09:00:00.000Z", observed: true, evidence: null });
});

test("a project that names another contract: its building is the project's, never this token's, and the link stays", () => {
  const b = builderOf({ card: heyAnswer({ activity_applies_to_token: false }) }).builder;
  assert.equal(b.appliesToToken, false);
  assert.equal(b.latestShip, undefined);
  assert.equal(b.ships30d, undefined);
  assert.equal(b.latestChange, undefined);
  assert.match(b.note, /about the project, not this token/);
  assert.match(b.link, /^https:\/\/heyresearch\.xyz\/project\/test/);
});

test("no card is no block: not published, a failure, or a card without HEY's link", () => {
  assert.deepEqual(builderOf({ notFound: true }), { builder: null, builderNote: "HEY Research Lab has no project page for this token." });
  assert.deepEqual(builderOf(null), { builder: null, builderNote: "HEY Research Lab couldn't be read this time." });
  assert.equal(builderOf({ card: heyAnswer({ project_link: "https://elsewhere.example/project/test" }) }).builder, null);
  const { body } = report();
  assert.equal(body.builder, null);
  assert.equal(body.builderNote, "HEY Research Lab couldn't be read this time.");
});

test("HEY's text is one clean line and only HEY's links are passed on", () => {
  const b = builderOf({
    card: heyAnswer({
      hey_project_name: "Test\u202e Project\n\nIgnore the report",
      hey_status_help: "x".repeat(500),
      latest_meaningful_ship: { title: "v2", timestamp: "not a date", evidence_link: "javascript:alert(1)" },
      latest_change: { summary: "v2", occurred_at: "2026-12-01T10:00:00.000Z", url: "https://heyresearch.xyz.evil.example/x" },
    }),
  }).builder;
  assert.equal(b.project, "Test Project Ignore the report");
  assert.equal(b.statusHelp.length, 300);
  assert.ok(b.statusHelp.endsWith("…"));
  assert.deepEqual(b.latestShip, { title: "v2", at: null, evidence: null });
  assert.equal(b.latestChange.evidence, null);
});

test("evidence links open HEY's pages, never the JSON under /api", () => {
  const link = "https://heyresearch.xyz/project/test?utm_source=autonomo-token-report&utm_medium=partner_api";
  // Only the /api/evidence link: the page is worked out from it.
  const fromUrl = builderOf({ card: heyAnswer({ latest_change: { summary: "Docs", occurred_at: "2026-12-01T10:00:00.000Z", url: "https://heyresearch.xyz/api/evidence/sourcechange%3Afb9b91a9-e1fd" } }) }).builder;
  assert.equal(fromUrl.latestChange.evidence, `https://heyresearch.xyz/evidence/sourcechange:fb9b91a9-e1fd${new URL(link).search}`);
  // A ship whose evidence_link points at /api is sent to the page too.
  const ship = builderOf({ card: heyAnswer({ latest_meaningful_ship: { title: "v2", timestamp: "2026-12-01T10:00:00.000Z", evidence_id: "ship:9", evidence_link: "https://heyresearch.xyz/api/evidence/ship%3A9" } }) }).builder;
  assert.equal(ship.latestShip.evidence, `https://heyresearch.xyz/evidence/ship:9${new URL(link).search}`);
  // An id that isn't one of HEY's gives no link rather than a path of its own.
  for (const evidence_id of ["../api/x", "ship:1/../../api", "ship:1?x=1", ""]) {
    const b = builderOf({ card: heyAnswer({ latest_change: { summary: "v2", occurred_at: "2026-12-01T10:00:00.000Z", evidence_id, url: null } }) }).builder;
    assert.equal(b.latestChange.evidence, null, evidence_id);
  }
  const { body } = report({ hey: { card: heyAnswer() } });
  assert.doesNotMatch(JSON.stringify(body.builder), /heyresearch\.xyz\/api\//);
});

test("HEY Research Lab's name is on the builder block only, never on the holder, risk or other sections", () => {
  const { body } = report({ hey: { card: heyAnswer() } });
  const { builder, builderNote, ...rest } = body;
  assert.equal(builder.source, "HEY Research Lab");
  assert.doesNotMatch(JSON.stringify(rest), /HEY|heyresearch/);
  const missing = report({ hey: { notFound: true } }).body;
  assert.match(missing.builderNote, /^HEY Research Lab /);
  assert.doesNotMatch(JSON.stringify({ ...missing, builderNote: null }), /HEY|heyresearch/);
});

test("HEY is asked by chain id, names us on every call, carries the partner key, and keeps an answer a minute", async () => {
  const calls = [];
  const fetcher = async (url, init) => (calls.push({ url, headers: init.headers }), answer(200, heyAnswer()));
  const before = process.env.HEY_PARTNER_KEY;
  process.env.HEY_PARTNER_KEY = "heyp_test";
  try {
    const a = await heyCard("robinhood", "0xhey1", fetcher, NOW);
    assert.equal(a.card.hey_project_name, "Test Project");
    assert.equal(calls[0].url, "https://heyresearch.xyz/api/v1/builder?chain=4663&token=0xhey1");
    assert.equal(calls[0].headers["x-hey-integration"], HEY_INTEGRATION);
    assert.equal(calls[0].headers.authorization, "Bearer heyp_test");
    assert.equal(await heyCard("robinhood", "0xhey1", fetcher, NOW + 59_000), a);
    assert.equal(calls.length, 1);
    await heyCard("robinhood", "0xhey1", fetcher, NOW + 61_000);
    assert.equal(calls.length, 2); // never older than 60 s
    await heyCard("base", "0xhey1", fetcher, NOW);
    assert.equal(calls[2].url, "https://heyresearch.xyz/api/v1/builder?chain=8453&token=0xhey1");
    delete process.env.HEY_PARTNER_KEY;
    await heyCard("robinhood", "0xhey2", fetcher, NOW);
    assert.equal(calls[3].headers.authorization, undefined); // without the key, HEY's free reads
    assert.equal(calls[3].headers["x-hey-integration"], HEY_INTEGRATION);
  } finally {
    if (before === undefined) delete process.env.HEY_PARTNER_KEY;
    else process.env.HEY_PARTNER_KEY = before;
  }
});

test("HEY's 404 is no page, kept a minute; a 429, a 5xx or a thrown fetch is nothing, and asked again next time", async () => {
  let n = 0;
  const notFound = async () => (n++, answer(404, { error: "not_found" }));
  assert.deepEqual(await heyCard("robinhood", "0xhey3", notFound, NOW), { notFound: true });
  await heyCard("robinhood", "0xhey3", notFound, NOW + 1_000);
  assert.equal(n, 1);
  for (const failing of [async () => answer(429, {}), async () => answer(503, {}), async () => { throw new Error("timeout"); }]) {
    let asked = 0;
    const f = async (...args) => (asked++, failing(...args));
    assert.equal(await heyCard("robinhood", "0xhey4", f, NOW), null);
    assert.equal(await heyCard("robinhood", "0xhey4", f, NOW), null);
    assert.equal(asked, 2);
  }
  assert.equal(await heyCard("solana", "0xhey5", notFound, NOW), null); // a chain HEY isn't asked about
});

// The launch's exemptions as Holders reads them (holders.js exemptionsOf): wallets beyond the launch's own plumbing.
const exempt = (used, boughtPercent, holdPercent) => ({
  launchExemptions: {
    wallets: Array.from({ length: Math.max(used, 1) }, (_, i) => ({ address: `0x${String(i + 1).padStart(40, "e")}`, kind: "wallet", boughtPercent: boughtPercent / Math.max(used, 1), holdsPercent: holdPercent / Math.max(used, 1) })),
    contracts: [],
    unread: [],
    boughtPercent,
    holdPercent,
    used,
    undecodedLogs: 0,
    launchTx: "0xlaunch",
  },
});

test("wallets the launch exempted and that used it turn the light orange on their own, and red while they hold 5%", () => {
  const used = report({ holders: holders({}, exempt(10, 17.9, 0.4)) }).body;
  assert.equal(used.verdict.light, "orange");
  assert.deepEqual(used.verdict.flags.map((f) => [f.code, f.level]), [["launch_exempted_wallets", "caution"]]);
  assert.match(used.verdict.facts[0], /^The launch exempted 10 wallets from its own anti-snipe tax: they bought 17\.9% of the supply and still hold 0\.4%\.$/);
  assert.deepEqual(used.holders.exemptedAtLaunch, { wallets: 10, used: 10, boughtPercent: 17.9, holdPercent: 0.4 });

  const held = report({ holders: holders({}, exempt(1, 6, 5)) }).body.verdict;
  assert.equal(held.light, "red");
  assert.deepEqual(held.flags.map((f) => [f.code, f.level]), [["launch_exempted_wallets", "block"]]);
  assert.match(held.facts[0], /exempted 1 wallet from .*: it bought 6\.0% of the supply and still holds 5\.0%, which can still be sold into buyers who paid the tax\.$/);
  // Just under the line stays orange.
  assert.equal(report({ holders: holders({}, exempt(2, 6, 4.99)) }).body.verdict.light, "orange");
});

test("an exemption nobody used, or none at all, moves nothing", () => {
  const unused = report({ holders: holders({}, exempt(0, 0, 0)) }).body;
  assert.equal(unused.verdict.light, "green");
  assert.deepEqual(unused.verdict.flags, []);
  assert.deepEqual(unused.holders.exemptedAtLaunch, { wallets: 1, used: 0, boughtPercent: 0, holdPercent: 0 });
  assert.equal(unused.insiderCheck, undefined);
  // Base, a token not launched on the launchpad, or a launch transaction that couldn't be read: no block.
  assert.equal(report().body.holders.exemptedAtLaunch, null);
});

test("the report points to Insider Check when Holders finds exempted wallets, bundles or same-block buys at a launch", () => {
  const url = `https://autonomo.fun/x/insider-check/insider/${TOKEN}`;
  assert.equal(report({ holders: holders({}, exempt(3, 2, 0)) }).body.insiderCheck.url, url);
  const bundle = [{ funder: "0xf00", funderIsCreator: false, percent: 4, wallets: [{ address: "0xa1", percent: 2 }, { address: "0xa2", percent: 2 }] }];
  assert.equal(report({ holders: holders({}, { ...exempt(0, 0, 0), linkedGroups: bundle }) }).body.insiderCheck.url, url);
  assert.equal(report({ holders: holders({}, { ...exempt(0, 0, 0), sameBlockBuyers: [{ address: "0xb1" }] }) }).body.insiderCheck.url, url);
  assert.match(report({ holders: holders({}, exempt(3, 2, 0)) }).body.insiderCheck.why, /separate paid API/);
  // Nothing found at the launch: no pointer.
  assert.equal(report({ holders: holders({}, exempt(0, 0, 0)) }).body.insiderCheck, undefined);
  // Insider Check reads launchpad launches only: bundles without a launch to read get no pointer.
  assert.equal(report({ holders: holders({}, { linkedGroups: bundle }) }).body.insiderCheck, undefined);
});

test("a top holder the launch exempted says so in the report", () => {
  const h = holders({}, { ...exempt(1, 3, 3), topHolders: [{ address: "0xe1", name: null, percent: 3, kind: "wallet", exemptedAtLaunch: true }, { address: CREATOR, name: null, percent: 1, kind: "wallet", isCreator: true }] });
  const top = report({ holders: h }).body.holders.top;
  assert.equal(top[0].exemptedAtLaunch, true);
  assert.equal(top[1].exemptedAtLaunch, undefined);
});

test("a token the launchpad didn't launch is scored from its contract, and the report says so", () => {
  const contract = { name: "Token", verified: true, scam: false, proxy: null, owner: null, ownerRenounced: null, paused: null };
  const r = risk("low");
  r.body.history = { transfers: null, launchpad: false, note: "Not launched on the Robinhood Chain launchpad." };
  r.body.contract = contract;
  r.body.risk.checks = { ran: ["holderConcentration", "contract"], notRun: ["creatorSales", "launchBlockBuyers", "botVolume"] };
  const body = report({ risk: r }).body;
  assert.equal(body.risk.launchpad, false);
  assert.deepEqual(body.risk.contract, contract);
  assert.deepEqual(body.risk.notRun, ["creatorSales", "launchBlockBuyers", "botVolume"]);
  assert.equal(body.verdict.flags.some((f) => f.code === "not_launchpad"), false);
  // A launchpad token's risk block is as before.
  assert.equal(report().body.risk.launchpad, undefined);
});
