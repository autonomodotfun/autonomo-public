// Offline tests for charts of tokens traded against one of Robinhood's Stock Tokens (api/_chartshares.js, and what api/chart.js and
// api/_chartindex.js do with it). The database is a real Postgres in memory; the chain is a stubbed fetch.
// Run from the repo root: npm run test:tools

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { decodeFunctionData, encodeAbiParameters, encodeFunctionResult, pad, parseAbi, parseAbiParameters, toFunctionSelector, toHex } from "viem";
import { chartFor, discoverPools, keepShare } from "../api/chart.js";
import { POOL_MANAGER, tradesFrom, V4_INITIALIZE, V4_SWAP } from "../api/_chart.js";
import { coverNotes, coverOf } from "../api/_chartcover.js";
import { quotesWith, runIndex, v4Pool } from "../api/_chartindex.js";
import { addShare, POINT_BLOCKS, reachBack, readShare, sharePricer, sharesOf, storedPoints, unpricedAt, V3_SWAP, writePoints, writeUnpriced } from "../api/_chartshares.js";
import { addPools, ensureSchema, getState, lock, poolsById, poolsOfToken, resetSchemaFlag, setDiscovered, setState } from "../api/_chartstore.js";
import { poolId } from "../api/_depth.js";
import { FACTORY, FACTORY_V3, USDG, WETH } from "../api/_lib.js";
import { ETH } from "../api/_pools.js";
import { emptyDb } from "./pg.mjs";

const near = (a, b, share, what) => assert.ok(Math.abs(a / b - 1) <= share, `${what ?? ""} ${a} is not within ${share * 100}% of ${b}`);
const E18 = 10n ** 18n;
const word = (n) => pad(toHex(n), { size: 32 });

const TOKEN = "0x1111111111111111111111111111111111111111";
const SHARE = "0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec"; // NVDA
const OWN = "0x5555555555555555555555555555555555555555"; // the share's own v3 pool against USDG
const KEY = { currency0: TOKEN, currency1: SHARE, fee: 3000, tickSpacing: 60, hooks: ETH };
const P = poolId(KEY).toLowerCase();
const NVDA = { address: SHARE, symbol: "NVDA", decimals: 18, pool: OWN, version: "v3" };
const LIST = async () => ({ byAddress: new Map([[SHARE, { address: SHARE, symbol: "NVDA", decimals: 18 }]]) });

// ---------------------------------------------------------------- a small chain

const L = 20_000_000n; // the newest block; one every 0.1 s
const NOW = Math.floor(Date.now() / 1000);
const timeAt = (b) => NOW - Math.floor(Number(L - BigInt(b)) / 10);
const blockAt = (t) => L - BigInt(NOW - t) * 10n;
let logIndex = 0;
const at = (block) => ({ blockNumber: toHex(block), logIndex: toHex(logIndex++), transactionHash: word(BigInt(logIndex)), blockTimestamp: "0x0" });
/** A swap that leaves the share's own pool at this many dollars. USDG's address is the lower one, so it is token0 there. */
const sqrtAt = (usd) => BigInt(Math.round(Math.sqrt(1e12 / usd) * 2 ** 48)) * 2n ** 48n;
const priced = (block, usd) => ({ address: OWN, topics: [V3_SWAP, word(1n), word(2n)], data: encodeAbiParameters(parseAbiParameters("int256, int256, uint160, uint128, int24"), [1n, -1n, sqrtAt(usd), 1n, 0]), ...at(block) });
/** A swap of `tokens` of TOKEN for `shares` of the share. */
const swap = (block, tokens, shares) => ({ address: POOL_MANAGER, topics: [V4_SWAP, P, word(7n)], data: encodeAbiParameters(parseAbiParameters("int128, int128, uint160, uint128, int24, uint24"), [tokens * E18, -(shares * E18) / 1000n, 2n ** 96n, E18, 0, 3000]), ...at(block) });

const logs = [
  { address: POOL_MANAGER, topics: [V4_INITIALIZE, P, pad(TOKEN), pad(SHARE)], data: encodeAbiParameters(parseAbiParameters("uint24, int24, address, uint160, int24"), [3000, 60, ETH, 2n ** 96n, 0]), ...at(blockAt(NOW - 40_000)) },
  priced(blockAt(NOW - 30_000), 200),
  swap(blockAt(NOW - 9_000), 1_000n, 1_000n), // $0.200, before the index starts, two hours and more after the share last traded
  swap(blockAt(NOW - 3_000), 1_000n, 1_000n), // $0.200, while the pool is stored without a price
  priced(blockAt(NOW - 2_000), 220),
  swap(blockAt(NOW - 1_500), 500n, 500n), // $0.220
  priced(L, 230), // after the index's last run
  swap(L, 1_000n, 1_100n), // $0.253, right after it in the same block
];

const abi = parseAbi([
  "struct Call { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call[] calls) payable returns (Result[] returnData)",
  "function poolKeys(bytes25 id) view returns (address, address, uint24, int24, address)",
  "function decimals() view returns (uint8)",
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)",
  "function phaseId() view returns (uint16)",
  "function phaseAggregators(uint16) view returns (address)",
]);
function answer(to, data) {
  if ([FACTORY, FACTORY_V3].includes(to.toLowerCase())) {
    if (data.startsWith(toFunctionSelector("getLaunchedToken(address)"))) return `0x${"0".repeat(64 * 32)}`;
    throw new Error("execution reverted");
  }
  const { functionName, args } = decodeFunctionData({ abi, data });
  if (functionName === "aggregate3") {
    const one = (c) => {
      try {
        return { success: true, returnData: answer(c.target, c.callData) };
      } catch {
        return { success: false, returnData: "0x" };
      }
    };
    return encodeFunctionResult({ abi, functionName, result: args[0].map(one) });
  }
  const result = {
    poolKeys: () => [KEY.currency0, KEY.currency1, KEY.fee, KEY.tickSpacing, KEY.hooks],
    decimals: () => 18, name: () => "Token", symbol: () => "TOK",
    latestRoundData: () => [9n, 3_000n * 10n ** 8n, BigInt(NOW), BigInt(NOW), 9n],
    phaseId: () => 1, phaseAggregators: () => ETH,
  }[functionName]();
  return encodeFunctionResult({ abi, functionName, result });
}
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const either = (f, v) => (Array.isArray(f) ? f.some((x) => same(x, v)) : same(f, v));
let searches = [];
function rpc(rh, { method, params }) {
  if (method === "eth_blockNumber") return toHex(rh ? L : 1_000_000n);
  if (method === "eth_getBlockByNumber") {
    const n = params[0] === "latest" ? L : BigInt(params[0]);
    return { number: toHex(n), timestamp: toHex(rh ? timeAt(n) : NOW - 1_000_000 + Number(n)), hash: word(n), parentHash: word(n), transactions: [] };
  }
  if (method === "eth_getLogs") {
    if (!rh) return [];
    const f = params[0];
    searches.push(f);
    return logs.filter((l) => BigInt(l.blockNumber) >= BigInt(f.fromBlock) && BigInt(l.blockNumber) <= BigInt(f.toBlock) && (!f.address || either(f.address, l.address)) && (f.topics ?? []).every((t, i) => t === null || either(t, l.topics[i])));
  }
  if (method === "eth_call") return answer(params[0].to, params[0].data);
  throw new Error(`unexpected ${method}`);
}
const listed = (more = {}) => ({ dexId: "uniswap", labels: ["v4"], pairAddress: P, baseToken: { address: TOKEN }, quoteToken: { address: SHARE, symbol: "NVDA" }, volume: { h24: 1_000 }, liquidity: { usd: 100 }, ...more });
const chain = async (url, init) => {
  if (String(url).includes("dexscreener")) return Response.json([listed()]);
  const rh = String(url).includes("robinhood");
  const body = JSON.parse(init.body);
  const one = (req) => {
    try {
      return { jsonrpc: "2.0", id: req.id, result: rpc(rh, req) };
    } catch (e) {
      return { jsonrpc: "2.0", id: req.id, error: { code: 3, message: e.message } };
    }
  };
  return Response.json(Array.isArray(body) ? body.map(one) : one(body));
};
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  searches = [];
});

async function memoryDb() {
  resetSchemaFlag();
  const db = await emptyDb();
  await ensureSchema(db);
  return db;
}
/** Keeps the share as keepShare would, without looking for its pool. */
const keep = async (db, s, known, latest, now) => void (await db.query(...addShare(NVDA, now)));
const chart = (db, more = {}) =>
  chartFor(db, { token: TOKEN, interval: "1h", limit: 4, names: [], now: NOW * 1000, stocks: LIST, trading: async () => ({ pairs: [listed()], pair: null }), discover: (d, t, l) => discoverPools(d, t, l, { stocks: LIST, keep }), ...more });

// ---------------------------------------------------------------- the whole flow

test("a token paired with a Stock Token gets its chart the first time it is asked for, each trade at the share's price then", async () => {
  globalThis.fetch = chain;
  const db = await memoryDb();
  // The index sees the pool trade and stores it without a price: nobody asked for it yet.
  const first = await runIndex(db, { budgetMs: 30_000, now: Date.now() });
  assert.deepEqual([first.trades, (await poolsById(db, [P])).get(P).venue, (await sharesOf(db)).size], [0, "other", 0]);

  // While a run of the index holds the lock the pool can't be taken up: later, and nothing is charged.
  assert.equal(await lock(db, Date.now() + 60_000, Date.now()), true);
  const busy = await chart(db);
  assert.deepEqual([busy.status, /adding this token's pools/.test(busy.body.message)], [503, true]);
  await db.query(...setState("lock", 0));

  const { status, body } = await chart(db);
  assert.equal(status, 200, JSON.stringify(body));
  const traded = body.candles.filter((c) => c.trades);
  near(traded[0].open, 0.2, 1e-6, "the share's last trade stands, however long ago it was");
  near(body.candles.at(-1).close, 0.253, 1e-6, "the newest, at the price the share had just moved to");
  near(body.candles.reduce((s, c) => s + c.volume_usd, 0), 200 + 200 + 110 + 253, 1e-6, "volume in dollars");
  assert.equal(body.candles.reduce((s, c) => s + c.trades, 0), 4, "no trade lost or counted twice");
  assert.deepEqual(body.pools.map((p) => [p.pool, p.paired_with, p.volume_share]), [[P, "NVDA", 1]]);
  assert.deepEqual([body.coverage.volume_read_percent, body.coverage.not_read, body.coverage.complete], [100, [], true]);

  // From then on the index prices it as it goes, and keeps the share's own prices.
  const [pool] = await poolsOfToken(db, TOKEN);
  assert.equal(pool.quote, SHARE);
  assert.ok((await storedPoints(db, [SHARE], 0, Number(L))).length >= 2);
});

test("a pool paired with a Stock Token that isn't the token's main one is looked for the same day too", async () => {
  // MUSEBOOK on Dec 28, 2026: its pools were looked up that morning, before Stock Tokens were read, and its biggest one is on v3.
  globalThis.fetch = chain;
  const db = await memoryDb();
  await db.tx([setState("start_block", L - 36_000n), setState("cursor", L - 2n), setDiscovered(TOKEN, (NOW - 3_600) * 1000)]);
  await addPools(db, [{ id: `0x${"e".repeat(64)}`, venue: "uniswap-v4", token: TOKEN, quote: ETH, tokenDecimals: 18, quoteDecimals: 18, tokenIs0: false, fee: 3000, hooks: ETH, createdBlock: null, historyFrom: Number(L) - 36_000 }]);
  const pairs = [listed({ labels: ["v3"], pairAddress: OWN, quoteToken: { address: WETH, symbol: "WETH" }, volume: { h24: 2_000 } }), listed()];
  const { status, body } = await chart(db, { trading: async () => ({ pairs, pair: null }) });
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual([body.pools.map((p) => p.paired_with), body.coverage.volume_read_percent], [["NVDA"], 33.3]);
  assert.deepEqual(body.coverage.not_read.map((o) => [o.paired_with, o.exchange]), [["WETH", "uniswap v3"]]);
});

test("once a share is kept, the index prices the pools paired with it by itself", async () => {
  globalThis.fetch = chain;
  const db = await memoryDb();
  await db.tx([setState("start_block", L - 36_002n), setState("cursor", L - 36_003n)]);
  await db.query(...addShare(NVDA, 1));
  assert.equal((await sharesOf(db)).get(SHARE).from, Number(L - 36_002n), "its prices are known from the next block on");
  await reachBack(db, (await sharesOf(db)).get(SHARE), Number(L - 36_002n));
  const run = await runIndex(db, { budgetMs: 30_000, now: Date.now() });
  assert.deepEqual([run.trades, run.newPools], [2, 1]);
  const [last] = await db.query(`select close, volume_usd from chart_1m where t = $1`, [Math.floor(timeAt(blockAt(NOW - 1_500)) / 60) * 60]);
  near(last.close, 0.22, 1e-6);
  near(last.volume_usd, 110, 1e-6);
  const v3 = searches.filter((f) => Array.isArray(f.address));
  assert.equal(v3.length, run.pages, "one search a page for all the shares' v3 pools");
});

test("a share added while the index runs is priced from its next page on", async () => {
  globalThis.fetch = chain;
  const db = await memoryDb();
  await db.tx([setState("start_block", L - 36_002n), setState("cursor", L - 36_003n)]);
  // Added once the first page is written.
  const during = { ...db, tx: async (writes, o) => {
    const out = await db.tx(writes, o);
    if (writes.some(([sql, params]) => /chart_state/.test(sql) && params?.includes("cursor")) && !(await sharesOf(db)).size) await db.query(...addShare(NVDA, 1));
    return out;
  } };
  const run = await runIndex(during, { budgetMs: 30_000, now: Date.now() });
  assert.ok(run.pages > 2);
  const { from } = (await sharesOf(db)).get(SHARE);
  assert.ok(from < Number(L) - 20_000, "during the run");
  assert.ok((await storedPoints(db, [SHARE], from, Number(L))).some((p) => p.block === Number(L) - 20_000), "its trade after that is kept");
});

test("a share whose own price can't be found leaves its pairs unread, and the refusal says so", async () => {
  globalThis.fetch = chain;
  const db = await memoryDb();
  await db.tx([setState("start_block", L - 36_000n), setState("cursor", L - 2n)]);
  const r = await chart(db, { discover: (d, t, l) => discoverPools(d, t, l, { stocks: LIST, keep: async () => {} }) });
  assert.deepEqual([r.status, r.body.error], [404, "no_pool"]);
  assert.match(r.body.message, /against ETH, WETH, USDG or one of Robinhood's Stock Tokens/);
});

test("the pool that prices a share: the first against USDG on v3 or v4, looked for once a day, and never a reason to fail", async () => {
  const db = await memoryDb();
  await db.query(...setState("cursor", 100));
  let asked = 0;
  const pool = (quote, version, id) => ({ quote, version, id });
  const found = async () => (asked++, { stocks: new Map([[SHARE, { decimals: 18, pools: [pool(WETH, "v3", "0xa"), pool(USDG, "v2", "0xb"), pool(USDG, "v4", "0xc"), pool(USDG, "v3", "0xd")] }]]) });
  const o = { priced: found, ethPriceOf: async () => 3_000 };
  const get = async () => (await sharesOf(db)).get(SHARE);
  await keepShare(db, NVDA, undefined, L, 1_000, o);
  assert.deepEqual([(await get()).pool, (await get()).version, (await get()).from], ["0xc", "v4", 101]);
  await keepShare(db, NVDA, await get(), L, 2_000, o);
  assert.equal(asked, 1);
  // A day later its trading has moved: the pool changes, what is stored stays.
  await db.query(...setState("cursor", 900));
  await keepShare(db, NVDA, await get(), L, 90_000_000, { ...o, priced: async () => ({ stocks: new Map([[SHARE, { decimals: 18, pools: [pool(USDG, "v3", "0xd")] }]]) }) });
  assert.deepEqual([(await get()).pool, (await get()).from], ["0xd", 101]);
  const log = console.error;
  console.error = () => {};
  try {
    await keepShare(db, NVDA, undefined, L, 1_000, { ...o, priced: async () => assert.fail("no answer") });
  } finally {
    console.error = log;
  }
  await keepShare(db, NVDA, undefined, L, 1_000, { ...o, priced: async () => ({ stocks: new Map() }) });
  assert.equal((await get()).pool, "0xd");
});

// ---------------------------------------------------------------- the parts

test("a share's price at a block is its last trade's, or its first one's for up to a day before that", () => {
  const price = sharePricer([{ share: SHARE, block: 2_000_000, usd: 210 }, { share: SHARE, block: 1_000_000, usd: 200 }, { share: SHARE, block: 2_000_000, index: 3, usd: 211 }]);
  assert.deepEqual([price(SHARE, 999_999), price(SHARE, 1_000_000), price(SHARE, 1_999_999), price(SHARE, 2_000_000), price(SHARE, 90_000_000)], [200, 200, 200, 211, 211]);
  assert.equal(price(SHARE, 100_000), null, "over a day before anything is known");
  assert.equal(price(TOKEN, 1_500_000), null);
});

test("a trade without a known share price is left out, its time kept, and the chart says so", async () => {
  const pools = new Map([[P, { n: 4, venue: "uniswap-v4", tokenIs0: true, tokenDecimals: 18, quoteDecimals: 18, quoteUsd: SHARE }]]);
  const unpriced = new Map();
  const two = [swap(100n, 1_000n, 1_000n), swap(200n, 1_000n, 1_000n)];
  const trades = tradesFrom(two, pools, () => null, (b) => Number(b) * 10, { shareAt: (s, b) => (b < 150 ? null : 200), unpriced });
  assert.deepEqual([trades.length, trades[0].price, trades[0].usd, [...unpriced]], [1, 0.2, 200, [[4, 1_000]]]);
  const db = await memoryDb();
  assert.equal(await unpricedAt(db, [4]), null);
  await db.query(...writeUnpriced(unpriced));
  await db.query(...writeUnpriced(new Map([[4, 500]])));
  assert.equal(await unpricedAt(db, [4, 5]), 1_000, "the newest one is kept");
  assert.equal(writeUnpriced(new Map()), null);
  const cover = coverOf({ pairs: [], pair: null }, TOKEN, new Set());
  assert.match(coverNotes(cover, true, null, "2026-12-08T00:00:00Z")[0], /^Some trades up to 2026-12-08T00:00:00Z are left out: what the Stock Token/);
});

test("one price is kept for each 3,000 blocks, the last, and writing it again changes nothing", async () => {
  const db = await memoryDb();
  const points = [1, 2, POINT_BLOCKS - 1, POINT_BLOCKS, 5 * POINT_BLOCKS].map((block, i) => ({ share: SHARE, block, usd: 100 + i }));
  for (let i = 0; i < 2; i++) await db.query(...writePoints(points));
  const rows = (await storedPoints(db, [SHARE], 0, 1e9)).sort((a, b) => a.block - b.block);
  assert.deepEqual(rows.map((r) => [r.block, r.usd]), [[2_999, 102], [3_000, 103], [15_000, 104]]);
  // The one before a range and the one after it come along.
  assert.deepEqual((await storedPoints(db, [SHARE], 4_000, 5_000)).map((r) => r.block).sort((a, b) => a - b), [3_000, 15_000]);
});

test("reading a share's past stops when the time is up, keeps what it read and goes on from there", async () => {
  globalThis.fetch = chain;
  const db = await memoryDb();
  await db.query(...setState("cursor", L - 1n));
  await db.query(...addShare(NVDA, 1));
  const share = () => sharesOf(db).then((m) => m.get(SHARE));
  assert.equal(await reachBack(db, await share(), 19_000_000, 0), false);
  assert.equal((await share()).from, Number(L));
  assert.equal(await reachBack(db, await share(), 19_990_000), true);
  assert.equal((await share()).from, 19_990_000);
  // Its first price is the trade that stood there, from before the range.
  const [before] = (await storedPoints(db, [SHARE], 19_990_000, 19_990_001)).filter((p) => p.block <= 19_990_000);
  near(before.usd, 220, 1e-6);
});

test("a busy share is looked at in short windows, a quiet one is read whole", async () => {
  const asked = [];
  // `each`: a trade every so many blocks.
  const node = (each) => ({
    client: {
      request: async ({ params: [f] }) => {
        const [from, to] = [Number(f.fromBlock), Number(f.toBlock)];
        asked.push(to - from + 1);
        const out = [];
        for (let b = Math.ceil(from / each) * each; b <= to; b += each) out.push(priced(BigInt(b), 200));
        return out;
      },
    },
  });
  const quiet = await readShare(NVDA, 1_000_000, 1_400_000, node(10_000));
  assert.deepEqual([asked.length, quiet.length], [2, 41]);
  asked.length = 0;
  const busy = await readShare(NVDA, 1_000_000, 1_400_000, node(50));
  assert.ok(asked.length > 25 && asked.length < 40, `${asked.length} searches`);
  assert.ok(asked.slice(1).every((blocks) => blocks <= 500), "short windows");
  assert.ok(busy.every((p, i) => i === 0 || p.block >= busy[i - 1].block), "oldest first");
  assert.ok(busy[0].block < 1_012_000, "back to the start");
});

test("a pool against a share is priced only when that share is kept, and ETH or USDG on a side always comes first", () => {
  const quotes = quotesWith(new Map([[SHARE, NVDA]]));
  assert.equal(v4Pool(P, KEY).venue, "other");
  const p = v4Pool(P, KEY, null, quotes);
  assert.deepEqual([p.venue, p.token, p.quote, p.tokenIs0, p.quoteDecimals], ["uniswap-v4", TOKEN, SHARE, true, 18]);
  // The share's own pool against USDG stays the share's.
  assert.equal(v4Pool(P, { ...KEY, currency0: USDG }, null, quotes).token, SHARE);
  assert.equal(v4Pool(P, { ...KEY, currency0: SHARE, currency1: SHARE }, null, quotes).venue, "other");
});

test("the main pool: one paired with a kept share is on its way, one paired with another Stock Token can be looked for", () => {
  const main = (o, traded = { pairs: [listed()], pair: null }) => coverOf(traded, TOKEN, new Set(), o).main;
  assert.deepEqual([main({}).coming, main({}).wanted], [false, false]);
  assert.deepEqual([main({ stocks: new Set([SHARE]) }).coming, main({ stocks: new Set([SHARE]) }).wanted], [false, true]);
  assert.deepEqual([main({ stocks: new Set([SHARE]), shares: new Set([SHARE]) }).coming, main({ stocks: new Set([SHARE]), shares: new Set([SHARE]) }).wanted], [true, false]);
  // Still on its curve, which DexScreener doesn't list: read as soon as one of the pools read is paired with the share.
  const curve = { pairs: [], pair: { address: SHARE, symbol: "NVDA" } };
  assert.equal(main({ stocks: new Set([SHARE]) }, curve).wanted, true);
  assert.equal(main({ against: new Set([SHARE]) }, curve), null);
  // Not the main one, but busy enough to look for: from 5% of the volume, and never for a Stock Token's own chart.
  const beside = (volume, o = {}) => coverOf({ pairs: [listed({ labels: ["v3"], pairAddress: OWN, quoteToken: { address: WETH, symbol: "WETH" }, volume: { h24: 1_000 } }), listed({ volume: { h24: volume } })], pair: null }, TOKEN, new Set(), { stocks: new Set([SHARE]), ...o }).missing;
  assert.deepEqual([beside(400), beside(40), beside(400, { stocks: new Set() }), beside(400, { stocks: new Set([SHARE, TOKEN]) })], [true, false, false, false]);
});

test("the schema can be made again over a database that has it", async () => {
  const db = await memoryDb();
  resetSchemaFlag();
  await ensureSchema(db);
  assert.equal(await getState(db, "cursor"), null);
});
