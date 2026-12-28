// Offline tests for Trade Check (api/_tradecheck.js, api/trade-check.js, api/_orders.js). One real buy and one real sale are replayed from
// their recorded requests (fixtures/trade-check-autonomo.json); the rest stands in for the chain and for KyberSwap.
// Run from the repo root: node --test official-apis/tools/test/tradecheck.test.mjs

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createPublicClient, custom, decodeAbiParameters, decodeFunctionData, defineChain, encodeFunctionData, parseAbi, toFunctionSelector, toHex } from "viem";
import { checkExit, marketFor } from "../api/_sellcheck.js";
import { USDG, WETH } from "../api/_lib.js";
import { buyCalls, saleCalls, swapPlan, UNIVERSAL_ROUTER } from "../api/_orders.js";
import { ETH } from "../api/_pools.js";
import { PERMIT2 } from "../api/_preview.js";
import { afterTax, better, buyChecks, buyOrder, DEADLINE_SEC, gasOf, homePool, kyberWay, leastOf, prepareBuy, prepareSale, runCalls, saleChecks, soldBack, transactionsOf, withoutStanding } from "../api/_tradecheck.js";
import { routerAbi as kyberAbi } from "../api/swap.js";
import handler, { tradeAsked } from "../api/trade-check.js";

const who = (n) => `0x${n.toString(16).padStart(40, "0")}`;
const [TOKEN, WALLET, HOOK] = [who(0xffff1), who(0x71), who(0x99)];
const REC = JSON.parse(readFileSync(new URL("./fixtures/trade-check-autonomo.json", import.meta.url), "utf8"));
const word = (n) => toHex(n, { size: 32 });
const status = (checks) => Object.fromEntries(checks.map((c) => [c.code, c.status]));

const HOLDERS = { status: 200, body: { token: { holders: 500 }, summary: { largestWalletPercent: 2, top10WalletsPercent: 12, linkedGroupsPercent: 0, snipersStillHoldPercent: 0, unknownContractsPercent: 5 } } };
const report = (level = "low", summary = {}) => ({
  holders: { ...HOLDERS, body: { ...HOLDERS.body, summary: { ...HOLDERS.body.summary, ...summary } } },
  dev: { status: 200, body: { creator: {}, supply: {} } },
  risk: { status: 200, body: { risk: { level, score: 1, flags: [{ text: "something" }] }, launch: { launchedAt: "2026-11-01T00:00:00Z" } } },
});

const replay = (rec, change = (_, r) => r) => {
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
const none = async () => ({ status: "none", why: "KyberSwap has no route for this trade." });
const deps = (rec, o = {}) => ({
  client: replay(rec), pairsOf: async (a) => rec.lists[a], ethPriceOf: async () => rec.ethPrice, checksFor: async () => report(), kyberFor: none, now: () => rec.asked.now * 1000,
  launcherOf: async () => ({ known: true, creator: null }), db: null, stockDeps: { list: async () => ({ byAddress: new Map() }) }, ...o,
});
const buy = (asked = {}, o = {}) => prepareBuy({ token: REC.buy.token, wallet: REC.buy.wallet, usd: REC.buy.asked.usd, pay: REC.buy.asked.pay, ...asked }, deps(REC.buy, o));
const sell = (asked = {}, o = {}) => prepareSale({ token: REC.sell.token, wallet: REC.sell.wallet, amount: REC.sell.asked.amount, ...asked }, deps(REC.sell, o));
const execute = parseAbi(["function execute(bytes commands, bytes[] inputs, uint256 deadline) payable"]);
/** Every run comes back refused at its last call, for runs of at least `size` calls; the reads around it then don't matter. */
const refusing = (size) => (method, r, params) => {
  if (method !== "eth_simulateV1") return r;
  const blocks = params[0].blockStateCalls;
  const asRead = (calls) => ({ calls: calls.map(() => ({ status: "0x1", gasUsed: "0x5208", returnData: word(1n), logs: [] })) });
  const { calls } = blocks[0];
  if (blocks.length > 1 || calls.every((c) => c.gas !== undefined)) return r ?? blocks.map((b) => asRead(b.calls));
  if (calls.length < size) return r;
  return [{ calls: calls.map((_, i) => (i < calls.length - 1 ? { status: "0x1", gasUsed: "0x5208", returnData: "0x", logs: [] } : { status: "0x0", gasUsed: "0x5208", returnData: "0x", logs: [], error: { message: "execution reverted", data: "0x" } })) }];
};

// ---------------------------------------------------------------- a real buy, replayed

test("a real buy, replayed: checked, run, sold back, and handed out exactly as it was run", async () => {
  const d = deps(REC.buy);
  const ran = [];
  const base = d.client.request;
  d.client.request = (r, o) => (r.method === "eth_simulateV1" && ran.push(r.params[0].blockStateCalls[0].calls), base(r, o));
  const { status: s, body } = await prepareBuy({ token: REC.buy.token, wallet: REC.buy.wallet, usd: 20, pay: "eth" }, d);
  assert.equal(s, 200);
  assert.deepEqual(d.client.missed, []);
  assert.deepEqual([body.side, body.verdict, body.why, body.transactions.length, body.pays.in], ["buy", "clear", [], 1, "ETH"]);
  assert.deepEqual(status(body.checks), { token: "ok", buy: "ok", token_tax: "ok", way_out: "ok", cost: "ok", round_trip: "ok" });
  const [t] = body.transactions;
  assert.deepEqual([t.from, t.chainId, t.to, body.route.contract], [REC.buy.wallet, 4663, UNIVERSAL_ROUTER, UNIVERSAL_ROUTER]);
  // The very bytes and value that were run.
  assert.ok(ran.some((calls) => calls.length === 1 && calls[0].data === t.data && BigInt(calls[0].value) === BigInt(t.value) && calls[0].to === t.to));
  const { args } = decodeFunctionData({ abi: execute, data: t.data });
  assert.deepEqual([Number(args[2]), body.expires_at], [REC.buy.asked.now + DEADLINE_SEC, REC.buy.asked.now + DEADLINE_SEC]);
  assert.ok(body.receives.at_least < body.receives.amount && body.receives.at_least / body.receives.amount > 0.9899);
  assert.ok(body.sold_back.lost_pct > body.receives.lost_pct && body.sold_back.usd < 20);
  assert.ok(Number(t.gas) > body.gas.units && Number(t.gas) < body.gas.units * 1.31);
  assert.equal(body.next.path, `/trade/sell/${REC.buy.token}?wallet=${REC.buy.wallet}`);
});

test("a buy that a check stops has no transactions", async () => {
  for (const [checks, code] of [[report("high"), "token"], [report("low", { largestWalletPercent: 40 }), "token"]]) {
    const { status: s, body } = await buy({}, { checksFor: async () => checks });
    assert.deepEqual([s, body.verdict, body.why, body.transactions, body.expires_at], [200, "blocked", [code], [], null]);
  }
  // Two cautions: shown first, still prepared.
  const { body } = await buy({}, { checksFor: async () => report("medium", { largestWalletPercent: 9 }) });
  assert.deepEqual([body.verdict, body.why, body.transactions.length], ["look_first", ["token"], 1]);
});

test("a token that can't be sold back is stopped, though it can be bought", async () => {
  const { body } = await buy({}, { client: replay(REC.buy, refusing(4)) });
  assert.deepEqual([body.verdict, body.why, body.transactions, body.sold_back], ["blocked", ["way_out"], [], null]);
  assert.match(body.checks.find((c) => c.code === "way_out").text, /might not be able to get out/);
});

test("a buy that reverts is an answer, one that couldn't be run isn't", async () => {
  const { body } = await buy({}, { client: replay(REC.buy, refusing(1)) });
  assert.deepEqual([body.verdict, body.why, body.transactions, body.receives, body.gas], ["blocked", ["buy"], [], null, null]);
  const down = replay(REC.buy, (method, r) => (method === "eth_simulateV1" ? { error: { code: -32000, message: "down" } } : r));
  const r = await buy({}, { client: down });
  assert.deepEqual([r.status, r.body.error, r.body.transactions], [503, "source_unavailable", undefined]);
});

test("nothing is prepared unchecked, and nothing is charged for it", async () => {
  const late = await buy({}, { checksFor: async () => ({ late: true }) });
  assert.deepEqual([late.status, late.body.error, late.retryAfter], [503, "checks_slow", 60]);
  const broke = await buy({}, { checksFor: async () => { throw new Error("down"); } });
  assert.deepEqual([broke.status, broke.body.error], [503, "checks_failed"]);
  const half = await buy({}, { checksFor: async () => ({ ...report(), dev: { status: 502, body: {} } }) });
  assert.deepEqual([half.status, half.body.error], [503, "checks_failed"]);
  assert.equal((await buy({}, { checksFor: async () => ({ ...report(), holders: { status: 404, body: { error: "not_found" } } }) })).status, 404);
  assert.equal((await buy({}, { ethPriceOf: async () => { throw new Error("down"); } })).status, 503);
});

test("the wallet must have the money, in what it pays with", async () => {
  const short = await buy({ usd: 50_000, pay: "usdg" });
  assert.deepEqual([short.status, short.body.error], [400, "balance_too_low"]);
  assert.match(short.body.message, /less than \$50000 in USDG/);
  // Left to choose, it takes ETH, which the pool takes and this wallet has.
  assert.equal((await buy({ pay: "auto" })).body.pays.in, "ETH");
});

// ---------------------------------------------------------------- a real sale, replayed

test("a real sale, replayed: Sell Check's answer, with the transactions that were run", async () => {
  const d = deps(REC.sell);
  const { status: s, body } = await prepareSale({ token: REC.sell.token, wallet: REC.sell.wallet, amount: REC.sell.asked.amount }, d);
  assert.equal(s, 200);
  assert.deepEqual(d.client.missed, []);
  // Without the index, who else is selling isn't known: said, and the sale still handed out.
  assert.deepEqual([body.side, body.verdict, body.why, body.transactions.map((t) => t.to)], ["sell", "look_first", ["selling"], [REC.sell.token, PERMIT2, UNIVERSAL_ROUTER]]);
  assert.deepEqual([body.checks.find((c) => c.code === "sale").status, body.receives.in, body.parts.length], ["ok", "ETH", 3]);
  assert.ok(body.receives.at_least < body.receives.amount && body.receives.at_least / body.receives.amount > 0.9899);
  assert.equal(BigInt(decodeFunctionData({ abi: parseAbi(["function approve(address spender, uint256 amount) returns (bool)"]), data: body.transactions[0].data }).args[1]), 250_000n * 10n ** 18n);
});

test("a sale that would fail has no transactions; one that couldn't be run has them, and says so", async () => {
  const no = await sell({}, { client: replay(REC.sell, refusing(1)) });
  assert.deepEqual([no.status, no.body.verdict, no.body.transactions, no.body.receives], [200, "blocked", [], null]);
  const down = replay(REC.sell, (method, r) => (method === "eth_simulateV1" ? { error: { code: -32000, message: "down" } } : r));
  const { body } = await sell({}, { client: down });
  const sale = body.checks.find((c) => c.code === "sale");
  assert.deepEqual([body.verdict, sale.status, body.transactions.length, body.receives.amount, body.transactions[0].gas], ["look_first", "unknown", 3, null, null]);
  assert.match(sale.text, /couldn't be run first/);
  assert.ok(body.receives.at_least > 0, "its minimum still holds");
});

test("a sale that every way refuses is held back", async () => {
  const kyberFor = async () => ({ status: "ok", way: "kyberswap", calls: [{ to: ROUTER, value: 0n, data: "0x1234" }], expected: 10n ** 16n, min: 9n * 10n ** 15n, deadline: 9 });
  const { body } = await sell({}, { kyberFor, client: replay(REC.sell, refusing(1)) });
  assert.deepEqual([body.verdict, body.checks.find((c) => c.code === "sale").status, body.transactions], ["blocked", "stop", []]);
});

test("its own pools refuse and KyberSwap's way couldn't be run: handed out, and said", async () => {
  const kyberFor = async () => ({ status: "ok", way: "kyberswap", calls: [{ to: ROUTER, value: 0n, data: "0x1234" }], expected: 10n ** 16n, min: 9n * 10n ** 15n, deadline: 9 });
  const change = (method, r, params) => (method === "eth_simulateV1" && params[0].blockStateCalls[0].calls[0].to === ROUTER ? { error: { code: -32000, message: "down" } } : refusing(1)(method, r, params));
  const { body } = await sell({}, { kyberFor, client: replay(REC.sell, change) });
  assert.deepEqual([body.checks.find((c) => c.code === "sale").status, body.transactions.map((t) => t.to), body.receives.amount, body.receives.at_least], ["unknown", [ROUTER], null, 0.009]);
  assert.notEqual(body.verdict, "blocked");
});

test("Robinhood's list and the token checks can't hold the answer up", async () => {
  // The list never answers: treated as an ordinary token, checked like one.
  const began = Date.now();
  const awake = setInterval(() => {}, 500); // as an open request does
  const { body } = await buy({}, { stockDeps: { list: () => new Promise(() => {}) } });
  clearInterval(awake);
  assert.ok(Date.now() - began < 5_000);
  assert.equal(body.verdict, "clear");
});

test("Sell Check's refusals come through as they are, and a currency no pool pays in is said", async () => {
  assert.deepEqual([(await sell({ amount: "999999999999" })).status, (await sell({ amount: "999999999999" })).body.error], [400, "balance_too_low"]);
  const usdg = await sell({ receive: "usdg" });
  assert.deepEqual([usdg.status, usdg.body.error], [404, "no_route"]);
  assert.match(usdg.body.message, /Leave receive out/);
  const unread = await sell({ receive: "usdg" }, { kyberFor: async () => ({ status: "unread", why: "KyberSwap didn't answer." }) });
  assert.equal(unread.status, 503);
});

// ---------------------------------------------------------------- the transactions

const V4 = { id: "0x1", version: "v4", quote: ETH, key: { currency0: ETH, currency1: TOKEN, fee: 3_000, tickSpacing: 60, hooks: HOOK } };
const V4W = { ...V4, quote: WETH, key: { ...V4.key, currency0: WETH } };
const V3 = { id: who(0x33), version: "v3", quote: WETH, fee: 3_000 };
const V2 = { id: who(0x22), version: "v2", quote: WETH };
const CURVE = { id: who(0x11), version: "curve", quote: ETH };
const planOf = (call) => decodeFunctionData({ abi: execute, data: call.data }).args;

test("a buy in ETH is one transaction, wrapped for a WETH pool, with its minimum and its deadline", () => {
  for (const [pool, commands] of [[V4, "0x1004"], [V4W, "0x0b100c"], [V3, "0x0b000c"], [V2, "0x0b080c"]]) {
    const calls = buyCalls(TOKEN, pool, 1_000n, WALLET, { inEth: true, min: 77n, deadline: 555n });
    assert.deepEqual([calls.length, calls[0].to, calls[0].value], [1, UNIVERSAL_ROUTER, 1_000n]);
    const [got, inputs, deadline] = planOf(calls[0]);
    assert.deepEqual([got, deadline], [commands, 555n]);
    assert.ok(inputs.at(-2).includes(word(77n).slice(2)), `${pool.version}: the minimum`);
    // What the pool couldn't take goes back to the wallet, not to whoever calls the router next.
    const back = decodeAbiParameters((pool === V4 ? ["address", "address", "uint256"] : ["address", "uint256"]).map((type) => ({ type })), inputs.at(-1));
    assert.deepEqual(back.slice(-2).map(Number), [1, 0]);
  }
  const [c] = buyCalls(TOKEN, CURVE, 1_000n, WALLET, { inEth: true, min: 77n });
  const { args } = decodeFunctionData({ abi: parseAbi(["function buy(uint256 quoteIn, uint256 minTokensOut, address recipient) payable returns (uint256)"]), data: c.data });
  assert.deepEqual([c.to, c.value, args.map(String)], [CURVE.id, 1_000n, ["1000", "77", args[2]]]);
  assert.equal(args[2].toLowerCase(), WALLET);
});

test("a buy in USDG approves the exact amount, and the router only until the deadline", () => {
  const calls = buyCalls(TOKEN, { ...V3, quote: USDG }, 5_000_000n, WALLET, { min: 1n, deadline: 555n });
  assert.deepEqual(calls.map((c) => [c.to, c.value]), [[USDG, 0n], [PERMIT2, 0n], [UNIVERSAL_ROUTER, 0n]]);
  assert.ok(calls[0].data.endsWith(word(5_000_000n).slice(2)));
  assert.ok(calls[1].data.endsWith(word(5_000_000n).slice(2) + word(555n).slice(2)));
  assert.equal(planOf(calls[2])[0], "0x00");
  const onCurve = buyCalls(TOKEN, { ...CURVE, quote: USDG }, 5n, WALLET, {});
  assert.deepEqual(onCurve.map((c) => [c.to, c.value]), [[USDG, 0n], [CURVE.id, 0n]]);
});

test("a sale in a WETH pool is paid in ETH when asked, the minimum on the last step", () => {
  for (const [pool, commands] of [[V4W, "0x100c"], [V3, "0x000c"], [V2, "0x080c"]]) {
    const calls = saleCalls(TOKEN, pool, 1_000n, WALLET, "exact", { min: 77n, deadline: 555n, unwrap: true });
    const [got, inputs] = planOf(calls.at(-1));
    assert.equal(got, commands);
    const [to, min] = decodeAbiParameters([{ type: "address" }, { type: "uint256" }], inputs.at(-1));
    assert.deepEqual([to, min], ["0x0000000000000000000000000000000000000001", 77n]);
  }
  // What the router wrapped it pays itself, and what it unwraps it receives first: anything else leaves the money in the router.
  const v3 = [{ type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "bytes" }, { type: "bool" }, { type: "uint256[]" }];
  const swapOf = (call, i) => { const [to, , , , byUser] = decodeAbiParameters(v3, planOf(call)[1][i]); return [Number(to), byUser]; };
  assert.deepEqual(swapOf(saleCalls(TOKEN, V3, 1n, WALLET, "exact", { unwrap: true }).at(-1), 0), [2, true]);
  assert.deepEqual(swapOf(saleCalls(TOKEN, V3, 1n, WALLET).at(-1), 0), [1, true]);
  assert.deepEqual(swapOf(buyCalls(TOKEN, V3, 1n, WALLET, { inEth: true })[0], 1), [1, false]);
  assert.deepEqual(swapOf(buyCalls(TOKEN, { ...V3, quote: USDG }, 1n, WALLET)[2], 0), [1, true]);
  const actions = (call, i) => decodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], planOf(call)[1][i])[0];
  assert.deepEqual([actions(saleCalls(TOKEN, V4W, 1n, WALLET, "exact", { unwrap: true }).at(-1), 0), actions(buyCalls(TOKEN, V4W, 1n, WALLET, { inEth: true })[0], 1), actions(buyCalls(TOKEN, V4, 1n, WALLET, { inEth: true })[0], 0)], ["0x060c0e", "0x060b0f", "0x060c0f"]);
  // Nothing to unwrap where the pool pays in ETH itself, or in USDG.
  assert.equal(planOf(saleCalls(TOKEN, V4, 1n, WALLET, "exact", { unwrap: true }).at(-1))[0], "0x10");
  assert.equal(planOf(saleCalls(TOKEN, { ...V3, quote: USDG }, 1n, WALLET, "exact", { unwrap: true }).at(-1))[0], "0x00");
  assert.throws(() => swapPlan({ from: TOKEN, to: USDG, pool: { version: "algebra" }, amount: 1n }), /no plan/);
});

test("approvals already in force aren't asked for again; one that can't be read is", async () => {
  const calls = buyCalls(TOKEN, { ...V3, quote: USDG }, 100n, WALLET, { deadline: 555n });
  const ask = async (erc20, permit2) => {
    const client = { readContract: async ({ address }) => { const v = address === PERMIT2 ? permit2 : erc20; if (v === null) throw new Error("down"); return v; } };
    return (await withoutStanding(calls, { client, wallet: WALLET, block: 1n, amount: 100n, deadline: 555n })).map((c) => c.to);
  };
  assert.deepEqual(await ask(0n, [0n, 0, 0]), [USDG, PERMIT2, UNIVERSAL_ROUTER]);
  assert.deepEqual(await ask(100n, [0n, 0, 0]), [PERMIT2, UNIVERSAL_ROUTER]);
  assert.deepEqual(await ask(99n, [100n, 555, 0]), [USDG, UNIVERSAL_ROUTER]);
  assert.deepEqual(await ask(100n, [100n, 554, 0]), [PERMIT2, UNIVERSAL_ROUTER]); // runs out before the deadline
  assert.deepEqual(await ask(100n, [99n, 555, 0]), [PERMIT2, UNIVERSAL_ROUTER]);
  assert.deepEqual(await ask(null, null), [USDG, PERMIT2, UNIVERSAL_ROUTER]);
  // Back to zero first: both or neither.
  const zero = saleCalls(TOKEN, CURVE, 100n, WALLET, "from_zero");
  const has = (v) => withoutStanding(zero, { client: { readContract: async () => v }, wallet: WALLET, block: 1n, amount: 100n, deadline: 1n });
  assert.deepEqual([(await has(100n)).length, (await has(50n)).length], [1, 3]);
});

test("each transaction says what it is, and carries room for gas", () => {
  const calls = saleCalls(TOKEN, V3, 100n, WALLET, "from_zero", { deadline: 555n });
  const t = transactionsOf({ calls, run: { gas: [1_000n, 1_000n, 1_000n, 100_000n] }, wallet: WALLET });
  assert.deepEqual(t.map((x) => [x.gas, x.value, x.from, x.chainId]), [["1300", "0", WALLET, 4663], ["1300", "0", WALLET, 4663], ["1300", "0", WALLET, 4663], ["130000", "0", WALLET, 4663]]);
  assert.match(t[0].note, /back to zero/);
  assert.match(t[1].note, /exact amount/);
  assert.match(t[2].note, /until the deadline/);
  assert.match(t[3].note, /The trade\. It reverts/);
  for (const calls of [saleCalls(TOKEN, CURVE, 1n, WALLET), buyCalls(TOKEN, CURVE, 1n, WALLET, { inEth: true })]) assert.match(transactionsOf({ calls, run: null, wallet: WALLET }).at(-1).note, /takes no deadline/);
  assert.match(transactionsOf({ calls: saleCalls(TOKEN, V3, 1n, WALLET, "unlimited"), run: null, wallet: WALLET })[0].note, /unlimited amount/);
});

// ---------------------------------------------------------------- choosing, running, selling back

test("the better of two ways: more money, or fewer signatures when they are level", () => {
  const way = (usd, n) => ({ usd, calls: Array(n) });
  const [a, b] = [way(100, 3), way(100.1, 1)];
  assert.equal(better(a, b), b);
  assert.equal(better(b, a), b);
  assert.equal(better(way(100.3, 3), b).usd, 100.1); // 0.2% apart: level
  assert.equal(better(way(100.4, 3), b).usd, 100.4);
  assert.equal(better(b, way(100.4, 3)).usd, 100.4);
  assert.equal(better(undefined, a), a);
  assert.equal(better(a, undefined), a);
  assert.equal(better(undefined, undefined), null);
});

const simulator = (run, { before = [1_000n, 50n], after = [500n, 90n] } = {}) => async (method, params) => {
  if (method === "eth_getBlockByNumber") return { number: "0x64", timestamp: "0x65000000", baseFeePerGas: "0xa" };
  return params[0].blockStateCalls.map(({ calls }, i, all) => ({
    calls: calls.every((c) => c.gas !== undefined) ? calls.map((_, k) => ({ status: "0x1", gasUsed: "0x1", returnData: word((all.length > 1 ? after : before)[k]) })) : run(calls),
  }));
};
const good = (calls) => calls.map(() => ({ status: "0x1", gasUsed: "0x64", returnData: "0x", logs: [] }));
const failing = (at, data = "0x") => (calls) => (calls.length > at ? [...good(calls.slice(0, at)), { status: "0x0", gasUsed: "0x64", returnData: "0x", logs: [], error: { message: "execution reverted", data } }] : good(calls));

test("a run says what left and what arrived, where it stopped, or that it couldn't be done", async () => {
  const calls = buyCalls(TOKEN, V4, 5n, WALLET, { inEth: true });
  const ask = (run, o) => runCalls({ request: simulator(run, o), wallet: WALLET, calls, gives: ETH, gets: TOKEN });
  assert.deepEqual(await ask(good), { status: "ok", spent: 500n, received: 40n, gas: [100n], baseFee: 10n });
  const no = await ask(failing(0, toFunctionSelector("CurveGraduated()")));
  assert.deepEqual([no.status, no.at, no.curveDone], ["reverts", 0, true]);
  assert.equal((await ask(failing(0))).curveDone, false);
  assert.equal((await ask(() => { throw new Error("down"); })).status, "unread");
});

const bought = { status: "ok", received: 1_000n, spent: 500n };
const back = (run, { pools = [{ ...V4, quoteDecimals: 18 }], paid = ETH, bought: in_ = pools[0], quotes = [100n, 200n, 300n], after } = {}) =>
  soldBack({ request: simulator(run, after ? { after } : {}), wallet: WALLET, token: { address: TOKEN }, calls: buyCalls(TOKEN, V4, 500n, WALLET, { inEth: true }), run: bought, paid, pools, bought: in_, quoteMany: async (asks) => { if (!quotes) throw new Error("down"); return asks.map((_, i) => quotes[i]); }, inUsd: (raw) => Number(raw) });

test("sold back: in the pool bought in even when it quoted nothing, the price paid added back, the best result kept", async () => {
  const r = await back(good, { quotes: [null] });
  assert.deepEqual([r.status, r.usd], ["ok", 540]); // 40 more than before the buy, which had taken 500
  assert.equal((await back(good, { quotes: [null], paid: USDG })).usd, 40);
  // What was there to sell into before the buy: nothing, the best of the quotes, or not known.
  assert.deepEqual([r.others, (await back(good, { quotes: [77n] })).others, (await back(good, { quotes: null })).others], [0, 77, null]);
  // Two pools: the one that brings more, whatever they quoted.
  const v3 = { ...V3, quoteDecimals: 18, quote: USDG };
  const two = await back(good, { pools: [{ ...V4, quoteDecimals: 18 }, v3], quotes: [1n, 2n] });
  assert.equal(two.pool.version, "v4");
  // Bought in the first, better paid in the second.
  const deeper = [{ ...V4, quoteDecimals: 18, quote: USDG, id: "0xa" }, { ...V4, quoteDecimals: 18, quote: USDG, id: "0xb", key: { ...V4.key, fee: 500 } }];
  const paidBy = (id) => (id === "0xb" ? 900n : 90n);
  let last = null;
  const request = async (method, params) => {
    if (method === "eth_getBlockByNumber") return { number: "0x64", timestamp: "0x65000000" };
    return params[0].blockStateCalls.map(({ calls }, _, all) => {
      const swap = all[0].calls.at(-1).data;
      if (all.length > 1) last = swap.includes(word(500n).slice(2) + word(60n).slice(2)) ? "0xb" : "0xa";
      return { calls: calls.map((c, k) => ({ status: "0x1", gasUsed: "0x1", returnData: word(c.gas === undefined || k === 0 ? 0n : all.length > 1 ? paidBy(last) : 50n), logs: [] })) };
    });
  };
  const best = await soldBack({ request, wallet: WALLET, token: { address: TOKEN }, calls: buyCalls(TOKEN, V4, 500n, WALLET, { inEth: true }), run: bought, paid: ETH, pools: deeper, bought: deeper[0], quoteMany: async (asks) => asks.map(() => 1n), inUsd: (raw) => Number(raw) });
  assert.deepEqual([best.pool.id, best.usd], ["0xb", 850]);
  assert.equal((await back(good, { pools: [], bought: null })).status, "unread");
  // Bought through KyberSwap, and nothing quotes a way back: the pools are tried all the same.
  assert.equal((await back(failing(3), { quotes: [null], bought: null })).status, "reverts");
});

test("sold back: refused by the pool, by the approval, by a pool's own code, or by a curve that is done", async () => {
  // The buy, then approve, Permit2 and the sale: the sale is the fourth call.
  const hooked = [{ ...V4, hook: HOOK }];
  const [no, approval] = [await back(failing(3), { pools: hooked }), await back(failing(1), { pools: hooked })];
  // Bought in that very pool, its own code is no excuse. Bought elsewhere, it may be: another router may do.
  assert.deepEqual([no.status, no.open, approval.status, approval.open], ["reverts", false, "reverts", false]);
  assert.equal((await back(failing(3), { pools: hooked, bought: null })).open, true);
  assert.equal((await back(failing(3), { pools: [{ ...V4, hook: HOOK, launchpad: true }], bought: null })).open, false);
  assert.equal((await back(failing(3), { pools: [{ ...V4, hook: null }], bought: null })).open, false);
  assert.equal((await back(failing(3, toFunctionSelector("CurveGraduated()")))).curveDone, true);
  assert.equal((await back(failing(0))).status, "unread"); // the buy itself, which had just worked
  assert.equal((await back(() => { throw new Error("down"); })).status, "unread");
});

test("sold back: the pool it was bought in refuses, whatever the others do", async () => {
  const [a, b] = [{ ...V4, quoteDecimals: 18 }, { ...V3, quoteDecimals: 18 }];
  const inV4 = (calls) => calls.length === 4 && planOf({ data: calls[3].data })[0] === "0x10";
  // The other one takes it: sold, and said.
  const other = await back((calls) => (inV4(calls) ? failing(3)(calls) : good(calls)), { pools: [a, b] });
  assert.deepEqual([other.status, other.pool.version, other.trap], ["ok", "v3", true]);
  // The other one couldn't be run: that doesn't make it any better.
  const inV3 = (calls) => calls.length === 4 && planOf({ data: calls[3].data })[0] === "0x00";
  const unread = await back((calls) => { if (inV3(calls)) throw new Error("down"); return inV4(calls) ? failing(3)(calls) : good(calls); }, { pools: [a, b] });
  assert.equal(unread.status, "reverts");
  assert.equal((await back(good, { pools: [a, b] })).trap, false);
});

test("an exact approval refused: the two other ways are tried before giving up", async () => {
  const exact = word(1_000n).slice(2);
  const picky = (calls) => { const i = calls.findIndex((c) => c.data.startsWith("0x095ea7b3") && c.data.endsWith(exact)); return i < 0 ? good(calls) : failing(i)(calls); };
  assert.equal((await back(picky)).status, "ok");
});

// ---------------------------------------------------------------- the checks

const RUN = { status: "ok", received: 1n, spent: 1n, gas: [1n], baseFee: 1n };
const fine = { assessed: { flags: [] }, reference: null, chosen: { run: RUN }, taken: 0, back: { status: "ok", usd: 98, others: 97 }, lostPct: 1, roundTripPct: 2, maxCostPct: 5, gas: { wallet_can_pay: true, eth: 0.1 }, disagree: false, missed: { share: 0, dexes: [] }, snipeBps: 0, symbol: "T" };
const found = (o) => buyChecks({ ...fine, ...o }).filter((c) => c.status !== "ok").map((c) => `${c.code}:${c.status}`);

test("the checks on a buy, one by one", () => {
  assert.deepEqual(found(), []);
  for (const [o, want] of [
    [{ assessed: { flags: [{ level: "block", message: "x" }] } }, "token:stop"], [{ assessed: { flags: [{ level: "caution", message: "x" }, { level: "caution", message: "y" }] } }, "token:warn"],
    [{ taken: 0.6 }, "token_tax:warn"], [{ back: { status: "unread", why: "Slow." } }, "way_out:unknown"], [{ back: { status: "reverts", reason: "No." } }, "way_out:stop"],
    [{ back: { status: "reverts", reason: "No.", open: true } }, "way_out:warn"], [{ back: { status: "reverts", reason: "No.", curveDone: true } }, "way_out:warn"],
    [{ back: { status: "ok", trap: true, usd: 98, others: 97 } }, "way_out:warn"], [{ back: { status: "ok", usd: 98, others: 48.9 } }, "exit_money:warn"], [{ back: { status: "ok", usd: 98, others: 0 } }, "exit_money:warn"], [{ snipeBps: 9_000 }, "snipe_tax:warn"], [{ lostPct: 5.1 }, "cost:warn"], [{ lostPct: 24.9 }, "cost:warn"], [{ lostPct: 25 }, "cost:stop"], [{ roundTripPct: 15 }, "round_trip:warn"], [{ roundTripPct: 35 }, "round_trip:stop"],
    [{ missed: { share: 0.51, dexes: ["aero"] } }, "other_pools:unknown"], [{ disagree: true }, "pools_disagree:warn"], [{ gas: { wallet_can_pay: false, eth: 0.1 } }, "gas:warn"],
    [{ reference: { pct: 2.1 } }, "reference:warn"], [{ reference: { pct: null } }, "reference:unknown"],
  ]) assert.deepEqual(found(o), [want]);
  assert.deepEqual(found({ lostPct: 25, back: { status: "unread", why: "Slow." } }), ["way_out:unknown", "cost:stop"]);
  assert.deepEqual(found({ lostPct: 24.9, back: { status: "unread", why: "Slow." } }), ["way_out:unknown", "cost:warn"]);
  assert.deepEqual([found({ back: { status: "ok", usd: 98, others: 49 } }), found({ back: { status: "ok", usd: 98, others: null } })], [[], []]); // half, or not known
  assert.deepEqual(found({ reference: { pct: -9 } }), []); // under the share's price: said, not a warning
  // A share's price that has stopped moving is a warning whatever the gap, with its date when Chainlink gave one.
  const old = buyChecks({ ...fine, reference: { pct: 0.4, stale: true, at: Date.UTC(2026, 11, 24, 18, 4) / 1000 } }).find((c) => c.code === "reference");
  assert.equal(old.status, "warn");
  assert.match(old.text, /it last moved on 2026-12-24 at 18:04 UTC\. This Stock Token trades 0\.4% above it/);
  assert.match(buyChecks({ ...fine, reference: { pct: -1, stale: true, at: null } }).find((c) => c.code === "reference").text, /US trading is closed\. This Stock Token trades 1% under it/);
  // Trading in pools that aren't read is only a note on a Stock Token whose buy and sale back were run at a fresh, fair price.
  const elsewhere = { missed: { share: 0.8, dexes: ["aero"] } };
  const sound = { ...elsewhere, reference: { pct: 0.5, stale: false, at: null } };
  assert.deepEqual(found(sound), []);
  assert.match(buyChecks({ ...fine, ...sound }).find((c) => c.code === "other_pools").text, /^80% of its trading today is in pools that aren't read here \(aero\)\./);
  for (const [o, want] of [
    [{ reference: { pct: 0.5, stale: true, at: null } }, ["reference:warn", "other_pools:unknown"]],
    [{ reference: { pct: 2.1, stale: false, at: null } }, ["reference:warn", "other_pools:unknown"]],
    [{ back: { status: "unread", why: "Slow." } }, ["way_out:unknown", "other_pools:unknown"]],
    [{ lostPct: 5.1 }, ["cost:warn", "other_pools:unknown"]],
  ]) assert.deepEqual(found({ ...sound, ...o }).sort(), want.sort());
  // One caution is shown and doesn't stop anything, as in Safe Swap. A buy that reverts leaves nothing else to say.
  assert.deepEqual(found({ assessed: { flags: [{ level: "caution", message: "x" }] } }), []);
  assert.deepEqual(status(buyChecks({ ...fine, chosen: { run: { status: "reverts", reason: "No." } } })), { token: "ok", buy: "stop" });
});

test("a sale's checks speak of the transactions handed out", () => {
  const exit = [{ code: "sale", status: "stop", text: "x" }, { code: "token_tax", status: "skipped", text: "x" }, { code: "size", status: "stop", text: "x" }, { code: "stock_token", status: "warn", text: "x" }, { code: "creator", status: "warn", text: "x" }];
  const kyber = { way: "kyberswap", run: RUN };
  const of = (o, checks = exit) => status(saleChecks(checks, { chosen: null, unrun: null, lostPct: 1, maxCostPct: 5, gas: null, kept: null, ...o }));
  // Its own pools refuse, KyberSwap's way works: the sale is on, what the token keeps isn't known.
  assert.deepEqual(of({ chosen: kyber }), { sale: "ok", token_tax: "unknown", size: "ok", creator: "warn" });
  assert.equal(of({ chosen: kyber, lostPct: 6 }).size, "warn");
  assert.deepEqual(of({}), { sale: "stop", token_tax: "skipped", size: "stop", stock_token: "warn", creator: "warn" });
  // A pool with its own code that refuses, and nothing else to hand out: a sale that fails, not one to look at first.
  const open = [{ code: "sale", status: "warn", text: "It reverts. This pool runs code of its own, which may take another route: Safe Swap can tell." }];
  const said = (o) => saleChecks(open, { chosen: null, unrun: null, gas: null, kept: null, ...o })[0];
  assert.deepEqual([said({}).status, said({}).text, said({ unasked: true }).text], ["stop", "It reverts. KyberSwap has no way that works either.", "It reverts. KyberSwap couldn't be tried: ask again in a moment."]);
  // Only KyberSwap can take that much, and it couldn't be run: not known, rather than stopped.
  assert.deepEqual(of({ chosen: { way: "kyberswap" }, unrun: "Slow." }), { sale: "unknown", token_tax: "skipped", size: "unknown", stock_token: "warn", creator: "warn" });
  const ok = [{ code: "sale", status: "ok", text: "x" }];
  assert.deepEqual([of({}, ok).sale, of({ whole: false }, ok).sale, of({ unrun: "Slow.", chosen: { way: "direct" } }, ok).sale], ["stop", "ok", "unknown"]);
  assert.equal(of({ chosen: { way: "direct", run: RUN }, kept: { pct: 1, symbol: "NVDA" } }, ok).leftover, "ok");
});

test("the network fee, and whether the wallet can still pay it", () => {
  const run = { status: "ok", gas: [100n, 100n], baseFee: 10n ** 15n };
  assert.deepEqual(gasOf(run, { ethLeft: 3n * 10n ** 17n, ethPrice: 2_000 }), { units: 200, eth: 0.2, usd: 400, wallet_can_pay: true });
  assert.equal(gasOf(run, { ethLeft: 3n * 10n ** 17n - 1n, ethPrice: 2_000 }).wallet_can_pay, false);
  assert.deepEqual([gasOf({ status: "unread" }, {}), gasOf({ ...run, baseFee: null }, {})], [null, null]);
});

test("a v2 pool and a token that keeps 3%: the minimum is taken from what arrives, not from the quote", async () => {
  // A chain of one v2 pool: 1,000 USDG against 1,000,000 tokens. The router refuses less than the minimum in the wallet.
  const [pair, k] = [who(0x22), 10n ** 18n];
  const reserves = [1_000_000n * k, 1_000n * 10n ** 6n]; // the token's address sorts under USDG's
  const quote = (reserves[0] * 50_000_000n * 997n) / (reserves[1] * 1_000n + 50_000_000n * 997n);
  const arrives = (quote * 97n) / 100n;
  const mins = [];
  const reads = { decimals: 18, symbol: "TAX", name: "Tax", getLaunchedToken: { exists: false }, factory: "0x8bceaa40b9acdfaedf85adf4ff01f5ad6517937f", token0: TOKEN, token1: USDG, getReserves: reserves, balanceOf: 10n ** 9n, allowance: 0n };
  const client = {
    getBlockNumber: async () => 100n, getBlock: async () => ({ timestamp: 1_800_000_000n }), getBalance: async () => 10n ** 18n, call: async () => ({ data: "0x" }),
    readContract: async ({ functionName, address }) => (functionName in reads ? reads[functionName] : functionName === "poolKeys" ? null : (() => { throw Object.assign(new Error(`${functionName} ${address}`), { name: "ContractFunctionExecutionError" }); })()),
    request: async ({ method, params }) => {
      if (method === "eth_getBlockByNumber") return { number: "0x64", timestamp: "0x6b49d200", baseFeePerGas: "0x1" };
      const blocks = params[0].blockStateCalls;
      const main = blocks[0].calls;
      const reading = (calls) => calls.every((c) => c.gas !== undefined);
      const swap = main.find((c) => c.to === UNIVERSAL_ROUTER); // none when the approvals alone are run again
      const min = !swap ? null : BigInt(`0x${planOf(swap)[1][0].slice(2 + 128, 2 + 192)}`);
      const ok = min === null || min <= arrives;
      if (min !== null && blocks.length === 1 && main.length === 3) mins.push(min);
      const read = (calls, after) => ({ calls: calls.map((_, i) => ({ status: "0x1", gasUsed: "0x1", returnData: word(after ? [10n ** 9n - 50_000_000n, arrives][i] ?? 0n : [10n ** 9n, 0n][i] ?? 0n) })) });
      if (reading(main)) return blocks.map((b) => read(b.calls, false));
      const first = { calls: main.map((c, i) => (i === 2 && !ok ? { status: "0x0", gasUsed: "0x1", returnData: "0x", logs: [], error: { message: "execution reverted", data: "0x" } } : { status: "0x1", gasUsed: "0x1", returnData: "0x", logs: [] })).slice(0, ok ? main.length : 3) };
      return blocks.length === 1 ? [first] : [first, read(blocks[1].calls, true)];
    },
  };
  const pairs = [{ dexId: "uniswap", labels: ["v2"], pairAddress: pair, baseToken: { address: TOKEN }, quoteToken: { address: USDG, symbol: "USDG" }, liquidity: { quote: 1_000, usd: 2_000 }, volume: { h24: 10 } }];
  const { status: s, body } = await prepareBuy({ token: TOKEN, wallet: WALLET, usd: 50, pay: "usdg" }, { client, pairsOf: async () => pairs, ethPriceOf: async () => 2_000, checksFor: async () => report(), kyberFor: none, stockDeps: { list: async () => ({ byAddress: new Map() }) } });
  assert.equal(s, 200, JSON.stringify(body).slice(0, 200));
  assert.deepEqual([mins[0] > arrives, mins[1], mins[2]], [true, 0n, (arrives * 99n) / 100n]);
  assert.equal(body.checks.find((c) => c.code === "buy").status, "ok");
  assert.equal(body.checks.find((c) => c.code === "token_tax").status, "warn");
  assert.ok(Math.abs(body.receives.at_least / body.receives.amount - 0.99) < 1e-6);
  // Never the one without a minimum.
  assert.ok(BigInt(`0x${planOf({ data: body.transactions.at(-1).data })[1][0].slice(130, 194)}`) === (arrives * 99n) / 100n);
});

// ---------------------------------------------------------------- KyberSwap's way

const ROUTER = "0x6131b5fae19ea4f9d964eac0408e4408b66337b5";
const kyberData = (o = {}) => encodeFunctionData({ abi: kyberAbi, functionName: "swap", args: [{ callTarget: who(1), approveTarget: who(1), targetData: "0x", clientData: "0x", desc: { srcToken: USDG, dstToken: TOKEN, srcReceivers: [who(1)], srcAmounts: [1_000n], feeReceivers: [], feeAmounts: [], dstReceiver: WALLET, amount: 1_000n, minReturnAmount: 495n, flags: 0x200n, permit: "0x", ...o } }] });
const kyber = async (answers, allowance = 0n) => {
  const real = globalThis.fetch;
  const bodies = [];
  globalThis.fetch = async (url, init) => { const build = String(url).includes("/route/build"); if (build) bodies.push(JSON.parse(init.body)); const a = build ? answers.build : answers.route; return new Response(JSON.stringify(a.code === undefined ? { code: 0, data: a } : a), { status: a.http ?? 200 }); };
  const client = { readContract: async ({ functionName }) => (functionName === "balanceOf" ? 5_000n : allowance), getBalance: async () => 5_000n };
  try { return { ...(await kyberWay({ from: USDG, to: TOKEN, amount: 1_000n, wallet: WALLET, slippageBps: 100, client })), bodies }; } finally { globalThis.fetch = real; }
};
const route = { routerAddress: ROUTER, routeSummary: { amountOut: "500" } };

test("KyberSwap's swap is checked against its route before it is run", async () => {
  const build = { routerAddress: ROUTER, data: kyberData(), transactionValue: "0", amountOut: "500", gas: "1" };
  const r = await kyber({ route, build });
  assert.deepEqual([r.status, r.calls.map((c) => c.to), r.expected, r.min], ["ok", [USDG, ROUTER], 500n, 495n]);
  assert.equal(r.bodies[0].enableGasEstimation, false);
  const approved = await kyber({ route, build }, 1_000n);
  assert.deepEqual([approved.calls.length, approved.bodies[0].enableGasEstimation], [1, false]); // it is run here instead
  // Paying someone else, taking a fee or a lower minimum: never handed on.
  for (const bad of [{ dstReceiver: who(0xbad) }, { feeReceivers: [who(1)], feeAmounts: [1n] }, { minReturnAmount: 494n }]) assert.equal((await kyber({ route, build: { ...build, data: kyberData(bad) } })).status, "unread");
  assert.equal((await kyber({ route: { ...route, routerAddress: who(0xbad) }, build })).status, "unread");
  assert.equal((await kyber({ route: { code: 4008, message: "route not found" }, build })).status, "none");
  assert.equal((await kyber({ route: { code: 1, http: 500 }, build })).status, "unread");
  assert.equal((await kyber({ route: { ...route, routeSummary: { amountOut: "0" } }, build })).status, "none");
});

test("the two ways are compared by what they were run to bring", async () => {
  // KyberSwap's way brings `tokens`; the token's own pool, recorded, about 201,879.
  const kyberFor = async () => ({ status: "ok", way: "kyberswap", calls: [{ to: ROUTER, value: 1n, data: "0x1234" }], expected: 10n ** 24n, min: 10n ** 23n, deadline: 9 });
  const ask = (tokens) => {
    const change = (method, r, params) => {
      if (method !== "eth_simulateV1" || r !== undefined) return r;
      const blocks = params[0].blockStateCalls;
      // Before, then after: the second read is the token's balance.
      return blocks.map(({ calls }) => ({ calls: calls.map((c, k) => ({ status: "0x1", gasUsed: "0x64", returnData: word(c.gas !== undefined && k === 1 && blocks.length > 1 ? HAD + tokens * 10n ** 18n : k === 1 ? HAD : 10n ** 18n), logs: [] })) }));
    };
    return buy({}, { kyberFor, client: replay(REC.buy, change) });
  };
  const recorded = Object.values(REC.buy.rpc).filter((v) => Array.isArray(v) && v.length === 1 && v[0].calls.length === 2 && v[0].calls[1].returnData?.length === 66);
  const HAD = BigInt(recorded[0].calls ? 0 : recorded[0][0].calls[1].returnData);
  const [more, fewer, nothing] = [await ask(1_000_000n), await ask(100n), await ask(0n)];
  assert.deepEqual([more.body.route.through, more.body.transactions.map((t) => t.to), more.body.receives.amount], ["KyberSwap", [ROUTER], 1_000_000]);
  assert.deepEqual([fewer.body.route.through, nothing.body.route.through], ["Uniswap", "Uniswap"]);
});

test("a trap is a trap whoever routed the buy there", async () => {
  // KyberSwap's way brings more and is kept, but the pool that would have sold it refuses to take it back.
  const calls = [{ to: ROUTER, value: 1n, data: "0x1234" }];
  const kyberFor = async () => ({ status: "ok", way: "kyberswap", calls, expected: 1n, min: 1n, deadline: 9 });
  const change = (method, r, params) => {
    if (method !== "eth_simulateV1") return r;
    const blocks = params[0].blockStateCalls;
    const first = blocks[0].calls;
    if (first[0].to !== ROUTER) return r ?? blocks.map((b) => ({ calls: b.calls.map(() => ({ status: "0x1", gasUsed: "0x1", returnData: word(1n), logs: [] })) }));
    if (blocks.length === 1 && first.length === 4) return refusing(4)(method, r, params);
    return blocks.map((b, i) => ({ calls: b.calls.map(() => ({ status: "0x1", gasUsed: "0x64", returnData: word(i ? 10n ** 30n : 0n), logs: [] })) }));
  };
  const { body } = await buy({}, { kyberFor, client: replay(REC.buy, change) });
  assert.deepEqual([body.route.through, body.verdict, body.checks.find((c) => c.code === "way_out").status, body.transactions], ["KyberSwap", "blocked", "stop", []]);
});

test("a buy that pays far over the price is stopped, though it comes back whole in the run", () => {
  const cost = buyChecks({ ...fine, lostPct: 99.97, roundTripPct: 1.1 }).find((c) => c.code === "cost");
  assert.deepEqual([cost.status, /whoever sells next takes the difference/.test(cost.text)], ["stop", true]);
});

test("the pool to come back to: the one bought in, or the one that would have sold it", () => {
  const [a, b] = [{ id: "a" }, { id: "b" }];
  assert.equal(homePool({ pool: a }, { pool: b, run: { status: "ok" } }), a);
  assert.equal(homePool({ way: "kyberswap" }, { pool: b, run: { status: "ok" } }), b);
  // It refused the buy as well: it may only take a router of its own, so its refusal isn't a trap.
  for (const direct of [{ pool: b, run: { status: "reverts" } }, { pool: b, run: { status: "unread" } }, { status: "none" }, null]) assert.equal(homePool({ way: "kyberswap" }, direct), null);
});

test("a sale in another of its pools counts what the token keeps, as measured in the first", async () => {
  assert.deepEqual([afterTax(1_000n, 5.25), afterTax(1_000n, 0), afterTax(1_000n, null)], [947n, 1_000n, 1_000n]);
  const { work } = await checkExit(REC.sell.token, { wallet: REC.sell.wallet, amount: REC.sell.asked.amount }, deps(REC.sell));
  assert.deepEqual([work.taken, work.sale.status], [0, "ok"]);
});

test("the least that can arrive counts what the token keeps", () => {
  assert.equal(leastOf({ min: 99n, expected: 100n, run: { received: 100n } }), 99n);
  assert.equal(leastOf({ min: 99n, expected: 100n, run: { received: 120n } }), 99n);
  assert.equal(leastOf({ min: 990n, expected: 1_000n, run: { received: 900n } }), 891n); // a 10% tax
  assert.equal(leastOf({ min: 891n, expected: 1_000n, run: { received: 900n }, net: true }), 891n); // counted in the minimum already
});

test("a token that keeps a part: said, and the least that can arrive is below what does", async () => {
  // The recorded buy, with half of what reaches the wallet taken away.
  let had = null;
  const change = (method, r, params) => {
    if (method !== "eth_simulateV1" || !r) return r;
    const blocks = params[0].blockStateCalls;
    if (blocks.length === 1 && blocks[0].calls.every((c) => c.gas !== undefined)) had = BigInt(r[0].calls[1].returnData);
    if (blocks.length === 2 && blocks[0].calls.length === 1) { const c = r[1].calls[1]; c.returnData = word(had + (BigInt(c.returnData) - had) / 2n); }
    return r;
  };
  const { body } = await buy({}, { client: replay(REC.buy, change) });
  assert.equal(body.checks.find((c) => c.code === "token_tax").status, "warn");
  assert.ok(body.receives.at_least < body.receives.amount && body.receives.at_least / body.receives.amount > 0.98);
  assert.deepEqual([body.verdict, body.transactions], ["blocked", []]); // half of it gone is over the limit
});

test("a buy that goes through and brings nothing is a buy that fails", async () => {
  const same = (method, r) => (method === "eth_simulateV1" ? r?.map((b) => ({ ...b, calls: b.calls.map((c) => ({ ...c, returnData: c.returnData?.length === 66 ? word(5n) : c.returnData })) })) : r);
  const { body } = await buy({}, { client: replay(REC.buy, same) });
  assert.deepEqual([body.verdict, body.why, body.transactions], ["blocked", ["buy"], []]);
  assert.match(body.checks.find((c) => c.code === "buy").text, /no tokens arrive/);
});

test("at most 12 of a token's pools are read, the largest first", async () => {
  const pairs = Array.from({ length: 30 }, (_, i) => ({ chainId: "robinhood", dexId: "uniswap", labels: ["v2"], pairAddress: who(0x1000 + i), baseToken: { address: TOKEN }, quoteToken: { address: USDG, symbol: "USDG" }, liquidity: { usd: i * 200, base: 1, quote: i * 100 + 1 }, volume: {} }));
  const read = new Set();
  const client = { readContract: async ({ address }) => (read.add(address), Promise.reject(new Error("down"))) };
  await marketFor({ address: TOKEN, decimals: 18, block: 1n, launch: null }, { pairs, ethPrice: 2_000, client }).catch(() => null);
  assert.deepEqual([...read].filter((a) => a.startsWith("0x0000000000000000000000000000000000001")).sort(), pairs.slice(18).map((x) => x.pairAddress));
});

// ---------------------------------------------------------------- the question

test("the question: both sides, and what each doesn't take", () => {
  const ask = (q) => tradeAsked({ side: "buy", token: TOKEN, wallet: WALLET, usd: "50", ...q });
  assert.deepEqual(ask({}), { side: "buy", token: TOKEN, wallet: WALLET, slippageBps: 100, maxCostPct: 5, usd: 50, pay: "auto" });
  assert.deepEqual(tradeAsked({ side: "sell", token: TOKEN, wallet: WALLET, pct: "25", receive: "USDG", slippage_bps: "500" }), { side: "sell", token: TOKEN, wallet: WALLET, slippageBps: 500, maxCostPct: 5, pct: 25, amount: null, receive: "usdg" });
  const error = (q) => ask(q).error?.error;
  assert.deepEqual(
    [{ side: "swap" }, { token: "x" }, { token: USDG }, { wallet: "" }, { wallet: USDG }, { usd: "" }, { usd: "0.99" }, { usd: "50001" }, { usd: "1e3" }, { pay: "btc" }, { pct: "50" }, { receive: "eth" }, { slippage_bps: "0" }, { slippage_bps: "501" }, { chain: "base" }].map(error),
    ["bad_side", "bad_token", "bad_token", "bad_wallet", "bad_wallet", "bad_usd", "bad_usd", "bad_usd", "bad_usd", "bad_pay", "bad_amount", "bad_amount", "bad_slippage", "bad_slippage", "bad_chain"],
  );
  const sale = (q) => tradeAsked({ side: "sell", token: TOKEN, wallet: WALLET, ...q }).error?.error;
  assert.deepEqual([{ usd: "5" }, { pay: "eth" }, { receive: "btc" }, { pct: "101" }, {}].map(sale), ["bad_amount", "bad_amount", "bad_receive", "bad_pct", undefined]);
  // Sell Check's words, said for this API.
  assert.match(ask({ token: "x" }).error.message, /\/v1\/trade\/buy\/0x/);
  assert.doesNotMatch(ask({ chain: "base" }).error.message + ask({ token: "x" }).error.message + ask({ wallet: "" }).error.message, /(exit|sell).check|holds the tokens/i);
});

test("the route: GET only, the key first, and a bad question answered before anything is read", async () => {
  const call = async (req) => { const r = { headers: {} }; await handler({ headers: {}, ...req }, { setHeader: (k, v) => (r.headers[k] = v), status: (s) => ((r.status = s), { json: (b) => (r.body = b) }) }); return r; };
  assert.equal((await call({ method: "POST", query: {} })).status, 405);
  assert.deepEqual([(await call({ method: "GET", query: { side: "buy" } })).status, (await call({ method: "GET", query: { side: "buy" } })).body.error], [400, "bad_token"]);
});

test("a buy goes to a pool with an unknown hook last, and equal quotes keep the deepest pool first", () => {
  const [main, plain, odd] = [{ id: "main", hook: HOOK, launchpad: true }, { id: "plain", hook: null }, { id: "odd", hook: HOOK }];
  const order = (pools, outs, first = main) => buyOrder(pools, outs, first).map((x) => x.pool.id);
  assert.deepEqual(order([main, odd], [5n, 5n]), ["main", "odd"]); // CARD, Dec 27, 2026: the same quote, and the odd one was picked
  assert.deepEqual(order([main, odd], [5n, 6n]), ["main", "odd"]); // OFFORBIT: a better quote isn't worth unknown code
  assert.deepEqual(order([main, plain], [5n, 6n]), ["plain", "main"]); // a pool without a hook still wins on price
  assert.deepEqual(order([main, plain], [5n, 5n]), ["main", "plain"]);
  assert.deepEqual(order([main, odd], [null, 5n]), ["odd"]); // still tried when nothing else quotes
  assert.deepEqual(order([odd, plain], [6n, 5n], odd), ["odd", "plain"]); // a token whose main pool has its own hook
});
