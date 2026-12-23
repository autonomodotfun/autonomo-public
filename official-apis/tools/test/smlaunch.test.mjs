// Offline tests for the launch exemptions (api/_smlaunch.js): which accounts a launch chose to exempt from its
// anti-snipe tax, read from logs shaped as the chain gives them, how the two marks move, and what Trader Profile makes
// of it. The database is a real Postgres in memory (PGlite). Nothing reads the network.
// Run from the repo root: node --test official-apis/tools/test/smlaunch.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { keccak256, pad, toHex } from "viem";
import { FACTORY, LAUNCHED } from "../api/_lib.js";
import { pageWrites } from "../api/_smindex.js";
import { exemptionRows, LAUNCH_SPAN, launchesIn, LOOKBACK, needsReceipt, runLaunches, SNIPE_TAX_EXEMPTED } from "../api/_smlaunch.js";
import { STALE_SECONDS, traderProfile } from "../api/_smprofile.js";
import { ensureSmSchema, getSmState, resetSmSchemaFlag, setSmState, writeExemptions, writeKinds } from "../api/_smstore.js";

const a = (n) => `0x${n.toString(16).padStart(40, "0")}`;
const [TOKEN, TOKEN2, TOKEN3, CURVE, LAUNCHER, DEV, RECIPIENT, BUNDLE1, BUNDLE2, SOMEONE] = [0xc1, 0xc2, 0xc3, 0xd7, 0x1a, 0xd1, 0x4e, 0xb1, 0xb2, 0xee].map(a);
const TX = `0x${"ab".repeat(32)}`;
const E18 = 10n ** 18n;

const log = (address, topics, transactionHash = TX) => ({ address, topics, data: "0x", transactionHash, blockNumber: toHex(130_000_000) });
const launched = (deployer = DEV, { factory = FACTORY, token = TOKEN, curve = CURVE, tx = TX } = {}) => log(factory, [LAUNCHED, pad(token), pad(curve), pad(deployer)], tx);
const exempt = (account, { curve = CURVE, tx = TX } = {}) => log(curve, [SNIPE_TAX_EXEMPTED, pad(account)], tx);

test("the event's topic is SnipeTaxExempted(address)", () => {
  assert.equal(SNIPE_TAX_EXEMPTED, keccak256(toHex("SnipeTaxExempted(address)")));
});

test("a launch and whom it exempted; copies of the launchpad and other transactions don't count", () => {
  // The curve's event comes before the factory's in the transaction, and the same account can be exempted twice.
  const logs = [exempt(DEV), exempt(BUNDLE1), exempt(BUNDLE1), exempt(CURVE), launched(), exempt(SOMEONE, { curve: a(0x99) }), exempt(SOMEONE, { tx: `0x${"cd".repeat(32)}` })];
  const [l, ...more] = launchesIn(logs);
  assert.equal(more.length, 0);
  assert.deepEqual([l.token, l.curve, l.deployer, l.block, l.accounts], [TOKEN, CURVE, DEV, 130_000_000, [DEV, BUNDLE1]]);
  assert.deepEqual(launchesIn([exempt(BUNDLE1), launched(DEV, { factory: a(0x77) })]), [], "another factory's launch");
});

test("an ordinary launch needs no receipt; its deployer is its own, not chosen", () => {
  const [l] = launchesIn([exempt(DEV), launched()]);
  assert.equal(needsReceipt(l), false);
  assert.deepEqual(exemptionRows(l, null), [{ token: TOKEN, account: DEV, chosen: false, tx: TX, block: 130_000_000 }]);
});

test("only accounts beyond the launch's own people were chosen", () => {
  // Through a launcher contract: it is the deployer the factory sees, the wallet behind it is the sender, and its own
  // event names the token and who receives the first buy.
  const named = log(LAUNCHER, [toHex(1, { size: 32 }), pad(TOKEN), pad(CURVE), pad(RECIPIENT)]);
  const elsewhere = log(a(0x55), [toHex(2, { size: 32 }), pad(TOKEN), pad(BUNDLE1)]);
  const [l] = launchesIn([LAUNCHER, DEV, RECIPIENT, BUNDLE1, BUNDLE2].map((x) => exempt(x)).concat(launched(LAUNCHER)));
  assert.equal(needsReceipt(l), true);
  const rows = exemptionRows(l, { from: DEV, to: LAUNCHER, logs: [named, elsewhere, launched(LAUNCHER)] });
  assert.deepEqual(rows.map((r) => [r.account, r.chosen]), [[DEV, false], [RECIPIENT, false], [BUNDLE1, true], [BUNDLE2, true]], "the launcher contract is left out");
  // AgentLaunched names the token and the owner in its topics, and who receives the fees in its data.
  const agent = { ...log(LAUNCHER, [toHex(3, { size: 32 }), toHex(7, { size: 32 }), pad(TOKEN), pad(DEV)]), data: `${pad(RECIPIENT)}${toHex(250, { size: 32 }).slice(2)}` };
  assert.deepEqual(exemptionRows(l, { from: DEV, to: LAUNCHER, logs: [agent] }).filter((r) => r.chosen).map((r) => r.account), [BUNDLE1, BUNDLE2]);
  // Sent straight to the factory: its TokenLaunched event isn't a launcher naming people.
  const direct = exemptionRows(launchesIn([exempt(DEV), exempt(BUNDLE1), launched()])[0], { from: DEV, to: FACTORY, logs: [launched()] });
  assert.deepEqual(direct.map((r) => [r.account, r.chosen]), [[DEV, false], [BUNDLE1, true]]);
});

// ---------------------------------------------------------------- the two marks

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

test("the marks: forward with the index, back a few ranges a run, down to 30 days before it started", async () => {
  const db = await memoryDb();
  const START = 130_000_000n;
  const CURSOR = 130_050_000n;
  const asked = [];
  const read = async (x, y) => (asked.push([x, y]), { launches: 1, rows: [{ token: a(Number(x)), account: BUNDLE1, chosen: true, tx: TX, block: Number(x), time: 1 }], from: Number(x), to: Number(y) });
  const run = (over = {}) => runLaunches(db, { deadline: Date.now() + 60_000, read, readV3: async () => [], backRanges: 2, ...over });
  const marks = async () => [await getSmState(db, "launches_from"), await getSmState(db, "launches_to")].map((v) => v && BigInt(v));

  assert.match((await run()).skipped, /hasn't started/);
  await db.tx([setSmState("start_block", START), setSmState("cursor", CURSOR)]);
  const first = await run();
  assert.deepEqual(asked.splice(0), [[CURSOR - LAUNCH_SPAN + 1n, CURSOR], [CURSOR - 2n * LAUNCH_SPAN + 1n, CURSOR - LAUNCH_SPAN]]);
  assert.deepEqual([first.ranges, first.exemptions], [2, 2]);
  assert.deepEqual(await marks(), [CURSOR - 2n * LAUNCH_SPAN + 1n, CURSOR]);
  assert.equal(await getSmState(db, "launches_to_time"), String(CURSOR));

  // The index moved on by 535 blocks: those first, then further back.
  await db.tx([setSmState("cursor", CURSOR + 535n)]);
  await run({ backRanges: 1 });
  assert.deepEqual(asked.splice(0), [[CURSOR + 1n, CURSOR + 535n], [CURSOR - 3n * LAUNCH_SPAN + 1n, CURSOR - 2n * LAUNCH_SPAN]]);

  // A range that fails moves neither mark and throws nothing; no time left means nothing is read.
  const before = await marks();
  const failed = await run({ read: async () => { throw Object.assign(new Error("x"), { shortMessage: "RPC Request failed." }); } });
  assert.equal(failed.error, "RPC Request failed.");
  assert.equal((await run({ deadline: Date.now() - 1 })).ranges, 0);
  assert.deepEqual(await marks(), before);

  // The last range stops at the floor, and then there is nothing left to read back.
  const floor = START - LOOKBACK;
  await db.tx([setSmState("launches_from", floor + 10n)]);
  assert.equal((await run()).blocksLeft, undefined);
  assert.deepEqual(asked.splice(0), [[floor, floor + 9n]]);
  await run();
  assert.deepEqual(asked, []);
});

// ---------------------------------------------------------------- what Trader Profile makes of it

const DAY = 1_796_515_200; // 2026-12-06 00:00 UTC
const NOW = (DAY + 2 * 86_400) * 1000;
let n = 0;
const trade = (wallet, token, side, usd, over = {}) => ({
  tx: `0x${(++n).toString(16).padStart(64, "0")}`, block: 100 + n, index: 0, venue: "curve", pool: CURVE, token, side, tokenAmount: 100n * E18, quote: "eth",
  quoteAmount: E18 / 100n, wallet, via: "flow", time: DAY + 3600 + n, usd, eth: usd / 1000, kind: "wallet", ...over,
});
const facts = async (tokens) => new Map(tokens.map((t) => [t, { symbol: t === TOKEN ? "ONE" : "TWO", decimals: 18 }]));
const noChain = async () => assert.fail("the kind comes from the index");
const profile = async (db, wallet) => (await traderProfile(db, wallet, { now: NOW, kindOf: noChain, facts })).body;
const VAULT = a(0xfa);

/** A bundle wallet that made $900 on a token whose launch exempted it and lost $5 on one it bought like anyone. */
async function filled({ launches = true } = {}) {
  const db = await memoryDb();
  const trades = [
    trade(BUNDLE1, TOKEN, "buy", 100), trade(BUNDLE1, TOKEN, "sell", 1000), trade(BUNDLE1, TOKEN2, "buy", 20), trade(BUNDLE1, TOKEN2, "sell", 15),
    trade(DEV, TOKEN, "buy", 50), trade(DEV, TOKEN, "sell", 70),
    trade(SOMEONE, TOKEN, "buy", 10), trade(SOMEONE, TOKEN, "sell", 30),
  ];
  const at = (token, account, chosen, time) => ({ token, account, chosen, tx: TX, block: 1, time });
  await db.tx([
    ...(await pageWrites(db, trades)),
    writeKinds(new Map([[BUNDLE1, "wallet"], [DEV, "wallet"], [SOMEONE, "wallet"], [VAULT, "contract"]]), NOW),
    setSmState("indexed_since", DAY),
    setSmState("indexed_to", NOW / 1000 - 60),
    ...(launches
      ? [
          writeExemptions([
            at(TOKEN, BUNDLE1, true, DAY + 100), at(TOKEN, DEV, false, DAY + 100), at(TOKEN3, BUNDLE1, true, DAY - 86_400), at(TOKEN3, DEV, false, DAY - 86_400),
            at(TOKEN, VAULT, true, DAY + 100), at(TOKEN3, VAULT, true, DAY - 86_400),
          ]),
          setSmState("launches_from_time", DAY - 30 * 86_400),
          setSmState("launches_to_time", NOW / 1000 - 60),
        ]
      : []),
  ].filter(Boolean));
  return db;
}

test("a bundle wallet: its gain on the launch that exempted it is left out, and it is a launch_insider", async () => {
  const body = await profile(await filled(), BUNDLE1);
  // Activity counts everything; gains and closed positions only the token it bought like anyone.
  assert.deepEqual([body.stats.tokens, body.stats.trades, body.stats.bought_usd, body.stats.sold_usd], [2, 4, 120, 1015]);
  assert.deepEqual([body.stats.realized_usd, body.stats.realized_eth, body.stats.closed_positions, body.stats.closed_in_profit], [-5, -0.005, 1, 0]);
  const x = body.launch_exemptions;
  assert.deepEqual([x.launches, x.own_launches, x.traded, x.left_out_realized_usd, x.left_out_realized_eth], [2, 0, 1, 900, 0.9]);
  assert.deepEqual(x.tokens.map((t) => [t.token, t.traded, t.own_launch]), [[TOKEN, true, false], [TOKEN3, false, false]], "the traded one first");
  assert.equal(x.launches_read_from, "2026-11-06T00:00:00.000Z");
  assert.deepEqual(body.labels, [{ label: "launch_insider", since: new Date((DAY + 100) * 1000).toISOString(), launches: 2 }], "since the second launch");
  const byToken = Object.fromEntries(body.positions.map((p) => [p.token, p]));
  assert.deepEqual([byToken[TOKEN].exempted_at_launch, byToken[TOKEN].realized_usd, byToken[TOKEN2].exempted_at_launch], [true, 900, false], "a position still shows its own gain");
  assert.ok(body.notes.some((t) => /The launch of one token it traded exempted this wallet/.test(t)));
});

test("a creator: gains on its own token are left out, but two launches of its own make no insider", async () => {
  const body = await profile(await filled(), DEV);
  assert.deepEqual([body.stats.realized_usd, body.stats.closed_positions, body.launch_exemptions.left_out_realized_usd], [0, 0, 20]);
  assert.deepEqual([body.launch_exemptions.launches, body.launch_exemptions.own_launches], [0, 2]);
  assert.deepEqual(body.labels, []);
});

test("a wallet no launch exempted keeps every gain; a contract gets no label", async () => {
  const db = await filled();
  const body = await profile(db, SOMEONE);
  assert.deepEqual([body.stats.realized_usd, body.stats.closed_in_profit, body.launch_exemptions.traded, body.labels], [20, 1, 0, []]);
  assert.ok(!body.notes.some((t) => /exempted this wallet|launch_insider:/.test(t)));
  const vault = await profile(db, VAULT);
  assert.deepEqual([vault.launch_exemptions.launches, vault.labels], [2, []]);
});

test("before any launch is read, nothing is claimed; when the newest aren't, the answer says so", async () => {
  const body = await profile(await filled({ launches: false }), BUNDLE1);
  assert.deepEqual([body.launch_exemptions, body.labels, body.stats.realized_usd], [null, null, 895]);
  const db = await filled();
  await db.tx([setSmState("launches_to_time", NOW / 1000 - 60 - STALE_SECONDS - 1)]);
  assert.ok((await profile(db, BUNDLE1)).notes.some((t) => /newest launches haven't been read/.test(t)));
});
