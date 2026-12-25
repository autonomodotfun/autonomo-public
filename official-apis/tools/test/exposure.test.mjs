// Offline tests for Key Exposure (api/_exposure.js, api/exposure.js): no network, the explorer is a stand-in fetch.
// Run from official-apis/tools: node --test test/
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { encodeAbiParameters } from "viem";

process.env.BLOCKSCOUT_KEY = "test-key";
process.env.BLOCKSCOUT_RPS = "100000"; // read when _lib.js loads, so before the imports below
const { default: handler, summaryOf } = await import("../api/exposure.js");
const { AUTHORIZATION_USED, EXPOSURE_CHAINS, exposureOf, MAX_OWNERS } = await import("../api/_exposure.js");
const who = (n) => `0x${n.toString(16).padStart(40, "0")}`;
const word = (n) => `0x${n.toString(16).padStart(64, "0")}`;
const TX = word(0xabc);

/** `state[chain][address]` = { nonce, code, permits, payment, owners, threshold }; `down` = chain keys that don't answer. */
let state = {};
let down = new Set();
let noLogs = new Set(); // chains whose log search fails
let asked = [];
beforeEach(() => ((state = {}), (down = new Set()), (noLogs = new Set()), (asked = [])));

globalThis.fetch = async (url, init) => {
  const u = new URL(url);
  assert.equal(u.hostname, "api.blockscout.com");
  const chain = EXPOSURE_CHAINS.find((c) => u.pathname.startsWith(`/${c.id}/`));
  asked.push(chain.key);
  if (down.has(chain.key)) return new Response("{}", { status: 400 });
  const of = (a) => state[chain.key]?.[a.toLowerCase()] ?? {};
  if (u.pathname.endsWith("/api")) {
    if (noLogs.has(chain.key)) return Response.json({ message: "Query timeout", result: null, status: "0" });
    assert.equal(u.searchParams.get("topic0"), AUTHORIZATION_USED);
    assert.equal(u.searchParams.get("topic0_1_opr"), "and", "without it the explorer matches either topic");
    const a = `0x${u.searchParams.get("topic1").slice(26)}`;
    return Response.json(of(a).payment ? { message: "OK", result: [{ transactionHash: of(a).payment }] } : { message: "No logs found", result: [], status: "0" });
  }
  const calls = JSON.parse(init.body);
  assert.ok(calls.length <= 5, "the explorer refuses a longer batch");
  const answer = ({ method, params }) => {
    if (method === "eth_getTransactionCount") return `0x${(of(params[0]).nonce ?? 0).toString(16)}`;
    if (method === "eth_getCode") return of(params[0]).code ?? "0x";
    const { to, data } = params[0];
    if (data.startsWith("0x7ecebe00")) return word(of(`0x${data.slice(-40)}`).permits ?? 0);
    const s = of(to);
    if (data === "0xa0e67e2b") return s.owners ? encodeAbiParameters([{ type: "address[]" }], [s.owners]) : null;
    if (data === "0xe75235b8") return s.threshold === undefined ? null : word(s.threshold);
    if (data === "0xaffed0e0") return s.executed === null ? null : word(s.executed ?? 0);
  };
  // Out of order, as a batch may come back.
  return Response.json(calls.map((c) => ({ id: c.id, result: answer(c) })).reverse());
};
async function get(address, headers = {}) {
  let out;
  const res = { headers: {}, setHeader: (k, v) => (res.headers[k] = v), status: (status) => ({ json: (body) => (out = { status, body, headers: res.headers }) }) };
  await handler({ headers, query: { address } }, res);
  return out;
}

test("each trace makes the key visible, on any of the chains", async () => {
  let n = 100;
  for (const [chain, facts, how, says] of [
    ["robinhood", { nonce: 3 }, "sent_transactions", /it sent 3 transactions on Robinhood Chain\.$/],
    ["gnosis", { nonce: 1 }, "sent_transactions", /it sent a transaction on Gnosis\.$/],
    ["base", { code: `0xef0100${"ab".repeat(20)}` }, "signed_delegation", /it signed a delegation on Base\.$/],
    ["robinhood", { payment: TX }, "signed_payment", /it signed a USDG payment on Robinhood Chain\. It never sent a transaction itself/],
    ["polygon", { permits: 2 }, "signed_permit", /it signed a USDC permit on Polygon\. It never sent/],
  ]) {
    const a = who(n++);
    state = { [chain]: { [a]: facts } };
    const { status, body } = await get(a);
    assert.equal(status, 200);
    assert.deepEqual([body.verdict, body.evidence.length, body.evidence[0].how, body.evidence[0].chain], ["visible", 1, how, chain]);
    assert.match(body.summary, says);
  }
});

test("nothing found is said as that, never as safe or hidden", async () => {
  const { body } = await get(who(200));
  assert.equal(body.verdict, "no_trace_found");
  assert.equal(body.chainsRead.length, EXPOSURE_CHAINS.length);
  assert.deepEqual(body.chainsIncomplete, []);
  assert.match(body.summary, /doesn't prove/);
  assert.equal(/\bsafe\b|hidden|secure\b|at risk/i.test(body.summary), false);
});

test("a read that failed: a trace still counts, nothing found becomes unknown", async () => {
  noLogs.add("base");
  assert.equal((await get(who(300))).body.verdict, "unknown");
  state = { robinhood: { [who(301)]: { nonce: 1 } } };
  const { body } = await get(who(301));
  assert.deepEqual([body.verdict, body.chainsIncomplete], ["visible", ["base"]]);
  noLogs.clear();
  down.add("ethereum");
  const partly = (await get(who(302))).body;
  assert.deepEqual([partly.verdict, partly.chainsRead.includes("ethereum")], ["unknown", false]);
  down.clear();
  assert.equal((await get(who(302))).body.verdict, "no_trace_found", "an unfinished answer isn't kept");
});

test("Robinhood Chain and Base both down is a 503, so nobody is charged", async () => {
  down = new Set(["robinhood", "base"]);
  const { status, headers } = await get(who(400));
  assert.deepEqual([status, headers["Retry-After"]], [503, "60"]);
  down = new Set(["base"]);
  assert.deepEqual([(await get(who(401))).status, (await get(who(401))).body.verdict], [200, "unknown"], "one of them is enough to answer");
});

test("a contract has no key of its own; its nonce isn't a trace", async () => {
  state = { base: { [who(500)]: { nonce: 1, code: "0x6080" } } };
  const { body } = await get(who(500));
  assert.deepEqual([body.kind, body.verdict, body.evidence], ["contract", "not_a_wallet", []]);
});

test("a Safe: its owners decide, against the number it needs", async () => {
  const safe = who(600);
  const [a, b, c] = [601, 602, 603].map(who);
  const set = (threshold, owners = [a, b, c]) => (state.robinhood = { ...state.robinhood, [safe]: { nonce: 9, code: "0x6080", owners, threshold } });
  state = { robinhood: { [a]: { nonce: 1 } }, base: { [b]: { payment: TX } } };
  set(3);
  let r = await exposureOf(safe);
  assert.deepEqual([r.kind, r.verdict, r.visibleOwners, r.threshold, r.ownerCount], ["multisig", "below_threshold", 2, 3, 3]);
  assert.match(summaryOf(r), /^A Safe: 2 of its 3 owners' public keys are visible, and it takes 3 to move money\.$/);
  assert.deepEqual(r.owners.map((o) => o.verdict), ["visible", "visible", "no_trace_found"]);
  set(1);
  asked = [];
  r = await exposureOf(safe);
  assert.deepEqual([r.verdict, r.owners.map((o) => o.verdict)], ["visible", ["visible", "not_checked", "not_checked"]]);
  assert.match(summaryOf(r), /at least 1 of its 3 owners' public keys is visible/);
  // An owner whose reads failed, an owner that is a contract, or no time left: not certain, so not "below".
  set(3);
  noLogs.add("ethereum");
  assert.equal((await exposureOf(safe)).verdict, "unknown");
  noLogs.clear();
  state.base[c] = { code: "0x6080" };
  assert.equal((await exposureOf(safe)).verdict, "unknown");
  delete state.base[c];
  let t = 0;
  const late = await exposureOf(safe, { now: () => (t += 20_000) });
  assert.deepEqual([late.verdict, ...late.owners.map((o) => o.verdict)], ["unknown", "not_checked", "not_checked", "not_checked"], "past the budget, no owner is started");
});

test("a Safe that has executed a transaction is never called below its number: that published signatures", async () => {
  const [safe, a, b] = [650, 651, 652].map(who);
  const set = (executed) => (state = { robinhood: { [safe]: { code: "0x6080", owners: [a, b], threshold: 2, executed }, [a]: { nonce: 1 } } });
  set(0);
  assert.equal((await exposureOf(safe)).verdict, "below_threshold");
  set(3);
  const r = await exposureOf(safe);
  assert.deepEqual([r.verdict, r.executed, r.visibleOwners], ["unknown", 3, 1]);
  assert.match(summaryOf(r), /at least 1 of its 2 owners' public keys is visible.*executed 3 transactions.*more of them may be visible\.$/);
  set(null);
  assert.equal((await exposureOf(safe)).verdict, "unknown", "couldn't be read");
});

/** A network where some reads are refused: `facts[chain][address]` as in `state`, `code: null` for a refused code read,
 * `rpcFails` for a chain that says nothing about it. */
const partly = (facts) => ({
  rpc: async (chain, list) => {
    const [method, [first]] = list[0];
    const f = facts[chain.key]?.[method === "eth_call" ? first.to : first] ?? {};
    if (f.rpcFails) throw new Error("no answer");
    if (method === "eth_call") return [encodeAbiParameters([{ type: "address[]" }], [f.owners]), word(f.threshold), word(f.executed ?? 0)];
    return [`0x${(f.nonce ?? 0).toString(16)}`, f.code === undefined ? "0x" : f.code, word(f.permits ?? 0)];
  },
  payment: async (chain, a) => facts[chain.key]?.[a]?.payment ?? null,
});

test("a contract whose code couldn't be read isn't taken for a wallet: its count starts at 1, and it can pay by x402", async () => {
  const [contract, safe] = [who(655), who(656)];
  for (const facts of [{ nonce: 1, code: null }, { nonce: 1, code: null, payment: TX }, { rpcFails: true, payment: TX }]) {
    const alone = await exposureOf(contract, { net: partly({ base: { [contract]: facts } }) });
    assert.deepEqual([alone.verdict, alone.evidence], ["unknown", []], JSON.stringify(facts));
    const owner = await exposureOf(safe, { net: partly({ base: { [safe]: { code: "0x6080", owners: [contract], threshold: 1 }, [contract]: facts } }) });
    assert.deepEqual([owner.verdict, owner.visibleOwners, owner.owners[0].verdict], ["unknown", 0, "unknown"], JSON.stringify(facts));
  }
  // A trace on a chain that was read still counts.
  const wallet = await exposureOf(contract, { net: partly({ base: { [contract]: { rpcFails: true } }, robinhood: { [contract]: { payment: TX } } }) });
  assert.equal(wallet.verdict, "visible");
});

test("a Safe that signed a payment or permit is never called below its number, though it executed nothing", async () => {
  const [safe, a, b] = [657, 658, 659].map(who);
  const on = (more) => (state = { base: { [safe]: { code: "0x6080", owners: [a, b], threshold: 2, executed: 0, ...more }, [a]: { nonce: 1 } } });
  on({});
  assert.equal((await exposureOf(safe)).verdict, "below_threshold");
  on({ payment: TX });
  let r = await exposureOf(safe);
  assert.deepEqual([r.verdict, r.visibleOwners, r.evidence], ["unknown", 1, [{ chain: "base", how: "signed_payment", token: "USDC", tx: TX }]]);
  assert.match(summaryOf(r), /It signed a USDC payment, which made public the signatures of the owners who approved, so more of them may be visible\.$/);
  on({ permits: 1 });
  r = await exposureOf(safe);
  assert.equal(r.verdict, "unknown");
  assert.match(summaryOf(r), /It signed a USDC permit,/);
  on({});
  noLogs.add("base");
  assert.equal((await exposureOf(safe)).verdict, "unknown", "the search for a payment failed");
});

test("a Safe on two chains: only the first is checked, and that is said", async () => {
  const safe = who(660);
  state = { robinhood: { [safe]: { code: "0x6080", owners: [who(661)], threshold: 1 } }, base: { [safe]: { code: "0x6080", owners: [who(662)], threshold: 1 }, [who(662)]: { nonce: 1 } } };
  const r = await exposureOf(safe);
  assert.deepEqual([r.verdict, r.chain, r.alsoOn], ["below_threshold", "robinhood", ["base"]]);
  assert.match(summaryOf(r), /the one on Robinhood Chain; the same address is a contract on Base too, not checked\.$/);
});

test("a delegated wallet's count isn't said to be transactions it sent: a delegation raises it too", async () => {
  state = { robinhood: { [who(670)]: { nonce: 1, code: `0xef0100${"ab".repeat(20)}` } } };
  assert.match((await get(who(670))).body.summary, /it signed a transaction or delegation on Robinhood Chain, and 1 more trace\.$/);
});

test("an owner whose reads drag on is left unchecked, so the answer fits the gateway's wait", async (t) => {
  const [safe, slow] = [who(680), who(681)];
  const calls = { rpc: async (chain, list) => {
    if (list[0][1][0] === slow) return new Promise(() => {});
    if (list[0][0] === "eth_call") return [encodeAbiParameters([{ type: "address[]" }], [[slow]]), word(1), word(0)];
    return chain.key === "robinhood" ? ["0x1", "0x6080", word(0)] : ["0x0", "0x", word(0)];
  }, payment: async () => null };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const asked_ = exposureOf(safe, { net: calls, now: () => 0, budgetMs: 1_000 });
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(6_001);
  const r = await asked_;
  assert.deepEqual([r.verdict, r.owners[0].verdict], ["unknown", "not_checked"]);
});

test("a contract that only pretends to be a Safe is a contract", async () => {
  for (const [i, s] of [{ owners: [who(1)] }, { owners: [], threshold: 1 }, { owners: [who(1)], threshold: 2 }, { owners: [who(1)], threshold: 0 }].entries()) {
    state = { robinhood: { [who(700 + i)]: { code: "0x6080", ...s } } };
    assert.equal((await exposureOf(who(700 + i))).kind, "contract", JSON.stringify(s));
  }
  const many = Array.from({ length: MAX_OWNERS + 5 }, (_, i) => who(800 + i));
  state = { robinhood: { [who(710)]: { code: "0x6080", owners: many, threshold: 12 } } };
  const r = await exposureOf(who(710));
  assert.deepEqual([r.owners.length, r.ownerCount, r.verdict], [MAX_OWNERS, MAX_OWNERS + 5, "unknown"]);
});

test("the door: a bad address, a wrong key, a missing setup", async () => {
  for (const bad of ["", "0x12", "vitalik.eth", `${who(1)}00`]) assert.equal((await get(bad)).status, 400);
  process.env.TOOLS_API_KEY = "k".repeat(20);
  assert.equal((await get(who(1), { "x-api-key": "no" })).status, 401);
  delete process.env.TOOLS_API_KEY;
  const keep = process.env.BLOCKSCOUT_KEY;
  process.env.BLOCKSCOUT_KEY = "";
  assert.equal((await get(who(1))).status, 503);
  process.env.BLOCKSCOUT_KEY = keep;
});

test("the answer never carries the explorer's key", async () => {
  state = { robinhood: { [who(900)]: { nonce: 1 } } };
  assert.equal(JSON.stringify((await get(who(900))).body).includes("test-key"), false);
});
