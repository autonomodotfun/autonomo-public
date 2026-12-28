// Token Chart's index: reading trades off Robinhood Chain into the database (_chartstore.js).
//
// - runIndex, every 15 minutes from the cron (chart-index.js): every Uniswap v4 swap of the PoolManager and every trade on
//   the launchpad's curves since the last run, for all pools at once, as candles. It starts from the hour before its
//   first run and moves forward from there.
// - backfill: a pool's trades from before the index started, read back page by page when a chart asks for that far.
//   A request gives it a few seconds; the cron carries on with what is left.
// - tail: the trades of a few pools since the indexer's last run, read when a chart is asked for, so the newest candle
//   is always current.
//
// A pool counts only if it is what it says: a v4 pool's key must hash to its id (from its Initialize event, Uniswap's
// PositionManager or the launchpad's launch), and a curve must be the one the launchpad factory lists for its token.
// Only pools against ETH, WETH or USDG are priced, and those against a Stock Token whose own price is kept, which starts when a
// chart first needs it (_chartshares.js); the others are noted and skipped. A pool first seen trading whose key
// the PositionManager doesn't know is `pending` until its Initialize event is found (at the start of the next run);
// the trades it made meanwhile are read back then.
//
// runIndex follows the chain through its own connection (indexChain): CHART_RPC_URL, or the public RPC when it isn't
// set, not the APIs' provider (ROBINHOOD_RPC_URL), which bills every read: only while that node keeps failing does a run
// go through the provider, up to a daily limit (_backup.js). Backfills and tails still read through the
// provider: they answer a paid chart, and its logs carry their block's time, where the public RPC's don't (each old
// trade's block would be read too, and backfills there hit the rate limit). ETH's price comes from Base, as before.

import { decodeFunctionResult, encodeFunctionData, parseAbi, toHex } from "viem";
import { backupClient, usualClient } from "./_backup.js";
import { CURVE_BUY, CURVE_SELL, POOL_MANAGER, TABLES, V4_INITIALIZE, V4_SWAP, candlesOf, markDust, tradesFrom } from "./_chart.js";
import {
  addPools, addRounds, firstPrice, getState, guardCursor, guardPool, lastPrices, lock, pendingPools, poolsById, poolsToBackfill, PRICED, pruneCandles, raced,
  roundsBetween, setCreated, setFirstTrades, setHistoryFrom, setState, settle, unlock, writeCandles,
} from "./_chartstore.js";
import { reachBack, readShare, SHARE_PAGE, sharePoints, sharePricer, sharesOf, storedPoints, v3Swaps, writePoints, writeUnpriced } from "./_chartshares.js";
import { PHASE_POOL, poolId } from "./_depth.js";
import { addr, CHAINS, codeClient, FACTORY, findLaunch, getLogs, LAUNCHPAD_START, logsBetween, patient, USDG, WETH, words } from "./_lib.js";
import { ETH, UNISWAP } from "./_pools.js";

const rh = CHAINS.robinhood.client;
const bs = CHAINS.base.client;

let own = null;
/** The indexer's own connection to Robinhood Chain (see the top of this file), or the backup's inside a
 * run that reads through it. A read it refuses is tried again after a pause (patient). */
export function indexChain() {
  const backup = backupClient();
  if (backup) return { ...CHAINS.robinhood, client: backup };
  own ??= { ...CHAINS.robinhood, client: usualClient(process.env.CHART_RPC_URL) };
  return own;
}

const MULTICALL = "0xca11bde05977b3631167028862be2a173976ca11";
const ETH_USD_FEED = "0x71041dddad3595f9ced3dccfbe3d1f4b0a16bb70"; // Chainlink on Base, as Token Lookup uses
/** The quotes a pool can be priced in: ETH and WETH at the ETH price of the moment, USDG at a dollar. */
export const QUOTES = { [ETH]: { decimals: 18, usd: "eth" }, [WETH]: { decimals: 18, usd: "eth" }, [USDG]: { decimals: 6, usd: 1 } };
/** The same with these shares (_chartshares.js), `usd` then being the share's address: its price depends on the block. */
export const quotesWith = (shares) => ({ ...QUOTES, ...Object.fromEntries([...shares.values()].map((s) => [s.address, { decimals: s.decimals, usd: s.address }])) });

/** Blocks per page of the whole chain's swaps: about 5 minutes, some 2,500 swaps at Dec 4, 2026's pace, well under the
 * 10,000 logs an RPC gives in one answer. */
export const PAGE = 3_000n;
/** How far back the index starts on its first run. Anything older comes from backfills. */
const FIRST_RUN_BACK = 36_000n; // about an hour
const SAFE_BEHIND = 2n; // blocks left to the chain before they are indexed

const abi = parseAbi([
  "struct Call { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call[] calls) payable returns (Result[] returnData)",
  "function poolKeys(bytes25 id) view returns (address, address, uint24, int24, address)",
  "function token() view returns (address)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "struct Launch { address token; address curve; address deployer; address creatorFeeRecipient; address pairToken; uint256 graduationThreshold; uint24 poolFee; int24 tickSpacing; uint16 creatorTaxBps; bool buybackEnabled; uint8 phase; uint256 sweptQuote; uint256 sweptTokens; uint64 sweptAt; bool exists; }",
  "function getLaunchedToken(address token) view returns (Launch)",
  "function memeHook() view returns (address)",
  "function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)",
  "function getRoundData(uint80) view returns (uint80, int256, uint256, uint256, uint80)",
  "function phaseId() view returns (uint16)",
  "function phaseAggregators(uint16) view returns (address)",
  "event AnswerUpdated(int256 indexed current, uint256 indexed roundId, uint256 updatedAt)",
]);
const ANSWER_UPDATED = "0x0559884fd3a460db3073b7fc896cc77986f16e378210ded43186175bf646fc5f";
const low = (a) => String(a ?? "").toLowerCase();
const isZero = (a) => /^0x0{40}$/.test(low(a));

/** Many reads in one eth_call through Multicall3, 150 at a time. Each result is the decoded value, or null when that
 * call failed. Throws only when the chain can't be read. */
export async function multicall(calls, client = rh) {
  const out = [];
  for (let i = 0; i < calls.length; i += 150) {
    const group = calls.slice(i, i + 150);
    const data = encodeFunctionData({ abi, functionName: "aggregate3", args: [group.map((c) => ({ target: c.target, allowFailure: true, callData: encodeFunctionData({ abi, functionName: c.fn, args: c.args ?? [] }) }))] });
    const r = await client.call({ to: MULTICALL, data });
    const results = decodeFunctionResult({ abi, functionName: "aggregate3", data: r.data });
    results.forEach((res, j) => {
      try {
        out.push(res.success && res.returnData !== "0x" ? decodeFunctionResult({ abi, functionName: group[j].fn, data: res.returnData }) : null);
      } catch {
        out.push(null);
      }
    });
  }
  return out;
}

// ---------------------------------------------------------------- pools

/** A v4 pool from its key: priced when exactly one side is ETH, WETH or USDG or, with neither, exactly one is a share in `quotes`
 * (quotesWith). tokenDecimals is filled in afterwards. */
export function v4Pool(id, key, createdBlock = null, quotes = QUOTES) {
  const [c0, c1] = [low(key.currency0), low(key.currency1)];
  const base = { id: low(id), venue: "other", fee: Number(key.fee), hooks: low(key.hooks), createdBlock };
  const known = QUOTES[c0] || QUOTES[c1] ? QUOTES : quotes;
  const q0 = known[c0];
  const q1 = known[c1];
  if (Boolean(q0) === Boolean(q1)) return base;
  return { ...base, venue: "uniswap-v4", token: q0 ? c1 : c0, quote: q0 ? c0 : c1, quoteDecimals: (q0 ?? q1).decimals, tokenIs0: !q0 };
}

/** A pool's key from its Initialize event: topics id, currency0, currency1; data fee, tickSpacing, hooks, … */
export function keyFromInit(log) {
  const w = words(log.data);
  return { currency0: addr(log.topics[2]), currency1: addr(log.topics[3]), fee: Number(w[0]), tickSpacing: Number(BigInt.asIntN(24, w[1])), hooks: `0x${w[2].toString(16).padStart(40, "0")}` };
}

/** The widest span of blocks one search may cover on each RPC, for filters with one value per topic: unknown until it
 * refuses one ("… but only 10000000 are allowed for this request"), which the public RPC does past 10M blocks. */
const maxSpans = new WeakMap(); // client -> blocks
const allowedIn = (e) => {
  const m = /only (\d+) (?:are )?allowed/i.exec(`${e?.details ?? e?.message ?? ""}`);
  return m ? BigInt(m[1]) : null;
};

/** The newest log of a search over [from, to], walking back one span at a time, one request after another: a single
 * request where the RPC allows the whole range. Only for filters with one value per topic. */
export async function newestLog(filter, from, to, chain = CHAINS.robinhood) {
  let hi = to;
  while (hi >= from) {
    const width = maxSpans.get(chain.client) ?? hi - from + 1n;
    const lo = hi - width + 1n > from ? hi - width + 1n : from;
    let logs;
    try {
      logs = await getLogs({ ...filter, fromBlock: toHex(lo), toBlock: toHex(hi) }, chain.client);
    } catch (e) {
      const allowed = allowedIn(e);
      if (allowed && allowed > 0n && allowed < width) {
        maxSpans.set(chain.client, allowed);
        continue;
      }
      throw e;
    }
    if (logs.length) return logs.at(-1);
    hi = lo - 1n;
  }
  return null;
}

/** A v4 pool's Initialize event, or null. */
export const initOf = (id, latest, chain) => newestLog({ address: POOL_MANAGER, topics: [V4_INITIALIZE, id] }, 0n, latest, chain);

/**
 * The keys of v4 pools, by id: from Uniswap's PositionManager (one read for all), or else from their Initialize event,
 * searched for one pool at a time until `deadline` (none without one). Map(id -> { key, created }), without the pools not
 * found. A key that doesn't hash to its id isn't taken.
 */
export async function v4Keys(ids, latest, { deadline = 0, chain = CHAINS.robinhood } = {}) {
  if (!ids.length) return new Map();
  const keys = await multicall(ids.map((id) => ({ target: chain.positionManager ?? UNISWAP.positionManager, fn: "poolKeys", args: [id.slice(0, 52)] })), chain.client);
  const found = new Map();
  ids.forEach((id, i) => {
    const k = keys[i];
    const key = k && !(isZero(k[0]) && isZero(k[1])) ? { currency0: low(k[0]), currency1: low(k[1]), fee: Number(k[2]), tickSpacing: Number(k[3]), hooks: low(k[4]) } : null;
    if (key && low(poolId(key)) === id) found.set(id, { key, created: null });
  });
  // The rest weren't made through the PositionManager: their Initialize events, three searches at a time. The first
  // failure (the RPC limiting us, most likely) ends the searching; what is left stays pending.
  const rest = ids.filter((id) => !found.has(id));
  let next = 0;
  let failed = false;
  const search = async () => {
    while (next < rest.length && !failed && Date.now() < deadline) {
      const id = rest[next++];
      try {
        const l = await initOf(id, latest, chain);
        const key = l && keyFromInit(l);
        if (key && low(poolId(key)) === id) found.set(id, { key, created: Number(l.blockNumber) });
      } catch {
        failed = true;
      }
    }
  };
  await Promise.all([search(), search(), search()]);
  return found;
}

/** v4 pools not known yet, by id, as v4Keys finds them. A pool not found comes back `pending`. */
async function resolveV4(ids, latest, { quotes = QUOTES, ...opts } = {}) {
  const found = await v4Keys(ids, latest, opts);
  return ids.map((id) => (found.has(id) ? v4Pool(id, found.get(id).key, found.get(id).created, quotes) : { id, venue: "pending" }));
}

/** A launchpad token's own venues, from its launch as the factory lists it: its curve, and once graduated its v4 pool
 * (on Pons V3, which has no curve, the pool it opened in),
 * whose key the launch gives (against the launch's quote, with the launchpad's hook). Empty unless its quote is one of `quotes`. */
export async function launchPools(token, launch, quotes = QUOTES) {
  const quote = low(launch.pairToken);
  if (!quotes[quote]) return [];
  if (launch.version === 3) return [v4Pool(launch.pool, launch.key, null, quotes)];
  const out = [{ id: low(launch.curve), venue: "curve", token, quote, quoteDecimals: quotes[quote].decimals, tokenIs0: false, fee: Number(launch.creatorTaxBps) }];
  if (Number(launch.phase) === PHASE_POOL) {
    const hooks = low(await rh.readContract({ address: FACTORY, abi, functionName: "memeHook" }));
    const [currency0, currency1] = BigInt(quote) < BigInt(token) ? [quote, token] : [token, quote];
    const key = { currency0, currency1, fee: Number(launch.poolFee), tickSpacing: Number(launch.tickSpacing), hooks };
    out.push(v4Pool(low(poolId(key)), key, null, quotes));
  }
  return out;
}

/** Curves not known yet: a curve counts when the launchpad factory lists it for the token it says it sells. */
async function resolveCurves(curves, chain = CHAINS.robinhood, quotes = QUOTES) {
  const tokens = await multicall(curves.map((c) => ({ target: c, fn: "token" })), chain.client);
  const launches = await multicall(tokens.map((t) => ({ target: FACTORY, fn: "getLaunchedToken", args: [t ?? ETH] })), chain.client);
  return curves.map((curve, i) => {
    const l = launches[i];
    const quote = low(l?.pairToken);
    if (!tokens[i] || !l?.exists || low(l.curve) !== curve || low(l.token) !== low(tokens[i]) || !quotes[quote]) return { id: curve, venue: "other" };
    return { id: curve, venue: "curve", token: low(l.token), quote, quoteDecimals: quotes[quote].decimals, tokenIs0: false, fee: Number(l.creatorTaxBps) };
  });
}

/** Fills in each priced pool's token decimals; a token that doesn't answer leaves its pool unpriced. */
async function withDecimals(pools, chain = CHAINS.robinhood) {
  const priced = pools.filter((p) => PRICED.has(p.venue));
  const decimals = await multicall(priced.map((p) => ({ target: p.token, fn: "decimals" })), chain.client);
  priced.forEach((p, i) => {
    const d = decimals[i] === null ? null : Number(decimals[i]);
    if (d === null || d > 36) Object.assign(p, { venue: "other" });
    else p.tokenDecimals = d;
  });
  return pools;
}

/** What tradesFrom needs of a pool. */
export const meta = (p) => ({ n: p.n, venue: p.venue, tokenIs0: p.tokenIs0, tokenDecimals: p.tokenDecimals, quoteDecimals: p.quoteDecimals, quoteUsd: QUOTES[p.quote]?.usd ?? p.quote ?? null });
/** Whether one of these pools is priced in ETH. The others don't need its price, which is read from Base. */
const paidInEth = (pools) => pools.some((p) => QUOTES[p.quote]?.usd === "eth");
/** The shares these pools are paid in: [address]. */
const paidInShares = (pools) => [...new Set(pools.map((p) => p.quote).filter((q) => q && !QUOTES[q]))];

// ---------------------------------------------------------------- ETH in dollars

let roundCache = null;
/** Chainlink's newest ETH/USD round on Base: { id, t, usd }. */
export async function latestRound() {
  if (roundCache && Date.now() - roundCache.at < 30_000) return roundCache.round;
  const r = await bs.readContract({ address: ETH_USD_FEED, abi, functionName: "latestRoundData" });
  const round = { id: BigInt(r[0]), t: Number(r[3]), usd: Number(r[1]) / 1e8 };
  roundCache = { at: Date.now(), round };
  return round;
}

/** These rounds of the feed, by id, oldest first: [{ id, t, usd }], without those the feed doesn't have. */
export async function roundsById(ids, client = bs) {
  const got = await multicall(ids.map((id) => ({ target: ETH_USD_FEED, fn: "getRoundData", args: [id] })), client);
  return got.flatMap((r, i) => (r && Number(r[3]) > 0 ? [{ id: ids[i], t: Number(r[3]), usd: Number(r[1]) / 1e8 }] : []));
}

/** The Base block made at or just before a time, by halving: about 25 reads. */
async function baseBlockAt(time) {
  let lo = 0n;
  let hi = await bs.getBlockNumber();
  while (lo < hi) {
    const mid = (lo + hi + 1n) / 2n;
    const b = await bs.getBlock({ blockNumber: mid });
    if (Number(b.timestamp) <= time) lo = mid;
    else hi = mid - 1n;
  }
  return lo;
}

const HOUR = 3_600;
/** The feed's rounds between two Base blocks: its AnswerUpdated events, from the aggregator of each phase asked for (a
 * Chainlink feed moves to a new aggregator now and then; the proxy lists them by phase). */
async function roundsIn(fromBlock, toBlock, allPhases) {
  const phase = Number(await bs.readContract({ address: ETH_USD_FEED, abi, functionName: "phaseId" }));
  const aggregators = new Set();
  for (let p = phase; p >= (allPhases ? 1 : phase); p--) {
    const a = await bs.readContract({ address: ETH_USD_FEED, abi, functionName: "phaseAggregators", args: [p] }).catch(() => null);
    if (a && !isZero(a)) aggregators.add(low(a));
  }
  const rounds = [];
  for (const a of aggregators) {
    const logs = await logsBetween({ address: a, topics: [ANSWER_UPDATED] }, fromBlock, toBlock, CHAINS.base);
    for (const l of logs) rounds.push({ t: Number(BigInt(l.data)), usd: Number(BigInt.asIntN(256, BigInt(l.topics[1]))) / 1e8 });
  }
  return rounds;
}

/** Stores every ETH round since the last run, up to Base's newest block. The first time, from four hours back: a round
 * comes at least hourly, so a trade of the index's first hour always has one before it. */
export async function syncEth(db) {
  const toBlock = await bs.getBlockNumber();
  const last = await getState(db, "eth_block");
  const writes = [];
  let fromBlock;
  if (last === null) {
    const start = (await latestRound()).t - 4 * HOUR;
    fromBlock = await baseBlockAt(start);
    writes.push(setState("eth_from", start));
  } else fromBlock = BigInt(last) + 1n;
  if (fromBlock > toBlock) return;
  const add = addRounds(await roundsIn(fromBlock, toBlock, false));
  await db.tx([...(add ? [add] : []), ...writes, setState("eth_block", toBlock)]);
}

/** Makes sure the ETH rounds from `from` (seconds) on are stored, reading further back on Base when they aren't. */
export async function ensureEth(db, from) {
  if ((await getState(db, "eth_block")) === null) await syncEth(db);
  const have = Number(await getState(db, "eth_from"));
  if (have <= from) return;
  const start = from - 4 * HOUR;
  const [fromBlock, toBlock] = await Promise.all([baseBlockAt(start), baseBlockAt(have)]);
  const add = addRounds(await roundsIn(fromBlock, toBlock, true));
  await db.tx([...(add ? [add] : []), setState("eth_from", start)]);
}

/** ETH's dollar price at any time between `from` and `to` (seconds): the last stored round at or before it, or from
 * `extra` rounds (the newest one, read live). */
export async function ethPricer(db, from, to, extra = []) {
  return pricerOf([...(await roundsBetween(db, from, to)), ...extra]);
}

/** ETH's dollar price at a time, from these rounds: the last one at or before it, or the oldest when none is. */
export function pricerOf(list) {
  const rounds = [...list].sort((a, b) => a.t - b.t);
  return (time) => {
    let lo = 0;
    let hi = rounds.length - 1;
    let best = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (rounds[mid].t <= time) [best, lo] = [rounds[mid], mid + 1];
      else hi = mid - 1;
    }
    return best?.usd ?? rounds[0]?.usd ?? null;
  };
}

/** Blocks apart that block times are read at most, filled in between by the steady pace: off by 3 seconds at most,
 * where 30,000 apart is off by half a minute (measured Dec 4, 2026). */
const STAMP_STEP = 3_000n;

/**
 * Block times for logs that don't carry their own (the public RPC sends a blockTimestamp of 0): each block read when
 * there are few, otherwise the blocks every 3,000 around them, the time in between filled in. On the APIs' provider the
 * reads go out in batches; the indexer's own RPC may be the public one, which refuses batches, so there they go one
 * after another (a page of the index needs three at most).
 */
async function blockTimer(blockNumbers, chain = CHAINS.robinhood) {
  const blocks = [...new Set(blockNumbers.map((b) => BigInt(b)))];
  if (!blocks.length) return () => null;
  const last = blocks.reduce((a, b) => (b > a ? b : a));
  const edges = (b) => {
    const lo = b - (b % STAMP_STEP);
    return [lo, lo + STAMP_STEP < last ? lo + STAMP_STEP : last];
  };
  const anchors = new Set(blocks.flatMap(edges));
  const exact = blocks.length <= anchors.size;
  const read = exact ? blocks : [...anchors];
  let got = [];
  if (chain === CHAINS.robinhood) {
    const client = codeClient(CHAINS.robinhood);
    got = await Promise.all(read.map((b) => client.getBlock({ blockNumber: b })));
  } else for (const b of read) got.push(await patient(() => chain.client.getBlock({ blockNumber: b })));
  const times = new Map(got.map((g, i) => [read[i], Number(g.timestamp)]));
  return (block) => {
    const b = BigInt(block);
    if (times.has(b)) return times.get(b);
    const [lo, hi] = edges(b);
    const [ta, tb] = [times.get(lo), times.get(hi)];
    return hi === lo ? ta : Math.round(ta + (Number(b - lo) / Number(hi - lo)) * (tb - ta));
  };
}
const stampOf = (l) => Number(l.blockTimestamp ?? 0);
const needsTimes = (logs) => logs.some((l) => !(stampOf(l) > 0));
const timer = async (logs, chain) => (needsTimes(logs) ? blockTimer(logs.map((l) => l.blockNumber), chain) : null);
const timeOf = (l, blockTime) => stampOf(l) || blockTime(l.blockNumber);

// ---------------------------------------------------------------- candles from trades

/** The writes for a set of trades: their candles in every table, the earliest trade per pool. `keepFrom` drops rows a
 * table wouldn't keep anyway (a backfill reaching back months has no use for minute candles). */
function candleWrites(trades, later, now) {
  const out = [];
  for (const [name, t] of Object.entries(TABLES)) {
    let rows = candlesOf(trades, t.seconds);
    if (t.keepDays) rows = rows.filter((r) => r.t >= Math.floor(now / 1000) - t.keepDays * 86_400);
    const w = writeCandles(name, rows, later);
    if (w) out.push(w);
  }
  const firsts = new Map();
  for (const t of trades) if (!firsts.has(t.pool) || t.time < firsts.get(t.pool)) firsts.set(t.pool, t.time);
  const f = setFirstTrades(firsts);
  if (f) out.push(f);
  return out;
}

// ---------------------------------------------------------------- the indexer

/**
 * One run of the indexer: pages of the whole chain's trades from the cursor on, until the newest block or the time is
 * up, then pools whose past a request wanted. Returns what it did.
 */
export async function runIndex(db, { budgetMs = 50_000, now = Date.now(), backfillShare = 0.4, pendingShare = 0.15 } = {}) {
  const deadline = now + budgetMs;
  const summary = { pages: 0, trades: 0, newPools: 0, pending: 0, settled: 0, backfilled: [], from: null, to: null, behind: null };
  if (!(await lock(db, now + budgetMs + 20_000, now))) return { ...summary, skipped: "Another run holds the lock." };
  try {
    const chain = indexChain();
    const latest = (await patient(() => chain.client.getBlockNumber())) - SAFE_BEHIND;
    let cursor = await getState(db, "cursor");
    if (cursor === null) {
      const start = latest - FIRST_RUN_BACK;
      await db.tx([setState("start_block", start), setState("cursor", start - 1n)]);
      cursor = String(start - 1n);
    }
    const start = BigInt(await getState(db, "start_block"));
    let at = BigInt(cursor);
    summary.from = Number(at + 1n);
    await syncEth(db);
    // Looking for pending pools' keys and reading pools' past are extras: when the chain can't be read for them (the
    // RPC limiting us, most likely), the run goes on, and the next one tries again.
    summary.settled = await settlePending(db, latest, now + budgetMs * pendingShare, now, chain, quotesWith(await sharesOf(db))).catch((e) => {
      summary.errors = [...(summary.errors ?? []), `pending: ${e?.shortMessage ?? e?.name ?? "error"}`];
      return 0;
    });
    const round = await latestRound();
    const forwardUntil = now + budgetMs * (1 - backfillShare);

    while (at < latest && Date.now() < forwardUntil) {
      const a = at + 1n;
      const b = a + PAGE - 1n < latest ? a + PAGE - 1n : latest;
      // For each page: a chart can add a share while this runs, and its prices count as known from the next page on.
      const shares = await sharesOf(db);
      const quotes = quotesWith(shares);
      const [pm, curve, v3] = await Promise.all([
        patient(() => logsBetween({ address: POOL_MANAGER, topics: [[V4_SWAP, V4_INITIALIZE]] }, a, b, chain)),
        patient(() => logsBetween({ topics: [[CURVE_BUY, CURVE_SELL]] }, a, b, chain)),
        patient(() => v3Swaps(shares, a, b, chain)), // what the shares themselves traded at, for the pools paid in one
      ]);
      const points = sharePoints([...pm, ...v3], shares);
      // The pools and curves of this page, as far as they are known: pending and unpriced ones too, or they would be
      // looked up on the chain again. Read page by page, so what an earlier page added is there.
      const known = await poolsById(db, [...new Set([...pm.map((l) => low(l.topics[1])), ...curve.map((l) => low(l.address))])]);
      // New pools: those initialized in this page, then any other id or curve seen trading.
      const fresh = new Map();
      for (const l of pm) {
        if (l.topics[0] !== V4_INITIALIZE) continue;
        const id = low(l.topics[1]);
        if (!known.has(id)) fresh.set(id, v4Pool(id, keyFromInit(l), Number(l.blockNumber), quotes));
      }
      const unknownIds = [...new Set(pm.filter((l) => l.topics[0] === V4_SWAP).map((l) => low(l.topics[1])))].filter((id) => !known.has(id) && !fresh.has(id));
      const unknownCurves = [...new Set(curve.map((l) => low(l.address)))].filter((c) => !known.has(c));
      const found = [...fresh.values(), ...(await patient(() => resolveV4(unknownIds, b, { chain, quotes }))), ...(await patient(() => resolveCurves(unknownCurves, chain, quotes)))];
      if (found.length) {
        await patient(() => withDecimals(found, chain));
        for (const p of found) if (PRICED.has(p.venue)) p.historyFrom = Number(start);
        for (const p of await addPools(db, found)) known.set(p.id, p);
        summary.newPools += found.filter((p) => PRICED.has(p.venue)).length;
        summary.pending += found.filter((p) => p.venue === "pending").length;
      }
      const priced = [...known.values()].filter((p) => PRICED.has(p.venue));
      const pools = new Map(priced.map((p) => [p.id, meta(p)]));
      const shareAt = sharePricer([...(await storedPoints(db, paidInShares(priced), Number(a), Number(b))), ...points]);
      const unpriced = new Map();
      const logs = [...pm, ...curve];
      const blockTime = await timer(logs, chain);
      const times = logs.map((l) => timeOf(l, blockTime));
      const ethAt = await ethPricer(db, Math.min(...times, Math.floor(now / 1000)) - 60, Math.max(...times, 0), [round]);
      const trades = tradesFrom(logs, pools, ethAt, blockTime, { shareAt, unpriced });
      markDust(trades, await lastPrices(db, [...new Set(trades.map((t) => t.pool))]));
      const writes = [...guardCursor(String(at)), ...candleWrites(trades, true, now), ...[writePoints(points), writeUnpriced(unpriced)].filter(Boolean), setState("cursor", b)];
      try {
        await db.tx(writes);
      } catch (e) {
        if (raced(e)) return { ...summary, skipped: "Another run moved the cursor." };
        throw e;
      }
      at = b;
      summary.pages++;
      summary.trades += trades.length;
    }
    summary.to = Number(at);
    summary.behind = Number(latest - at);

    // Pools whose past a request wanted, with the time left, through the APIs' provider (see the top of this file).
    for (const p of await poolsToBackfill(db, 20)) {
      if (Date.now() > deadline - 3_000) break;
      try {
        const done = await backfill(db, p, p.wantFrom, deadline - 3_000, now);
        summary.backfilled.push({ pool: p.id, ...done });
      } catch (e) {
        summary.errors = [...(summary.errors ?? []), `backfill: ${e?.shortMessage ?? e?.name ?? "error"}`];
        break;
      }
    }
    // Old candles go once an hour.
    const pruned = Number((await getState(db, "pruned_at")) ?? 0);
    if (now - pruned > 3_600_000) await db.tx([...pruneCandles(now), setState("pruned_at", now)]);
    return summary;
  } finally {
    await unlock(db);
  }
}

/** Looks for the keys of pending pools until `deadline`, and settles what it finds. Returns how many were found. */
async function settlePending(db, latest, deadline, now, chain, quotes) {
  const pending = await pendingPools(db, 100, now);
  if (!pending.length) return 0;
  const pools = await withDecimals(await resolveV4(pending.map((p) => p.id), latest, { deadline, chain, quotes }), chain);
  await db.tx(settle(pools, now));
  return pools.filter((p) => p.venue !== "pending").length;
}

// ---------------------------------------------------------------- a pool's past

/** The block a pool was created in: its Initialize event, or the launch of a curve's token. */
async function createdBlock(pool, latest) {
  if (pool.venue === "curve") return (await findLaunch(pool.token, latest))?.block ?? LAUNCHPAD_START;
  const init = await initOf(pool.id, latest);
  return init ? BigInt(init.blockNumber) : 0n;
}

/** A pool's trades in [from, to]. A curve's buys and sells are asked for apart: an RPC allows a far wider range for one
 * event of one contract than for "either of two". */
export async function poolLogs(pool, from, to) {
  if (pool.venue === "curve") {
    const [buys, sells] = await Promise.all([logsBetween({ address: pool.id, topics: [CURVE_BUY] }, from, to), logsBetween({ address: pool.id, topics: [CURVE_SELL] }, from, to)]);
    return [...buys, ...sells];
  }
  return logsBetween({ address: POOL_MANAGER, topics: [V4_SWAP, pool.id] }, from, to);
}

/**
 * Reads a pool's trades back from where its stored history starts towards `wantFrom` (a block), page by page, until
 * the time is up. Each page is written with the new start of the history in one guarded transaction. Returns how far
 * it got: { historyFrom, complete }.
 */
export async function backfill(db, pool, wantFrom, deadline, now = Date.now()) {
  let created = pool.createdBlock;
  if (created === null) {
    created = Number(await createdBlock(pool, await rh.getBlockNumber()));
    await db.query(...setCreated(pool.n, created));
  }
  const target = Math.max(created, wantFrom ?? created);
  let from = pool.historyFrom;
  let span = 400_000; // about 11 hours; widened when pages come back light, narrowed when heavy
  const pools = new Map([[pool.id, meta(pool)]]);
  const paid = paidInShares([pool]);
  const share = paid.length ? (await sharesOf(db)).get(paid[0]) : null;
  if (paid.length && !share) return { historyFrom: from, complete: false };
  while (from > target && Date.now() < deadline) {
    const hi = from - 1;
    const lo = Math.max(target, hi - (share ? Math.min(span, SHARE_PAGE) : span) + 1);
    const logs = await poolLogs(pool, BigInt(lo), BigInt(hi));
    if (share && logs.length && !(await reachBack(db, share, Math.min(...logs.map((l) => Number(l.blockNumber))), deadline))) break;
    const shareAt = sharePricer(share && logs.length ? await storedPoints(db, paid, lo, hi) : []);
    const unpriced = new Map();
    const blockTime = await timer(logs);
    const times = logs.map((l) => timeOf(l, blockTime));
    const eth = times.length > 0 && paidInEth([pool]);
    if (eth) await ensureEth(db, Math.min(...times));
    const ethAt = eth ? await ethPricer(db, Math.min(...times) - 60, Math.max(...times)) : () => null;
    const trades = markDust(tradesFrom(logs, pools, ethAt, blockTime, { shareAt, unpriced }), await firstPrice(db, pool.n), true);
    try {
      await db.tx([...guardPool(pool.n, from), ...candleWrites(trades, false, now), ...[writeUnpriced(unpriced)].filter(Boolean), setHistoryFrom(pool.n, lo)]);
    } catch (e) {
      if (raced(e)) return { historyFrom: from, complete: false, raced: true };
      throw e;
    }
    from = lo;
    span = logs.length < 2_000 ? Math.min(span * 4, 20_000_000) : logs.length > 6_000 ? Math.max(Math.floor(span / 2), 10_000) : span;
  }
  return { historyFrom: from, complete: from <= created };
}

// ---------------------------------------------------------------- the newest blocks

/** Trades of these pools after the indexer's cursor, up to the newest block: what the stored candles don't have yet. */
export async function tail(db, pools, after, latest) {
  if (after >= latest || !pools.length) return [];
  const v4 = pools.filter((p) => p.venue === "uniswap-v4").map((p) => p.id);
  const curves = pools.filter((p) => p.venue === "curve");
  const paid = paidInShares(pools);
  const shares = paid.length ? await sharesOf(db) : new Map();
  const [stored, newest, swaps, ...curveLogs] = await Promise.all([
    storedPoints(db, paid, Number(after), Number(latest)),
    Promise.all(paid.filter((q) => shares.has(q)).map((q) => readShare(shares.get(q), Number(after) + 1, Number(latest)))),
    v4.length ? logsBetween({ address: POOL_MANAGER, topics: [V4_SWAP, v4] }, after + 1n, latest) : [],
    ...curves.map((c) => poolLogs(c, after + 1n, latest)),
  ]);
  const logs = [...swaps, ...curveLogs.flat()];
  if (!logs.length) return [];
  const blockTime = await timer(logs);
  const nowSec = Math.floor(Date.now() / 1000);
  const ethAt = paidInEth(pools) ? await ethPricer(db, nowSec - 3 * HOUR, nowSec, [await latestRound()]) : () => null;
  const shareAt = sharePricer([...stored, ...newest.flat()]);
  return markDust(tradesFrom(logs, new Map(pools.map((p) => [p.id, meta(p)])), ethAt, blockTime, { shareAt }), await lastPrices(db, pools.map((p) => p.n)));
}

export { resolveCurves, resolveV4, withDecimals };
