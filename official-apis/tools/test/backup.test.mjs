// The backup node of the two indexes (_backup.js): when a run reads through the APIs' provider, when it goes back, and
// what it may spend. The nodes are stood in for; the state table is a map.
//
//   node --test "test/backup.test.mjs"

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

process.env.ROBINHOOD_RPC_URL = "https://provider.example/robinhood";
process.env.SM_RPC_URL = "https://usual.example/robinhood";
process.env.CHART_RPC_URL = "https://usual.example/robinhood";
delete process.env.INDEX_BACKUP_DAILY_UNITS;
const { DAILY_UNITS, RESERVED, withBackup, withPace } = await import("../api/_backup.js");
const { smClient } = await import("../api/_smindex.js");
const { indexChain } = await import("../api/_chartindex.js");
const { patient } = await import("../api/_lib.js");

const NOW = Date.UTC(2026, 11, 25, 12);
const TOMORROW = NOW + 24 * 3_600_000;
let asked, usualWorks, rows, sent;
beforeEach(() => {
  delete process.env.INDEX_BACKUP_DAILY_UNITS;
  [asked, usualWorks, rows, sent] = [[], true, new Map(), []];
  globalThis.fetch = async (url, init) => {
    const { host } = new URL(String(url));
    const { id, method } = JSON.parse(init.body);
    asked.push(`${host} ${method}`);
    // As the public RPC did on Dec 25, 2026: an answer with an error in it.
    const body = host === "usual.example" && !usualWorks ? { error: { code: -32000, message: "refused" } } : { result: method === "eth_getLogs" ? [] : "0x10" };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id, ...body }), { status: 200, headers: { "content-type": "application/json" } });
  };
});
const store = { get: async (k) => rows.get(k) ?? null, set: async (k, v) => void rows.set(k, v) };
const state = () => JSON.parse(rows.get("backup"));
const from = (start) => rows.set("backup", JSON.stringify({ fails: 0, runs: 0, on: false, full: false, units: 0, day: "2026-12-25", ...start }));
const read = async () => ({ block: Number(await smClient().getBlockNumber({ cacheTime: 0 })) });
const run = (work = read, { on = store, now = NOW } = {}) =>
  withBackup(on, { name: "The index", own: process.env.SM_RPC_URL, after: 3, retry: 2, now, send: async (title) => void sent.push(title) }, work);
/** One run, as the node it read through: "usual", "provider" or both, with a + when it worked. */
async function went(...args) {
  asked = [];
  const ok = await run(...args).then(() => "+", () => "-");
  return [...new Set(asked.map((a) => a.split(".")[0]))].join(" and ") + ok;
}

test("a healthy index never asks the provider", async () => {
  for (let i = 0; i < 4; i++) assert.equal(await went(), "usual+");
  assert.equal(state().fails, 0);
  assert.deepEqual(sent, []);
});

test("after three failed runs in a row the provider is read, the usual node is tried again, and it goes back", async () => {
  usualWorks = false;
  const seen = [];
  for (let i = 0; i < 8; i++) seen.push(await went());
  assert.deepEqual(seen, ["usual-", "usual-", "usual-", "provider+", "provider+", "usual-", "provider+", "provider+"]);
  usualWorks = true;
  assert.equal(await went(), "usual+");
  assert.equal(await went(), "usual+");
  assert.deepEqual(sent, ["The index reads through the backup node", "The index is back on its usual node"], "one message a change");
});

test("one good run starts the count again", async () => {
  usualWorks = false;
  await went();
  await went();
  usualWorks = true;
  await went();
  usualWorks = false;
  for (let i = 0; i < 3; i++) assert.equal(await went(), "usual-");
  assert.equal(await went(), "provider+");
});

test("a failure that isn't the usual node's doesn't count", async () => {
  const broken = async () => {
    await read();
    throw new Error("the database is away");
  };
  for (let i = 0; i < 6; i++) assert.equal(await went(broken), "usual-");
  assert.equal(state().fails, 0);
});

test("the node's error counts inside another one too", async () => {
  usualWorks = false;
  const wrapped = () => read().catch((e) => { throw new Error("page failed", { cause: e }); });
  await assert.rejects(run(wrapped));
  assert.equal(state().fails, 1);
  // As a contract read fails: viem puts its own error around the node's.
  await assert.rejects(run(() => patient(() => smClient().call({ to: `0x${"11".repeat(20)}`, data: "0x01" }))));
  assert.equal(state().fails, 2);
});

test("a run cut off before its end counts as failed, and through the backup as paid", async () => {
  const cut = () => new Promise(() => {});
  run(cut);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(state().fails, 1);
  from({ fails: 3, units: 100 });
  run(cut);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([state().units, state().runs], [100 + RESERVED, 1]);
});

test("a run that was skipped changes nothing", async () => {
  from({ fails: 2 });
  await run(async () => ({ skipped: "Another run holds the lock." }));
  assert.equal(state().fails, 2);
  from({ fails: 3, runs: 1 });
  await run(async () => ({ skipped: "Another run holds the lock." }));
  assert.deepEqual([state().fails, state().runs, state().units, state().on], [3, 1, 0, false]);
  assert.deepEqual(sent, []);
});

test("what the provider bills is counted by method, and said in the run's summary", async () => {
  from({ fails: 3 });
  const done = await run(async () => {
    await read(); // 10
    await smClient().request({ method: "eth_getLogs", params: [{}] }); // 60
    await indexChain().client.request({ method: "eth_somethingNew", params: [] }); // as the dearest: 60
    return { pages: 1 };
  });
  assert.deepEqual(done, { pages: 1, backup: { units: 130 } });
  assert.equal(state().units, 130);
  assert.ok(asked.every((a) => a.startsWith("provider.example")), "both indexes' connections go through the backup");
});

test("past the day's limit it reads its usual node alone, says so once, and starts again the next day", async () => {
  usualWorks = false;
  from({ fails: 3, on: true, units: DAILY_UNITS });
  for (let i = 0; i < 4; i++) assert.equal(await went(), "usual-");
  assert.deepEqual(sent, ["The index: the backup node's limit for today is used up"]);
  assert.equal(await went(read, { now: TOMORROW }), "provider+");
  assert.deepEqual([state().day, state().units], ["2026-12-26", 10]);
});

test("a run stops asking once the limit is reached in its middle", async () => {
  process.env.INDEX_BACKUP_DAILY_UNITS = "100";
  from({ fails: 3, units: 75 });
  await assert.rejects(run(async () => { for (let i = 0; i < 50; i++) await read(); }), /used up for today/);
  assert.equal(asked.length, 3);
  assert.equal(state().units, 105);
});

test("a limit of 0 means no backup, and so does having no provider", async () => {
  usualWorks = false;
  from({ fails: 9 });
  process.env.INDEX_BACKUP_DAILY_UNITS = "0";
  assert.equal(await went(), "usual-");
  delete process.env.INDEX_BACKUP_DAILY_UNITS;
  const saved = process.env.ROBINHOOD_RPC_URL;
  delete process.env.ROBINHOOD_RPC_URL;
  assert.equal(await went(), "usual-");
  process.env.ROBINHOOD_RPC_URL = saved;
  assert.equal(await went(), "provider+");
});

test("a state table that can't be read or written doesn't stop the run", async () => {
  const away = async () => { throw new Error("away"); };
  assert.equal(await went(read, { on: { get: away, set: away } }), "usual+");
  assert.equal(await went(read, { on: { get: async () => null, set: away } }), "usual+");
});

test("other reads at the same time keep to the usual node", async () => {
  from({ fails: 3 });
  let go;
  const waiting = run(() => new Promise((r) => (go = r)));
  await new Promise((r) => setTimeout(r, 20));
  asked = [];
  await read();
  assert.deepEqual(asked, ["usual.example eth_blockNumber"]);
  go({});
  await waiting;
});

/** The node refuses while `busy()` says so. Time stands still but for the pauses, which are written down. */
function paced(busy, { until = 60_000, most = 4 } = {}) {
  const seen = { asked: 0, most: 0, pauses: [], t: 0, now: 0 };
  globalThis.fetch = async (_url, init) => {
    const { id } = JSON.parse(init.body);
    seen.asked++;
    seen.most = Math.max(seen.most, ++seen.now);
    await new Promise((r) => setTimeout(r, 1));
    seen.now--;
    const no = busy(seen);
    return new Response(JSON.stringify({ jsonrpc: "2.0", id, ...(no ? { error: { code: 429, message: "Too Many Requests" } } : { result: "0x10" }) }), { status: no ? 429 : 200, headers: { "content-type": "application/json" } });
  };
  const clock = () => seen.t;
  const wait = async (ms) => {
    seen.pauses.push(ms);
    seen.t += ms;
  };
  return { seen, go: (work) => withPace({ own: "https://usual.example/robinhood", until, most, clock, wait }, work) };
}
const reads = (n) => Promise.all(Array.from({ length: n }, (_, i) => smClient().request({ method: "eth_getCode", params: [`0x${i}`, "latest"] })));

test("a paced run reads as many at a time as it may, and a refusal makes all of them wait once", async () => {
  const well = paced(() => false);
  assert.equal((await well.go(() => reads(20))).length, 20);
  assert.deepEqual([well.seen.most, well.seen.asked, well.seen.pauses], [4, 20, []]);
  // Refused until three seconds have gone by: one pause of a second, then one of two, and every read is answered.
  const later = paced((s) => s.t < 3_000);
  let refused;
  assert.equal((await later.go(async (pace) => { const got = await reads(8); refused = pace.refused; return got; })).length, 8);
  assert.deepEqual(later.seen.pauses, [1_000, 2_000]);
  assert.equal(later.seen.asked, 8 + refused);
  assert.ok(refused <= 6, `four at once, then two: ${refused}`);
});

test("a paced run gives up when its time is over, and what is left asks nothing more", async () => {
  const never = paced(() => true, { until: 10_000 });
  await assert.rejects(never.go(() => reads(3)), (e) => e.gaveUp === true && !/limit|exceed|too many|more than/i.test(e.message));
  assert.ok(never.seen.t < 10_000);
  const ended = paced(() => false, { most: 1 });
  let left;
  await ended.go(async () => { left = reads(3).catch((e) => e); });
  assert.equal((await left).gaveUp, true);
  assert.ok(ended.seen.asked <= 1);
});
