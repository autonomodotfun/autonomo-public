// Offline tests for Trader Profile (api/_smprofile.js, api/trader.js): a wallet's record read from the Smart Money
// index. The database is a real Postgres in memory (PGlite), filled the way the index fills it (pageWrites), so the SQL
// is the SQL production runs. The chain reads (kind, symbols) are stood in for. Nothing reads the network.
// Run from the repo root: node --test official-apis/tools/test/smprofile.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { pageWrites } from "../api/_smindex.js";
import { STALE_SECONDS, traderProfile } from "../api/_smprofile.js";
import { ensureSmSchema, resetSmSchemaFlag, setSmState, writeKinds } from "../api/_smstore.js";
import handler from "../api/trader.js";
import { emptyDb } from "./pg.mjs";

const E18 = 10n ** 18n;
const ALICE = "0x00000000000000000000000000000000000000a1";
const CONTRACT = "0x00000000000000000000000000000000000000cc";
const NOBODY = "0x00000000000000000000000000000000000000ee";
const TOKEN = "0x00000000000000000000000000000000000000c3";
const OTHER = "0x00000000000000000000000000000000000000c4";
const POOL = "0x" + "11".repeat(32);
const DAY = 1_796_515_200; // 2026-12-06 00:00 UTC
const NOW = (DAY + 2 * 86_400) * 1000;

async function memoryDb() {
  resetSmSchemaFlag();
  const db = await emptyDb();
  await ensureSmSchema(db);
  return db;
}

let n = 0;
const trade = (over) => ({
  tx: `0x${(++n).toString(16).padStart(64, "0")}`, block: 100 + n, index: 0, venue: "v4", pool: POOL, token: TOKEN, side: "buy", tokenAmount: 100n * E18,
  quote: "eth", quoteAmount: E18 / 100n, wallet: ALICE, via: "flow", time: DAY + 3600, usd: 13, eth: 0.01, kind: "wallet", ...over,
});

/** A database holding Alice's three trades (a closed position in profit and an open one) and one by a contract. */
async function filled({ since = DAY, to = NOW / 1000 - 60 } = {}) {
  const db = await memoryDb();
  const trades = [
    trade({ time: DAY + 3600 }),
    trade({ side: "sell", time: DAY + 7200, usd: 20, eth: 0.015 }),
    trade({ token: OTHER, tokenAmount: 50n * E18, time: DAY + 86_400 + 60, usd: 5, eth: 0.004 }),
    trade({ wallet: CONTRACT, kind: "contract", time: DAY + 100 }),
  ];
  await db.tx([...(await pageWrites(db, trades)), writeKinds(new Map([[ALICE, "wallet"], [CONTRACT, "contract"]]), NOW), setSmState("indexed_since", since), setSmState("indexed_to", to)]);
  return db;
}

const facts = async (tokens) => new Map(tokens.map((t) => [t, t === TOKEN ? { symbol: "TOK", decimals: 18 } : { symbol: "OTH", decimals: 18 }]));
const noChain = async () => assert.fail("the kind comes from the index");

test("what the wallet holds now is beside what its trades say, and null when it can't be read", async () => {
  const db = await filled();
  const read = async (balances) => (await traderProfile(db, ALICE, { now: NOW, kindOf: noChain, facts, balances })).body.positions.find((p) => p.token === OTHER);
  const sold = await read(async () => new Map([[OTHER, 0n]])); // sold in a trade the index had no wallet for
  assert.deepEqual([sold.held_tokens, sold.balance_now, sold.still_holds], ["50", "0", false]);
  const unread = await read(async () => new Map());
  assert.deepEqual([unread.held_tokens, unread.balance_now, unread.still_holds], ["50", null, null]);
});

test("a wallet's record: totals, closed and open positions, recent trades", async () => {
  const db = await filled();
  const { status, body } = await traderProfile(db, ALICE.toUpperCase().replace("0X", "0x"), { now: NOW, kindOf: noChain, facts });
  assert.equal(status, 200);
  assert.equal(body.wallet, ALICE);
  assert.equal(body.kind, "wallet");
  assert.equal(body.indexed_since, "2026-12-06T00:00:00.000Z");
  assert.deepEqual(body.window, { from: "2026-12-06T00:00:00.000Z", days: 2 });
  assert.deepEqual(body.stats, {
    tokens: 2, trades: 3, buys: 2, sells: 1, bought_usd: 18, sold_usd: 20, bought_eth: 0.014, sold_eth: 0.015, realized_usd: 7, realized_eth: 0.005,
    closed_positions: 1, closed_in_profit: 1, open_positions: 1, median_hold_hours: 1, active_days: 2, most_trades_in_a_day: 2,
  });
  assert.deepEqual(body.positions.map((p) => [p.symbol, p.held_tokens, p.realized_usd, p.closed_at]), [
    ["OTH", "50", 0, null],
    ["TOK", "0", 7, "2026-12-06T02:00:00.000Z"],
  ]);
  assert.equal(body.positions[0].held_cost_usd, 5);
  assert.deepEqual(body.recent_trades.map((t) => [t.symbol, t.side, t.tokens, t.paid_in, t.quote_amount, t.usd]), [
    ["OTH", "buy", "50", "eth", "0.01", 5],
    ["TOK", "sell", "100", "eth", "0.01", 20],
    ["TOK", "buy", "100", "eth", "0.01", 13],
  ]);
  assert.equal(body.labels, null, "no launch has been read yet");
  assert.ok(body.notes.some((x) => /checked/.test(x)));
});

test("positions by size, and the note on amounts from before the fix, gone once the index is built again", async () => {
  const db = await filled();
  const read = async (sort) => (await traderProfile(db, ALICE, { now: NOW, sort, kindOf: noChain, facts })).body;
  assert.deepEqual((await read("recent")).positions.map((p) => p.symbol), ["OTH", "TOK"]);
  assert.deepEqual((await read("size")).positions.map((p) => p.symbol), ["TOK", "OTH"]);
  const wrong = /another token was counted as ETH/;
  assert.match((await read("recent")).notes[0], wrong);
  await db.tx([setSmState("exchanges_since", DAY)]);
  assert.ok(!(await read("recent")).notes.some((x) => wrong.test(x)));
});

test("a wallet that only traded since the fix has no note on wrong amounts", async () => {
  const db = await memoryDb();
  const later = 1_798_070_400; // 2026-12-24 00:00 UTC
  await db.tx([...(await pageWrites(db, [trade({ time: later + 60 })])), setSmState("indexed_since", DAY), setSmState("indexed_to", later + 120)]);
  const { body } = await traderProfile(db, ALICE, { now: (later + 180) * 1000, kindOf: async () => "wallet", facts });
  assert.equal(body.stats.trades, 1);
  assert.ok(!body.notes.some((x) => /counted as ETH/.test(x)));
});

test("a contract: its trades listed, no positions or stats", async () => {
  const db = await filled();
  const { status, body } = await traderProfile(db, CONTRACT, { now: NOW, kindOf: noChain, facts });
  assert.equal(status, 200);
  assert.equal(body.kind, "contract");
  assert.equal(body.stats.trades, 0);
  assert.equal(body.positions.length, 0);
  assert.equal(body.recent_trades.length, 1);
  assert.ok(body.notes.some((x) => /contract/.test(x)));
});

test("a wallet the index never saw: zeros, its kind from the chain, and a note", async () => {
  const db = await filled();
  const { status, body } = await traderProfile(db, NOBODY, { now: NOW, kindOf: async () => "smart_wallet", facts });
  assert.equal(status, 200);
  assert.equal(body.kind, "smart_wallet");
  assert.equal(body.stats.trades, 0);
  assert.equal(body.stats.median_hold_hours, null);
  assert.ok(body.notes.some((x) => /No trades/.test(x)));
});

test("stats cover 30 days at most, even when the index is older", async () => {
  const since = NOW / 1000 - 40 * 86_400;
  const db = await filled({ since });
  // A day 35 days back, still kept by the index (DAILY_DAYS), but outside the window.
  await db.query(
    `insert into sm_daily (wallet, token, day, buys, sells, bought_tokens, sold_tokens, bought_usd, sold_usd, bought_eth, sold_eth, realized_usd, realized_eth, closed)
     values ($1, $2, $3::date, 9, 0, 1, 0, 900, 0, 1, 0, 0, 0, false)`,
    [ALICE, TOKEN, new Date(NOW - 35 * 86_400_000).toISOString().slice(0, 10)],
  );
  const { body } = await traderProfile(db, ALICE, { now: NOW, kindOf: noChain, facts });
  assert.equal(body.window.days, 30);
  assert.equal(body.stats.buys, 2);
  assert.equal(body.stats.bought_usd, 18);
});

test("refuses when the index is more than 30 minutes behind, or hasn't started", async () => {
  const behind = await traderProfile(await filled({ to: NOW / 1000 - STALE_SECONDS - 1 }), ALICE, { now: NOW, kindOf: noChain, facts });
  assert.equal(behind.status, 503);
  assert.equal(behind.body.error, "index_behind");
  assert.equal(behind.body.behind_seconds, STALE_SECONDS + 1);
  assert.ok(behind.body.indexed_to);
  const fresh = await traderProfile(await filled({ to: NOW / 1000 - STALE_SECONDS }), ALICE, { now: NOW, kindOf: noChain, facts });
  assert.equal(fresh.status, 200);
  const empty = await traderProfile(await memoryDb(), ALICE, { now: NOW, kindOf: noChain, facts });
  assert.equal(empty.status, 503);
  assert.equal(empty.body.error, "not_ready");
});

function call(query, method = "GET") {
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  return handler({ method, query, headers: {} }, res).then(() => res);
}

test("the route: bad input, other chains, and no database set up", async () => {
  const saved = process.env.SM_DATABASE_URL;
  delete process.env.SM_DATABASE_URL;
  try {
    assert.equal((await call({ wallet: "0x123" })).code, 400);
    assert.equal((await call({ wallet: ALICE, chain: "base" })).body.error, "bad_chain");
    assert.equal((await call({ wallet: ALICE }, "POST")).code, 405);
    const r = await call({ wallet: ALICE });
    assert.equal(r.code, 503);
    assert.equal(r.body.error, "not_configured");
  } finally {
    if (saved !== undefined) process.env.SM_DATABASE_URL = saved;
  }
});

// ---------------------------------------------------------------- the index's watch

import { FAILS_TO_ALERT, watchSmRun } from "../api/_smwatch.js";
import { alertTeam } from "../api/_alert.js";

test("the watch: one message when the index starts failing, one when it falls behind, one when it is back", async () => {
  const db = await memoryDb();
  const sent = [];
  const send = async (title, lines) => sent.push([title, lines]);
  const fail = { ok: false, error: "RPC Request failed.", page: "10-20" };
  for (let i = 1; i < FAILS_TO_ALERT; i++) assert.equal(await watchSmRun(db, fail, { send }), null);
  assert.equal(await watchSmRun(db, fail, { send }), "Smart Money index is failing");
  assert.match(sent[0][1].join(" "), /3 runs in a row failed\. Last error: RPC Request failed\. \(blocks 10-20\)/);
  assert.equal(await watchSmRun(db, fail, { send }), null, "no second message while it keeps failing");
  assert.equal(await watchSmRun(db, { ok: true, run: { skipped: "Another run holds the lock." } }, { send }), null);
  assert.equal(await watchSmRun(db, { ok: true, run: { behindSeconds: 1_200 } }, { send }), "Smart Money index is behind");
  assert.equal(await watchSmRun(db, { ok: true, run: { behindSeconds: 900 } }, { send }), null);
  assert.equal(await watchSmRun(db, { ok: true, run: { behindSeconds: 0 } }, { send }), "Smart Money index is back");
  assert.equal(await watchSmRun(db, { ok: true, run: { behindSeconds: 0 } }, { send }), null);
  // A single failed run between good ones stays quiet.
  assert.equal(await watchSmRun(db, fail, { send }), null);
  assert.equal(await watchSmRun(db, { ok: true, run: { behindSeconds: 0 } }, { send }), null);
  assert.equal(sent.length, 3);
});

test("alerts go to Telegram only with a chat and a bot token, and never throw", async () => {
  const saved = [process.env.ALERT_TELEGRAM_CHAT_ID, process.env.TELEGRAM_BOT_TOKEN];
  const asked = [];
  const fetcher = async (url, init) => (asked.push([url, JSON.parse(init.body)]), { ok: true });
  try {
    delete process.env.ALERT_TELEGRAM_CHAT_ID;
    process.env.TELEGRAM_BOT_TOKEN = "123:test";
    assert.equal(await alertTeam("Title", ["a"], { fetcher }), false);
    process.env.ALERT_TELEGRAM_CHAT_ID = "-100";
    assert.equal(await alertTeam("A <b> title", ["x & y"], { fetcher }), true);
    assert.equal(asked[0][0], "https://api.telegram.org/bot123:test/sendMessage");
    assert.equal(asked[0][1].text, "<b>A &lt;b&gt; title</b>\n• x &amp; y");
    assert.equal(await alertTeam("Title", ["a"], { fetcher: async () => { throw new Error("network"); } }), false);
  } finally {
    for (const [k, v] of [["ALERT_TELEGRAM_CHAT_ID", saved[0]], ["TELEGRAM_BOT_TOKEN", saved[1]]]) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
});
