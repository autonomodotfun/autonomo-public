// ETH's price for the Smart Money index, kept in its own database (_smeth.js). The database is a real Postgres in memory
// (PGlite). Nothing reads the network.
//
//   node --test "test/smeth.test.mjs"

import assert from "node:assert/strict";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { decodeFunctionData, encodeFunctionResult, parseAbi } from "viem";
import { roundsById } from "../api/_chartindex.js";
import { FIRST_ROUNDS, MOST_ROUNDS, roundsMissing, smPricer, syncRounds } from "../api/_smeth.js";
import { ensureSmSchema, getSmState, resetSmSchemaFlag, smDb } from "../api/_smstore.js";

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

const PHASE_3 = 3n << 64n;
/** A round of the made-up feed: one every 100 seconds, a dollar dearer each time. */
const made = (id) => ({ id, t: Number(id & 0xffffffffn) * 100, usd: 1000 + Number(id & 0xffffffffn) });
/** The feed at a round, noting what was asked for by id. */
function feed(newest) {
  const asked = [];
  return { asked, latest: async () => made(newest), byId: async (ids) => (asked.push(ids), ids.map(made)) };
}
const stored = async (db) => (await db.query(`select t, usd from sm_eth order by t`)).map((r) => Number(r.t) / 100);
const quiet = async (fn) => {
  const [was, said] = [console.error, []];
  console.error = (...a) => said.push(a.join(" "));
  try {
    await fn();
  } finally {
    console.error = was;
  }
  return said;
};

test("which rounds a run asks for", () => {
  const id = PHASE_3 + 26_502n;
  assert.deepEqual(roundsMissing(id - 1n, id), [], "the next round is known already");
  assert.deepEqual(roundsMissing(id - 3n, id), [id - 2n, id - 1n]);
  const first = roundsMissing(null, id);
  assert.deepEqual([first.length, first[0], first.at(-1)], [Number(FIRST_ROUNDS), id - FIRST_ROUNDS, id - 1n]);
  const long = roundsMissing(id - 5_000n, id);
  assert.deepEqual([long.length, long[0]], [Number(MOST_ROUNDS), id - 4_999n], "a long stop is read from its oldest round on");
  // A new phase numbers its rounds from 1: the ids between the two phases don't exist.
  assert.deepEqual(roundsMissing(id, (4n << 64n) + 3n), [(4n << 64n) + 1n, (4n << 64n) + 2n]);
  assert.deepEqual(roundsMissing(id, (4n << 64n) + 1n), []);
});

test("the first run stores the rounds before the newest too; the next ones only what is new", async () => {
  const db = await memoryDb();
  const id = PHASE_3 + 500n;
  const a = feed(id);
  assert.deepEqual(await syncRounds(db, a), made(id));
  assert.equal((await stored(db)).length, Number(FIRST_ROUNDS) + 1);
  assert.equal(await getSmState(db, "eth_round"), String(id), "an id of 66 bits is kept exactly");

  const same = feed(id);
  await syncRounds(db, same);
  const next = feed(id + 1n);
  await syncRounds(db, next);
  assert.deepEqual([same.asked, next.asked], [[], []], "no read for the same round, nor for the one right after");
  assert.equal((await stored(db)).at(-1), 501);

  const skipped = feed(id + 4n);
  await syncRounds(db, skipped);
  assert.deepEqual(skipped.asked, [[id + 2n, id + 3n]]);
  assert.deepEqual((await stored(db)).slice(-4), [501, 502, 503, 504], "none missing");

  await syncRounds(db, feed(id + 2n));
  assert.equal(await getSmState(db, "eth_round"), String(id + 4n), "a node that is behind doesn't move it back");
});

test("rounds that can't be read are asked for again by the next run", async () => {
  const db = await memoryDb();
  const id = PHASE_3 + 500n;
  await syncRounds(db, feed(id));
  const down = { latest: async () => made(id + 5n), byId: async () => { throw Object.assign(new Error("https://rpc.example/key"), { shortMessage: "HTTP request failed." }); } };
  let round;
  const said = await quiet(async () => (round = await syncRounds(db, down)));
  assert.deepEqual(round, made(id + 5n), "the run goes on with the newest round");
  assert.equal(await getSmState(db, "eth_round"), String(id));
  assert.equal((await stored(db)).at(-1), 500, "the newest isn't stored without those before it");
  assert.ok(said.length === 1 && !said[0].includes("rpc.example"), said.join());
  const back = feed(id + 5n);
  await syncRounds(db, back);
  assert.deepEqual(back.asked, [[id + 1n, id + 2n, id + 3n, id + 4n]]);
  assert.deepEqual((await stored(db)).slice(-6), [500, 501, 502, 503, 504, 505]);
});

test("the rounds and how far they go are written together or not at all", async () => {
  const db = await memoryDb();
  const id = PHASE_3 + 500n;
  await syncRounds(db, feed(id));
  // The database stops answering at the statement that stores the rounds.
  const failing = { ...db, tx: (list) => db.tx(list.map(([text, params]) => (/into sm_eth/.test(text) ? [`select 1 / 0`] : [text, params]))) };
  await assert.rejects(syncRounds(failing, feed(id + 3n)));
  assert.equal(await getSmState(db, "eth_round"), String(id));
  await syncRounds(db, feed(id + 3n));
  assert.deepEqual((await stored(db)).slice(-4), [500, 501, 502, 503]);
});

test("after a very long stop the rounds are read over several runs, oldest first", async () => {
  const db = await memoryDb();
  const id = PHASE_3 + 500n;
  await syncRounds(db, feed(id));
  const newest = id + MOST_ROUNDS + 10n;
  await syncRounds(db, feed(newest));
  assert.equal(await getSmState(db, "eth_round"), String(id + MOST_ROUNDS));
  assert.equal((await stored(db)).at(-1), 500 + Number(MOST_ROUNDS), "the newest waits for those before it");
  await syncRounds(db, feed(newest));
  assert.equal(await getSmState(db, "eth_round"), String(newest));
  assert.equal((await stored(db)).length, Number(FIRST_ROUNDS + MOST_ROUNDS) + 11);
});

test("a round the feed doesn't have is passed over, not asked for forever", async () => {
  const db = await memoryDb();
  const id = PHASE_3 + 500n;
  await syncRounds(db, feed(id));
  const f = feed(id + 3n);
  const said = await quiet(() => syncRounds(db, { ...f, byId: async (ids) => ids.slice(1).map(made) }));
  assert.equal(said.length, 1);
  assert.equal(await getSmState(db, "eth_round"), String(id + 3n));
  assert.deepEqual((await stored(db)).slice(-3), [500, 502, 503]);
});

test("a trade gets the price of its own time, not the newest", async () => {
  const db = await memoryDb();
  const id = PHASE_3 + 500n;
  await syncRounds(db, feed(id));
  const at = await smPricer(db, 49_000, 49_350, made(id + 1n));
  assert.equal(at(49_050), 1_490);
  assert.equal(at(49_100), 1_491, "from the second its round is made");
  assert.equal(at(49_350), 1_493);
  assert.equal(at(50_100), 1_501, "the newest round counts though it isn't stored yet");
  // A window quieter than the feed: the last round before it.
  assert.equal((await smPricer(db, 49_010, 49_020, made(id)))(49_015), 1_490);
  // Nothing stored at all (the first run, Base not answering): the newest round, as good as it gets.
  const empty = await memoryDb();
  assert.equal((await smPricer(empty, 49_000, 49_100, made(id)))(49_050), 1_500);
});

test("rounds read by id: decoded, and those the feed doesn't have left out", async () => {
  const mc = parseAbi([
    "struct Call { address target; bool allowFailure; bytes callData; }",
    "struct Result { bool success; bytes returnData; }",
    "function aggregate3(Call[] calls) payable returns (Result[] returnData)",
    "function getRoundData(uint80) view returns (uint80, int256, uint256, uint256, uint80)",
  ]);
  const id = PHASE_3 + 26_500n;
  const client = {
    call: async ({ data }) => {
      const [calls] = decodeFunctionData({ abi: mc, data }).args;
      const results = calls.map((c) => {
        const [round] = decodeFunctionData({ abi: mc, data: c.callData }).args;
        // Past the newest, the feed answers with zeros (seen on Base, Dec 23, 2026).
        const values = round <= id ? [round, 151_761_453_906n, 1_798_000_000n, 1_798_000_015n, round] : [round, 0n, 0n, 0n, round];
        return { success: true, returnData: encodeFunctionResult({ abi: mc, functionName: "getRoundData", result: values }) };
      });
      return { data: encodeFunctionResult({ abi: mc, functionName: "aggregate3", result: results }) };
    },
  };
  assert.deepEqual(await roundsById([id - 1n, id, id + 1n], client), [
    { id: id - 1n, t: 1_798_000_015, usd: 1517.61453906 },
    { id, t: 1_798_000_015, usd: 1517.61453906 },
  ]);
});

test("without its own address the index has no database: never Token Chart's", () => {
  const was = [process.env.SM_DATABASE_URL, process.env.CHART_DATABASE_URL];
  delete process.env.SM_DATABASE_URL;
  process.env.CHART_DATABASE_URL = "postgresql://u:p@chart.example.test/db";
  try {
    assert.equal(smDb(), null);
  } finally {
    for (const [i, name] of ["SM_DATABASE_URL", "CHART_DATABASE_URL"].entries()) {
      if (was[i] === undefined) delete process.env[name];
      else process.env[name] = was[i];
    }
  }
});
