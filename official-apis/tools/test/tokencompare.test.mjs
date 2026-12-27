// Offline tests for Token Compare (api/_tokencompare.js, api/token-compare.js). Three real tokens are replayed from their recorded requests
// (fixtures/token-compare.json): one that trades normally, one whose main pool takes a buy and refuses the sale, beside a second one holding
// cents, and one with an empty pool. The last two carry made-up names and addresses. `rows` holds what was answered that day.
// Run from the repo root: node --test official-apis/tools/test/tokencompare.test.mjs

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createPublicClient, custom, defineChain, toFunctionSelector, toHex } from "viem";
import { apart, balanceSlot, compareTokens, flagsOf, inTheEnd, keptBy, mainMissed, MAX_TOKENS, orderOf, quoteAll, sellTest, sharedPrices, stockFor, tradeOf } from "../api/_tokencompare.js";
import { USDG, WETH } from "../api/_lib.js";
import { UNIVERSAL_ROUTER } from "../api/_orders.js";
import { ETH, UNISWAP } from "../api/_pools.js";
import { cashBehind, middleOf, middleSold, poolsThrough, readMiddle } from "../api/_middle.js";
import { marketFor, skippedFor, skippedText } from "../api/_sellcheck.js";
import { readReferences } from "../api/_smstocks.js";
import handler, { compareAsked } from "../api/token-compare.js";

const who = (n) => `0x${n.toString(16).padStart(40, "0")}`;
const word = (n) => toHex(n, { size: 32 });
const REC = JSON.parse(readFileSync(new URL("./fixtures/token-compare.json", import.meta.url), "utf8"));
const MID = JSON.parse(readFileSync(new URL("./fixtures/token-compare-middle.json", import.meta.url), "utf8"));
const [NORMAL, TRAP, EMPTY] = REC.tokens;
const NVDA = "0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec";

const replay = (change = (_, r) => r, rec = REC) => {
  const missed = [];
  const request = async ({ method, params }) => {
    const key = method + JSON.stringify(params ?? [], (_, v) => (typeof v === "bigint" ? `0x${v.toString(16)}` : v));
    const r = rec.rpc[createHash("sha256").update(key).digest("hex").slice(0, 16)];
    const changed = change(method, r === undefined ? undefined : structuredClone(r), params);
    if (changed === undefined) throw (missed.push(key.slice(0, 160)), new Error(`not recorded: ${key.slice(0, 160)}`));
    if (changed?.error) throw Object.assign(new Error(changed.error.message), changed.error);
    return changed;
  };
  const chain = defineChain({ id: 4663, name: "rh", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: ["http://x"] } } });
  return Object.assign(createPublicClient({ chain, transport: custom({ request }, { retryCount: 0 }) }), { missed });
};
const deps = (o = {}) => ({ client: replay(), pairsOf: async (a) => REC.lists[a] ?? [], ethPriceOf: async () => REC.ethPrice, stockDeps: { list: async () => ({ byAddress: new Map() }) }, wallet: REC.wallet, ...o });
const codes = (row) => row.flags.map((f) => f.code);

// ---------------------------------------------------------------- three real tokens, replayed

test("three real tokens, replayed: one ranked, and neither the trap nor the empty pool", async () => {
  const d = deps();
  const { status, body } = await compareTokens(REC.tokens, REC.usd, d);
  assert.equal(status, 200);
  assert.deepEqual(d.client.missed, []);
  const [a, b, c] = body.tokens;
  assert.deepEqual([a.token, b.token, c.token], REC.tokens);
  assert.deepEqual(body.tokens, REC.rows.three);
  assert.deepEqual([a.sell_test, codes(a)], ["ok", []]);
  assert.ok(a.buy.cost_pct > 0 && a.round_trip_loss_pct > a.buy.cost_pct && a.round_trip_loss_pct < 15 && a.sell.receives_usd < REC.usd);
  // The trap quotes a fair buy: only the run shows it.
  assert.deepEqual([b.sell_test, codes(b).includes("cant_sell"), b.buy.cost_pct < 5], ["refused", true, true]);
  // Its main pool lists thousands of dollars that nobody can sell into.
  assert.ok(REC.lists[TRAP].some((p) => p.liquidity?.usd > 10_000) && b.money_to_sell_into_usd < 5);
  assert.deepEqual([codes(c), c.buy.cost_pct > 90, c.round_trip_loss_pct], [["no_exit_money"], true, 100]);
  assert.deepEqual(body.order.cheapest_round_trip.map((x) => x.token), [NORMAL]);
  assert.deepEqual(body.order.not_ranked.map((x) => [x.token, x.why]), [[TRAP, "cant_sell"], [EMPTY, "no_exit_money"]]);
  assert.equal("eligibility" in body, false);
});

test("the main pool refuses the sale: put aside, said, not ranked, and the figures come from the others", async () => {
  let told = 0;
  const change = (method, r, params) => {
    if (method === "eth_simulateV1" && JSON.stringify(params).includes(NORMAL.slice(2)) && !told++) r[0].calls[r[0].calls.length - 2] = { status: "0x0", error: { message: "execution reverted", data: "0x" } };
    return r;
  };
  const d = deps({ client: replay(change) });
  const { body } = await compareTokens([NORMAL, TRAP], REC.usd, d);
  assert.deepEqual([d.client.missed, body.tokens[0]], [[], REC.rows.refusing]);
  const [row, plain] = [body.tokens[0], REC.rows.three[0]];
  assert.deepEqual([row.sell_test, codes(row), body.order.cheapest_round_trip, body.order.not_ranked[0].why], ["ok", ["main_pool_refuses"], [], "main_pool_refuses"]);
  assert.ok(row.buy.pool !== plain.buy.pool && row.sell.pool !== plain.sell.pool && row.money_to_sell_into_usd < plain.money_to_sell_into_usd);
});

test("the best pool to buy in isn't the best to sell in: the run goes through both, as the costs do", async () => {
  const d = deps();
  const { body } = await compareTokens([NORMAL, EMPTY], 1, d);
  assert.deepEqual([d.client.missed, body.tokens[0]], [[], REC.rows.two_pools]); // a run of anything else isn't recorded
  assert.notEqual(body.tokens[0].buy.pool, body.tokens[0].sell.pool);
  assert.equal(body.tokens[0].sell_test, "ok");
});

test("traded against a Stock Token: buying it first and selling it last are in every cost", async () => {
  const HEDGE = Object.keys(REC.lists).find((a) => ![...REC.tokens, NVDA].includes(a));
  const stockDeps = { list: async () => ({ byAddress: new Map([[NVDA, { address: NVDA, symbol: "NVDA", name: "NVDA", decimals: 18 }]]) }), referencesOf: (l, q) => readReferences(l, { ...q, quote: async () => null }) };
  const d = deps({ stockDeps });
  const { status, body } = await compareTokens([HEDGE, NORMAL], REC.usd, d);
  assert.deepEqual([status, d.client.missed, body.tokens[0]], [200, [], REC.rows.paid_in_stock]);
  assert.deepEqual([body.tokens[0].traded_against, "eligibility" in body], ["NVDA", true]);
});

test("a tax on both sides, seen in the run: every cost counts it", async () => {
  // The recorded token, with a tenth of the buy and half of the sale taken away.
  const change = (method, r, params) => {
    if (method !== "eth_simulateV1" || !JSON.stringify(params).includes(NORMAL.slice(2))) return r;
    const calls = r[0].calls;
    const [got, before, after] = [2, 3, calls.length - 1].map((i) => BigInt(calls[i].returnData));
    calls[2].returnData = word((got * 9n) / 10n);
    calls.at(-1).returnData = word(before + (after - before) / 2n);
    return r;
  };
  const [plain, taxed] = await Promise.all([compareTokens(REC.tokens, REC.usd, deps()), compareTokens(REC.tokens, REC.usd, deps({ client: replay(change) }))]).then((x) => x.map((r) => r.body.tokens[0]));
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1.2, `${a} against ${b}`);
  const left = (pct) => 100 - pct;
  near(left(taxed.buy.cost_pct), left(plain.buy.cost_pct) * 0.9);
  near(left(taxed.sell.cost_pct), left(plain.sell.cost_pct) * 0.5);
  near(left(taxed.round_trip_loss_pct), left(plain.round_trip_loss_pct) * 0.45);
  near((taxed.buy.tokens / plain.buy.tokens) * 100, 90);
  assert.ok(codes(taxed).includes("token_tax"));
});

test("larger pools on another DEX don't take the places of the ones that can be read", async () => {
  const others = [1, 2, 3, 4].map((n) => ({ ...REC.lists[NORMAL][0], dexId: "ramses", labels: ["v3"], pairAddress: who(0x500 + n), liquidity: { usd: 9e8, base: 1, quote: 1e5 }, volume: { h24: 1 } }));
  const { body } = await compareTokens(REC.tokens, REC.usd, deps({ pairsOf: async (a) => (a === NORMAL ? [...others, ...REC.lists[a]] : (REC.lists[a] ?? [])) }));
  const [got, want] = [body.tokens[0], REC.rows.three[0]];
  assert.deepEqual([got.status, got.buy, got.sell, got.round_trip_loss_pct], ["ok", want.buy, want.sell, want.round_trip_loss_pct]);
});

test("one that can't be read doesn't sink the others", async () => {
  const lost = who(0xdead02);
  const change = (_, r, params) => (JSON.stringify(params ?? []).includes(lost.slice(2)) ? { error: { code: -32000, message: "down" } } : r);
  const { status, body } = await compareTokens([...REC.tokens, lost], REC.usd, deps({ client: replay(change), pairsOf: async (a) => (a === lost ? null : REC.lists[a]) }));
  assert.equal(status, 200);
  assert.deepEqual(body.tokens.map((r) => r.status), ["ok", "ok", "ok", body.tokens[3].status]);
  assert.ok(["unread", "not_found"].includes(body.tokens[3].status) && body.tokens[3].message);
  assert.equal(body.order.not_ranked.length, 3);
});

test("what didn't answer is asked for a second time in the same call: a list, a chain read or a sell test", async () => {
  // Each fails once, for one token, then answers.
  const once = (bad) => { let left = 1; return (m, r, p) => (left && bad(m, JSON.stringify(p ?? [])) ? (left--, { error: { code: -32005, message: "Too Many Requests" } }) : r); };
  let lists = 0;
  for (const o of [
    { pairsOf: async (a) => { if (a === NORMAL && lists++ === 0) throw new Error("down"); return REC.lists[a] ?? []; } },
    { client: replay(once((m, p) => m === "eth_call" && p.includes(NORMAL.slice(2)))) },
    { client: replay(once((m, p) => m === "eth_simulateV1" && p.includes(NORMAL.slice(2)))) },
  ]) assert.deepEqual((await compareTokens(REC.tokens, REC.usd, deps(o))).body.tokens, REC.rows.three);
  assert.equal(lists, 2);
});

test("half of it missing, no ETH price, or nothing to compare: not charged", async () => {
  const down = (bad) => (_, r, params) => (JSON.stringify(params ?? []).includes(bad.slice(2)) ? { error: { code: -32000, message: "down" } } : r);
  const half = await compareTokens([NORMAL, TRAP], REC.usd, deps({ pairsOf: async (a) => { if (a === TRAP) throw new Error("down"); return REC.lists[a]; } }));
  assert.deepEqual([half.status, half.body.error], [503, "source_unavailable"]);
  const eth = await compareTokens([NORMAL, TRAP], REC.usd, deps({ ethPriceOf: async () => { throw new Error("down"); } }));
  assert.deepEqual([eth.status, /ETH price/.test(eth.body.message)], [503, true]);
  const none = await compareTokens([NORMAL, TRAP], REC.usd, deps({ pairsOf: async () => [], client: replay((m, r, p) => (m === "eth_call" ? { error: { code: 3, message: "execution reverted", data: "0x" } } : down(who(1))(m, r, p))) }));
  assert.equal(none.status, 503); // the launchpad couldn't be asked: not the same as no token
});

test("without a simulator there's no answer to pay for; with one test missing, it is said and not ranked", async () => {
  const off = (only) => replay((m, r, p) => (m === "eth_simulateV1" && JSON.stringify(p).includes(only) ? { error: { code: -32601, message: "no such method" } } : r));
  const none = await compareTokens(REC.tokens, REC.usd, deps({ client: off("") }));
  assert.deepEqual([none.status, /simulator/.test(none.body.message)], [503, true]);
  const { status, body } = await compareTokens(REC.tokens, REC.usd, deps({ client: off(NORMAL.slice(2)) }));
  assert.deepEqual([status, body.tokens.map((r) => r.sell_test), body.order.cheapest_round_trip], [200, ["unknown", "refused", "ok"], []]);
  assert.equal(body.order.not_ranked[0].why, "sell_untested");
  // What is only for this file never reaches the answer.
  assert.equal(JSON.stringify(body).includes("down"), false);
});

test("the simulator silent for half of them or more, or for one beside others unread: not charged", async () => {
  const off = (...only) => replay((m, r, p) => (m === "eth_simulateV1" && only.some((a) => JSON.stringify(p).includes(a.slice(2))) ? { error: { code: 429, message: "Too Many Requests" } } : r));
  const two = await compareTokens(REC.tokens, REC.usd, deps({ client: off(NORMAL, TRAP) }));
  assert.deepEqual([two.status, /2 of the 3/.test(two.body.message)], [503, true]);
  // One untested and one unread leave one of three with an answer.
  const mixed = await compareTokens(REC.tokens, REC.usd, deps({ client: off(NORMAL), pairsOf: async (a) => { if (a === TRAP) throw new Error("down"); return REC.lists[a]; } }));
  assert.deepEqual([mixed.status, /2 of the 3/.test(mixed.body.message)], [503, true]);
});

// ---------------------------------------------------------------- the sell test

const TOKEN = who(0xffff1);
const W = who(0x71);
const V4 = { id: "0x1", version: "v4", quote: ETH, key: { currency0: ETH, currency1: TOKEN, fee: 3_000, tickSpacing: 60, hooks: who(0x99) } };
const USDG_POOL = { id: who(0x33), version: "v3", quote: USDG, fee: 500 };
const node = (answer) => {
  const seen = [];
  const request = async ({ method, params }) => {
    if (method === "eth_getBlockByNumber") return { number: params[0], timestamp: "0x65000000", baseFeePerGas: "0xa" };
    seen.push(params);
    return [{ calls: answer(params[0].blockStateCalls[0].calls, seen.length) }];
  };
  return { client: { request }, seen };
};
/** Every call works; the two reads say what is held. */
const works = ({ money = 1_000n, got = 100n, fail = null, data = "0x" } = {}) => (calls) => calls.map((c, i) => (i === fail ? { status: "0x0", error: { message: "execution reverted", data } } : { status: "0x1", returnData: word(i === 0 ? money : got) }));
const ask = (answer, o = {}) => { const n = node(answer); return sellTest({ client: n.client, token: { address: TOKEN, block: 100n }, pool: V4, amount: 1_000n, out: 100n, wallet: W, ...o }).then((r) => Object.assign(r, { seen: n.seen })); };

test("the sell test: the buy, then half of it sold, from a wallet given the money for that block only", async () => {
  const r = await ask(works());
  assert.deepEqual([r.status, r.keeps_pct, r.seen.length], ["ok", 0, 1]);
  const [{ blockStateCalls: [block], validation }, at] = r.seen[0];
  assert.deepEqual([validation, at, Object.keys(block.stateOverrides), block.calls.length, block.calls.every((c) => c.from === W)], [false, "0x64", [W], 8, true]);
  assert.ok(BigInt(block.stateOverrides[W].balance) > 1_000n);
  // Paid in USDG: its balance is set where USDG keeps it.
  const usdg = await ask(works(), { pool: USDG_POOL });
  const o = usdg.seen[0][0].blockStateCalls[0].stateOverrides;
  assert.deepEqual([Object.keys(o).sort(), o[USDG].stateDiff[balanceSlot(USDG, W)]], [[W, USDG].sort(), word(1_000n)]);
  // The slots of a real wallet: read on chain for USDG and for a Stock Token.
  assert.notEqual(balanceSlot(USDG, W), balanceSlot(NVDA, W));
});

test("a new wallet for each test, when none is given", async () => {
  const [a, b] = [await ask(works(), { wallet: undefined }), await ask(works(), { wallet: undefined })];
  const from = (r) => r.seen[0][0].blockStateCalls[0].calls[0].from;
  assert.match(from(a), /^0x[0-9a-f]{40}$/);
  assert.notEqual(from(a), from(b));
});

test("the sell test: who refused, and what isn't known", async () => {
  // 0 the money, 1 the buy, 2 the tokens, 3 the money left, 4 approve, 5 Permit2, 6 the sale, 7 the money.
  assert.deepEqual([(await ask(works({ fail: 6 }))).status, (await ask(works({ fail: 1 }))).status], ["refused", "buy_refused"]);
  assert.equal((await ask(works({ got: 0n }))).status, "buy_refused");
  assert.equal((await ask(works({ money: 999n }))).status, "unknown");
  assert.equal((await ask(works({ fail: 6, data: toFunctionSelector("CurveGraduated()") }))).status, "unknown");
  assert.equal((await ask(() => { throw new Error("down"); })).status, "unknown");
  // What the sale paid, over half of what the pool quotes for all of it.
  const pays = (calls) => calls.map((c, i) => ({ status: "0x1", returnData: word(i === 7 ? 455n : i === 3 ? 5n : i === 0 ? 1_000n : 100n) }));
  assert.deepEqual([(await ask(pays, { quoted: 1_000n })).brought, (await ask(pays)).brought], [0.9, null]);
  assert.deepEqual([(await ask(works({ money: 999n }))).down, (await ask(() => { throw new Error("down"); })).down, (await ask(works({ fail: 6 }))).down], [true, true, undefined]);
  // A tax on the buy is measured; one that takes over half leaves nothing to sell.
  assert.deepEqual([(await ask(works({ got: 90n }))).status, (await ask(works({ got: 90n }))).keeps_pct], ["ok", 10]);
  const most = await ask(works({ got: 40n, fail: 6 }));
  assert.deepEqual([most.status, /keeps over half/.test(most.reason)], ["refused", true]);
});

test("bought in one pool and sold in another: the one the cost of the sale comes from", async () => {
  const r = await ask(works(), { into: USDG_POOL });
  const { calls } = r.seen[0][0].blockStateCalls[0];
  // What the wallet holds of USDG is read on both sides of the sale, and the buy is still paid in ETH.
  assert.deepEqual([calls.length, BigInt(calls[1].value), calls[3].to, calls[3].data, calls[7].data], [8, 1_000n, USDG, calls[7].data, calls[3].data]);
  assert.notEqual(calls[0].to, USDG);
});

test("a pool that refuses is put aside and the others are tried; a crumb of a pool beside a trap is no way out", async () => {
  const [a, b, c, d] = ["a", "b", "c", "d"].map((id) => ({ id }));
  /** Pools in the order they quote, best first, with what each brings back; `says` is what a run finds by the pool sold in. */
  const go = async (list, says, o = {}) => {
    const runs = [];
    const quotes = async (left) => { const all = list.filter(([p]) => left.includes(p)); const back = all.filter(([, usd]) => usd !== null).sort((x, y) => y[1] - x[1])[0]; return { buy: all.length ? { pool: (o.buyIn && left.includes(o.buyIn) ? o.buyIn : all[0][0]) } : null, back: back ? { pool: back[0], usd: back[1] } : null }; };
    const r = await tradeOf({ pools: list.map(([p]) => p), usd: 100, quotes, run: async ({ buy, into }) => (runs.push(buy.pool.id + into.id), says[into.id] ?? { status: "ok" }), ...o });
    return { ...r, runs, out: r.refused.map((x) => x.pool.id) };
  };
  const no = { status: "refused", reason: "x" };
  const fine = await go([[a, 95], [b, 90]], {});
  assert.deepEqual([fine.test.status, fine.runs, fine.out], ["ok", ["aa"], []]);
  // Bought in one and sold in the other: that one is tested. It refuses: put aside, and the next is used for both.
  const lies = await go([[a, 90], [b, 99]], { b: no });
  assert.deepEqual([lies.test.status, lies.runs, lies.out, lies.pools.map((p) => p.id)], ["ok", ["ab", "aa"], ["b"], ["a"]]);
  // A pool that refuses the buy is put aside too.
  const shut = await go([[a, 95], [b, 90]], { a: { status: "buy_refused", reason: "x" } });
  assert.deepEqual([shut.test.status, shut.out], ["ok", ["a"]]);
  // The trap quotes no sale and the other holds cents: said to refuse, with the trap's own figures.
  const crumb = await go([[a, null], [b, 0.3]], { a: no });
  assert.deepEqual([crumb.test.status, crumb.runs, crumb.out, crumb.pools.length], ["refused", ["aa", "bb"], [], 2]);
  // An empty pool isn't a trap: the sale goes through and brings little.
  assert.deepEqual([(await go([[a, 0.1]], {})).test.status, (await go([[a, null]], {})).test.status], ["ok", "ok"]);
  // All of them refuse, three at most are tried, and none after eight seconds.
  const all = { a: no, b: no, c: no, d: no };
  assert.deepEqual((await go([[a, 95], [b, 94], [c, 93], [d, 92]], all)).runs, ["aa", "bb", "cc"]);
  let t = 0;
  assert.deepEqual((await go([[a, 95], [b, 94]], all, { now: () => (t += 9_000) })).runs, ["aa"]);
  // Not knowing isn't refusing, and a second try that fails leaves what the first one found.
  assert.deepEqual((await go([[a, 95], [b, 94]], { a: { status: "unknown", reason: "x" } })).runs, ["aa"]);
  let n = 0;
  const lost = await tradeOf({ pools: [a, b], usd: 100, quotes: async () => { if (n++) throw new Error("down"); return { buy: { pool: a }, back: { pool: a, usd: 95 } }; }, run: async () => no });
  assert.deepEqual([lost.test.status, lost.refused], ["refused", []]);
  assert.equal((await tradeOf({ pools: [a], usd: 100, quotes: async () => ({ buy: null, back: null }), run: async () => no })).test.status, "buy_refused");
  await assert.rejects(tradeOf({ pools: [a], usd: 100, quotes: async () => { throw new Error("down"); }, run: async () => no }));
});

test("an approval refused: the two other ways are tried", async () => {
  const picky = await ask((calls, n) => works(n === 1 ? { fail: 4 } : {})(calls));
  assert.deepEqual([picky.status, picky.seen.length], ["ok", 2]);
  const never = await ask(works({ fail: 4 }));
  assert.deepEqual([never.status, never.seen.length], ["refused", 3]);
  // The sale itself refused isn't asked again.
  assert.equal((await ask(works({ fail: 6 }))).seen.length, 1);
});

// ---------------------------------------------------------------- quotes, flags, orders

test("the best pool for each side, and the way back from the money there is now", async () => {
  const pool = (id, priceUsd) => ({ id, priceUsd, quoteDecimals: 6, quoteUsd: 1 });
  const [a, b] = [pool("a", 2), pool("b", 2)];
  const token = { decimals: 18 };
  // Buys: 45 and 49 tokens for $100. Sales of $100: 97 and 90. Back: 95 in the first only.
  const answers = [[45n * 10n ** 18n, 97_000_000n, 49n * 10n ** 18n, 90_000_000n], [95_000_000n, null]];
  const asked = [];
  const r = await quoteAll({ token, pools: [a, b], usd: 100, quoteMany: async (x) => (asked.push(x), answers[asked.length - 1]) });
  assert.deepEqual([r.buy.pool.id, r.buy.usd, r.sell.pool.id, r.sell.usd, r.back.pool.id, r.back.usd], ["b", 98, "a", 97, "a", 95]);
  assert.deepEqual([...r.paid].map(([p, x]) => [p.id, x]), [["a", 95_000_000n], ["b", null]]);
  // The sale is quoted in the pool the way back goes through, the one that is tested, and not in one that pays a little more.
  const other = [answers[0], [94_000_000n, 95_000_000n]];
  let n = 0;
  const same = await quoteAll({ token, pools: [a, b], usd: 100, quoteMany: async () => other[n++] });
  assert.deepEqual([same.back.pool.id, same.sell.pool.id, same.sell.usd], ["b", "b", 90]);
  assert.ok(asked[1].every((x) => x.side === "sell" && x.amountIn === 49n * 10n ** 18n));
  const none = await quoteAll({ token, pools: [a], usd: 100, quoteMany: async (x) => x.map(() => null) });
  assert.deepEqual(none, { buy: null, sell: null, back: null, paid: new Map() });
});

test("a pool paid in a Stock Token: what the dollars buy of it goes in, and what selling it on leaves decides", async () => {
  const token = { decimals: 18 };
  const [stock, usdg] = [{ id: "s", quote: NVDA, priceUsd: 1, quoteDecimals: 18, quoteUsd: 100 }, { id: "u", quote: USDG, priceUsd: 1, quoteDecimals: 6, quoteUsd: 1 }];
  const asked = [];
  const quoteMany = async (x) => (asked.push(x), x.map((a) => (a.side === "buy" ? 98n * 10n ** 18n : a.pool === stock ? 99n * 10n ** 16n : 98_500_000n)));
  const through = new Map([[NVDA, { amount: 97n * 10n ** 16n, keeps: 0.98 }]]);
  const r = await quoteAll({ token, pools: [stock, usdg], usd: 100, quoteMany, through });
  assert.deepEqual(asked[0].filter((x) => x.side === "buy").map((x) => x.amountIn), [97n * 10n ** 16n, 100_000_000n]);
  // $99 of NVDA is worth $97.02 once sold on: the USDG pool's $98.50 is better.
  assert.deepEqual([r.sell.pool.id, r.back.pool.id], ["u", "u"]);
  // Nobody sells that much of the Stock Token: its pool can't be bought in, and can still be sold in.
  asked.length = 0;
  await quoteAll({ token, pools: [stock], usd: 100, quoteMany, through: new Map([[NVDA, { amount: null, keeps: 0.98 }]]) });
  assert.deepEqual(asked[0].map((x) => x.side), ["sell"]);
  const of = (outs) => stockFor({ address: NVDA, decimals: 18, pools: outs.map((_, i) => ({ id: i, quoteUsd: 1, quoteDecimals: 6 })) }, 100, { block: 1n, client: {}, quoterOf: () => async () => outs });
  assert.deepEqual([await of([5n, 7n, null]), await of([null]), await of([])], [7n, null, null]);
});

const good = { usd: 100, test: { status: "ok", keeps_pct: 0 }, kept: { buy: 1, sell: 1 }, backUsd: 95, disagree: false, missed: { share: 0, dexes: [] }, symbol: "T", paid: new Map([[V4, 1n]]) };
test("a sale paid in a Stock Token counts once that is sold too; pools apart on price", () => {
  assert.deepEqual([inTheEnd({ usd: 95 }, undefined), inTheEnd({ usd: 95 }, 94), inTheEnd({ usd: 95 }, null), inTheEnd(null, undefined)], [95, 94, null, null]);
  const p = (priceUsd, exitLiquidityUsd = 5_000, active = true) => ({ priceUsd, exitLiquidityUsd, active });
  assert.deepEqual([apart([p(1), p(1.019)]), apart([p(1), p(1.03)]), apart([p(1), p(1.03, 999)]), apart([p(1), p(1.03, 5_000, false)])], [false, true, false, false]);
});

test("a Stock Token is named, and has no market cap: what is on chain isn't the company", async () => {
  const list = async () => ({ byAddress: new Map([[NORMAL, { address: NORMAL, symbol: "NVDA", decimals: 18 }]]) });
  const { body } = await compareTokens(REC.tokens, REC.usd, deps({ stockDeps: { list } }));
  assert.deepEqual([body.tokens[0].stock_token, body.tokens[0].market_cap_usd, body.tokens[1].stock_token], ["NVDA", null, undefined]);
  assert.ok(body.tokens[1].market_cap_usd > 0);
  // The list can't be read: only the launchpad's own token is known not to be one.
  const lost = await compareTokens(REC.tokens, REC.usd, deps({ stockDeps: { list: async () => { throw new Error("down"); } } }));
  assert.deepEqual(lost.body.tokens.map((r) => r.market_cap_usd !== null), [true, false, false]);
});

test("what a token keeps: seen in the run, never in a quote", () => {
  assert.deepEqual(keptBy({ keeps_pct: 0, brought: 1.03 }), { buy: 1, sell: 1 });
  assert.deepEqual(keptBy({ keeps_pct: 5, brought: 0.5 }), { buy: 0.95, sell: 0.5 });
  assert.deepEqual(keptBy({ keeps_pct: 0.5, brought: 0.995 }), { buy: 1, sell: 1 }); // rounding, not a tax
  // Nothing to hold it against, or no run.
  assert.deepEqual([keptBy({ keeps_pct: 0, brought: null }), keptBy({ status: "unknown" })], [{ buy: 1, sell: 1 }, { buy: 1, sell: 1 }]);
});

test("the flags, one by one", () => {
  const found = (o) => flagsOf({ ...good, ...o }).map((f) => f.code);
  assert.deepEqual(found({}), []);
  for (const [o, want] of [
    [{ test: { status: "refused", reason: "x" } }, "cant_sell"], [{ test: { status: "buy_refused", reason: "x" } }, "cant_buy"], [{ test: { status: "unknown", reason: "x" } }, "sell_untested"],
    [{ kept: { buy: 0.95, sell: 1 } }, "token_tax"], [{ kept: { buy: 1, sell: 0.6 } }, "token_tax"], [{ backUsd: 49.9 }, "no_exit_money"], [{ backUsd: null }, "no_exit_money"],
    [{ missed: { share: 0.51, dexes: ["aero"] } }, "other_pools"], [{ disagree: true }, "pools_disagree"],
    [{ refused: [{ pool: V4, reason: "x" }], main: V4 }, "main_pool_refuses"], [{ refused: [{ pool: USDG_POOL, reason: "x" }], main: V4 }, "pool_left_out"],
  ]) assert.deepEqual(found(o), [want]);
  // The largest pool quotes no sale and another one does. With no way out at all, that is what is said instead.
  const paid = new Map([[USDG_POOL, 1n]]);
  assert.deepEqual([found({ paid, main: V4 }), found({ paid, main: USDG_POOL }), found({ paid: new Map(), main: V4, backUsd: null }), found({ paid, main: V4, refused: [{ pool: V4, reason: "x" }] })], [["main_pool_refuses"], [], ["no_exit_money"], ["main_pool_refuses"]]);
  // Half of it lost: to the token's own tax, or because there is no money. Not the same thing.
  assert.deepEqual([found({ kept: { buy: 0.7, sell: 0.6 }, backUsd: 40 }), found({ kept: { buy: 0.7, sell: 0.6 }, backUsd: 5 }), found({ kept: { buy: 1, sell: 0 }, backUsd: 0 })], [["token_tax", "heavy_tax"], ["token_tax", "no_exit_money"], ["token_tax", "heavy_tax"]]);
  assert.deepEqual([found({ backUsd: 50 }), found({ missed: { share: 0.5, dexes: [] } })], [[], []]);
  assert.match(flagsOf({ ...good, kept: { buy: 0.95, sell: 0.9 } })[0].text, /about 5% when it is bought, and about 10% when it is sold/);
});

const listed = (id, { quote = WETH, symbol = "WETH", dex = "uniswap", side = 0, usd = 2_000, vol = 0 }) => ({ dexId: dex, pairAddress: id, baseToken: { address: NORMAL }, quoteToken: { address: quote, symbol }, priceUsd: String(usd / 1_000), priceNative: "0.001", liquidity: { quote: side, usd: 1e9 }, volume: { h24: vol } });
test("the main pool, when it isn't among those read", () => {
  const pools = [{ id: "a", exitLiquidityUsd: 20_000 }, { id: "b", exitLiquidityUsd: 15_000 }];
  const ask = (side, share, o = {}) => mainMissed({ pairs: [listed("a", { side: 10 }), listed("B", { side: 7.5 }), listed("OTHER", { quote: who(7), symbol: "AI", usd: 0.5, side, dex: "up" })], address: NORMAL, pools, missed: { share }, ...o });
  assert.deepEqual(ask(80_000, 0.9), { id: "other", symbol: "AI", dex: "up" }); // $40,000 against the $35,000 read
  // Mostly traded elsewhere, and more money here: PONS. Or larger, and hardly traded. Or listed as worth a billion, with nothing to sell into.
  assert.deepEqual([ask(60_000, 0.9), ask(80_000, 0.5), ask(0, 0.9)], [null, null, null]);
  // The pool it was launched in couldn't be priced, and nobody lists it.
  const skipped = [{ quote: NVDA, symbol: null, share: null }];
  assert.deepEqual([ask(0, 0, { skipped, launchPair: NVDA })?.id, ask(0, 0, { skipped, launchPair: who(7) }), ask(0, 0, { launchPair: NVDA })], [null, null, null]);
  assert.ok(ask(0, 0, { skipped, launchPair: NVDA }));
});

test("a side pool's figures are said to be that, and what was skipped is always told", () => {
  const lost = { id: "0xmain", symbol: "AI", dex: "uniswap" };
  const found = (o) => flagsOf({ ...good, ...o }).map((f) => f.code);
  const missed = { share: 0.99, dexes: ["uniswap"] };
  assert.deepEqual([found({ lost, missed }), found({ lost, missed, backUsd: 5 }), found({ lost, missed, backUsd: null, filled: false, test: { status: "buy_refused", reason: "x" } })], [["main_pool_unread"], ["main_pool_unread", "no_exit_money"], ["main_pool_unread", "cant_buy", "no_exit_money"]]);
  // The token refusing comes first, and a thin side pool isn't taken for a dying token.
  assert.deepEqual(found({ lost, missed, test: { status: "refused", reason: "x" } }), ["cant_sell", "main_pool_unread"]);
  assert.deepEqual(found({ middle: "AI" }), ["paid_in_token"]);
  assert.match(flagsOf({ ...good, lost, missed })[0].text, /0xmain, paid in AI, on uniswap\), and 99% of its trading/);
  assert.doesNotMatch(flagsOf({ ...good, lost, missed, backUsd: 5 })[1].text, /bad sign/);
  assert.deepEqual([found({ skipped: [{ symbol: "NVDA", share: 0.05 }] }), found({ unlisted: true })], [["stock_pool_skipped"], ["pools_not_listed"]]);
  const all = [{ quote: NVDA, quoteSymbol: "NVDA", volume24hUsd: 25 }, { quote: USDG, quoteSymbol: "USDG", volume24hUsd: 75 }];
  assert.deepEqual([skippedFor(new Set([NVDA]), all), skippedFor(new Set([NVDA]), []), skippedFor(new Set(), all)], [[{ quote: NVDA, symbol: "NVDA", share: 0.25 }], [{ quote: NVDA, symbol: null, share: null }], []]);
  assert.match(skippedText(skippedFor(new Set([NVDA]), all)), /paid in NVDA weren't read.* 25% of its trading today/);
  assert.match(skippedText(skippedFor(new Set([NVDA]), [])), /the Stock Token it was launched against/);
});

test("the pool it was launched in can't be priced: a row of its other pools here, no answer from Sell Check", async () => {
  const id = who(0x21);
  const token = { address: NORMAL, decimals: 18, symbol: "T", block: 1n, launch: { pairToken: NVDA, phase: 2, poolFee: 0, tickSpacing: 1 } };
  const pairs = [{ ...listed(id, { quote: USDG, symbol: "USDG", side: 5_000, vol: 10 }), labels: ["v2"] }, { ...listed(who(0x22), { quote: NVDA, symbol: "NVDA", side: 9, vol: 90 }), labels: ["v2"] }];
  const client = { readContract: async ({ functionName }) => ({ factory: UNISWAP.v2Factory, token0: NORMAL, token1: USDG, getReserves: [10n ** 24n, 5_000n * 10n ** 6n] })[functionName] };
  const ask = (o, paidOf = async () => ({ stocks: new Map(), unread: new Set([NVDA]) })) => marketFor(token, { pairs, ethPrice: 2_000, client, paidOf, ...o });
  const row = await ask({ partial: true });
  assert.deepEqual([row.pools.map((p) => p.id), row.skipped], [[id], [{ quote: NVDA, symbol: "NVDA", share: 0.9 }]]);
  assert.equal((await ask({})).refusal.status, 503);
  // Priced by its reference, with its own pools never listed: what it can be bought and sold for isn't known, so it isn't used either.
  const listless = async () => ({ stocks: new Map([[NVDA, { symbol: "NVDA", usd: 100, decimals: 18, pools: [], listless: true }]]), unread: new Set() });
  assert.deepEqual((await ask({ partial: true }, listless)).skipped.map((s) => s.symbol), ["NVDA"]);
});

test("the orders: only what can be bought, sold and got out of", () => {
  const row = (token, round_trip_loss_pct, money, flags = [], status = "ok") => ({ token, symbol: token, status, round_trip_loss_pct, money_to_sell_into_usd: money, flags: flags.map((code) => ({ code })) });
  const o = orderOf([row("a", 5, 100), row("b", -1, null), row("c", 2, 900, ["other_pools", "token_tax", "pools_disagree"]), row("d", 0, 9e9, ["cant_sell"]), row("e", 0, 9e9, ["cant_buy"]), row("f", 0, 9e9, ["sell_untested"]), row("g", 0, 9e9, ["other_pools", "no_exit_money"]), row("h", null, 9e9), { token: "i", status: "no_pool" }, row("j", 0, 9e9, ["main_pool_refuses"]), row("k", 0, 9e9, ["token_tax", "heavy_tax"]), row("l", 9, 1, ["pool_left_out"]), row("m", 0, 9e9, ["main_pool_unread", "no_exit_money"]), row("n", 8, 2, ["stock_pool_skipped"])]);
  assert.deepEqual([o.cheapest_round_trip.map((x) => x.token), o.most_money_to_sell_into.map((x) => x.token)], [["b", "c", "a", "n", "l"], ["c", "a", "n", "l"]]);
  assert.deepEqual(o.not_ranked.map((x) => x.why), ["cant_sell", "cant_buy", "sell_untested", "no_exit_money", "no_quote", "no_pool", "main_pool_refuses", "heavy_tax", "main_pool_unread"]);
});

test("a Stock Token is priced once for all the tokens traded against it", async () => {
  let n = 0;
  const paidOf = sharedPrices(async ([a]) => (n++, a === NVDA ? { stocks: new Map([[a, { symbol: "NVDA" }]]), unread: new Set() } : { stocks: new Map(), unread: new Set([a]) }));
  const list = async () => ({ byAddress: new Map([[NVDA, {}]]) });
  const [x, y, own] = [await paidOf([NVDA], { of: who(1), list }), await paidOf([NVDA, who(9)], { of: who(2), list }), await paidOf([who(9)], { of: NVDA, list })];
  assert.deepEqual([n, x.stocks.get(NVDA).symbol, y.stocks.size, [...y.unread]], [2, "NVDA", 1, [who(9)]]);
  assert.deepEqual([own.stocks.size, own.unread.size], [0, 0]); // a Stock Token's own pools against others aren't followed
  // A price that couldn't be had isn't kept: the next to ask gets a new try, and those asking together share one.
  await Promise.all([paidOf([who(9)], { of: who(1), list }), paidOf([who(9)], { of: who(2), list })]);
  assert.equal(n, 3);
});

// ---------------------------------------------------------------- the question

test("the question: 2 to 10 tokens, once each, and a size", () => {
  const ten = Array.from({ length: MAX_TOKENS }, (_, i) => who(i + 0x100));
  assert.deepEqual(compareAsked({ tokens: `${NORMAL.toUpperCase().replace("0X", "0x")}, ${TRAP},${NORMAL}` }), { tokens: [NORMAL, TRAP], usd: 100 });
  assert.equal(compareAsked({ tokens: ten.join(","), usd: "10000" }).tokens.length, 10);
  const error = (q) => compareAsked({ tokens: `${NORMAL},${TRAP}`, ...q }).error?.error;
  assert.deepEqual(
    [{ tokens: "" }, { tokens: NORMAL }, { tokens: `${NORMAL},${NORMAL}` }, { tokens: [...ten, who(5)].join(",") }, { tokens: `${NORMAL},x` }, { tokens: `${NORMAL},${WETH}` }, { usd: "0" }, { usd: "10001" }, { usd: "1e3" }, { usd: "-5" }, { chain: "base" }, { usd: "250.5" }].map(error),
    ["bad_tokens", "bad_tokens", "bad_tokens", "bad_tokens", "bad_tokens", "bad_tokens", "bad_usd", "bad_usd", "bad_usd", "bad_usd", "bad_chain", undefined],
  );
});

test("the route: GET only, and a bad question answered before anything is read", async () => {
  const call = async (req) => { const r = { headers: {} }; await handler({ headers: {}, query: {}, ...req }, { setHeader: (k, v) => (r.headers[k] = v), status: (s) => ((r.status = s), { json: (b) => (r.body = b) }) }); return r; };
  assert.deepEqual([(await call({ method: "POST" })).status, (await call({ method: "GET" })).body.error], [405, "bad_tokens"]);
});

// ---------------------------------------------------------------- a main pool paid in another normal token (_middle.js)

const [DECL, AI] = [MID.token, MID.middle];
const midDeps = (change, o = {}) => ({ client: replay(change, MID), pairsOf: async (a) => MID.lists[a] ?? [], ethPriceOf: async () => MID.ethPrice, stockDeps: { list: async () => ({ byAddress: new Map() }) }, wallet: MID.wallet, ...o });
const callsOf = (params) => params[0].blockStateCalls[0].calls;

test("DECLAWDE, replayed: quoted and run the whole way through AI, and ranked", async () => {
  const d = midDeps();
  const { status, body } = await compareTokens([DECL], MID.usd, d);
  assert.deepEqual([status, d.client.missed], [200, []]);
  const [row] = body.tokens;
  assert.deepEqual(row, MID.row);
  assert.deepEqual([row.sell_test, row.traded_against, codes(row)], ["ok", "AI", ["paid_in_token"]]);
  // Its side pool costs 25% for the same dollars.
  assert.ok(row.round_trip_loss_pct > 2 && row.round_trip_loss_pct < 5 && row.sell.receives_usd < 100);
  assert.deepEqual([body.order.cheapest_round_trip.map((x) => x.token), body.order.not_ranked], [[DECL], []]);
  // What AI's own pools would pay for the AI in it, under what that AI is listed at.
  const [pool] = MID.lists[DECL].filter((p) => p.quoteToken.symbol === "AI");
  assert.ok(row.money_to_sell_into_usd > 10_000 && row.money_to_sell_into_usd < pool.liquidity.quote * 0.0296);
  // AI is no Stock Token: nothing about who may hold those.
  assert.equal("eligibility" in body, false);
});

test("the run starts with ETH or USDG only, and ends with it", async () => {
  const runs = [];
  await compareTokens([DECL], MID.usd, midDeps((method, r, params) => (method === "eth_simulateV1" && runs.push(params), r)));
  const last = runs.at(-1)[0].blockStateCalls[0];
  assert.deepEqual(Object.keys(last.stateOverrides), [MID.wallet]); // ETH: no token was put in the wallet
  assert.equal(last.calls.filter((c) => c.to.toLowerCase() === UNIVERSAL_ROUTER).length, 4); // four trades: to AI, to DECLAWDE, back to AI, out of it
});

test("the way out of the token in the middle is shut: never ranked", async () => {
  const shut = midDeps((method, r, params) => {
    if (method !== "eth_simulateV1") return r;
    const swaps = callsOf(params).map((c, i) => [c.to.toLowerCase(), i]).filter(([to]) => to === UNIVERSAL_ROUTER);
    if (swaps.length === 4) r[0].calls[swaps[3][1]] = { status: "0x0", error: { message: "execution reverted", data: "0x" } };
    return r;
  });
  const { body } = await compareTokens([DECL], MID.usd, shut);
  assert.deepEqual(body.order.cheapest_round_trip, []);
  assert.ok(["main_pool_refuses", "cant_sell"].includes(body.order.not_ranked[0].why), JSON.stringify(body.order.not_ranked));
});

test("the token in the middle can't be read, or could be a Stock Token: the side pool's figures, not ranked, as before", async () => {
  let asked = 0;
  const failing = await compareTokens([DECL], MID.usd, midDeps(undefined, { pairsOf: async (a) => (a === AI ? (asked++, null) : MID.lists[a]) }));
  assert.deepEqual([codes(failing.body.tokens[0]), failing.body.order.not_ranked[0].why, asked], [["main_pool_unread"], "main_pool_unread", 2]); // asked for a second time
  // Without Robinhood's list, AI could be a Stock Token whose price nobody checked.
  const blind = await compareTokens([DECL], MID.usd, midDeps(undefined, { stockDeps: { list: async () => null } }));
  assert.deepEqual(codes(blind.body.tokens[0]), ["main_pool_unread", "stock_pool_skipped"]);
});

test("which token to go through: the unread main pool's, on Uniswap, and never USDG, ETH or a Stock Token", () => {
  const [X, M, S] = [who(0xa1), who(0xa2), who(0xa3)];
  const pool = (id, quote, { dex = "uniswap", side = 10, labels = ["v4"] } = {}) => ({ dexId: dex, labels, pairAddress: id, baseToken: { address: X }, quoteToken: { address: quote }, priceUsd: "2", priceNative: "1", liquidity: { quote: side } });
  const pairs = [pool("0x1", M), pool("0x2", S, { side: 99 }), pool("0x3", USDG, { side: 999 }), pool("0x4", who(0xa4), { dex: "aero", side: 9_999 })];
  const not = new Map([[S, {}]]);
  const go = (o) => middleOf({ pairs, address: X, not, ...o });
  assert.deepEqual([go({ lost: { id: "0x1" } }), go({ lost: { id: "0x2" } }), go({ lost: { id: "0x3" } }), go({ lost: { id: "0x4" } }), go({ lost: { id: null } })], [M, null, null, null, null]);
  // No pool read at all: the largest that fits, or what it was launched against.
  assert.deepEqual([go({}), middleOf({ pairs: null, address: X, launchPair: M, not }), middleOf({ pairs: null, address: X, launchPair: S, not }), middleOf({ pairs: null, address: X, launchPair: X, not })], [M, M, null, null]);
});

test("a made-up token says it is worth millions: what counts is what its own pools hold in real money", async () => {
  const [X, FAKE] = [who(0xb1), who(0xb2)];
  // One FAKE costs $2,100 in a pool of 1 FAKE and 2,100 USDG. The token's pool holds 1,000 of them: "$2,100,000".
  const fakePool = { id: who(0xb3), version: "v2", quote: USDG, quoteDecimals: 6, quoteUsd: 1, quoteName: "USDG", active: true, exitLiquidityUsd: 2_100, priceUsd: 2_100, reserves: { tokenReserve: 10n ** 18n, quoteReserve: 2_100n * 10n ** 6n } };
  const middle = { address: FAKE, symbol: "FAKE", decimals: 18, usd: 2_100, pools: [fakePool], middle: true };
  const pairs = [{ dexId: "uniswap", labels: ["v2"], pairAddress: who(0xb4), baseToken: { address: X }, quoteToken: { address: FAKE, symbol: "FAKE" }, priceUsd: "2.1", priceNative: "0.001", liquidity: { quote: 1_000, usd: 4_200_000 }, volume: { h24: 1e6 } }];
  const client = { readContract: async ({ functionName }) => ({ factory: UNISWAP.v2Factory, token0: X, token1: FAKE, getReserves: [10n ** 24n, 10n ** 21n] })[functionName] };
  const [pool] = await poolsThrough({ address: X, decimals: 18, block: 1n, launch: null }, middle, { pairs, ethPrice: 2_000, client });
  assert.ok(pool.exitLiquidityUsd > 1_900 && pool.exitLiquidityUsd < 2_100, String(pool.exitLiquidityUsd));
  // $100 of what it calls its worth brings what the pool pays, and nothing at all when nobody buys it.
  const [sold] = await middleSold(middle, [10n ** 18n], { block: 1n, client });
  assert.ok(sold.usd > 1_000 && sold.usd < 1_060);
  assert.equal(await cashBehind({ ...middle, pools: [{ ...fakePool, reserves: { tokenReserve: 0n, quoteReserve: 0n } }] }, 1_000, { block: 1n, client }), 0);
  // Under $2,000 in its own pools its price says nothing: it isn't gone through.
  const token = { getBlock: async () => ({ timestamp: 1n }), readContract: async ({ functionName }) => ({ decimals: 18, symbol: "FAKE", name: "Fake", getLaunchedToken: { exists: true, phase: 9, pairToken: ETH }, factory: UNISWAP.v2Factory, token0: FAKE, token1: USDG, getReserves: [10n ** 18n, 900n * 10n ** 6n] })[functionName] };
  const own = (side) => async () => [{ dexId: "uniswap", labels: ["v2"], pairAddress: who(0xb3), baseToken: { address: FAKE }, quoteToken: { address: USDG }, liquidity: { quote: side } }];
  const read = (pairsOf) => readMiddle(FAKE, { block: 1n, ethPrice: 2_000, client: token, pairsOf });
  assert.deepEqual([await read(own(900)), await read(async () => null), await read(async () => { throw new Error("down"); })], [{ none: true }, { failed: true }, { failed: true }]);
  assert.deepEqual([(await read(own(5_000))).middle, (await read(own(5_000))).usd], [true, 900]);
});

test("the sell test through a token in the middle: what each step says", async () => {
  const M = who(0xc1);
  const [mUsdg, mPool] = [{ id: who(0xc2), version: "v3", quote: USDG, fee: 500 }, { id: who(0xc3), version: "v3", quote: M, fee: 3_000 }];
  // Balances by who is asked and how often: 0 USDG given, 4 the middle token, 8 the tokens, 9 it again, 13 it once more, then USDG before and after.
  const run = ({ came = 1_000n, back = 480n, refuse = null, end = 47n } = {}) => (calls, n) => calls.map((c, i) => {
    if (refuse && refuse(i, n, calls)) return { status: "0x0", error: { message: "execution reverted", data: "0x" } };
    const value = i === 0 ? 100n : i === 4 ? came : i === 8 ? 100n : i === 9 ? 0n : i === 13 ? back : i === calls.length - 1 ? end : 0n;
    return { status: "0x1", returnData: word(value) };
  });
  const way = (o = {}) => ({ address: M, symbol: "MID", buy: { pool: mUsdg, amountIn: 100n, out: 1_000n }, sell: async () => ({ pool: mUsdg, out: 47n }), ...o });
  const go = (answer, o = {}) => ask(answer, { pool: mPool, amount: 1_000n, quoted: 960n, way: way(o) });
  const fine = await go(run());
  assert.deepEqual([fine.status, fine.keeps_pct, fine.brought, fine.seen.length], ["ok", 0, 1, 2]);
  const { stateOverrides } = fine.seen[0][0].blockStateCalls[0];
  assert.deepEqual(Object.keys(stateOverrides).sort(), [W, USDG].sort()); // never given the middle token
  // Less out of the last sale than its pool says: counted as kept.
  assert.equal(Math.round((await go(run({ end: 40n }))).brought * 100), 85);
  // The middle token keeps a part, can't be bought, or nobody takes it back.
  assert.deepEqual([(await go(run({ came: 900n }))).status, (await go(run({ refuse: (i) => i === 3 }))).status, (await go(run(), { sell: async () => null })).status], ["buy_refused", "buy_refused", "refused"]);
  const stuck = await go(run({ refuse: (i, _, calls) => calls.length > 14 && i === calls.length - 2 }));
  assert.deepEqual([stuck.status, /can't be sold on/.test(stuck.reason)], ["refused", true]);
  // It refuses the exact approval, as AI does: the next kind is tried, and the sale at the end uses it at once.
  const picky = await go(run({ refuse: (i, n) => i === 5 && n === 1 }));
  assert.deepEqual([picky.status, picky.seen.length], ["ok", 3]);
  // A hair less than the quote: what came is what is spent.
  const hair = await go(run({ came: 999n }));
  assert.deepEqual([hair.status, hair.seen.length], ["ok", 3]);
});
