// Offline tests for Token Report (api/report.js): no network. The four checks' answers, DexScreener's pools and the
// ETH price are handed in as they would come back.
// Run from official-apis/tools: node --test test/

import assert from "node:assert/strict";
import { test } from "node:test";
import handler, { buildReport, dexPairs, movesSince, priceBlock, readSince, showsTokenOf, websiteOf } from "../api/report.js";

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
    risk: { level, score: 1, flags: [{ severity: "info", text: "No major red flags in holder or trading data" }] },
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

test("the light follows Safe Swap's thresholds: any block is red, two cautions orange, one caution green", () => {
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
  assert.equal(copy.verdict.light, "green"); // one caution alone, as in Safe Swap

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
