// Offline tests for Buyers & Sellers (api/_smbuyers.js, api/buyers.js): who bought and sold a token, read from the Smart
// Money index. The database is a real Postgres in memory (PGlite), filled the way the index fills it (pageWrites,
// writeExemptions), so the SQL is the SQL production runs. The chain read (symbol, decimals, supply) is stood in for.
// Run from the repo root: node --test official-apis/tools/test/smbuyers.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import handler from "../api/buyers.js";
import { buyersAndSellers, MAX_LISTED } from "../api/_smbuyers.js";
import { pageWrites } from "../api/_smindex.js";
import { STALE_SECONDS } from "../api/_smprofile.js";
import { ensureSmSchema, resetSmSchemaFlag, setSmState, writeExemptions } from "../api/_smstore.js";

const E18 = 10n ** 18n;
const who = (n) => `0x${n.toString(16).padStart(40, "0")}`;
const [ALICE, BOB, CAROL, DAVE, ERIN, BOT] = [0xa1, 0xb0, 0xca, 0xda, 0xe1, 0xcc].map(who);
const [TOKEN, OTHER, QUIET, NEVER] = [0xc3, 0xc4, 0xc5, 0xc6].map(who);
const DAY = 1_796_515_200; // 2026-12-06 00:00 UTC, when the index starts
const TO = DAY + 3 * 86_400; // the last block the index has read
const NOW = (TO + 30) * 1000;

async function memoryDb() {
  const pg = new PGlite();
  resetSmSchemaFlag();
  const db = {
    query: async (text, params = []) => (await pg.query(text, params)).rows,
    tx: (list) => pg.transaction(async (tx) => {
      const out = [];
      for (const [text, params] of list) out.push((await tx.query(text, params ?? [])).rows);
      return out;
    }),
  };
  await ensureSmSchema(db);
  return db;
}

let n = 0;
const trade = (over) => ({
  tx: `0x${(++n).toString(16).padStart(64, "0")}`, block: 100 + n, index: 0, venue: "v4", pool: "0x" + "11".repeat(32), token: TOKEN, side: "buy", tokenAmount: 100n * E18,
  quote: "eth", quoteAmount: E18 / 100n, wallet: ALICE, via: "flow", time: TO - 3600, usd: 10, eth: 0.005, kind: "wallet", ...over,
});
const exemption = (token, account, chosen, time) => ({ token, account, chosen, tx: `0x${"ab".repeat(32)}`, block: 1, time });

/** TOKEN launched at LAUNCH, an hour into the index, letting Dave in early (and its own deployer, Erin). In the last
 * day Alice bought twice, Bob bought and sold it all back, Dave sold, a bot bought, and one trade has no trader. */
const LAUNCH = DAY + 3600;
async function filled({ to = TO, launches = true } = {}) {
  const db = await memoryDb();
  const trades = [
    // The launch's first hour, three days back.
    trade({ wallet: DAVE, time: LAUNCH + 10, tokenAmount: 1000n * E18, usd: 20, eth: 0.01 }),
    trade({ wallet: CAROL, time: LAUNCH + 1800, tokenAmount: 200n * E18, usd: 10 }),
    trade({ wallet: CAROL, time: LAUNCH + 2000, side: "sell", tokenAmount: 200n * E18, usd: 12 }),
    // The last day.
    trade({ wallet: ALICE, time: TO - 80_000, usd: 10, eth: 0.005 }),
    trade({ wallet: ALICE, time: TO - 600, tokenAmount: 300n * E18, usd: 30, eth: 0.015 }),
    trade({ wallet: BOB, time: TO - 5000, kind: "smart_wallet" }),
    trade({ wallet: BOB, time: TO - 4000, kind: "smart_wallet", side: "sell", tokenAmount: 100n * E18, usd: 9, eth: 0.0045 }),
    trade({ wallet: DAVE, time: TO - 3000, side: "sell", tokenAmount: 500n * E18, usd: 50, eth: 0.025 }),
    trade({ wallet: BOT, kind: "contract", time: TO - 2000, usd: 100, eth: 0.05 }),
    trade({ wallet: null, kind: null, time: TO - 1000, usd: 1 }),
    // Other tokens, which must never leak in.
    trade({ wallet: ALICE, token: OTHER, usd: 999 }),
    trade({ wallet: ALICE, token: QUIET, time: DAY + 60 }),
  ];
  await db.tx([
    ...(await pageWrites(db, trades)), setSmState("indexed_since", DAY), setSmState("indexed_to", to),
    ...(launches
      ? [
          writeExemptions([
            exemption(TOKEN, DAVE, true, LAUNCH), exemption(TOKEN, ERIN, false, LAUNCH), exemption(OTHER, DAVE, true, LAUNCH),
          ]),
          setSmState("launches_from_time", DAY - 86_400), setSmState("launches_to_time", to),
        ]
      : []),
  ]);
  return db;
}
const basics = async () => ({ symbol: "TOK", decimals: 18, supply: 10_000n * E18 });
const ask = (db, token = TOKEN, over = {}) => buyersAndSellers(db, token, { now: NOW, basics, pairOf: async () => null, ...over });

test("24 hours: who is buying, who is selling, and the net of it", async () => {
  const { status, body } = await ask(await filled(), TOKEN.toUpperCase().replace("0X", "0x"));
  assert.equal(status, 200);
  assert.equal(body.token, TOKEN);
  assert.equal(body.symbol, "TOK");
  assert.deepEqual(body.window, { asked: "24h", from: "2026-12-08T00:00:00.000Z", to: "2026-12-09T00:00:00.000Z" });
  assert.deepEqual(body.wallets, {
    trading: 3, buying: 1, selling: 1, in_and_out: 1, bought_usd: 50, sold_usd: 59, net_usd: -9, net_eth: -0.0045, net_tokens: "-100",
    net_percent_of_supply: -1, buys: 3, sells: 2, new_buyers: 2,
  });
  assert.deepEqual(body.top_buyers.map((b) => [b.wallet, b.buys, b.net_usd, b.net_tokens, b.net_percent_of_supply, b.new_buyer, b.exempted_at_launch, b.labels]), [
    [ALICE, 2, 40, "400", 4, true, false, []],
  ]);
  assert.deepEqual(body.top_sellers.map((s) => [s.wallet, s.net_usd, s.net_tokens, s.new_buyer, s.exempted_at_launch, s.labels]), [
    [DAVE, -50, "-500", false, true, ["launch_insider"]],
  ]);
});

test("contracts are counted apart and never listed, and the volume says who made it", async () => {
  const { body } = await ask(await filled());
  assert.equal(body.contracts.trading, 1);
  assert.equal(body.contracts.bought_usd, 100);
  assert.ok(![...body.top_buyers, ...body.top_sellers].some((w) => w.wallet === BOT));
  assert.deepEqual(body.coverage, {
    from: "2026-12-08T00:00:00.000Z", volume_usd: 210, trades: 7, wallets_percent: 51.9, contracts_percent: 47.6, no_trader_percent: 0.5,
  });
});

test("the launch: who it let in early and what they do now, and its first-hour buyers", async () => {
  const { body } = await ask(await filled());
  assert.equal(body.launch.launched_at, "2026-12-06T01:00:00.000Z");
  assert.equal(body.launch.exempted_wallets, 1);
  assert.equal(body.launch.own_wallets, 1);
  assert.equal(body.launch.exempted_trading.selling, 1);
  assert.equal(body.launch.exempted_trading.sold_usd, 50);
  // Dave still holds half of his 1,000, Carol sold all of her 200; Alice came two days later.
  assert.deepEqual(body.launch.early_buyers, { wallets: 2, still_open: 1, sold_all: 1, bought_percent_of_supply: 12, still_open_percent_of_supply: 5 });
  assert.equal(body.by_label.launch_insider.selling, 1);
  assert.equal(body.by_label.launch_insider.net_usd, -50);
});

test("an hour leaves older trades out; 7 days goes back to the index's start and says so", async () => {
  const db = await filled();
  const hour = (await ask(db, TOKEN, { window: "1h" })).body;
  assert.deepEqual([hour.wallets.trading, hour.wallets.bought_usd, hour.wallets.sold_usd], [2, 30, 50]);
  assert.equal(hour.window.from, "2026-12-08T23:00:00.000Z");
  const week = (await ask(db, TOKEN, { window: "7d" })).body;
  assert.equal(week.wallets.trading, 4);
  assert.equal(week.window.from, "2026-12-06T00:00:00.000Z");
  assert.ok(week.notes.some((x) => /younger than the window/.test(x)));
  assert.ok(!hour.notes.some((x) => /younger than the window/.test(x)));
});

test("no launch read: launch, label and lists say unknown, never none", async () => {
  const { body } = await ask(await filled({ launches: false }));
  assert.equal(body.launch, null);
  assert.equal(body.by_label, null);
  assert.equal(body.top_buyers[0].labels, null);
  assert.ok(body.notes.some((x) => /launch is null/.test(x)));
});

test("a token launched before the index started has no early buyers to show", async () => {
  const db = await filled({ launches: false });
  await db.tx([writeExemptions([exemption(TOKEN, ERIN, false, DAY - 500)]), setSmState("launches_from_time", DAY - 86_400), setSmState("launches_to_time", TO)]);
  const { body } = await ask(db);
  assert.equal(body.launch.early_buyers, null);
  assert.equal(body.launch.exempted_wallets, 0);
  assert.ok(body.notes.some((x) => /early_buyers is null/.test(x)));
});

test("a quiet token answers zeros; one never seen trading is a 404", async () => {
  const db = await filled();
  const quiet = await ask(db, QUIET);
  assert.equal(quiet.status, 200);
  assert.equal(quiet.body.wallets.trading, 0);
  assert.deepEqual([quiet.body.top_buyers, quiet.body.top_sellers], [[], []]);
  assert.equal(quiet.body.coverage.wallets_percent, null);
  assert.ok(quiet.body.notes.some((x) => /No trades in this window/.test(x)));
  const never = await ask(db, NEVER);
  assert.equal(never.status, 404);
  assert.equal(never.body.error, "no_trades");
});

test("a token paired with something the index doesn't read says so, instead of claiming no trades", async () => {
  const db = await filled();
  const r = await ask(db, NEVER, { pairOf: async () => ({ address: OTHER, symbol: "SPCX" }) });
  assert.equal(r.status, 404);
  assert.equal(r.body.error, "pair_not_read");
  assert.equal(r.body.pair, OTHER);
  assert.match(r.body.message, /trades against SPCX/);
  // Never asked about a token whose trades are there.
  assert.equal((await ask(db, TOKEN, { pairOf: () => assert.fail("not needed") })).status, 200);
});

test("the lists stop at ten, ranked by net tokens, while the totals count everyone", async () => {
  const db = await filled();
  const crowd = Array.from({ length: MAX_LISTED + 5 }, (_, i) => trade({ wallet: who(0x1000 + i), tokenAmount: BigInt(i + 1) * 1000n * E18, usd: 1 }));
  await db.tx(await pageWrites(db, crowd));
  const { body } = await ask(db);
  assert.equal(body.wallets.buying, 1 + crowd.length);
  assert.equal(body.top_buyers.length, MAX_LISTED);
  assert.equal(body.top_buyers[0].wallet, who(0x1000 + crowd.length - 1));
  assert.ok(body.top_buyers.every((b, i, all) => i === 0 || Number(all[i - 1].net_tokens) >= Number(b.net_tokens)));
});

test("a token the chain can't describe still answers, without token amounts", async () => {
  const { status, body } = await ask(await filled(), TOKEN, { basics: async () => ({ symbol: null, decimals: null, supply: null }) });
  assert.equal(status, 200);
  assert.equal(body.wallets.net_tokens, null);
  assert.equal(body.wallets.net_percent_of_supply, null);
  assert.equal(body.wallets.net_usd, -9);
});

test("refuses when the index is more than 30 minutes behind, or hasn't started", async () => {
  const db = await filled();
  assert.equal((await ask(db, TOKEN, { now: (TO + STALE_SECONDS) * 1000 })).status, 200);
  const behind = await ask(db, TOKEN, { now: (TO + STALE_SECONDS + 1) * 1000 });
  assert.equal(behind.status, 503);
  assert.equal(behind.body.error, "index_behind");
  assert.equal((await ask(await memoryDb())).body.error, "not_ready");
});

function call(query, method = "GET") {
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  return handler({ method, query, headers: {} }, res).then(() => res);
}

test("the route: bad input, other chains, and no database set up", async () => {
  const saved = process.env.SM_DATABASE_URL;
  delete process.env.SM_DATABASE_URL;
  try {
    assert.equal((await call({ token: "0x123" })).body.error, "bad_token");
    assert.equal((await call({ token: TOKEN, window: "2h" })).body.error, "bad_window");
    assert.equal((await call({ token: TOKEN, window: "constructor" })).body.error, "bad_window");
    assert.equal((await call({ token: TOKEN, chain: "base" })).body.error, "bad_chain");
    assert.equal((await call({ token: TOKEN }, "POST")).code, 405);
    const r = await call({ token: TOKEN, window: "7D" });
    assert.equal(r.code, 503);
    assert.equal(r.body.error, "not_configured");
  } finally {
    if (saved !== undefined) process.env.SM_DATABASE_URL = saved;
  }
});
