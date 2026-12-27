// Offline tests for Buyers & Sellers (api/_smbuyers.js, api/buyers.js): who bought and sold a token, read from the Smart
// Money index. The database is a real Postgres in memory (PGlite), filled the way the index fills it (pageWrites,
// writeExemptions), so the SQL is the SQL production runs. The chain read (symbol, decimals, supply, balances) is stood
// in for, except in the last test, where tokenFacts reads a node that runs inside the test.
// Run from the repo root: node --test official-apis/tools/test/smbuyers.test.mjs

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { decodeFunctionData, encodeAbiParameters, encodeFunctionResult, parseAbi } from "viem";
import handler from "../api/buyers.js";
import { buyersAndSellers, MAX_CHECKED, MAX_LISTED, poolsRead, tokenFacts } from "../api/_smbuyers.js";
import { pageWrites } from "../api/_smindex.js";
import { STALE_SECONDS } from "../api/_smprofile.js";
import { ensureSmSchema, resetSmSchemaFlag, setSmState, writeExemptions } from "../api/_smstore.js";
import { emptyDb } from "./pg.mjs";

const E18 = 10n ** 18n;
const who = (n) => `0x${n.toString(16).padStart(40, "0")}`;
const [ALICE, BOB, CAROL, DAVE, ERIN, BOT, FRANK] = [0xa1, 0xb0, 0xca, 0xda, 0xe1, 0xcc, 0xf0].map(who);
const [TOKEN, OTHER, QUIET, NEVER] = [0xc3, 0xc4, 0xc5, 0xc6].map(who);
const DAY = 1_796_515_200; // 2026-12-06 00:00 UTC, when the index starts
const TO = DAY + 3 * 86_400; // the last block the index has read
const NOW = (TO + 30) * 1000;

async function memoryDb() {
  resetSmSchemaFlag();
  const db = await emptyDb();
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
/** What the trades above leave each wallet with: the balances of a chain where nobody moved anything. */
const AS_TRADED = { [ALICE]: 400n * E18, [BOB]: 0n, [CAROL]: 0n, [DAVE]: 500n * E18 };
/** The chain read, stood in for: the token, and `balances` for the wallets asked about (others can't be read). */
const chain = (balances = AS_TRADED, seen = [], latest = false) => async (token, wallets, block) => {
  seen.push({ token, wallets, block });
  return { symbol: "TOK", decimals: 18, supply: 10_000n * E18, held: balances && new Map(wallets.filter((w) => w in balances).map((w) => [w, balances[w]])), latest };
};
const ask = (db, token = TOKEN, over = {}) => buyersAndSellers(db, token, { now: NOW, facts: chain(), pairOf: async () => null, pairsOf: async () => [], ...over });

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
    from: "2026-12-08T00:00:00.000Z", volume_usd: 210, trades: 7, wallets_percent: 51.9, contracts_percent: 47.6, no_trader_percent: 0.5, volume_read_percent: null, not_read: [], whole_history: true,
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
  assert.deepEqual(body.launch.early_buyers, {
    wallets: 2, still_open: 1, sold_all: 1, bought_percent_of_supply: 12, still_open_percent_of_supply: 5,
    checked: 1, holding_now: 1, moved_away: 0, moved_away_percent_of_supply: 0,
  });
  assert.equal(body.by_label.launch_insider.selling, 1);
  assert.equal(body.by_label.launch_insider.net_usd, -50);
});

test("wallets that hold what they bought: nothing moved away", async () => {
  const seen = [];
  const db = await filled();
  await db.tx([setSmState("cursor", 4321)]);
  const { body } = await ask(db, TOKEN, { facts: chain(AS_TRADED, seen) });
  assert.deepEqual(body.buyers_now, { checked: 1, holding: 1, moved_away: 0, moved_away_tokens: "0", moved_away_percent_of_supply: 0 });
  const [alice] = body.top_buyers;
  assert.deepEqual([alice.holds_now, alice.holds_percent_of_supply, alice.moved_away_tokens, alice.sold_unbought_tokens], ["400", 4, "0", "0"]);
  const [dave] = body.top_sellers;
  assert.deepEqual([dave.holds_now, dave.moved_away_tokens, dave.sold_unbought_tokens], ["500", "0", "0"]);
  // One read, at the block the index stopped at, of the wallets named or counted, each once.
  assert.equal(seen.length, 1);
  assert.equal(seen[0].block, 4321);
  assert.deepEqual([...seen[0].wallets].sort(), [ALICE, DAVE]);
  assert.equal(body.balances_at, "window_to");
  assert.ok(body.notes.some((x) => /balance at window\.to\. moved_away is what its trades left it with/.test(x) && /for the wallets buying\.$/.test(x)));
  // The block couldn't be read, so the balances are newer than the trades: the answer says so.
  const newer = (await ask(db, TOKEN, { facts: chain(AS_TRADED, [], true) })).body;
  assert.equal(newer.balances_at, "latest");
  assert.ok(newer.notes.some((x) => /balances_at is latest/.test(x)));
});

test("tokens sent away and sold by another wallet: the buyer is marked, and so is the seller", async () => {
  const db = await filled();
  // Alice and Dave sent everything to Frank, who sold Alice's 400 without ever buying.
  await db.tx(await pageWrites(db, [trade({ wallet: FRANK, side: "sell", time: TO - 300, tokenAmount: 400n * E18, usd: 44, eth: 0.022 })]));
  const { body } = await ask(db, TOKEN, { facts: chain({ ...AS_TRADED, [ALICE]: 0n, [DAVE]: 0n, [FRANK]: 0n }) });
  // By its trades Alice is still the one wallet buying.
  assert.equal(body.wallets.buying, 1);
  assert.deepEqual(body.buyers_now, { checked: 1, holding: 0, moved_away: 1, moved_away_tokens: "400", moved_away_percent_of_supply: 4 });
  const [alice] = body.top_buyers;
  assert.deepEqual([alice.wallet, alice.net_tokens, alice.holds_now, alice.holds_percent_of_supply, alice.moved_away_tokens], [ALICE, "400", "0", 0, "400"]);
  const frank = body.top_sellers.find((s) => s.wallet === FRANK);
  assert.deepEqual([frank.net_tokens, frank.sold_unbought_tokens, frank.holds_now, frank.moved_away_tokens], ["-400", "400", "0", "0"]);
  // Dave bought 1,000 and sold 500 of them himself: nothing sold beyond his buys, 500 gone another way.
  const dave = body.top_sellers.find((s) => s.wallet === DAVE);
  assert.deepEqual([dave.sold_unbought_tokens, dave.moved_away_tokens], ["0", "500"]);
  const early = body.launch.early_buyers;
  assert.deepEqual([early.still_open, early.checked, early.holding_now, early.moved_away, early.moved_away_percent_of_supply], [1, 1, 0, 1, 5]);
});

test("a balance within 1% of what the trades left counts as held; a wallet that got more is not marked", async () => {
  const db = await filled();
  const at = async (alice) => (await ask(db, TOKEN, { facts: chain({ ...AS_TRADED, [ALICE]: alice }) })).body;
  assert.equal((await at(396n * E18)).top_buyers[0].moved_away_tokens, "0");
  assert.equal((await at(396n * E18)).buyers_now.holding, 1);
  const less = await at(395n * E18);
  assert.equal(less.top_buyers[0].moved_away_tokens, "5");
  assert.deepEqual([less.buyers_now.holding, less.buyers_now.moved_away, less.buyers_now.moved_away_percent_of_supply], [0, 1, 0.05]);
  const more = await at(900n * E18);
  assert.deepEqual([more.top_buyers[0].holds_now, more.top_buyers[0].moved_away_tokens, more.buyers_now.holding], ["900", "0", 1]);
});

test("balances that can't be read: the answer says unknown, never that everyone holds", async () => {
  const none = (await ask(await filled(), TOKEN, { facts: chain(null) })).body;
  assert.equal(none.buyers_now, null);
  assert.equal(none.balances_at, null);
  assert.deepEqual([none.top_buyers[0].holds_now, none.top_buyers[0].holds_percent_of_supply, none.top_buyers[0].moved_away_tokens], [null, null, null]);
  assert.equal(none.top_buyers[0].sold_unbought_tokens, "0");
  const early = none.launch.early_buyers;
  assert.deepEqual([early.still_open, early.checked, early.holding_now, early.moved_away, early.moved_away_percent_of_supply], [1, null, null, null, null]);
  assert.ok(none.notes.some((x) => /balances couldn't be read/.test(x)));
  // One wallet unread among others: it is left out of the count, the rest is counted.
  const some = (await ask(await filled(), TOKEN, { facts: chain({ [DAVE]: 500n * E18 }) })).body;
  assert.deepEqual([some.buyers_now.checked, some.top_buyers[0].holds_now, some.top_sellers[0].holds_now], [0, null, "500"]);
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

test("only the biggest buyers have their balance read, and the answer says how many", async () => {
  const db = await filled();
  const crowd = Array.from({ length: MAX_CHECKED + 4 }, (_, i) => trade({ wallet: who(0x1000 + i), tokenAmount: BigInt(i + 1) * 1000n * E18, usd: 1 }));
  await db.tx(await pageWrites(db, crowd));
  const seen = [];
  // Every wallet asked about holds nothing: all of them moved it away.
  const empty = new Proxy({}, { has: () => true, get: () => 0n });
  const { body } = await ask(db, TOKEN, { facts: chain(empty, seen) });
  assert.equal(body.wallets.buying, crowd.length + 1);
  assert.deepEqual([body.buyers_now.checked, body.buyers_now.holding, body.buyers_now.moved_away], [MAX_CHECKED, 0, MAX_CHECKED]);
  // The smallest buyers (and Alice, with 400) are the ones left out; Dave is asked about as a seller and early buyer.
  assert.equal(seen[0].wallets.length, MAX_CHECKED + 1);
  assert.ok(!seen[0].wallets.includes(ALICE) && !seen[0].wallets.includes(who(0x1000)) && seen[0].wallets.includes(who(0x1000 + crowd.length - 1)));
  assert.ok(body.notes.some((x) => x.includes(`for the ${MAX_CHECKED} biggest of the ${crowd.length + 1} wallets buying`)));
});

test("a token the chain can't describe still answers, without token amounts", async () => {
  const { status, body } = await ask(await filled(), TOKEN, { facts: async () => ({ symbol: null, decimals: null, supply: null, held: null }) });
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

const ERC20 = parseAbi([
  "function symbol() view returns (string)", "function decimals() view returns (uint8)", "function totalSupply() view returns (uint256)", "function balanceOf(address) view returns (uint256)",
  "struct Call3 { address target; bool allowFailure; bytes callData; }", "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call3[] calls) payable returns (Result[] returnData)",
]);

test("tokenFacts: one eth_call for the token and every balance, at the block asked; the newest block when that one is gone", async () => {
  const requests = [];
  const balances = { [ALICE]: 7n * E18, [BOB]: 0n };
  let knowsOldBlocks = true;
  const node = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const { id, method, params } = JSON.parse(raw);
      requests.push({ method, block: params[1] });
      const answer = (body) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, ...body }));
      if (method !== "eth_call") return answer({ error: { code: -32601, message: "no such method" } });
      if (params[1] !== "latest" && !knowsOldBlocks) return answer({ error: { code: -32000, message: "missing trie node" } });
      const { args } = decodeFunctionData({ abi: ERC20, data: params[0].data });
      const results = args[0].map(({ callData }) => {
        const call = decodeFunctionData({ abi: ERC20, data: callData });
        if (call.functionName === "symbol") return { success: true, returnData: encodeAbiParameters([{ type: "string" }], ["TOK"]) };
        if (call.functionName === "decimals") return { success: true, returnData: encodeAbiParameters([{ type: "uint8" }], [6]) };
        if (call.functionName === "totalSupply") return { success: true, returnData: encodeAbiParameters([{ type: "uint256" }], [1000n * E18]) };
        const has = balances[call.args[0].toLowerCase()];
        return has === undefined ? { success: false, returnData: "0x" } : { success: true, returnData: encodeAbiParameters([{ type: "uint256" }], [has]) };
      });
      answer({ result: encodeFunctionResult({ abi: ERC20, functionName: "aggregate3", result: results }) });
    });
  });
  await new Promise((done) => node.listen(0, "127.0.0.1", done));
  const saved = process.env.SM_RPC_URL;
  process.env.SM_RPC_URL = `http://127.0.0.1:${node.address().port}`;
  try {
    const facts = await tokenFacts(TOKEN, [ALICE, BOB, CAROL], 4321);
    assert.deepEqual([facts.symbol, facts.decimals, facts.supply, facts.latest], ["TOK", 6, 1000n * E18, false]);
    // Carol's balance couldn't be read: she is left out, not counted as holding nothing.
    assert.deepEqual([...facts.held], [[ALICE, 7n * E18], [BOB, 0n]]);
    assert.deepEqual(requests, [{ method: "eth_call", block: "0x10e1" }]);

    knowsOldBlocks = false;
    requests.length = 0;
    const later = await tokenFacts(TOKEN, [ALICE], 4321);
    assert.deepEqual([...later.held], [[ALICE, 7n * E18]]);
    assert.equal(later.latest, true);
    assert.deepEqual(requests.map((r) => r.block), ["0x10e1", "latest"]);

    // No wallets: the token alone, and an empty map rather than "unknown".
    assert.equal((await tokenFacts(TOKEN)).held.size, 0);
    // No balance readable at all: unknown.
    assert.equal((await tokenFacts(TOKEN, [CAROL])).held, null);
  } finally {
    await new Promise((done) => node.close(done));
    if (saved === undefined) delete process.env.SM_RPC_URL;
    else process.env.SM_RPC_URL = saved;
  }
  // A node that doesn't answer: everything unknown, and no throw.
  assert.deepEqual(await tokenFacts(TOKEN, [ALICE], 4321), { symbol: null, decimals: null, supply: null, held: null, latest: false });
});

/** A pool as DexScreener lists it. */
const pool = (over = {}) => ({ dexId: "uniswap", labels: ["v4"], baseToken: { address: TOKEN }, quoteToken: { address: "0x5fc5360d0400a0fd4f2af552add042d716f1d168" }, volume: { h24: 100 }, ...over });

test("which pools are read: v4 against ETH, WETH, USDG or a Stock Token, with their share of the day's volume", () => {
  const SPCX = who(0x5bc);
  assert.equal(poolsRead(null, TOKEN), null, "no answer is unknown, never 'all read'");
  assert.deepEqual(poolsRead([], TOKEN), { volume_percent: null, not_read: [] });
  assert.deepEqual(poolsRead([pool()], TOKEN), { volume_percent: 100, not_read: [] });
  const many = [
    pool(), pool({ labels: ["v3"], volume: { h24: 250 } }), pool({ labels: ["v3"], volume: { h24: 50 } }), pool({ dexId: "metric", labels: undefined, volume: { h24: 600 } }),
    pool({ quoteToken: { address: SPCX }, volume: undefined }), pool({ baseToken: { address: OTHER }, quoteToken: { address: QUIET }, volume: { h24: 9999 } }),
  ];
  assert.deepEqual(poolsRead(many, TOKEN), {
    volume_percent: 10,
    not_read: [{ exchange: "metric", pools: 1, volume_24h_usd: 600 }, { exchange: "uniswap v3", pools: 2, volume_24h_usd: 300 }, { exchange: "uniswap v4", pools: 1, volume_24h_usd: 0 }],
  });
  assert.equal(poolsRead(many, TOKEN, new Set([SPCX])).not_read.length, 2, "a known Stock Token's pool is read");
});

test("a seller who may have bought where the index doesn't look isn't said to have sold tokens it never bought", async () => {
  const db = await filled();
  await db.tx(await pageWrites(db, [trade({ wallet: FRANK, side: "sell", time: TO - 300, tokenAmount: 400n * E18, usd: 44, eth: 0.022 })]));
  const said = async (over) => {
    const { body } = await ask(db, TOKEN, over);
    const frank = body.top_sellers.find((s) => s.wallet === FRANK);
    const dave = body.top_sellers.find((s) => s.wallet === DAVE);
    return { frank: frank.sold_unbought_tokens, dave: [dave.sold_unbought_tokens, dave.new_buyer], alice: body.top_buyers[0].new_buyer, all: body.wallets.new_buyers, coverage: body.coverage, notes: body.notes.join("\n"), warning: body.warning };
  };
  const read = await said({});
  assert.deepEqual([read.frank, read.alice, read.all, read.coverage.whole_history], ["400", true, 2, true]);
  assert.ok(!/can't be known/.test(read.notes));
  const v3 = await said({ pairsOf: async () => [pool(), pool({ labels: ["v3"], volume: { h24: 300 } })] });
  assert.deepEqual([v3.frank, v3.alice, v3.all, v3.coverage.whole_history, v3.coverage.volume_read_percent], [null, null, null, false, 25]);
  // Less than half of its trading is read: said at the top, and only then.
  assert.match(v3.warning, /^Only 25% of this token's trading/);
  assert.equal(read.warning, undefined);
  // What it did see stays certain: Dave sold only tokens it watched him buy, and had bought before.
  assert.deepEqual(v3.dave, ["0", false]);
  assert.match(v3.notes, /null where they can't be known: it also trades where the index doesn't read \(uniswap v3\)\./);
  for (const pairsOf of [async () => null, async () => { throw new Error("down"); }]) {
    const down = await said({ pairsOf });
    assert.deepEqual([down.frank, down.coverage.volume_read_percent, down.coverage.not_read], [null, null, null]);
    assert.match(down.notes, /the list of its pools couldn't be read/);
  }
});

test("a token launched before the index, or whose launch isn't known, never has its early buys taken for none", async () => {
  const known = await filled({ launches: false });
  await known.tx([writeExemptions([exemption(TOKEN, ERIN, false, DAY - 500)]), setSmState("launches_from_time", DAY - 86_400), setSmState("launches_to_time", TO)]);
  const before = (await ask(known)).body;
  assert.deepEqual([before.top_buyers[0].new_buyer, before.wallets.new_buyers, before.coverage.whole_history], [null, null, false]);
  assert.match(before.notes.join("\n"), /it launched before 2026-12-06T00:00:00\.000Z, when the index began to read its trades/);
  const unknown = (await ask(await filled({ launches: false }))).body;
  assert.equal(unknown.top_buyers[0].new_buyer, null);
  assert.match(unknown.notes.join("\n"), /its launch isn't among those the index has read/);
});

test("a rebuilt index: the other exchanges count as read, and what a pool keeps of each buy is said", async () => {
  const db = await filled();
  await db.tx([setSmState("exchanges_since", DAY)]);
  await db.tx(await pageWrites(db, [trade({ wallet: FRANK, time: TO - 200, venue: "v3", tokenAmount: 10_000n * E18, walletAmount: 9_900n * E18, usd: 1_100, eth: 0.5 })]));
  const { body } = await ask(db, TOKEN, { pairsOf: async () => [pool({ labels: ["v3"] }), pool({ dexId: "aero", labels: undefined }), pool({ dexId: "metric", labels: undefined })] });
  assert.deepEqual([body.coverage.volume_read_percent, body.coverage.not_read, body.coverage.whole_history], [100, [], true]);
  assert.equal(body.top_buyers.find((b) => b.wallet === FRANK).net_tokens, "9900");
  assert.match(body.notes.join("\n"), /Trades on Uniswap v2, v3 and v4, the launchpad's curves and the other exchanges/);
  assert.match(body.notes.join("\n"), /About [\d.]+% of what the pools paid out on buys didn't reach the buyers/);
  const odd = await ask(db, TOKEN, { pairsOf: async () => [pool({ dexId: "robinswap", labels: ["v3"] })] });
  assert.deepEqual([odd.body.coverage.volume_read_percent, odd.body.coverage.whole_history], [0, false]);
});
