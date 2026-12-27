// Offline tests for trades paid in Stock Tokens in the Smart Money index: who made them (api/_smtrades.js), what they were
// worth (api/_smstocks.js), what an unpriced one does to gains (api/_smstore.js), and what Trader Profile and Buyers &
// Sellers say about them. The database is a real Postgres in memory (PGlite); nothing reads the network.
// Run from the repo root: node --test official-apis/tools/test/smstocks.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeAbiParameters, encodeFunctionResult, pad, parseAbi, toHex } from "viem";
import { CURVE_BUY, CURVE_SELL } from "../api/_chart.js";
import { buyersAndSellers } from "../api/_smbuyers.js";
import { currenciesOf, pageWrites, tradesOfPage } from "../api/_smindex.js";
import { traderProfile } from "../api/_smprofile.js";
import { STOCK_FEEDS } from "../api/_stockfeeds.js";
import { FRESH_SECONDS, loadStocks, POINTS, readReferences, REFERENCE_SECONDS, refreshReferences, stockPriceAt, valueTrades, writeStocks } from "../api/_smstocks.js";
import { applyTrade, emptyPosition, ensureSmSchema, knownV4Pools, knownVenues, resetSmSchemaFlag, setSmState, writeVenues } from "../api/_smstore.js";
import { tradesOfTx, USER_OP } from "../api/_smtrades.js";
import { emptyDb } from "./pg.mjs";

const PM = "0x8366a39cc670b4001a1121b8f6a443a643e40951";
const USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";
const EP = "0x0000000071727de22e5e9d8baf0edac6f37da032";
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const SWAP = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f";
const who = (n) => `0x${n.toString(16).padStart(40, "0")}`;
const [ROUTER, ALICE, BOB, ACCOUNT, TOKEN, OTHER, CURVE, ODD] = [0xe5, 0xa1, 0xb2, 0xaa, 0xc3, 0xc4, 0xd7, 0xdd].map(who);
const [SPCX, GLD] = [0x51, 0x52].map(who); // made up: no Chainlink feed under these addresses
const [POOL_A, POOL_B] = ["11", "22"].map((x) => "0x" + x.repeat(32));
const TX = "0x" + "ab".repeat(32);
const E18 = 10n ** 18n;
const DAY = 1_796_515_200; // 2026-12-06 00:00 UTC

const word = (n) => toHex(BigInt.asUintN(256, BigInt(n)), { size: 32 }).slice(2);
let index = 0;
const at = (l) => ({ ...l, transactionHash: TX, blockNumber: "0x64", logIndex: index++ });
const moved = (token, from, to, amount) => at({ address: token, topics: [TRANSFER, pad(from), pad(to)], data: `0x${word(amount)}` });
const swapped = (a0, a1, pool = POOL_A) => at({ address: PM, topics: [SWAP, pool, pad(ROUTER)], data: `0x${word(a0)}${word(a1)}${word(1)}${word(1)}${word(0)}${word(0)}` });
const userOp = (account) => at({ address: EP, topics: [USER_OP, "0x" + "99".repeat(32), pad(account), pad(who(0))], data: `0x${word(0)}${word(1)}${word(0)}${word(0)}` });
const curveEvent = (buy, recipient, quote, tokens) =>
  at({ address: CURVE, topics: [buy ? CURVE_BUY : CURVE_SELL, pad(ROUTER), pad(recipient)], data: `0x${(buy ? [quote, tokens] : [tokens, quote]).map(word).join("")}${word(0)}${word(0)}` });

const stock = (over = {}) => ({ address: SPCX, symbol: "SPCX", decimals: 18, points: [], ref: { usd: 150, t: DAY, source: "chainlink" }, changed: false, ...over });
const stocksOf = (...list) => new Map(list.map((s) => [s.address, s]));
const STOCKS = stocksOf(stock(), stock({ address: GLD, symbol: "GLD" }));

async function memoryDb() {
  resetSmSchemaFlag();
  const db = await emptyDb();
  await ensureSmSchema(db);
  return db;
}

// ---------------------------------------------------------------- who traded

test("a pool against a Stock Token: a buy and a sell, with their wallet", () => {
  // SPCX is currency0: Alice pays 2, and 500 of the token come out through the router.
  const buy = [moved(SPCX, ALICE, PM, 2n * E18), swapped(-2n * E18, 500n * E18), moved(TOKEN, PM, ROUTER, 500n * E18), moved(TOKEN, ROUTER, ALICE, 500n * E18)];
  const [b] = tradesOfTx(buy, { stocks: STOCKS }).trades;
  assert.deepEqual([b.side, b.token, b.tokenAmount, b.quote, b.quoteAmount, b.wallet, b.via], ["buy", TOKEN, 500n * E18, SPCX, 2n * E18, ALICE, "flow"]);
  const sell = [moved(TOKEN, BOB, PM, 500n * E18), swapped(3n * E18, -500n * E18), moved(SPCX, PM, BOB, 3n * E18)];
  const [s] = tradesOfTx(sell, { stocks: STOCKS }).trades;
  assert.deepEqual([s.side, s.token, s.quote, s.quoteAmount, s.wallet], ["sell", TOKEN, SPCX, 3n * E18, BOB]);
  assert.deepEqual(tradesOfTx(buy).trades, [], "a token that isn't on Robinhood's list pays for nothing");
});

test("two Stock Tokens against each other aren't a token trade; one against USDG is a trade of the Stock Token", () => {
  assert.deepEqual(tradesOfTx([moved(SPCX, ALICE, PM, E18), swapped(-E18, 2n * E18), moved(GLD, PM, ALICE, 2n * E18)], { stocks: STOCKS }).trades, []);
  const [t] = tradesOfTx([moved(USDG, ALICE, PM, 150_000_000n), swapped(E18, -150_000_000n), moved(SPCX, PM, ALICE, E18)], { stocks: STOCKS }).trades;
  assert.deepEqual([t.token, t.side, t.quote, t.wallet], [SPCX, "buy", "usdg", ALICE]);
});

test("a curve paired with a Stock Token is read; one paired with an unknown token isn't", () => {
  const logs = [moved(SPCX, ALICE, CURVE, E18), curveEvent(true, ALICE, E18, 700n * E18), moved(TOKEN, CURVE, ALICE, 700n * E18)];
  const [t] = tradesOfTx(logs, { curves: new Map([[CURVE, { token: TOKEN, quote: SPCX }]]), stocks: STOCKS }).trades;
  assert.deepEqual([t.venue, t.side, t.quote, t.quoteAmount, t.wallet], ["curve", "buy", SPCX, E18, ALICE]);
  assert.deepEqual(tradesOfTx(logs, { curves: new Map([[CURVE, { token: TOKEN, quote: ODD }]]), stocks: STOCKS }).trades, []);
});

test("a Stock Token bought only to pay for the next step isn't the wallet's own trade", () => {
  const curves = new Map([[CURVE, { token: TOKEN, quote: SPCX }]]);
  // USDG -> SPCX in a pool, then SPCX -> TOKEN on the curve.
  const route = (op, last) => [
    ...(op ? [userOp(ACCOUNT)] : []),
    moved(USDG, last, PM, 150_000_000n), swapped(E18, -150_000_000n), moved(SPCX, PM, ROUTER, E18), moved(SPCX, ROUTER, CURVE, E18),
    curveEvent(true, last, E18, 700n * E18), moved(TOKEN, CURVE, last, 700n * E18),
  ];
  for (const [op, wallet] of [[false, ALICE], [true, ACCOUNT]]) {
    const { trades } = tradesOfTx(route(op, wallet), { curves, stocks: STOCKS });
    assert.deepEqual(trades.map((t) => [t.token, t.quote, t.wallet]), [[SPCX, "usdg", null], [TOKEN, SPCX, wallet]], op ? "ERC-4337" : "plain");
  }
  // An account that keeps the Stock Token did buy it.
  const kept = [userOp(ACCOUNT), moved(USDG, ACCOUNT, PM, 150_000_000n), swapped(E18, -150_000_000n), moved(SPCX, PM, ACCOUNT, E18)];
  assert.equal(tradesOfTx(kept, { curves, stocks: STOCKS }).trades[0].wallet, ACCOUNT);
});

// ---------------------------------------------------------------- the price

test("the price is the middle of the last pool trades, near the reference and within the hour", () => {
  const t = DAY + 1000;
  const p = (usd, ago = 60) => ({ usd, t: t - ago });
  assert.equal(stockPriceAt(stock({ points: [p(151), p(149), p(152)] }), t), 151);
  assert.equal(stockPriceAt(stock({ points: [p(150), p(152)] }), t), 151, "two: halfway");
  assert.equal(stockPriceAt(stock({ points: [p(1_500), p(1_500), p(1_500), p(151)] }), t), 151, "someone's own pool at ten times the price is left out");
  assert.equal(stockPriceAt(stock({ points: [p(151, -10)] }), t), 150, "a later trade says nothing about this one");
  assert.equal(stockPriceAt(stock({ points: [p(160, FRESH_SECONDS + 1)] }), t), 150, "too old: the reference");
  assert.equal(stockPriceAt(stock(), t), 150);
  assert.equal(stockPriceAt(stock({ ref: null, points: [p(151)] }), t), null, "nothing to check the pool against: no price");
  assert.equal(stockPriceAt(undefined, t), null);
});

test("catching up, when the reference is of another hour: only the pool can price, with more room", () => {
  const t = DAY - 2 * 86_400;
  assert.equal(stockPriceAt(stock(), t), null, "today's reference isn't the price two days ago");
  assert.equal(stockPriceAt(stock({ points: [{ usd: 125, t: t - 60 }] }), t), 125);
  assert.equal(stockPriceAt(stock({ points: [{ usd: 60, t: t - 60 }] }), t), null);
});

test("values, in block order: a Stock Token's own trade prices the ones after it", () => {
  const row = (over) => ({ tx: TX, block: 100, index: 0, token: TOKEN, tokenAmount: 100n * E18, quote: "eth", quoteAmount: E18, side: "buy", ...over });
  const stocks = stocksOf(stock());
  const rows = [
    row({ block: 102, index: 1, quote: SPCX, quoteAmount: 2n * E18 }),
    row({ block: 100, quote: SPCX, quoteAmount: 2n * E18 }),
    row({ block: 101, token: SPCX, tokenAmount: E18, quote: "usdg", quoteAmount: 155_000_000n }),
    row({ block: 101, index: 1, token: SPCX, tokenAmount: E18 / 1000n, quote: "usdg", quoteAmount: 140_000n }), // 14 cents: too small to count
    row({ block: 103 }),
    row({ block: 104, quote: GLD }),
  ];
  const got = valueTrades(rows, { stocks, timer: (b) => DAY + b, ethAt: () => 1550 });
  assert.deepEqual(got.map((t) => [t.block, t.usd, t.eth]), [[100, 300, 300 / 1550], [101, 155, 0.1], [101, 0.14, 0.14 / 1550], [102, 310, 0.2], [103, 1550, 1], [104, null, null]]);
  assert.deepEqual(stocks.get(SPCX).points, [{ t: DAY + 101, usd: 155 }]);
  for (let i = 0; i < 9; i++) valueTrades([rows[2]], { stocks, timer: () => DAY, ethAt: () => 1550 });
  assert.equal(stocks.get(SPCX).points.length, POINTS);
});

test("the list and prices are kept: a run that can't read Robinhood's list still knows them", async () => {
  const db = await memoryDb();
  const list = async () => ({ byAddress: new Map([[SPCX, { address: SPCX, symbol: "SPCX", decimals: 18 }], [GLD, { address: GLD, symbol: "GLD", decimals: null }]]) });
  const first = await loadStocks(db, { list });
  assert.equal(first.get(GLD).decimals, 18);
  Object.assign(first.get(SPCX), { points: [{ t: DAY, usd: 151 }], ref: { usd: 150, t: DAY, source: "chainlink" } });
  await db.tx([writeStocks(first)]);
  const later = await loadStocks(db, { list: async () => null });
  assert.deepEqual(later.get(SPCX), { ...first.get(SPCX), changed: false });
  assert.equal(later.get(GLD).ref, null);
  assert.equal(writeStocks(later), null, "nothing changed, nothing written");
});

test("references: read when missing or older than ten minutes, and only for the tokens asked", async () => {
  const stocks = stocksOf(stock({ ref: { usd: 150, t: DAY, source: "chainlink" } }), stock({ address: GLD, ref: null }));
  const asked = [];
  const read = async (l) => (asked.push(l.map((s) => s.address)), new Map([[GLD, { usd: 330, source: "robinhood" }]]));
  await refreshReferences(stocks, [SPCX, GLD, GLD], { read, now: DAY + 60 });
  assert.deepEqual(asked, [[GLD]]);
  assert.deepEqual(stocks.get(GLD).ref, { usd: 330, t: DAY + 60, source: "robinhood" });
  await refreshReferences(stocks, [SPCX], { read, now: DAY + REFERENCE_SECONDS });
  assert.deepEqual(asked[1], [SPCX]);
  assert.equal(stocks.get(SPCX).ref.usd, 150, "one that can't be read keeps the last");
});

test("a reference comes from Chainlink where there is a feed, from Robinhood's quote where there isn't or it is silent", async () => {
  const abi = parseAbi(["struct Result { bool success; bytes returnData; }", "function aggregate3((address,bool,bytes)[]) payable returns (Result[])"]);
  const [feedStock] = Object.keys(STOCK_FEEDS).filter((a) => !STOCK_FEEDS[a].feed247);
  const now = Date.UTC(2026, 11, 23, 15); // a Wednesday, market open
  const client = (updatedAt) => ({
    call: async () => ({
      data: encodeFunctionResult({ abi, functionName: "aggregate3", result: [{ success: true, returnData: encodeAbiParameters([{ type: "uint80" }, { type: "int256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint80" }], [1n, 15_050_000_000n, 0n, BigInt(updatedAt), 1n]) }] }),
    }),
  });
  const quoted = [];
  const quote = async (s) => (quoted.push(s.address), { bid: 329, ask: 331 });
  const list = [stock({ address: feedStock }), stock({ address: GLD })];
  const got = await readReferences(list, { client: client(now / 1000 - 600), quote, now });
  assert.deepEqual([...got], [[feedStock, { usd: 150.5, source: "chainlink", stale: false, at: now / 1000 - 600 }], [GLD, { usd: 330, source: "robinhood", stale: false, at: null }]]);
  assert.deepEqual(quoted, [GLD]);
  const silent = await readReferences(list, { client: client(now / 1000 - 6 * 86_400), quote: async () => null, now });
  assert.equal(silent.size, 0, "a feed six days old and no quote: no reference");
});

// ---------------------------------------------------------------- gains

test("a trade without a dollar value never makes a gain", () => {
  const trade = (side, tokens, usd) => ({ side, tokenAmount: BigInt(tokens) * E18, usd, eth: usd === null ? null : usd / 1000, time: 1000, block: 1 });
  const p = emptyPosition(ALICE, TOKEN);
  applyTrade(p, trade("buy", 100, null));
  assert.deepEqual(applyTrade(p, trade("sell", 100, 50)), { usd: 0, eth: 0, closed: false }, "bought for an unknown price: its sale is no $50 profit");
  assert.deepEqual([p.buys, p.boughtTokens, p.soldUnboughtTokens, p.unpricedTokens], [1, 100n * E18, 0n, 0n], "bought all the same: not sold without a buy");
  applyTrade(p, trade("sell", 5, 10));
  assert.equal(p.soldUnboughtTokens, 5n * E18, "beyond all it bought");
  const q = emptyPosition(ALICE, TOKEN);
  applyTrade(q, trade("buy", 100, 40));
  assert.deepEqual(applyTrade(q, trade("sell", 100, null)), { usd: 0, eth: 0, closed: false }, "sold for an unknown price: no $40 loss either");
  assert.deepEqual([q.openTokens, q.openCostUsd, q.closedTime, q.realizedUsd], [0n, 0, null, 0]);
});

// ---------------------------------------------------------------- a page, and the answers

/** An index that has read one page: Alice buys TOKEN with SPCX on its curve and sells half; the curve was stored as
 * "other" back when such pairs weren't read. */
async function filled({ stocksSince = DAY + 3 * 86_400 } = {}) {
  const db = await memoryDb();
  await db.tx([writeVenues([{ id: CURVE, venue: "other" }, { id: ODD, venue: "none" }])]);
  const TX2 = "0x" + "cd".repeat(32);
  const logs = [
    moved(SPCX, ALICE, CURVE, 2n * E18), curveEvent(true, ALICE, 2n * E18, 1000n * E18), moved(TOKEN, CURVE, ALICE, 1000n * E18),
    ...[moved(TOKEN, ALICE, CURVE, 500n * E18), curveEvent(false, ALICE, 3n * E18 / 2n, 500n * E18), moved(SPCX, CURVE, ALICE, 3n * E18 / 2n)].map((l) => ({ ...l, transactionHash: TX2, blockNumber: "0x65" })),
  ];
  const looked = [];
  const read = {
    classify: async (list) => new Map(list.map((a) => [a, "wallet"])),
    resolveCurves: async (list) => (looked.push(...list), list.map((id) => ({ id, venue: "curve", token: TOKEN, quote: SPCX }))),
    readReferences: async (list) => new Map(list.map((s) => [s.address, { usd: 150, source: "chainlink" }])),
  };
  const time = Math.floor(Date.now() / 1000) - 600;
  const stocks = stocksOf(stock({ ref: null }));
  const { trades, venues } = await tradesOfPage(db, { logs, curves: [CURVE, ODD] }, { now: Date.now(), timer: (b) => time + b, ethAt: () => 1500, stocks, read });
  assert.deepEqual(looked, [CURVE], "the old 'other' is looked up again; a contract that is no curve isn't");
  stocks.get(SPCX).changed = true;
  await db.tx([
    writeVenues(venues), writeStocks(stocks), ...(await pageWrites(db, trades)), setSmState("indexed_since", DAY), setSmState("indexed_to", time + 200), setSmState("cursor", 101),
    ...(stocksSince ? [setSmState("stocks_since", stocksSince)] : []),
  ]);
  return { db, trades };
}
const facts = async () => new Map([[TOKEN, { symbol: "TOK", decimals: 18 }]]);
const tokenFacts = async () => ({ symbol: "TOK", decimals: 18, supply: 10_000n * E18, held: new Map([[ALICE, 500n * E18]]), latest: false });

test("a page: the trades are priced and stored, and the curve is remembered with its pair", async () => {
  const { db, trades } = await filled();
  assert.deepEqual(trades.map((t) => [t.side, t.wallet, t.kind, t.quote, t.usd]), [["buy", ALICE, "wallet", SPCX, 300], ["sell", ALICE, "wallet", SPCX, 225]]);
  assert.deepEqual((await knownVenues(db, [CURVE])).get(CURVE), { id: CURVE, venue: "curve", token: TOKEN, quote: SPCX });
  const [p] = await db.query(`select realized_usd from sm_positions`);
  assert.equal(p.realized_usd, 75, "half of a $300 cost sold for $225");
});

test("Trader Profile names the Stock Token a trade was paid in, and says since when they are read", async () => {
  const { db } = await filled();
  const { status, body } = await traderProfile(db, ALICE, { facts });
  assert.equal(status, 200);
  assert.deepEqual(body.recent_trades.map((t) => [t.side, t.paid_in, t.paid_in_token, t.quote_amount, t.usd]), [["sell", "SPCX", SPCX, "1.5", 225], ["buy", "SPCX", SPCX, "2", 300]]);
  assert.equal(body.stats.realized_usd, 75);
  assert.ok(body.notes.some((n) => /one of Robinhood's Stock Tokens, those against Stock Tokens since 2026-12-09T00:00:00\.000Z\. Trades on Uniswap v3/.test(n)));
  assert.ok(!body.notes.some((n) => /could not be priced/.test(n)));
  await db.query(`update sm_trades set usd = null, eth = null where side = 1`);
  const unpriced = (await traderProfile(db, ALICE, { facts })).body;
  assert.equal(unpriced.recent_trades[1].usd, null);
  assert.ok(unpriced.notes.some((n) => /^One trade in the last 7 days could not be priced/.test(n)));
});

test("Buyers & Sellers: a token paired with a Stock Token answers, from the day such trades are read", async () => {
  const { db } = await filled();
  const r = await buyersAndSellers(db, TOKEN, { window: "7d", facts: tokenFacts, pairsOf: async () => [], pairOf: () => assert.fail("not needed") });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.wallets.bought_usd, r.body.wallets.sold_usd, r.body.top_buyers[0].wallet], [300, 225, ALICE]);
  assert.equal(r.body.indexed_since, "2026-12-09T00:00:00.000Z");
  assert.ok(r.body.notes.some((n) => /paired with SPCX/.test(n)));
});

test("a Stock Token pair with no trade seen, another pair, and an index that hasn't read Stock Tokens yet", async () => {
  const { db } = await filled();
  const ask = (d, address) => buyersAndSellers(d, OTHER, { facts: tokenFacts, pairsOf: async () => [], pairOf: async () => ({ address, symbol: "X" }) });
  const quiet = await ask(db, SPCX);
  assert.deepEqual([quiet.status, quiet.body.error, quiet.body.indexed_since], [404, "no_trades", "2026-12-09T00:00:00.000Z"]);
  assert.match(quiet.body.message, /trades against SPCX, a Stock Token/);
  assert.equal((await ask(db, ODD)).body.error, "pair_not_read");
  // Right after a deploy the APIs can answer before the index has made the new table.
  const { db: before } = await filled({ stocksSince: null });
  await before.query(`drop table sm_stocks`);
  const early = await ask(before, SPCX);
  assert.equal(early.body.error, "pair_not_read");
  assert.match(early.body.message, /ETH, WETH, USDG only/);
  assert.equal((await traderProfile(before, NOBODY(), { facts, kindOf: async () => "wallet" })).status, 200);
});
const NOBODY = () => who(0xee);

// ---------------------------------------------------------------- tokens that move inside the PoolManager

test("a token going from one v4 pool straight into the next isn't ETH", async () => {
  // USDG -> SPCX in pool A, SPCX -> TOKEN in pool B: the SPCX never leaves the PoolManager, so no transfer names it. It is
  // currency0 in both pools, as ETH would be.
  const logs = [
    moved(USDG, ALICE, PM, 300_000_000n), swapped(2n * E18, -300_000_000n, POOL_A), swapped(-2n * E18, 900n * E18, POOL_B), moved(TOKEN, PM, ALICE, 900n * E18),
  ];
  const rows = (pools) => tradesOfTx(logs, { stocks: STOCKS, pools }).trades.map((t) => [t.token, t.side, t.quote, t.quoteAmount, t.wallet]);
  const [A, B] = [[SPCX, USDG], [SPCX, TOKEN]];
  assert.deepEqual(rows(new Map([[POOL_A, A], [POOL_B, B]])), [[SPCX, "buy", "usdg", 300_000_000n, null], [TOKEN, "buy", SPCX, 2n * E18, ALICE]]);
  assert.deepEqual(rows(null), [[TOKEN, "buy", "eth", 2n * E18, ALICE]], "what a guess makes of it: 2 ETH");
  assert.deepEqual(rows(new Map()), [], "pools not known: no guess");
  // ETH that goes from pool to pool is still ETH, once the pools say so.
  assert.deepEqual(rows(new Map([[POOL_A, [who(0), USDG]], [POOL_B, [who(0), TOKEN]]])), [[TOKEN, "buy", "eth", 2n * E18, ALICE]]);
});

test("a page looks up a pool's currencies once: from its creation, the database or the chain", async () => {
  const db = await memoryDb();
  const asked = [];
  const read = {
    classify: async (list) => new Map(list.map((a) => [a, "wallet"])), resolveCurves: async () => [],
    currenciesOf: async (ids) => (asked.push(ids), new Map(ids.filter((id) => id === POOL_B).map((id) => [id, [SPCX, TOKEN]]))),
  };
  const POOL_C = "0x" + "33".repeat(32);
  const logs = [swapped(-E18, 5n * E18, POOL_A), swapped(-2n * E18, 900n * E18, POOL_B), swapped(-E18, 7n * E18, POOL_C), moved(TOKEN, PM, ALICE, 5n * E18)];
  const page = { logs, curves: [], made: new Map([[POOL_A, [who(0), TOKEN]]]) };
  const go = () => tradesOfPage(db, page, { now: Date.now(), timer: () => DAY, ethAt: () => 1500, stocks: stocksOf(stock()), read });
  const first = await go();
  assert.deepEqual(asked, [[POOL_B, POOL_C]]);
  assert.deepEqual(await knownV4Pools(db, [POOL_A, POOL_B, POOL_C]), new Map([[POOL_A, [who(0), TOKEN]], [POOL_B, [SPCX, TOKEN]]]));
  assert.deepEqual(first.trades.map((t) => t.pool).sort(), [POOL_A, POOL_B], "a pool nobody could name: its trade is left out");
  page.made = new Map();
  await go();
  assert.deepEqual(asked[1], [POOL_C], "only the one still not known");
});

test("naming pools never holds a page up: after its time it answers with what it found", async () => {
  const event = (c0, c1) => ({ topics: ["0x", POOL_A, pad(c0), pad(c1)] });
  const [slow, broken] = ["0x" + "44".repeat(32), "0x" + "55".repeat(32)];
  const keys = async () => new Map([[POOL_A, { key: { currency0: who(0), currency1: TOKEN } }]]);
  const init = async (id) => (id === POOL_B ? event(SPCX, TOKEN) : id === broken ? Promise.reject(new Error("refused")) : new Promise(() => {}));
  const began = Date.now();
  const got = await currenciesOf([POOL_A, POOL_B, slow, broken], 100n, { keys, init, ms: 100 });
  assert.deepEqual(got, new Map([[POOL_A, [who(0), TOKEN]], [POOL_B, [SPCX, TOKEN]]]));
  assert.ok(Date.now() - began < 1_000);
});

test("a price from weeks ago: a stock may have moved a lot since, a pool at twice the price is still off", () => {
  const stock = (usd) => ({ ref: { usd: 157.88, t: DAY + 18 * 86_400 }, points: [{ t: DAY, usd }] });
  assert.equal(stockPriceAt(stock(111.65), DAY + 60), 111.65, "ANT on Dec 9, 2026, against its price on Dec 27");
  assert.equal(stockPriceAt(stock(2 * 157.88), DAY + 60), null);
  // A few hours apart, as when the index catches up, the rule stays tight.
  assert.equal(stockPriceAt({ ...stock(111.65), ref: { usd: 157.88, t: DAY + 6 * 3_600 } }, DAY + 60), null);
});
