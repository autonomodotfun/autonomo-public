// Offline tests for Sell Check (api/_sellcheck.js, api/sell-check.js). One real answer is replayed from its recorded requests
// (fixtures/sell-check-autonomo.json); the rest stands in for the chain. The database is a real Postgres in memory.
// Run from the repo root: node --test official-apis/tools/test/sellcheck.test.mjs

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { createPublicClient, custom, decodeAbiParameters, decodeFunctionData, defineChain, encodeAbiParameters, encodeErrorResult, keccak256, parseAbi, toHex } from "viem";
import { canSend, checkExit, checksOf, comparedTo, drainOf, flowsOf, largestThrough, partRow, quoteParts, rawOf, rowsOf, runSale, trySale, verdictOf } from "../api/_sellcheck.js";
import { APPROVALS, saleCalls, UNIVERSAL_ROUTER } from "../api/_orders.js";
import { USDG, WETH } from "../api/_lib.js";
import { ETH, UNISWAP } from "../api/_pools.js";
import { PERMIT2 } from "../api/_preview.js";
import { ensureSmSchema, resetSmSchemaFlag, setSmState } from "../api/_smstore.js";
import handler, { saleAsked } from "../api/sell-check.js";
import { emptyDb } from "./pg.mjs";

afterEach(resetSmSchemaFlag);

const who = (n) => `0x${n.toString(16).padStart(40, "0")}`;
const [TOKEN, WALLET, CREATOR, OTHER] = [who(0xaa1), who(0x71), who(0xc1), who(0x51)];
const word = (n) => toHex(n, { size: 32 });
const REC = JSON.parse(readFileSync(new URL("./fixtures/sell-check-autonomo.json", import.meta.url), "utf8"));

const MID = JSON.parse(readFileSync(new URL("./fixtures/sell-check-middle.json", import.meta.url), "utf8"));

/** A client that answers only what was recorded, or what `instead` says. */
const replay = (change = (_, r) => r, rec = REC, instead = () => null) => {
  const missed = [];
  const request = async ({ method, params }) => {
    const key = method + JSON.stringify(params ?? [], (_, v) => (typeof v === "bigint" ? `0x${v.toString(16)}` : v));
    const r = rec.rpc[createHash("sha256").update(key).digest("hex").slice(0, 16)];
    const other = instead(method, params, r !== undefined);
    if (other) return other;
    if (r === undefined) throw (missed.push(key.slice(0, 120)), new Error(`not recorded: ${key.slice(0, 120)}`));
    if (r?.error) throw Object.assign(new Error(r.error.message), r.error);
    return change(method, structuredClone(r), params);
  };
  const chain = defineChain({ id: 4663, name: "rh", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: ["http://x"] } } });
  return Object.assign(createPublicClient({ chain, transport: custom({ request }, { retryCount: 0 }) }), { missed });
};
const deps = (o = {}) => ({ client: replay(), pairsOf: async () => REC.pairs, ethPriceOf: async () => REC.ethPrice, launcherOf: async () => ({ known: true, creator: null }), db: null, ...o });
const real = (asked = {}, o = {}) => checkExit(REC.token, { wallet: REC.wallet, ...asked }, deps(o));
// What the pool paid for the whole position at that block, and what each part lost, from the recording.
const WHOLE = 0.068620982;
const LOST = [3.22, 3.45, 3.89];
const TENTH = 6_862_098_200_000_000n;
const byCode = (body) => Object.fromEntries(body.checks.map((c) => [c.code, c]));

// ---------------------------------------------------------------- a real one, replayed

test("a real position, replayed: what the pool quotes is what the run brings, to the last digit shown", async () => {
  const client = replay();
  const { status, body } = await real({}, { client });
  assert.equal(status, 200);
  assert.deepEqual(client.missed, []);
  const whole = body.parts.at(-1);
  assert.deepEqual([whole.receives, body.simulated.receives, body.simulated.in, body.simulated.pct], [WHOLE, WHOLE, "ETH", 100]);
  assert.deepEqual(body.parts.map((x) => x.lost_pct), LOST);
  assert.deepEqual([byCode(body).sale.status, byCode(body).token_tax.status, byCode(body).size.status, byCode(body).liquidity.status], ["ok", "ok", "ok", "ok"]);
  assert.equal((await real({ maxCostPct: 3 })).body.checks.find((c) => c.code === "size").status, "warn");
  assert.equal(body.verdict, "look_first");
  assert.match(body.next.path, new RegExp(`token_in=${REC.token}&token_out=ETH&amount_in=\\d+&taker=${REC.wallet}$`));
  assert.equal(JSON.stringify(body).includes('"asks"'), false);
});

test("the same position with the index: its creator and the others are read, and a stale index says unknown", async () => {
  const db = await emptyDb();
  await ensureSmSchema(db);
  const now = 1_800_000_000_000;
  const creator = "0x000000000000000000000000000000000000dead"; // stands in: the recording has its balance
  await db.query(`insert into sm_trades (tx, pool, wallet, side, block, idx, time, venue, token, token_amount, quote, quote_amount, usd, eth, trader_kind, via) values ('0x1', 'p', $1, -1, 1, 1, $2, 'v', $3, $4, 'usdg', 1, 9000, null, 'wallet', 'x')`, [creator, now / 1000 - 600, REC.token, String(10n ** 26n)]);
  await db.tx([setSmState("indexed_since", now / 1000 - 900_000), setSmState("indexed_to", now / 1000 - 60), setSmState("cursor", 5)]);
  const o = { db, launcherOf: async () => ({ known: true, creator }) };
  const { body } = await real({}, { ...o, now: () => now });
  assert.deepEqual([byCode(body).creator.status, byCode(body).creator.sold_pct > 5, byCode(body).selling.status], ["warn", true, "warn"]);
  assert.deepEqual([body.in_parts.last_hour.sold_usd, body.in_parts.biggest_seller_24h.wallet], [9_000, creator]);
  const late = (await real({}, { ...o, now: () => now + 7_200_000 })).body;
  assert.deepEqual([byCode(late).creator.status, byCode(late).selling.status, late.in_parts.last_hour], ["unknown", "unknown", null]);
});

test("the same position when less arrives than the pool pays: the token keeps a part", async () => {
  // The wallet's ETH after the sale, a tenth lower than what the run gave.
  const client = replay((method, r) => {
    if (method === "eth_simulateV1" && r.length === 2) {
      const [, after] = r[1].calls;
      after.returnData = word(BigInt(after.returnData) - TENTH);
    }
    return r;
  });
  const { body } = await real({}, { client });
  assert.deepEqual([byCode(body).token_tax.status, body.simulated.receives < WHOLE], ["warn", true]);
  assert.match(byCode(body).token_tax.text, /10% less than the pool pays/);
  // Every part is shown without that tenth, the whole one exactly as it arrived, and the loss and its limit count it.
  assert.deepEqual([body.parts.at(-1).receives, body.parts.map((x) => x.token_keeps_pct)], [body.simulated.receives, [10, 10, 10]]);
  body.parts.forEach((x, i) => assert.ok(Math.abs(x.lost_pct - (100 - (100 - LOST[i]) * 0.9)) < 0.02));
  assert.match(byCode(body).size.text, /fees and the 10% the token keeps included\. Your limit is 5%/);
  assert.equal(byCode(body).size.status, "warn");
});

test("the same position when tokens are left over: the pool ran out", async () => {
  const client = replay((method, r) => {
    if (method === "eth_simulateV1" && r.length === 2) r[1].calls[0].returnData = word(10n ** 24n);
    return r;
  });
  const { body } = await real({}, { client });
  assert.match(byCode(body).token_tax.text, /took only a part/);
  assert.equal(body.parts.at(-1).token_keeps_pct, undefined);
});

test("a run that can't be made leaves the answer open, never clear", async () => {
  const client = replay((method, r) => {
    if (method === "eth_simulateV1") throw Object.assign(new Error("method not found"), { code: -32601 });
    return r;
  });
  const { status, body } = await real({ maxCostPct: 99 }, { client });
  assert.deepEqual([status, body.verdict, body.simulated], [200, "look_first", null]);
  assert.deepEqual([byCode(body).sale.status, byCode(body).token_tax.status], ["unknown", "unknown"]);
});

test("nothing to sell, too much, or a source that didn't answer: refused, so not charged", async () => {
  assert.deepEqual([(await real({ amount: "1023365" })).body.error, (await real({ amount: "0.0000000000000000001" })).body.error, (await real({ amount: "0.000001" })).body.error], ["balance_too_low", "nothing_to_sell", "nothing_to_sell"]);
  assert.equal((await real({}, { ethPriceOf: async () => { throw new Error("down"); } })).status, 503);
});

// ---------------------------------------------------------------- the calls

const pools = {
  v4: { id: `0x${"4".repeat(64)}`, version: "v4", quote: ETH, quoteName: "ETH", quoteDecimals: 18, quoteUsd: 2_000, key: { currency0: ETH, currency1: TOKEN, fee: 100, tickSpacing: 1, hooks: ETH } },
  v3: { id: who(0x33), version: "v3", quote: USDG, quoteName: "USDG", quoteDecimals: 6, quoteUsd: 1, fee: 3_000 },
  v2: { id: who(0x22), version: "v2", quote: WETH, quoteName: "WETH", quoteDecimals: 18, quoteUsd: 2_000 },
  curve: { id: who(0x11), version: "curve", quote: ETH, quoteName: "ETH", quoteDecimals: 18, quoteUsd: 2_000 },
};
// The first bytes of each plan's hash: written on the day the same code matched twelve real sales.
const GOLDEN = ["0xc82d2cd5813f718d", "0x8188aa02bd5a7efe", "0x7c348bc714e00873"];
const abi = parseAbi(["function approve(address,uint256)", "function approve(address,address,uint160,uint48)", "function execute(bytes,bytes[],uint256)", "function sell(uint256,uint256,address)"]);
const args = (call) => decodeFunctionData({ abi, data: call.data }).args;

test("the calls that sell: the exact amount approved, to Uniswap's router or the curve, paid to the wallet", () => {
  for (const kind of ["v4", "v3", "v2"]) {
    const [a, b, c] = saleCalls(TOKEN, pools[kind], 500n, WALLET);
    assert.deepEqual([a.to, b.to, c.to], [TOKEN, PERMIT2, UNIVERSAL_ROUTER], kind);
    assert.deepEqual([args(a)[0].toLowerCase(), args(a)[1]], [PERMIT2, 500n]);
    assert.deepEqual([args(b)[0].toLowerCase(), args(b)[1].toLowerCase(), args(b)[2]], [TOKEN, UNIVERSAL_ROUTER, 500n]);
    assert.ok([a, b, c].every((x) => x.value === 0n));
  }
  const [approve, sell] = saleCalls(TOKEN, pools.curve, 500n, WALLET);
  assert.deepEqual([args(approve)[0].toLowerCase(), sell.to, args(sell)[0], args(sell)[2].toLowerCase()], [pools.curve.id, pools.curve.id, 500n, WALLET]);
});

test("the router's plans, byte for byte as they ran on a fork of the chain beside real sales", () => {
  const input = (kind, pool = pools[kind]) => args(saleCalls(TOKEN, pool, 500n, WALLET)[2]);
  assert.deepEqual(["v4", "v3", "v2"].map((k) => input(k)[0]), ["0x10", "0x00", "0x08"]);
  const [actions, params] = decodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], input("v4")[1][0]);
  assert.deepEqual([actions, params.length], ["0x060c0f", 3]);
  // The token is the pool's second currency here, so it is sold one for zero; the other way round when it's the first.
  const direction = (pool) => BigInt(`0x${decodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], input("v4", pool)[1][0])[1][0].slice(2 + 64 * 6, 2 + 64 * 7)}`);
  assert.equal(direction(pools.v4), 0n);
  assert.equal(direction({ ...pools.v4, quote: USDG, key: { ...pools.v4.key, currency0: TOKEN, currency1: USDG } }), 1n);
  assert.ok(input("v3")[1][0].includes(`${TOKEN.slice(2)}000bb8${USDG.slice(2)}`));
  assert.deepEqual(["v4", "v3", "v2"].map((k) => keccak256(saleCalls(TOKEN, pools[k], 500n, WALLET)[2].data).slice(0, 18)), GOLDEN);
});

// ---------------------------------------------------------------- running it

/** A simulator that answers as told: `run(calls)` gives each call's outcome, `balances(tokens sold)` what the reads say. */
const simulator = (run, { before = [1_000n, 50n], after = [500n, 80n] } = {}) => {
  const seen = [];
  const request = async (method, params) => {
    if (method === "eth_getBlockByNumber") return { number: "0x64", timestamp: "0x65000000", baseFeePerGas: "0x1", miner: who(0) };
    const [{ blockStateCalls }] = params;
    const isRead = (c) => c.gas !== undefined;
    return blockStateCalls.map(({ calls }) => ({
      calls: calls.every(isRead) && calls.length ? calls.map((c, i) => ({ status: "0x1", gasUsed: "0x1", returnData: word((blockStateCalls.length > 1 ? after : before)[i]) })) : !calls.length ? [] : (seen.push(calls), run(calls)),
    }));
  };
  return { request, seen };
};
const good = (calls) => calls.map(() => ({ status: "0x1", gasUsed: "0x5208", returnData: "0x", logs: [] }));
const failing = (at, data = "0x") => (calls) => calls.slice(0, at + 1).map((_, i) => (i < at ? good([0])[0] : { status: "0x0", gasUsed: "0x5208", returnData: "0x", error: { message: "execution reverted", data } }));
const said = (text) => `0x08c379a0${encodeAbiParameters([{ type: "string" }], [text]).slice(2)}`;

test("a run: what left the wallet and what came, or the step that failed and why", async () => {
  const sale = { token: TOKEN, pool: pools.v3, amount: 500n, wallet: WALLET };
  assert.deepEqual(await runSale({ ...sale, request: simulator(good).request }), { ok: true, sold: 500n, received: 30n, approval: "exact" });
  assert.equal((await runSale({ ...sale, request: simulator(good, { after: [900n, 80n] }).request })).sold, 100n);
  const swap = await runSale({ ...sale, request: simulator(failing(2, said("not today"))).request });
  assert.deepEqual([swap.ok, swap.step, swap.reason], [false, "swap", 'It says: "not today".']);
  assert.equal((await runSale({ ...sale, request: simulator(failing(0)).request })).step, "approve");
  // The router's own error is opened: what stopped the token is inside.
  const inner = encodeErrorResult({ abi: parseAbi(["error ExecutionFailed(uint256 commandIndex, bytes message)"]), args: [0n, said("max sell")] });
  assert.match((await runSale({ ...sale, request: simulator(failing(2, inner)).request })).reason, /max sell/);
});

test("tokens that only take another kind of approval aren't called unsellable", async () => {
  const first = (calls) => args(calls[0])[1];
  const sale = { token: TOKEN, pool: pools.v3, amount: 500n, wallet: WALLET };
  const only = (test) => simulator((calls) => (test(calls) ? good(calls) : failing(0)(calls)));
  assert.deepEqual(APPROVALS, ["exact", "unlimited", "from_zero"]);
  // Permit2 has an unlimited approval for good, and any other amount is refused.
  assert.equal((await runSale({ ...sale, request: only((c) => first(c) === 2n ** 256n - 1n).request })).ok, true);
  // An old approval has to go back to zero first.
  const zero = only((c) => first(c) === 0n);
  assert.equal((await runSale({ ...sale, request: zero.request })).ok, true);
  assert.deepEqual(zero.seen.at(-1).slice(0, 2).map((c) => args(c)[1]), [0n, 500n]);
  // A token that lets approvals through and not the sale isn't tried three times.
  const no = simulator(failing(2));
  assert.equal((await runSale({ ...sale, request: no.request })).step, "swap");
  assert.ok(no.seen.every((calls) => first(calls) === 500n));
});

test("a pool that refuses isn't the token refusing: the next one is tried", async () => {
  const { request } = simulator((calls) => (calls.at(-1).to === UNIVERSAL_ROUTER ? failing(2)(calls) : good(calls)));
  const r = await trySale({ request, token: TOKEN, pools: [pools.v3, pools.curve], amount: 400n, wallet: WALLET });
  assert.deepEqual([r.status, r.pool.id, r.refused], ["ok", pools.curve.id, [pools.v3.id]]);
});

test("when no pool takes it: whether the token can move at all, and whether a quarter would pass", async () => {
  const amountOf_ = (calls) => args(calls[0])?.[1];
  // Refuses more than 100 at once.
  const capped = simulator((calls) => (calls.length === 1 ? failing(0)(calls) : amountOf_(calls) > 100n ? failing(2, said("max tx"))(calls) : good(calls)));
  const sale = { token: TOKEN, pools: [pools.v3], amount: 400n, wallet: WALLET };
  let r = await trySale({ ...sale, request: capped.request });
  assert.deepEqual([r.status, r.step, r.quarter, r.sendable], ["reverts", "swap", true, false]);
  // The approval refused: no other pool is tried.
  const frozen = simulator(failing(0));
  r = await trySale({ ...sale, pools: [pools.v3, pools.v2, pools.curve], request: frozen.request });
  assert.deepEqual([r.status, r.step, r.quarter, r.sendable], ["reverts", "approve", false, false]);
  assert.equal(frozen.seen.filter((calls) => calls.at(-1).to === pools.curve.id).length, 0);
  assert.equal(await canSend({ request: async () => { throw new Error("down"); }, token: TOKEN, amount: 1n, wallet: WALLET, to: OTHER }), null);
});

test("one pool that couldn't be run leaves the answer open, whatever the others said", async () => {
  const { request } = simulator((calls) => { if (calls.at(-1).to === pools.curve.id) throw new Error("down"); return calls.at(-1).to === UNIVERSAL_ROUTER ? failing(2)(calls) : good(calls); });
  const r = await trySale({ request, token: TOKEN, pools: [pools.v3, pools.curve], amount: 400n, wallet: WALLET });
  assert.equal(r.status, "unread");
  // And the best pool, left unproven, isn't the one the parts are shown from when another works.
  const half = simulator((calls) => { if (calls.at(-1).to === UNIVERSAL_ROUTER) throw new Error("down"); return good(calls); });
  const other = await trySale({ request: half.request, token: TOKEN, pools: [pools.v3, pools.curve], amount: 400n, wallet: WALLET });
  assert.deepEqual([other.status, other.refused], ["ok", [pools.v3.id]]);
  assert.equal((await trySale({ request, token: TOKEN, pools: [pools.v3], amount: 400n, wallet: WALLET })).status, "reverts");
});

// ---------------------------------------------------------------- the parts, the pool, the others

test("each part goes to the pool that pays the most for it, and a size none can pay says so", async () => {
  const [a, b] = [{ ...pools.v3, priceUsd: 1, keeps: { sell: 0.997 } }, { ...pools.v2, priceUsd: 1, keeps: { sell: 0.99 } }];
  const quoteMany = async (asks) => asks.map(({ pool, amountIn }) => (pool === a ? (amountIn > 50n * 10n ** 18n ? null : amountIn / 10n ** 12n) : amountIn > 90n * 10n ** 18n ? null : (amountIn * 9n) / 20_000n));
  const parts = await quoteParts({ pools: [a, b], price: 1, decimals: 18, amount: 100n * 10n ** 18n, quoteMany });
  const rows = parts.map((x) => partRow(x, new Map()));
  assert.deepEqual(rows.map((r) => [r.pct, r.tokens, r.fillable, r.in, r.receives_usd, r.lost_pct]), [[25, 25, true, "USDG", 25, 0], [50, 50, true, "USDG", 50, 0], [100, 100, false, undefined, undefined, undefined]]);
  assert.deepEqual(parts[0].asks.map((x) => x.pool.id), [a.id, b.id]);
  // The pool that quoted the most refused the sale when it was run: its price isn't shown.
  assert.deepEqual([partRow(parts[0], new Map(), [a.id]).in, partRow(parts[0], new Map(), [a.id]).receives_usd, partRow(parts[0], new Map(), [a.id, b.id]).fillable], ["WETH", 22.5, false]);
  assert.deepEqual([rowsOf(parts, new Map(), { status: "ok", refused: [a.id] })[0].in, rowsOf(parts, new Map(), { status: "reverts", refused: [a.id, b.id] })[0].in], ["WETH", "USDG"]);
});

test("a token that keeps a part of the sale: every part is shown without it, and its impact stays the pool's own", () => {
  const pool = { ...pools.v3, priceUsd: 1 };
  const part = { pct: 100, tokens: 100, worth: 100, asks: [{ pool, usd: 98, out: 98_000_000n }] };
  const small = new Map([[`${pool.id}:sell`, 1]]);
  const [plain, taxed] = [partRow(part, small), partRow(part, small, [], 0.97)];
  assert.deepEqual([plain.receives, plain.lost_pct, plain.impact_pct, plain.token_keeps_pct], [98, 2, 2, undefined]);
  assert.deepEqual([taxed.receives, taxed.receives_usd, taxed.lost_pct, taxed.impact_pct, taxed.token_keeps_pct], [95.06, 95.06, 4.94, 2, 3]);
  const sale = (o) => ({ status: "ok", sold: 100n, received: 97_000_000n, ...o });
  assert.deepEqual(comparedTo(100_000_000n, sale(), 100n), { taken: 3, soldAll: true, arrives: 0.97 });
  assert.deepEqual(comparedTo(97_000_000n, sale(), 100n), { taken: 0, soldAll: true, arrives: 1 });
  // Tokens left over, no quote to compare with, or no sale: nothing is said about what the token keeps.
  assert.deepEqual(comparedTo(100_000_000n, sale({ sold: 50n }), 100n), { taken: 3, soldAll: false, arrives: 1 });
  assert.deepEqual([comparedTo(null, sale(), 100n), comparedTo(null, { status: "reverts" }, 100n)], [{ taken: null, soldAll: true, arrives: 1 }, { taken: null, soldAll: true, arrives: 1 }]);
});

test("money leaving a pool: the launchpad's own liquidity, or what a v3 or v2 pool holds to pay with", async () => {
  const at = { 1_000_000: 60n, 968_000: 100n, 229_000: 50n };
  const asked = [];
  const client = { readContract: async (c) => (asked.push(c), BigInt(at[Number(c.blockNumber)])) };
  assert.deepEqual(await drainOf({ ...pools.v4, launchpad: true }, 1_000_000n, client), { of: "liquidity", hour: -40, day: 20 });
  assert.equal(asked[0].address, UNISWAP.stateView);
  assert.equal((await drainOf(pools.v3, 1_000_000n, client)).of, "USDG");
  assert.deepEqual([asked.at(-1).address, asked.at(-1).args], [USDG, [pools.v3.id]]);
  assert.deepEqual([await drainOf(pools.v4, 1_000_000n, client), await drainOf(pools.curve, 1_000_000n, client)], [{ of: null, hour: null, day: null }, null]);
  const forgetful = { readContract: async (c) => { if (c.blockNumber !== 1_000_000n) throw new Error("missing trie node"); return 5n; } };
  assert.deepEqual(await drainOf(pools.v2, 1_000_000n, forgetful), { of: "WETH", hour: null, day: null });
});

test("who else sells: without this wallet, without bots, over the hour and the day", async () => {
  const db = await emptyDb();
  await ensureSmSchema(db);
  const T = 1_800_000_000;
  let i = 0;
  const trade = (wallet, side, usd, ago, kind = "wallet", tokens = usd) =>
    db.query(`insert into sm_trades (tx, pool, wallet, side, block, idx, time, venue, token, token_amount, quote, quote_amount, usd, eth, trader_kind, via) values ($1, 'p', $2, $3, 1, 1, $4, 'v', $5, $6, 'usdg', 1, $7, null, $8, 'x')`, [`0x${(i += 1)}`, wallet, side, T - ago, TOKEN, String(tokens), usd, kind]);
  await trade(OTHER, -1, 300, 100);
  await trade(OTHER, 1, 100, 200, "smart_wallet");
  await trade(who(9), -1, 900, 7_200);
  await trade(who(9), 1, 750, 7_300);
  await trade(WALLET, -1, 5_000, 50);
  await trade(who(0xb0), -1, 5_000, 50, "contract");
  await trade(who(8), -1, 5_000, 90_000);
  await trade(CREATOR, -1, 40, 4_000, "wallet", 400);
  await trade(CREATOR, -1, 40, 87_000, "wallet", 600);
  const f = await flowsOf(db, { token: TOKEN, wallet: WALLET, creator: CREATOR, to: T });
  assert.deepEqual(f, {
    hour: { bought_usd: 100, sold_usd: 300, buyers: 1, sellers: 1 }, day: { bought_usd: 850, sold_usd: 1_240 },
    top: { wallet: OTHER, net_sold_usd: 200 }, creator: { sold: 400n, bought: 0n, soldUsd: 40 },
  });
  assert.equal((await flowsOf(db, { token: TOKEN, wallet: WALLET, creator: null, to: T })).creator, null);
});

// ---------------------------------------------------------------- paid in another normal token

const midDeps = (o = {}, instead = undefined) => ({
  client: replay(undefined, MID, instead), pairsOf: async (a) => MID.lists[a] ?? [], ethPriceOf: async () => MID.ethPrice, launcherOf: async () => ({ known: true, creator: null }), db: null,
  stockDeps: { list: async () => ({ byAddress: new Map() }) }, ...o,
});
const middle = (o, instead) => { const d = midDeps(o, instead); return checkExit(MID.token, { wallet: MID.wallet }, d).then((r) => ({ ...r, missed: d.client.missed })); };
const inAi = (x) => [x.baseToken.address, x.quoteToken.address].some((t) => t.toLowerCase() === MID.middle);
/** Every run in which the wallet also approves AI, to sell it on, fails at its last call, whichever pool it goes to. */
const refuseOnward = (seen) => (method, params, known) => {
  const calls = method === "eth_simulateV1" ? params[0].blockStateCalls[0].calls : [];
  if (!calls.some((c) => c.to.toLowerCase() === MID.middle && (c.data ?? c.input).startsWith("0x095ea7b3"))) {
    // What the wallet holds of ETH or another pool's money, which the recording didn't need.
    return calls.length && !known && calls.every((c) => (c.data ?? c.input).startsWith("0x70a08231")) ? [{ calls: calls.map(() => ({ status: "0x1", gasUsed: "0x5208", returnData: word(1n), logs: [] })) }] : null;
  }
  seen.push(calls.length);
  // The calls before the refused one are then run again, with the balances read after them.
  if (params[0].blockStateCalls.length > 1) return params[0].blockStateCalls.map((b) => ({ calls: b.calls.map(() => ({ status: "0x1", gasUsed: "0x5208", returnData: word(1n), logs: [] })) }));
  return [{ calls: calls.map((_, i) => ({ gasUsed: "0x5208", returnData: "0x", logs: [], ...(i < calls.length - 1 ? { status: "0x1" } : { status: "0x0", error: { message: "execution reverted" } }) })) }];
};

test("a DECLAWDE holder's sale, replayed: run through AI, and counted in the USDG at the end", async () => {
  const { status, body, missed } = await middle();
  assert.deepEqual([status, missed], [200, []]);
  assert.deepEqual([body.parts, body.simulated], [MID.parts, MID.simulated]);
  const [whole, run] = [body.parts.at(-1), body.simulated];
  assert.deepEqual([run.in, run.then.of, run.then.in, run.pct], ["AI", "AI", "USDG", 100]);
  // What the run brought is what the parts promise, and more than its side pool pays.
  assert.ok(Math.abs(run.then.receives_usd / whole.receives_usd - 1) < 0.001);
  assert.equal(run.receives_usd, run.then.receives_usd);
  assert.ok(whole.receives_usd > MID.side * 1.4);
  assert.deepEqual([byCode(body).sale.status, byCode(body).paid_in_token.status, byCode(body).stock_token], ["ok", "ok", undefined]);
  assert.deepEqual([body.paid_in_token.address, body.paid_in_stock, body.eligibility], [MID.middle, undefined, undefined]);
  assert.match(body.next.path, new RegExp(`token_out=${USDG}`));
});

test("Trade Check's sales stay out of it: without routes, its side pool answers and says what it doesn't see", async () => {
  const { status, body } = await middle({ routes: false });
  assert.deepEqual([status, body.parts.at(-1).receives_usd, body.simulated.in, body.paid_in_token], [200, MID.side, "USDG", undefined]);
  assert.equal(byCode(body).other_pools.status, "unknown");
});

test("the token in the middle can't be sold on: another pool's sale is shown, never the dollars it would have brought", async () => {
  const seen = [];
  const { status, body } = await middle({}, refuseOnward(seen));
  assert.equal(status, 200);
  assert.ok(seen.length > 0);
  assert.deepEqual([body.simulated?.in, body.simulated?.then, body.paid_in_token], ["USDG", undefined, undefined]);
  assert.ok(body.parts.every((x) => x.in !== "AI"));
  assert.ok(body.parts.at(-1).receives_usd <= MID.side * 1.01);
});

test("and with no other pool, the sale is stopped", async () => {
  const pairsOf = async (a) => (a === MID.token ? MID.lists[a].filter(inAi) : (MID.lists[a] ?? []));
  const { status, body } = await middle({ pairsOf }, refuseOnward([]));
  assert.equal(status, 200);
  assert.deepEqual([body.verdict, byCode(body).sale.status, body.simulated], ["blocked", "stop", null]);
  assert.match(byCode(body).sale.text, /pays in AI, and selling that on for USDG or ETH reverts from this wallet/);
});

test("the token in the middle can't be read: asked for twice, then the side pool's answer, or a refusal that says to try again", async () => {
  let asked = 0;
  const only = (keep) => async (a) => (a === MID.middle ? (asked++, null) : MID.lists[a].filter(keep));
  const side = await middle({ pairsOf: only(() => true) });
  assert.deepEqual([side.status, side.body.parts.at(-1).receives_usd, byCode(side.body).other_pools.status, asked], [200, MID.side, "unknown", 2]);
  const alone = await middle({ pairsOf: only(inAi) });
  assert.deepEqual([alone.status, alone.body.error], [503, "source_unavailable"]);
});

test("the largest sale through two pools: where the loss of both together passes the limit", async () => {
  // Each pool alone takes 1% off a $1,000 sale, in step with the size.
  const kept = (usd) => 1 - usd / 100_000;
  const quoteMany = async (asks) => asks.map((a) => { const usd = Number(a.amountIn) / 1e6; return BigInt(Math.round(usd * kept(usd) * 1e6)); });
  const soldFor = async (outs) => outs.map((o) => { const usd = Number(o) / 1e6; return { usd: usd * kept(usd) }; });
  const size = await largestThrough({ pool: {}, upTo: 2_000, price: 1, decimals: 6, quoteMany, soldFor });
  assert.ok(size > 700 && size <= 1_010, String(size));
  assert.equal(await largestThrough({ pool: {}, upTo: 2_000, price: 1, decimals: 6, quoteMany, soldFor: async (outs) => outs.map(() => null) }), null);
});

// ---------------------------------------------------------------- the checks

const calm = { hour: { bought_usd: 50, sold_usd: 40 }, day: {}, top: null, creator: { sold: 0n, bought: 0n, soldUsd: 0 } };
const fine = { sale: { status: "ok" }, taken: 0, soldAll: true, whole: { fillable: true, lost_pct: 1 }, largestUsd: 900, maxCostPct: 5, creator: { known: true, creator: CREATOR }, flows: calm, creatorHeld: 100n, drain: { of: "liquidity", hour: 0, day: 5 }, exitUsd: 10_000, wallet: WALLET, disagree: false };
const found = (o) => checksOf({ ...fine, ...o }).filter((c) => !["ok", "skipped"].includes(c.status)).map((c) => `${c.code}:${c.status}`);
const text = (code, o) => checksOf({ ...fine, ...o }).find((c) => c.code === code).text;

test("each thing that stops a sale or should be looked at first, alone", () => {
  assert.deepEqual(found(), []);
  assert.equal(verdictOf(checksOf(fine)), "clear");
  const reverts = { status: "reverts", step: "swap", reason: 'It says: "no".', error: "Error", sendable: true, quarter: false };
  assert.deepEqual(found({ sale: reverts }), ["sale:stop"]);
  assert.match(text("sale", { sale: reverts }), /can still send the token/);
  const hooked = { ...reverts, pool: { hook: OTHER } };
  assert.deepEqual([found({ sale: hooked }), found({ sale: { ...hooked, sendable: false } }), found({ sale: { ...hooked, quarter: true } })], [["sale:warn"], ["sale:stop"], ["sale:stop"]]);
  assert.match(text("sale", { sale: hooked }), /may take another route/);
  assert.match(text("sale", { sale: { ...reverts, quarter: true } }), /sell in smaller parts/);
  assert.match(text("sale", { sale: { ...reverts, step: "approve", sendable: false } }), /refuses the approval.*doesn't let this wallet send it at all/);
  assert.deepEqual(found({ sale: { status: "unread", why: "Slow." } }), ["sale:unknown", "token_tax:unknown"]);
  assert.deepEqual([found({ taken: 0.5 }), found({ taken: 0.51 }), found({ taken: null }), found({ soldAll: false })], [[], ["token_tax:warn"], ["token_tax:unknown"], ["token_tax:warn"]]);
  assert.deepEqual([found({ whole: { fillable: true, lost_pct: 5 } }), found({ whole: { fillable: true, lost_pct: 5.01 } }), found({ whole: { fillable: false } })], [[], ["size:warn"], ["size:stop"]]);
  assert.match(text("size", { whole: { fillable: false } }), /about \$900/);
  assert.match(text("size", { whole: { fillable: true, lost_pct: 1 } }), /current price, fees included\./);
  assert.match(text("size", { whole: { fillable: true, lost_pct: 4, token_keeps_pct: 3 } }), /fees and the 3% the token keeps included\./);
  assert.match(text("sale", { triedPct: 25 }), /25% of it was run/);
  assert.deepEqual(found({ disagree: true }), ["pools_disagree:warn"]);
});

test("the pool, the creator and the others: warned past their limits, unknown when unread, skipped when it doesn't apply", () => {
  const drain = (hour, day) => ({ of: "USDG", hour, day });
  assert.deepEqual([found({ drain: drain(-29.9, 0) }), found({ drain: drain(-30, 0) }), found({ drain: drain(null, -60) }), found({ drain: drain(null, null) }), found({ drain: null })], [[], ["liquidity:warn"], ["liquidity:warn"], ["liquidity:unknown"], []]);
  assert.match(text("liquidity", { drain: drain(-35, -60) }), /60% less USDG than a day ago/);
  // A v4 pool that isn't Pons's own can't be followed, so it can never be clear.
  const unfollowed = { drain: { of: null, hour: null, day: null } };
  assert.deepEqual([found(unfollowed), verdictOf(checksOf({ ...fine, ...unfollowed }))], [["liquidity:unknown"], "look_first"]);
  assert.match(text("liquidity", unfollowed), /isn't Pons's own/);
  assert.match(text("liquidity", { drain: drain(0, null) }), /since an hour ago/);
  const sold = (n) => ({ flows: { ...calm, creator: { sold: n, bought: 0n, soldUsd: 10 } } });
  assert.deepEqual([found({ ...sold(5n), creatorHeld: 96n }), found({ ...sold(5n), creatorHeld: 95n }), found({ ...sold(5n), creatorHeld: 0n })], [[], ["creator:warn"], ["creator:warn"]]);
  assert.deepEqual([found({ creator: { known: false } }), found({ creatorHeld: null }), found({ creator: { known: true, creator: null } }), found({ creator: { known: true, creator: WALLET } })], [["creator:unknown"], ["creator:unknown"], [], []]);
  const hour = (sold_usd) => ({ flows: { ...calm, hour: { bought_usd: 100, sold_usd } } });
  assert.deepEqual([found(hour(1_099)), found(hour(1_100)), found({ flows: null })], [[], ["selling:warn"], ["creator:unknown", "selling:unknown"]]);
});

// ---------------------------------------------------------------- what is asked

test("an amount in tokens becomes its smallest units, without going through a float", () => {
  assert.deepEqual([rawOf("1500", 18), rawOf("0.25", 6), rawOf("123456789012345678.123456789012345678", 18), rawOf("1.9999", 2), rawOf("1e5", 18), rawOf("-1", 18)], [1_500n * 10n ** 18n, 250_000n, 123456789012345678123456789012345678n, 199n, null, null]);
});

test("what is asked: the defaults, and every bad input", async () => {
  const base = { token: TOKEN, wallet: WALLET };
  assert.deepEqual(saleAsked(base), { token: TOKEN, wallet: WALLET, pct: 100, amount: null, maxCostPct: 5 });
  assert.deepEqual([saleAsked({ ...base, pct: "12.5" }).pct, saleAsked({ ...base, amount: "0.5" }).amount, saleAsked({ ...base, max_cost_pct: "0" }).maxCostPct], [12.5, "0.5", 0]);
  for (const [query, error] of [
    [{ wallet: WALLET }, "bad_token"], [{ ...base, token: USDG }, "bad_token"], [{ token: TOKEN }, "bad_wallet"], [{ ...base, wallet: TOKEN }, "bad_wallet"], [{ ...base, wallet: who(0) }, "bad_wallet"], [{ ...base, chain: "base" }, "bad_chain"],
    [{ ...base, pct: "0" }, "bad_pct"], [{ ...base, pct: "101" }, "bad_pct"], [{ ...base, pct: "x" }, "bad_pct"], [{ ...base, pct: "50", amount: "5" }, "bad_amount"], [{ ...base, amount: "0.0" }, "bad_amount"], [{ ...base, amount: "1e9" }, "bad_amount"], [{ ...base, max_cost_pct: "100" }, "bad_max_cost_pct"],
  ]) assert.equal(saleAsked(query).error?.error, error, JSON.stringify(query));
  let got;
  const res = { setHeader() {}, status: (s) => ({ json: (body) => (got = { status: s, body }) }), end() {} };
  await handler({ method: "GET", headers: {}, query: {} }, res);
  assert.deepEqual([got.status, got.body.error], [400, "bad_token"]);
  await handler({ method: "POST", headers: {}, query: base }, res);
  assert.equal(got.status, 405);
});
