// Offline tests for the Smart Money index: who made each trade (api/_smtrades.js), gains at average cost and the
// database writes (api/_smstore.js), a page worked out with the chain stood in for, and how pages are read and sized
// (api/_smindex.js). The database
// is a real Postgres in memory (PGlite), so the SQL is the SQL production runs. Nothing reads the network.
// Run from the repo root: node --test official-apis/tools/test/smartmoney.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { pad, ResponseBodyTooLargeError, toHex } from "viem";
import { CURVE_BUY, CURVE_SELL } from "../api/_chart.js";
import { kindOfCode, logsBetween } from "../api/_lib.js";
import { codesOf, nextSpan, PAGE, pageWrites, readPage, startSpan, tradesOfPage } from "../api/_smindex.js";
import {
  applyTrade, emptyPosition, ensureSmSchema, getSmState, guardSmCursor, positionsOf, pruneSm, resetSmSchemaFlag, setSmState, smLock, smRaced,
} from "../api/_smstore.js";
import { V3_SWAP } from "../api/_smpools.js";
import { tradesOfTx, USER_OP } from "../api/_smtrades.js";
import { emptyDb } from "./pg.mjs";

const PM = "0x8366a39cc670b4001a1121b8f6a443a643e40951";
const USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";
const WETH = "0x0bd7d308f8e1639fab988df18a8011f41eacad73";
const EP = "0x0000000071727de22e5e9d8baf0edac6f37da032";
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const SWAP = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f";
const ROUTER = "0x00000000000000000000000000000000000000e5";
const ALICE = "0x00000000000000000000000000000000000000a1";
const BOB = "0x00000000000000000000000000000000000000b2";
const V3POOL = "0x00000000000000000000000000000000000000f6";
const TOKEN = "0x00000000000000000000000000000000000000c3";
const OTHER = "0x00000000000000000000000000000000000000c4";
const CURVE = "0x00000000000000000000000000000000000000d7";
const POOL = "0x" + "11".repeat(32);
const TX = "0x" + "ab".repeat(32);

const word = (n) => toHex(BigInt.asUintN(256, BigInt(n)), { size: 32 }).slice(2);
let index = 0;
const at = (l) => ({ ...l, transactionHash: TX, blockNumber: "0x64", logIndex: index++ });
const moved = (token, from, to, amount) => at({ address: token, topics: [TRANSFER, pad(from), pad(to)], data: `0x${word(amount)}` });
// amount0 and amount1 as the PoolManager reports them: negative is what went into the pool.
const swapped = (a0, a1, pool = POOL) => at({ address: PM, topics: [SWAP, pool, pad(ROUTER)], data: `0x${word(a0)}${word(a1)}${word(1)}${word(1)}${word(0)}${word(0)}` });
const userOp = (account) => at({ address: EP, topics: [USER_OP, "0x" + "99".repeat(32), pad(account), pad("0x0000000000000000000000000000000000000000")], data: `0x${word(0)}${word(1)}${word(0)}${word(0)}` });
const curveEvent = (buy, sender, recipient, quote, tokens) =>
  at({ address: CURVE, topics: [buy ? CURVE_BUY : CURVE_SELL, pad(sender), pad(recipient)], data: buy ? `0x${word(quote)}${word(tokens)}${word(0)}${word(0)}` : `0x${word(tokens)}${word(quote)}${word(0)}${word(0)}` });

const E18 = 10n ** 18n;

// ---------------------------------------------------------------- who traded

test("a buy with ETH goes to the wallet that ended up with the tokens", () => {
  // ETH (currency0) went in, the token came out to Alice through the router.
  const logs = [swapped(-E18, 1000n * E18), moved(TOKEN, PM, ROUTER, 1000n * E18), moved(TOKEN, ROUTER, ALICE, 1000n * E18)];
  const { trades, candidates } = tradesOfTx(logs);
  assert.equal(trades.length, 1);
  const [t] = trades;
  assert.deepEqual([t.side, t.token, t.quote, t.wallet, t.via, t.venue], ["buy", TOKEN, "eth", ALICE, "flow", "v4"]);
  assert.equal(t.tokenAmount, 1000n * E18);
  assert.equal(t.quoteAmount, E18);
  assert.deepEqual(candidates, [ALICE]);
});

test("USDG pays like ETH: a sell for USDG is a sell", () => {
  // USDG (lower address) is currency0 here: the pool paid out 50 USDG and took in the token.
  const logs = [moved(TOKEN, BOB, PM, 400n * E18), swapped(50_000_000n, -400n * E18), moved(USDG, PM, BOB, 50_000_000n)];
  const [t] = tradesOfTx(logs).trades;
  assert.deepEqual([t.side, t.quote, t.quoteAmount, t.wallet], ["sell", "usdg", 50_000_000n, BOB]);
});

test("a pool with ETH and USDG on both sides is no token trade", () => {
  const logs = [swapped(-E18, 1_300_000_000n), moved(USDG, PM, ALICE, 1_300_000_000n)];
  assert.deepEqual(tradesOfTx(logs).trades, []);
});

test("a pool on the way is passed over; the next address in line is the trader, or nobody", () => {
  // ETH -> TOKEN in v4, then TOKEN -> OTHER in a v3 pool: the v3 pool ends up with the TOKEN.
  const logs = [swapped(-E18, 1000n * E18), moved(TOKEN, PM, V3POOL, 1000n * E18), moved(OTHER, V3POOL, ALICE, 5n * E18)];
  assert.equal(tradesOfTx(logs).trades[0].wallet, V3POOL, "unknown, it looks like a trader");
  const again = tradesOfTx(logs, { skip: new Set([V3POOL]) }).trades[0];
  assert.equal(again.wallet, null, "nobody else holds the TOKEN: volume only");
  // When the v3 pool passes on part of it, the one who got it is the trader if they hold 90% or more.
  const split = [swapped(-E18, 1000n * E18), moved(TOKEN, PM, V3POOL, 1000n * E18), moved(TOKEN, V3POOL, BOB, 950n * E18)];
  assert.equal(tradesOfTx(split, { skip: new Set([V3POOL]) }).trades[0].wallet, BOB);
});

test("nobody holding 90% of what the pool paid out means no trader", () => {
  const logs = [swapped(-E18, 1000n * E18), moved(TOKEN, PM, ALICE, 500n * E18), moved(TOKEN, PM, BOB, 500n * E18)];
  const [t] = tradesOfTx(logs).trades;
  assert.equal(t.wallet, null);
  assert.deepEqual(tradesOfTx(logs).candidates, []);
});

test("one ERC-4337 user operation: its account made the trade, whoever the token passed through", () => {
  const ACCOUNT = "0x00000000000000000000000000000000000000aa";
  const logs = [userOp(ACCOUNT), moved(WETH, ACCOUNT, ROUTER, E18), swapped(-E18, 1000n * E18), moved(TOKEN, PM, V3POOL, 1000n * E18)];
  const [t] = tradesOfTx(logs).trades;
  assert.deepEqual([t.wallet, t.via], [ACCOUNT, "userop"]);
  // An account that takes no part in the transfers isn't taken.
  const apart = [userOp(ACCOUNT), swapped(-E18, 1000n * E18), moved(TOKEN, PM, ALICE, 1000n * E18)];
  assert.deepEqual([tradesOfTx(apart).trades[0].wallet, tradesOfTx(apart).trades[0].via], [ALICE, "flow"]);
});

test("several user operations: each trade goes to the account that received or paid the token", () => {
  const [A1, A2] = ["0x00000000000000000000000000000000000000a8", "0x00000000000000000000000000000000000000a9"];
  const logs = [userOp(A1), userOp(A2), swapped(-E18, 1000n * E18), moved(TOKEN, PM, ROUTER, 1000n * E18), moved(TOKEN, ROUTER, A2, 1000n * E18)];
  assert.deepEqual(tradesOfTx(logs).trades.map((t) => [t.wallet, t.via]), [[A2, "userop"]]);
});

test("curves: a buy goes to the recipient the event names, a sell to whoever gave up the tokens", () => {
  const curves = new Map([[CURVE, { token: TOKEN, quote: "0x0000000000000000000000000000000000000000" }]]);
  const buy = [curveEvent(true, ROUTER, ALICE, E18 / 10n, 777n * E18), moved(TOKEN, CURVE, ALICE, 777n * E18)];
  const [b] = tradesOfTx(buy, { curves }).trades;
  assert.deepEqual([b.venue, b.side, b.wallet, b.quote, b.quoteAmount, b.tokenAmount], ["curve", "buy", ALICE, "eth", E18 / 10n, 777n * E18]);
  const sell = [moved(TOKEN, BOB, ROUTER, 300n * E18), moved(TOKEN, ROUTER, CURVE, 300n * E18), curveEvent(false, ROUTER, ROUTER, E18 / 20n, 300n * E18)];
  assert.equal(tradesOfTx(sell, { curves }).trades[0].wallet, BOB);
  assert.deepEqual(tradesOfTx(buy).trades, [], "a curve the factory doesn't list is skipped");
});

// ---------------------------------------------------------------- gains

const trade = (side, tokens, usd, time = 1000, extra = {}) => ({ side, tokenAmount: BigInt(tokens) * E18, usd, eth: usd / 1000, time, block: time, ...extra });
const close = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-6, `${what}: ${a} is not ${b}`);

test("gains at average cost: buy, buy, partial sell, then selling more than was bought", () => {
  const p = emptyPosition(ALICE, TOKEN);
  applyTrade(p, trade("buy", 100, 10));
  applyTrade(p, trade("buy", 100, 30)); // average cost $0.20
  const g1 = applyTrade(p, trade("sell", 100, 25));
  close(g1.usd, 5, "100 sold for $25 at a cost of $20");
  assert.equal(g1.closed, false);
  // 150 sold for $30 with 100 left: only the 100 bought count, $20 of the proceeds against $20 of cost.
  const g2 = applyTrade(p, trade("sell", 150, 30, 2000));
  close(g2.usd, 0, "the second sale");
  assert.equal(g2.closed, true);
  assert.equal(p.soldUnboughtTokens, 50n * E18);
  close(p.realizedUsd, 5, "realized in all");
  assert.deepEqual([p.openTokens, p.closedTime, p.buys, p.sells], [0n, 2000, 2, 2]);
  close(p.realizedEth, 0.005, "the same gain in ETH");
});

test("tokens the index never saw bought realize nothing when sold", () => {
  const p = emptyPosition(BOB, TOKEN);
  const g = applyTrade(p, trade("sell", 1_000_000, 50_000));
  assert.deepEqual([g.usd, g.closed, p.realizedUsd, p.soldUnboughtTokens], [0, false, 0, 1_000_000n * E18]);
});

// ---------------------------------------------------------------- the database

async function memoryDb() {
  resetSmSchemaFlag();
  const db = await emptyDb();
  await ensureSmSchema(db);
  return db;
}

const DAY = 1_796_515_200; // 2026-12-06 00:00 UTC
const row = (over) => ({
  tx: TX, block: 100, index: 0, venue: "v4", pool: POOL, token: TOKEN, side: "buy", tokenAmount: 100n * E18, quote: "eth", quoteAmount: E18 / 100n,
  wallet: ALICE, via: "flow", time: DAY + 3600, usd: 13, eth: 0.01, kind: "wallet", ...over,
});

test("a page is written once: positions, daily rows and token volume, and never twice", async () => {
  const db = await memoryDb();
  await db.tx([setSmState("cursor", 99)]);
  const trades = [
    row({}),
    row({ tx: "0x" + "cd".repeat(32), index: 1, side: "sell", tokenAmount: 50n * E18, usd: 10, eth: 0.008 }),
    row({ tx: "0x" + "ef".repeat(32), index: 2, wallet: "0x00000000000000000000000000000000000000bb", kind: "contract", usd: 7 }),
    row({ tx: "0x" + "fe".repeat(32), index: 3, wallet: null, kind: null, via: null, usd: 4 }),
  ];
  await db.tx([...guardSmCursor(99), ...(await pageWrites(db, trades)), setSmState("cursor", 400)]);
  const stored = await db.query(`select wallet, trader_kind from sm_trades order by idx`);
  assert.deepEqual(stored.map((r) => r.trader_kind), ["wallet", "wallet", "contract"], "a trade with nobody behind it isn't stored one by one");
  const pos = (await positionsOf(db, [[ALICE, TOKEN]])).get(`${ALICE}|${TOKEN}`);
  close(pos.realizedUsd, 3.5, "50 of 100 sold for $10, half of a $13 cost");
  assert.equal((await db.query(`select count(*)::int n from sm_positions`))[0].n, 1, "no position for a contract");
  const [d] = await db.query(`select buys, sells, realized_usd, day::text from sm_daily`);
  assert.deepEqual([d.buys, d.sells, d.day], [1, 1, "2026-12-06"]);
  const [h] = await db.query(`select trades, volume_usd, wallet_usd, contract_usd, unattributed_usd from sm_token_hourly`);
  assert.deepEqual([h.trades, h.volume_usd, h.wallet_usd, h.contract_usd, h.unattributed_usd], [4, 34, 23, 7, 4]);

  // The same page again, by a run that read the old cursor: refused, nothing counted twice.
  await assert.rejects(db.tx([...guardSmCursor(99), ...(await pageWrites(db, trades)), setSmState("cursor", 400)]), (e) => smRaced(e));
  assert.equal((await positionsOf(db, [[ALICE, TOKEN]])).get(`${ALICE}|${TOKEN}`).buys, 1);
  assert.equal(await getSmState(db, "cursor"), "400");
});

test("the lock keeps a second run out until it expires", async () => {
  const db = await memoryDb();
  assert.equal(await smLock(db, 2_000, 1_000), true);
  assert.equal(await smLock(db, 3_000, 1_500), false);
  assert.equal(await smLock(db, 5_000, 2_500), true, "an expired lock is taken");
});

test("trades go after 7 days, daily rows after 35, token hours after 8", async () => {
  const db = await memoryDb();
  await db.tx([setSmState("cursor", 0)]);
  const now = (DAY + 40 * 86_400) * 1000;
  const old = row({ time: DAY + 30 * 86_400 });
  const fresh = row({ tx: "0x" + "cd".repeat(32), time: DAY + 39 * 86_400 });
  await db.tx(await pageWrites(db, [old, fresh, row({ tx: "0x" + "ce".repeat(32), time: DAY })]));
  await db.tx(pruneSm(now));
  assert.equal((await db.query(`select count(*)::int n from sm_trades`))[0].n, 1);
  assert.deepEqual((await db.query(`select day::text from sm_daily order by day`)).map((r) => r.day), ["2027-01-05", "2027-01-14"]);
  assert.equal((await db.query(`select count(*)::int n from sm_positions`))[0].n, 1, "positions are kept for good");
});

// ---------------------------------------------------------------- a page, with the chain stood in for

test("a page: a trader found to be a pool is passed over; contracts and ERC-4337 accounts are told apart", async () => {
  const db = await memoryDb();
  index = 0;
  // ETH -> TOKEN in v4, then TOKEN -> OTHER in a v3 pool, which keeps the TOKEN: the pool looks like the buyer.
  const viaPool = [swapped(-E18, 1000n * E18), moved(TOKEN, PM, V3POOL, 1000n * E18), moved(OTHER, V3POOL, BOB, 5n * E18)];
  const BOT = "0x00000000000000000000000000000000000000b0";
  const ACCOUNT = "0x00000000000000000000000000000000000000aa";
  const tx2 = (logs, h) => logs.map((l) => ({ ...l, transactionHash: h }));
  const bot = tx2([swapped(-E18, 10n * E18), moved(TOKEN, PM, BOT, 10n * E18)], "0x" + "02".repeat(32));
  const aa = tx2([userOp(ACCOUNT), moved(USDG, ACCOUNT, PM, 1_000_000n), swapped(-1_000_000n, 3n * E18, "0x" + "22".repeat(32)), moved(TOKEN, PM, ACCOUNT, 3n * E18)], "0x" + "03".repeat(32));
  const kinds = { [V3POOL]: "pool", [BOT]: "contract", [ACCOUNT]: "contract" };
  const asked = [];
  const read = {
    classify: async (list) => (asked.push(...list), new Map(list.map((a) => [a, kinds[a]]))),
    resolveCurves: async () => [],
  };
  const made = new Map([[POOL, ["0x0000000000000000000000000000000000000000", TOKEN]], ["0x" + "22".repeat(32), [USDG, TOKEN]]]);
  const page = { logs: [...viaPool, ...bot, ...aa], curves: [], made };
  const { trades, kinds: learned } = await tradesOfPage(db, page, { now: Date.now(), timer: () => DAY, ethAt: () => 1300, read });
  const byWallet = Object.fromEntries(trades.map((t) => [t.wallet, t]));
  const routed = trades.find((t) => t.tx === TX);
  assert.deepEqual([routed.wallet, routed.kind, routed.usd], [null, null, 1300], "the v3 pool is passed over, nobody else holds the TOKEN: volume only, 1 ETH at $1,300");
  assert.equal(byWallet[BOT].kind, "contract");
  assert.deepEqual([byWallet[ACCOUNT].kind, byWallet[ACCOUNT].via, byWallet[ACCOUNT].quote, byWallet[ACCOUNT].usd], ["account", "userop", "usdg", 1]);
  assert.equal(learned.get(V3POOL), "pool");
  // Written: the pool is remembered, so the next page doesn't ask again.
  await db.tx([setSmState("cursor", 0)]);
  const { writeKinds } = await import("../api/_smstore.js");
  await db.tx([writeKinds(learned, Date.now()), ...(await pageWrites(db, trades))]);
  asked.length = 0;
  await tradesOfPage(db, page, { now: Date.now(), timer: () => DAY, ethAt: () => 1300, read });
  assert.deepEqual(asked, [], "every address is known now");
  assert.equal((await db.query(`select count(*)::int n from sm_positions`))[0].n, 1, "the account's; the bot has none");
});

// ---------------------------------------------------------------- reading and sizing pages

test("a range too big for one answer is read in halves, down to one block for the index", async () => {
  // Stands in for the RPC: any range over 2 blocks is over viem's answer cap; each block holds one log.
  const asked = [];
  const chain = {
    client: {
      request: async ({ params: [f] }) => {
        const [from, to] = [BigInt(f.fromBlock), BigInt(f.toBlock)];
        asked.push(`${from}-${to}`);
        if (to - from + 1n > 2n) throw new ResponseBodyTooLargeError({ maxSize: 10_485_760, size: 14_460_000 });
        return Array.from({ length: Number(to - from + 1n) }, (_, i) => ({ blockNumber: toHex(from + BigInt(i)) }));
      },
    },
  };
  const logs = await logsBetween({ topics: [TRANSFER] }, 100n, 109n, chain, { minSpan: 1n });
  assert.deepEqual(logs.map((l) => Number(l.blockNumber)), [100, 101, 102, 103, 104, 105, 106, 107, 108, 109], "every block, in order");
  // Other callers keep their floor: under 500 blocks the error is theirs.
  await assert.rejects(logsBetween({ topics: [TRANSFER] }, 100n, 109n, chain), /exceeded the size limit/);
  // The index asks for that floor of one block on both of its reads.
  const spans = [];
  await readPage(100n, 109n, async (filter, a, b, c, opts) => (spans.push(opts.minSpan), []));
  assert.deepEqual(spans, [1n, 1n]);
  // An index that hasn't been rebuilt with the other exchanges doesn't ask for them.
  const asks = async (exchanges) => {
    const topics = [];
    await readPage(100n, 109n, async (filter) => (topics.push(...filter.topics[0]), []), { exchanges });
    return topics.includes(V3_SWAP);
  };
  assert.deepEqual([await asks(true), await asks(false)], [true, false]);
});

test("the code probe's answer reads back as each address's kind", async () => {
  const WALLET = "0x00000000000000000000000000000000000000a1";
  const SMART = "0x00000000000000000000000000000000000000a2";
  const VAULT = "0x00000000000000000000000000000000000000a3";
  const DELEGATE = "63c0c19a282a1b52b07dd5a65b58948a07dae32b";
  // Two words an address, as the probe returns them: the code's size, then its first 32 bytes, zero-padded.
  const words = [[0, ""], [23, `ef0100${DELEGATE}`], [4_000, "6080604052".padEnd(64, "a")]];
  const answer = "0x" + words.map(([size, head]) => word(size) + head.padEnd(64, "0")).join("");
  let sent = null;
  const codes = await codesOf([WALLET, SMART, VAULT], async (data) => ((sent = data), answer));
  assert.ok(sent.endsWith(pad(VAULT).slice(2)), "the addresses go after the probe as 32-byte words");
  assert.deepEqual([WALLET, SMART, VAULT].map((a) => kindOfCode(codes.get(a))), [
    { kind: "wallet", delegate: null },
    { kind: "smart_wallet", delegate: `0x${DELEGATE}` },
    { kind: "contract", delegate: null },
  ]);
  await assert.rejects(codesOf([WALLET, SMART], async () => "0x"), /answered 0 bytes for 2 addresses/, "a short answer is an error, never a guess");
});

test("pages: smaller at once when the chain is busy, back up by doubling, halved where a run failed", () => {
  // Dec 7, 2026's burst: 77 Transfer events a block. 1,000 blocks held 77,000.
  assert.equal(nextSpan(PAGE, PAGE, 77_000), 77n);
  assert.equal(nextSpan(77n, 77n, 500), 154n, "a quiet page doubles, no more");
  assert.equal(nextSpan(600n, 600n, 2_000), PAGE, "never above PAGE");
  assert.equal(nextSpan(PAGE, 40n, 0), PAGE, "an empty page at the chain's head");
  assert.equal(nextSpan(2_000n, 2_000n, 6_000, { most: 3_000n, moves: 12_000 }), 3_000n, "a rebuild's own sizes");
  assert.equal(nextSpan(1n, 1n, 50_000), 1n, "never below one block");
  assert.equal(startSpan(null, null, "500"), PAGE, "first run");
  assert.equal(startSpan("1000", "500:1000", "500"), 500n, "a page of 1,000 from here never got written: half");
  assert.equal(startSpan("500", "500:500", "500"), 250n, "and half again");
  assert.equal(startSpan("1000", "400:1000", "500"), PAGE, "the last try was from another cursor: it went through");
  assert.equal(startSpan("1", "500:1", "500"), 1n);
});
