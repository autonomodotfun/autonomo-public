// Offline tests for the facts Holders & Bundles keeps (api/_facts.js) and how it uses them (api/holders.js): an in-memory
// Postgres and a Blockscout that answers from this file.
// Run from the repository's root: node --import ./scripts/test-setup.mjs --test official-apis/tools/test/facts.test.mjs

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { CHAINS, rowsOf } from "../api/_lib.js";
import { firstFunder, firstFunders, keepFirstTransfers, keepFunders, knownFirstTransfers, READ_MS, useFactsDb } from "../api/_facts.js";
import { otherSnipes } from "../api/holders.js";
import { SM_SCHEMA, writeExemptions } from "../api/_smstore.js";
import { emptyDb } from "./pg.mjs";

process.env.BLOCKSCOUT_KEY = "test";
process.env.BLOCKSCOUT_RPS = "1000";
const rh = CHAINS.robinhood;
const addr = (n) => `0x${n.toString(16).padStart(40, "0")}`;
const [ALICE, BOB, CAROL, BANK] = [1, 2, 3, 4].map(addr);
const now = () => Math.floor(Date.now() / 1000);
const OLD = 1_790_000_000;

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  useFactsDb(undefined);
});

async function factsDb() {
  const db = await emptyDb();
  for (const s of SM_SCHEMA) await db.query(s);
  useFactsDb(db);
  return db;
}

/** Blockscout answering from `lists`: { "txlist:<address>": rows or a whole answer }. Returns what was asked. */
function explorer(lists) {
  const asked = [];
  globalThis.fetch = async (url) => {
    const q = new URL(String(url)).searchParams;
    const key = `${q.get("action")}:${q.get("contractaddress") ?? q.get("address")}`;
    asked.push(key);
    const found = lists[key] ?? { status: "0", message: q.get("action") === "txlistinternal" ? "No internal transactions found" : "No transactions found", result: [] };
    return Response.json(Array.isArray(found) ? { status: "1", message: "OK", result: found } : found);
  };
  return asked;
}
const eth = (to, from, at, value = "1500000000000000001") => ({ to, from, value, timeStamp: String(at), hash: `0xtx${at}`, isError: "0" });
const settle = () => new Promise((r) => setTimeout(r, 30));

test("an answer is a list, says there is nothing, or is no answer at all", () => {
  assert.deepEqual(rowsOf({ message: "OK", result: [1] }), [1]);
  assert.deepEqual(rowsOf({ message: "No transactions found", result: [] }), []);
  assert.deepEqual(rowsOf({ message: "No internal transactions found", result: null }), []);
  for (const bad of [null, {}, { message: "NOTOK", result: "Max rate limit reached" }, { message: "Something went wrong.", result: null }, { message: "OK", result: [] }]) assert.equal(rowsOf(bad), null, JSON.stringify(bad));
});

test("a first funder is asked for once, then read from file with the same answer, to the last wei", async () => {
  const db = await factsDb();
  const asked = explorer({ [`txlist:${ALICE}`]: [eth(ALICE, BANK, OLD)], [`txlistinternal:${BOB}`]: [eth(BOB, BANK, OLD + 9, "7")] });
  const first = await firstFunders([ALICE, BOB], rh);
  assert.equal(asked.length, 4);
  assert.deepEqual(first.get(ALICE), { funder: BANK, eth: 1.5, time: new Date(OLD * 1000).toISOString(), at: OLD, tx: `0xtx${OLD}` });
  await settle();
  asked.length = 0;
  assert.deepEqual(await firstFunders([ALICE, BOB], rh), first);
  assert.deepEqual(asked, [], "nothing asked the second time");
  assert.equal((await db.query("select wei::text as wei from sm_funders where wallet = $1", [ALICE]))[0].wei, "1500000000000000001");
});

test("only a settled first funder is kept: not a fresh one, not half an answer, never 'none found'", async () => {
  const db = await factsDb();
  explorer({
    [`txlist:${ALICE}`]: [eth(ALICE, BANK, now() - 3_600)], // an hour ago
    [`txlist:${BOB}`]: [eth(BOB, BANK, OLD)],
    [`txlistinternal:${BOB}`]: { status: "0", message: "NOTOK", result: "Max rate limit reached" }, // the other list failed
  });
  const found = await firstFunders([ALICE, BOB, CAROL], rh);
  assert.deepEqual([...found.keys()].sort(), [ALICE, BOB], "both are still in the answer, as before");
  await settle();
  assert.deepEqual(await db.query("select wallet from sm_funders"), []);
});

test("no database, one that fails, or one that is slow: Blockscout is asked as before", async () => {
  const fails = { query: async () => { throw new Error("down"); } };
  const slow = { query: () => new Promise(() => {}) };
  for (const db of [null, fails, slow]) {
    useFactsDb(db);
    const asked = explorer({ [`txlist:${ALICE}`]: [eth(ALICE, BANK, OLD)] });
    const started = Date.now();
    assert.equal((await firstFunders([ALICE], rh)).get(ALICE).funder, BANK);
    assert.equal(asked.length, 2);
    assert.ok(Date.now() - started < READ_MS + 400, "it never holds the answer up for long");
  }
});

test("Base is never read from the file, nor written to it", async () => {
  const db = await factsDb();
  await keepFunders([{ wallet: ALICE, funder: BOB, wei: "1", at: OLD, tx: null }]);
  explorer({ [`txlist:${ALICE}`]: [eth(ALICE, BANK, OLD)], [`txlist:${CAROL}`]: [eth(CAROL, BANK, OLD)] });
  const found = await firstFunders([ALICE, CAROL], CHAINS.base);
  assert.equal(found.get(ALICE).funder, BANK);
  await settle();
  assert.equal((await db.query("select count(*)::int as n from sm_funders"))[0].n, 1);
});

test("a token's first transfer is kept after an hour; a launch on file gives its block, never its rough time", async () => {
  const db = await factsDb();
  const [a, b, c] = [11, 12, 13].map(addr);
  await keepFirstTransfers([[a, OLD], [b, now() - 60]]);
  await db.query(...writeExemptions([{ token: a, account: BOB, chosen: true, tx: "0x1", block: 70, time: OLD + 3 }, { token: c, account: BOB, chosen: true, tx: "0x2", block: 90, time: OLD + 5 }]));
  const known = await knownFirstTransfers([a, b, c]);
  assert.deepEqual(known.get(a), { at: OLD }, "the exact time wins over the launch");
  assert.equal(known.has(b), false);
  assert.deepEqual(known.get(c), { block: 90 });
});

test("snipes elsewhere: far from a launch nothing is asked, near it its block says, and a token not on file is asked for", async () => {
  const db = await factsDb();
  const [far, near, late, unknown, here] = [21, 22, 23, 24, 25].map(addr);
  // The times stored with launches can be minutes off, either way. Going by them, `near` would be missed and `late` blamed.
  const launch = (token, block, time) => ({ token, account: BOB, chosen: true, tx: `0x${block}`, block, time });
  await db.query(...writeExemptions([launch(far, 1_000, OLD + 499_998), launch(near, 600_000, OLD + 1_000 - 117), launch(late, 700_000, OLD + 3_058)]));
  const times = { 600_000: OLD + 1_000, 700_000: OLD + 3_000 };
  const got = (token, block, at) => ({ to: ALICE, contractAddress: token, tokenSymbol: "T", blockNumber: String(block), timeStamp: String(at), hash: `0xbuy${at}` });
  const lists = {
    [`tokentx:${ALICE}`]: [got(far, 500_000, OLD + 500_000), got(near, 600_040, OLD + 1_004), got(late, 700_600, OLD + 3_060), got(unknown, 650_000, OLD + 2_002), got(here, 500_100, OLD)],
    [`tokentx:${unknown}`]: [{ timeStamp: String(OLD + 2_000) }],
  };
  const blocks = [];
  const client = rh.client;
  rh.client = { getBlock: async ({ blockNumber }) => { blocks.push(Number(blockNumber)); return { timestamp: BigInt(times[blockNumber]) }; } };
  try {
    const asked = explorer(lists);
    const [hits] = await otherSnipes([ALICE], here, rh);
    assert.deepEqual(hits.map((h) => [h.token, h.secondsAfterLaunch]), [[near, 4], [unknown, 2]]);
    assert.deepEqual(blocks.sort(), [600_000, 700_000], "only the launches the buys were close to");
    assert.deepEqual(asked, [`tokentx:${ALICE}`, `tokentx:${unknown}`]);
    await settle();
    assert.deepEqual((await db.query("select token, time::int as time from sm_first_transfers order by token")).map((r) => [r.token, r.time]), [[near, OLD + 1_000], [late, OLD + 3_000], [unknown, OLD + 2_000]]);
  } finally {
    rh.client = client;
  }
});

test("a wallet whose transfers can't be read stays unknown, not clean", async () => {
  await factsDb();
  globalThis.fetch = async () => new Response("no", { status: 400 });
  assert.deepEqual(await otherSnipes([ALICE], BOB, rh), [null]);
});

test("a first transfer read on Base isn't taken for the same address on Robinhood Chain", async () => {
  await factsDb();
  const token = addr(31);
  const at = (t) => ({ to: ALICE, contractAddress: token, tokenSymbol: "T", timeStamp: String(t), hash: "0xbuy" });
  const mint = { blockNumber: "0x10", blockTimestamp: `0x${(OLD + 100).toString(16)}` };
  const base = { ...CHAINS.base, client: { getBlockNumber: async () => 100n, getBlock: async () => ({ timestamp: BigInt(OLD) }), request: async () => [mint] } };
  explorer({ [`tokentx:${ALICE}`]: [at(OLD + 104)], [`tokentx:${token}`]: [{ timeStamp: String(OLD) }] });
  const [onBase] = await otherSnipes([ALICE], BOB, base);
  assert.equal(onBase?.[0]?.secondsAfterLaunch, 4);
  assert.deepEqual(await otherSnipes([ALICE], BOB, rh), [[]], "on Robinhood Chain it moved 104 seconds earlier: no snipe");
});

test("one wallet's first funder, for the creator's funding trail: from file, nobody, or a failure that stays a failure", async () => {
  await factsDb();
  const asked = explorer({ [`txlist:${ALICE}`]: [eth(ALICE, BANK, OLD)] });
  const first = await firstFunder(ALICE, rh);
  assert.equal(first.funder, BANK);
  await settle();
  asked.length = 0;
  assert.deepEqual(await firstFunder(ALICE, rh), first);
  assert.deepEqual(asked, []);
  assert.equal(await firstFunder(CAROL, rh), null);
  globalThis.fetch = async () => new Response("no", { status: 400 });
  await assert.rejects(firstFunder(BOB, rh), "never taken for 'nobody funded it'");
});
