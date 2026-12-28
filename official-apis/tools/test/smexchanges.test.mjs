// Offline tests for the Smart Money index's other exchanges (api/_smpools.js), for what a wallet itself got or gave
// (_smtrades.js), and for the rebuild that puts both into every position (api/_smrebuild.js). The database is a real
// Postgres in memory (PGlite). Run from the repo root: node --test official-apis/tools/test/smexchanges.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { pad, toHex } from "viem";
import { TRANSFER, USDG, WETH } from "../api/_lib.js";
import { pageWrites } from "../api/_smindex.js";
import { AERO_SWAP, METRIC_SWAP, PANCAKE_SWAP, poolTrades, V2_SWAP, V3_SWAP } from "../api/_smpools.js";
import { backfillRounds, EDITION, rebuildDb, rebuildStatus, runRebuild } from "../api/_smrebuild.js";
import { applyTrade, emptyPosition, ensureSmSchema, getSmState, resetSmSchemaFlag, setSmState, smLock, writeRounds } from "../api/_smstore.js";
import { tradesOfTx } from "../api/_smtrades.js";
import { emptyDb } from "./pg.mjs";

const who = (n) => pad(toHex(n), { size: 20 });
const [ALICE, BOB, ROUTER, HOOK, POOL, POOL2] = [0xa1, 0xb2, 0xe5, 0xe6, 0xf6, 0xf7].map(who);
const TOKEN = who(0xc3); // below WETH and USDG: token0 of its pools
const PM = "0x8366a39cc670b4001a1121b8f6a443a643e40951";
const V4_SWAP = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f";
const ID = "0x" + "11".repeat(32);
const TX = "0x" + "ab".repeat(32);
const word = (n) => toHex(BigInt.asUintN(256, BigInt(n)), { size: 32 }).slice(2);
let index = 0;
const at = (address, topics, ...data) => ({ address, topics, data: `0x${data.map(word).join("")}`, transactionHash: TX, blockNumber: "0x64", logIndex: index++ });
const moved = (token, from, to, amount) => at(token, [TRANSFER, pad(from), pad(to)], amount);
const v3 = (pool, a0, a1, topic = V3_SWAP) => at(pool, [topic, pad(ROUTER), pad(ALICE)], a0, a1, 1, 1, 0);
const v4 = (a0, a1) => at(PM, [V4_SWAP, ID, pad(ROUTER)], a0, a1, 1, 1, 0, 0);
const E18 = 10n ** 18n;
const V4POOLS = new Map([[ID, ["0x0000000000000000000000000000000000000000", TOKEN]]]);

test("a trade on each kind of exchange: who made it, which way, and for how much", () => {
  const buy = [moved(WETH, ALICE, POOL, E18), moved(TOKEN, POOL, ALICE, 1_000n)];
  const sell = [moved(TOKEN, ALICE, POOL, 1_000n), moved(USDG, POOL, ALICE, 50n)];
  const cases = [
    [[...buy, v3(POOL, -1_000n, E18)], "v3", "buy", "eth", E18],
    [[...buy, v3(POOL, -1_000n, E18, PANCAKE_SWAP)], "v3", "buy", "eth", E18],
    [[...buy, at(POOL, [V2_SWAP, pad(ROUTER), pad(ALICE)], 0, E18, 1_000, 0)], "v2", "buy", "eth", E18],
    [[...sell, at(POOL, [AERO_SWAP, pad(ROUTER), pad(ALICE)], 1_000, 0, 0, 50)], "v2", "sell", "usdg", 50n],
    [[...sell, at(POOL, [METRIC_SWAP], 1, 2, 3)], "metric", "sell", "usdg", 50n],
  ];
  for (const [logs, venue, side, quote, quoteAmount] of cases) {
    const { trades } = tradesOfTx(logs);
    assert.deepEqual(trades.map((t) => [t.venue, t.side, t.quote, t.quoteAmount, t.token, t.tokenAmount, t.wallet, t.pool, t.walletAmount]), [[venue, side, quote, quoteAmount, TOKEN, 1_000n, ALICE, POOL, null]]);
  }
  // Against a Stock Token too, and never between two paying coins.
  const STOCK = who(0xffff);
  const paid = [moved(STOCK, ALICE, POOL, 7n), moved(TOKEN, POOL, ALICE, 1_000n), at(POOL, [METRIC_SWAP], 1)];
  assert.equal(tradesOfTx(paid).trades.length, 0);
  assert.deepEqual(tradesOfTx(paid, { stocks: new Map([[STOCK, {}]]) }).trades.map((t) => [t.side, t.quote]), [["buy", STOCK]]);
  assert.equal(tradesOfTx([moved(WETH, ALICE, POOL, E18), moved(USDG, POOL, ALICE, 3_000n), at(POOL, [METRIC_SWAP], 1)]).trades.length, 0);
});

test("an event the tokens' own transfers don't bear out is no trade", () => {
  // Announced, nothing moved; and more announced than moved.
  assert.deepEqual(poolTrades([v3(POOL, -1_000n, E18)]), []);
  assert.deepEqual(poolTrades([v3(POOL, -1_000n, E18), moved(WETH, ALICE, POOL, E18), moved(TOKEN, POOL, ALICE, 10n)]), []);
  // Liquidity added: both tokens went in.
  assert.deepEqual(poolTrades([at(POOL, [METRIC_SWAP], 1), moved(WETH, ALICE, POOL, E18), moved(TOKEN, ALICE, POOL, 10n)]), []);
  // A fee paid out beside the trade doesn't hide it.
  const [t] = poolTrades([v3(POOL, -1_000n, E18), moved(WETH, ALICE, POOL, E18), moved(TOKEN, POOL, ALICE, 1_000n), moved(WETH, POOL, BOB, 5n)]);
  assert.deepEqual([t.gave, t.got], [{ asset: WETH, amount: E18 }, { asset: TOKEN, amount: 1_000n }]);
});

test("a pool that keeps 1% of each buy: what the wallet got is what it can sell, and the position closes", () => {
  // The v4 pool pays out 10,000, its hook keeps 100, the wallet gets 9,900 and later sells all of it.
  const buy = tradesOfTx([v4(-E18, 10_000n), moved(TOKEN, PM, HOOK, 100n), moved(TOKEN, PM, ALICE, 9_900n)], { pools: V4POOLS }).trades;
  const sell = tradesOfTx([moved(TOKEN, ALICE, PM, 9_900n), v4(2n * E18, -9_900n)], { pools: V4POOLS }).trades;
  assert.deepEqual([buy[0].tokenAmount, buy[0].walletAmount, sell[0].tokenAmount, sell[0].walletAmount], [10_000n, 9_900n, 9_900n, null]);
  const p = emptyPosition(ALICE, TOKEN);
  applyTrade(p, { ...buy[0], time: 1, usd: 3_000, eth: 1 });
  assert.equal(p.openTokens, 9_900n);
  const gain = applyTrade(p, { ...sell[0], time: 2, usd: 6_000, eth: 2 });
  assert.deepEqual([gain.closed, gain.usd, p.closedTime, p.openTokens, p.soldUnboughtTokens], [true, 3_000, 2, 0n, 0n]);
});

test("one buy through two pools: what the wallet got is split by what each paid, and adds up", () => {
  const logs = [v4(-E18, 3_000n), v3(POOL, -7_001n, E18), moved(WETH, ROUTER, POOL, E18), moved(TOKEN, PM, HOOK, 30n), moved(TOKEN, PM, ROUTER, 2_970n), moved(TOKEN, POOL, ROUTER, 7_001n), moved(TOKEN, ROUTER, ALICE, 9_971n)];
  const { trades } = tradesOfTx(logs, { pools: V4POOLS });
  assert.deepEqual(trades.map((t) => [t.venue, t.wallet, t.tokenAmount]), [["v4", ALICE, 3_000n], ["v3", ALICE, 7_001n]]);
  assert.equal(trades[0].walletAmount + trades[1].walletAmount, 9_971n);
  // Two buyers in one transaction, half each: neither is the trader of both pools.
  const two = [v3(POOL, -1_000n, E18), v3(POOL2, -1_000n, E18), moved(WETH, ROUTER, POOL, E18), moved(WETH, ROUTER, POOL2, E18), moved(TOKEN, POOL, ALICE, 1_000n), moved(TOKEN, POOL2, BOB, 1_000n)];
  assert.deepEqual(tradesOfTx(two).trades.map((t) => t.wallet), [null, null]);
});

test("a sale takes what the wallet sent, a router's part included, unless most of it went elsewhere", () => {
  const sale = (toOther) => tradesOfTx([moved(TOKEN, ALICE, POOL, 950n), moved(TOKEN, ALICE, HOOK, toOther), v3(POOL, 950n, -E18), moved(WETH, POOL, ALICE, E18)]).trades[0];
  assert.equal(sale(50n).walletAmount, 1_000n);
  assert.equal(sale(5_000n).walletAmount, null, "5,000 given to someone else weren't sold");
});

// ---------------------------------------------------------------- the rebuild

test("several wallets in one transaction: each swap that fits one of them exactly is that wallet's trade", () => {
  const [CAROL, DAVE] = [0xc7, 0xd8].map(who);
  const seen = (logs, options) => tradesOfTx(logs, options).trades.map((t) => [t.side, t.wallet, t.tokenAmount, t.quoteAmount, t.walletAmount, t.via]);
  // The CARD transaction of Dec 27, 2026: three buys in one v4 pool, each paid out to its own wallet.
  const three = [v4(-12n, 480n), moved(TOKEN, PM, ALICE, 480n), v4(-10n, 360n), moved(TOKEN, PM, BOB, 360n), v4(-10n, 330n), moved(TOKEN, PM, CAROL, 330n)];
  assert.deepEqual(seen(three, { pools: V4POOLS }), [["buy", ALICE, 480n, 12n, null, "flow"], ["buy", BOB, 360n, 10n, null, "flow"], ["buy", CAROL, 330n, 10n, null, "flow"]]);
  // One wallet buying twice has one trade. What fits nobody (here Dave got less than his swap) has no trader.
  const mixed = [v4(-1n, 100n), moved(TOKEN, PM, ALICE, 100n), v4(-2n, 190n), moved(TOKEN, PM, ALICE, 190n), v4(-3n, 270n), moved(TOKEN, PM, BOB, 270n), v4(-4n, 340n), moved(TOKEN, PM, DAVE, 200n), moved(TOKEN, PM, CAROL, 140n)];
  assert.deepEqual(seen(mixed, { pools: V4POOLS }), [["buy", ALICE, 290n, 3n, null, "flow"], ["buy", BOB, 270n, 3n, null, "flow"], ["buy", null, 340n, 4n, null, null]]);
  // Passed on by a router: the wallet that kept it counts, not the router. Someone who passed it on doesn't.
  const routed = [v4(-1n, 100n), moved(TOKEN, PM, ROUTER, 100n), moved(TOKEN, ROUTER, ALICE, 100n), v4(-1n, 90n), moved(TOKEN, PM, BOB, 90n), moved(TOKEN, BOB, HOOK, 45n), moved(TOKEN, BOB, DAVE, 45n)];
  assert.deepEqual(seen(routed, { pools: V4POOLS }), [["buy", ALICE, 100n, 1n, null, "flow"], ["buy", null, 90n, 1n, null, null]]);
  // Sells, on another exchange. The same amount twice: in the order of the logs.
  const sells = [moved(TOKEN, ALICE, POOL, 500n), moved(WETH, POOL, ROUTER, 9n), v3(POOL, 500n, -9n), moved(TOKEN, BOB, POOL, 500n), moved(WETH, POOL, ROUTER, 8n), v3(POOL, 500n, -8n)];
  assert.deepEqual(seen(sells), [["sell", ALICE, 500n, 9n, null, "flow"], ["sell", BOB, 500n, 8n, null, "flow"]]);
  // One buyer with nearly all of it was taken for the only one.
  const big = [v4(-20n, 960n), moved(TOKEN, PM, ALICE, 960n), v4(-1n, 40n), moved(TOKEN, PM, BOB, 40n)];
  assert.deepEqual(seen(big, { pools: V4POOLS }), [["buy", ALICE, 960n, 20n, null, "flow"], ["buy", BOB, 40n, 1n, null, "flow"]]);
  // One wallet, two swaps: nothing changes.
  assert.deepEqual(seen([v4(-1n, 100n), v4(-1n, 95n), moved(TOKEN, PM, ALICE, 195n)], { pools: V4POOLS }), [["buy", ALICE, 195n, 2n, null, "flow"]]);
});

const DAY = Date.UTC(2026, 11, 6) / 1000;
const NOW = (DAY + 21 * 86_400) * 1000;
const trade = (over = {}) => ({ tx: `0x${(index++).toString(16).padStart(64, "0")}`, block: 10, index: 1, time: DAY + 20 * 86_400, venue: "v4", pool: ID, token: TOKEN, side: "buy", tokenAmount: 100n, quote: "eth", quoteAmount: 1n, usd: 10, eth: 0.005, wallet: ALICE, via: "flow", kind: "wallet", ...over });
const tools = { latest: async () => ({ id: 5n, t: DAY + 9, usd: 3_000 }), byId: async (ids) => ids.map((id) => ({ id, t: DAY - 9_000 + Number(id), usd: 3_000 })) };

async function live(trades = [trade()]) {
  resetSmSchemaFlag();
  const db = await emptyDb();
  await ensureSmSchema(db);
  await db.tx([...(await pageWrites(db, trades)), setSmState("start_block", 1_000), setSmState("indexed_since", DAY), setSmState("indexed_to", NOW / 1000 - 20), setSmState("cursor", 9_000), setSmState("launches_to_time", 77)]);
  return db;
}
/** Stands in for the index's run: writes these trades, and says how far behind it is. */
const runs = (trades, behindSeconds = 10) => {
  let written = false;
  return async (db) => {
    if (!written) await db.tx([...(await pageWrites(db, trades)), setSmState("cursor", 9_005), setSmState("indexed_to", NOW / 1000)]);
    written = true;
    return { pages: 1, behindSeconds };
  };
};

test("the rebuild works beside the live index and then takes its place, the old tables kept", async () => {
  const db = await live();
  const both = [trade(), trade({ venue: "v3", pool: POOL, wallet: BOB, tokenAmount: 1_000n, walletAmount: 990n })];
  const far = await runRebuild(db, { now: NOW, run: runs([], 90_000), tools });
  assert.equal(far.rebuilt, undefined);
  assert.equal((await db.query("select * from sm_trades")).length, 1, "nothing changes for the live one meanwhile");
  assert.equal(await getSmState(rebuildDb(db), "start_block"), "1000");
  assert.equal((await db.query("select * from sm_eth")).length, 4, "ETH's price since before the first block");

  const did = await runRebuild(db, { now: NOW, run: runs(both), tools });
  assert.equal(did.rebuilt, true);
  const rows = await db.query("select wallet, wallet_amount from sm_trades order by wallet");
  assert.deepEqual(rows.map((r) => [r.wallet, r.wallet_amount === null ? null : Number(r.wallet_amount)]), [[ALICE, null], [BOB, 990]]);
  assert.deepEqual(await Promise.all(["cursor", "exchanges_since", "stocks_since", "launches_to_time"].map((k) => getSmState(db, k))), ["9005", String(DAY), String(DAY), "77"]);
  assert.equal((await db.query("select * from smo_trades")).length, 1);
  assert.equal((await db.query("select value from smo_state where name = 'cursor'"))[0].value, "9000");
  // The indexes went along under their own names, and nothing is made twice when the next instance starts.
  const names = async () => (await db.query("select indexname from pg_indexes where tablename = 'sm_trades' order by 1")).map((r) => r.indexname);
  assert.deepEqual(await names(), ["sm_trades_pkey", "sm_trades_time", "sm_trades_token", "sm_trades_wallet"]);
  resetSmSchemaFlag();
  await ensureSmSchema(db);
  assert.equal((await names()).length, 4);
  assert.equal(await smLock(db, NOW, NOW - 1), true, "the live index can go on");
  assert.deepEqual(await runRebuild(db, { now: NOW, run: () => assert.fail("done"), tools }), { skipped: "Rebuilt already." });
  assert.equal((await rebuildStatus(db)).tables.sm_trades.mb >= 0, true);
});

test("a rebuild that lost rows never takes the live index's place, and one never runs ahead of it", async () => {
  const db = await live([trade(), trade({ wallet: BOB })]);
  const did = await runRebuild(db, { now: NOW, run: runs([trade()]), tools });
  assert.match(did.stopped, /^sm_positions: 1 rows rebuilt, 2 live$/);
  assert.equal((await db.query("select * from sm_trades")).length, 2);
  assert.match((await runRebuild(db, { now: NOW, run: () => assert.fail("stopped"), tools })).skipped, /^Stopped/);
  // Begun by an earlier edition: its tables are emptied and it starts from the first block. The live ones stay.
  const again = await live();
  await runRebuild(again, { now: NOW, run: runs([trade({ wallet: BOB })], 90_000), tools });
  const own = rebuildDb(again);
  assert.deepEqual([await getSmState(own, "cursor"), await getSmState(own, "edition")], ["9005", EDITION]);
  await runRebuild(again, { now: NOW, run: async () => ({ behindSeconds: 90_000 }), tools });
  assert.equal(await getSmState(own, "cursor"), "9005", "the same edition goes on");
  await own.tx([setSmState("edition", "1")]);
  await smLock(own, NOW + 1_000, NOW - 1);
  assert.match((await runRebuild(again, { now: NOW, run: () => assert.fail("held"), tools })).skipped, /earlier turn/);
  await runRebuild(again, { now: NOW + 2_000, run: async () => ({ behindSeconds: 90_000 }), tools });
  assert.deepEqual([await getSmState(own, "cursor"), (await own.query("select * from sm_trades")).length, (await again.query("select * from sm_trades")).length], ["999", 0, 1]);
  // A page the node refused: the run begins again within the turn, from where it was. A mistake of ours doesn't.
  const refused = await live();
  const [tries, waits] = [[], []];
  const told = await runRebuild(refused, { now: NOW, budgetMs: 200_000, tools, wait: async (ms) => void waits.push(ms), run: async (_db, { budgetMs }) => {
    tries.push(budgetMs);
    if (tries.length < 3) throw Object.assign(new Error("Too Many Requests"), { status: 429 });
    return { behindSeconds: 90_000 };
  } });
  assert.deepEqual([told.again, waits, tries.length, tries.every((ms) => ms > 190_000 && ms <= 200_000)], [2, [5_000, 5_000], 3, true]);
  await assert.rejects(runRebuild(refused, { now: NOW, budgetMs: 40_000, tools, wait: () => assert.fail("too late in the turn"), run: async () => { throw Object.assign(new Error("Too Many Requests"), { status: 429 }); } }), /Too Many/);
  await assert.rejects(runRebuild(refused, { now: NOW, run: async () => { throw new Error("ours"); }, tools, wait: () => assert.fail("no second try") }), /ours/);
  const behind = await live();
  assert.match((await runRebuild(behind, { now: NOW + 3_600_000, run: () => assert.fail("waits"), tools })).skipped, /live index is behind/);
});

test("rebuilt by an earlier edition: it begins again once the kept tables are dropped, and the live index answers meanwhile", async () => {
  const db = await live();
  assert.equal((await runRebuild(db, { now: NOW, run: runs([trade()]), tools })).rebuilt, true);
  // As the rebuild of Dec 27, 2026 leaves it: done, and no edition kept.
  await db.query("delete from sm_state where name = 'edition'");
  await db.query("update smr_state set value = '2' where name = 'edition'");
  resetSmSchemaFlag(); // the new version starts as a new instance
  assert.match((await runRebuild(db, { now: NOW, run: () => assert.fail("in the way"), tools })).skipped, /smo_/);
  await db.query("drop table smo_trades, smo_positions, smo_daily, smo_token_hourly, smo_stocks, smo_state");
  assert.equal((await runRebuild(db, { now: NOW, run: async () => ({ behindSeconds: 90_000 }), tools })).rebuilt, undefined);
  assert.deepEqual([await getSmState(rebuildDb(db), "cursor"), await getSmState(rebuildDb(db), "edition"), await getSmState(db, "exchanges_since")], ["999", EDITION, String(DAY)]);
  assert.equal((await db.query("select * from sm_trades")).length, 1);
  const did = await runRebuild(db, { now: NOW, run: runs([trade({ wallet: BOB }), trade({ wallet: ALICE })]), tools });
  assert.equal(did.rebuilt, true);
  assert.deepEqual([(await db.query("select * from sm_trades")).length, (await db.query("select * from smo_trades")).length, await getSmState(db, "edition")], [2, 1, EDITION]);
  assert.deepEqual(await runRebuild(db, { now: NOW, run: () => assert.fail("done"), tools }), { skipped: "Rebuilt already." });
});

test("ETH's rounds are read back to the hour before the start, and what is too old to keep isn't written", async () => {
  const db = await live();
  await db.tx([writeRounds([{ t: 1, usd: 1 }])]);
  const asked = [];
  await backfillRounds(db, 10_000, { latest: async () => ({ id: 100n, t: 20_000 }), byId: async (ids) => (asked.push(ids.length), ids.map((id) => ({ id, t: Number(id) * 200, usd: 2 }))), group: 40n });
  assert.deepEqual(asked, [40, 40], "from round 99 down past 6,400 seconds, and no further");
  const keep = { trades: DAY + 14 * 86_400, daily: DAY, hourly: DAY + 13 * 86_400 };
  const texts = (await pageWrites(db, [trade({ time: DAY + 5, tx: "0xold", wallet: BOB })], keep)).map(([text]) => text.match(/insert into (\w+)/)[1]);
  assert.deepEqual(texts, ["sm_positions", "sm_daily"]);
});
