// The Smart Money index: every trade on Robinhood Chain, attached to the wallet that really made it (_smtrades.js),
// written to its own database (_smstore.js). Run every minute by Vercel's cron (sm-index.js). It starts from the
// minute before its first run and never reads further back: every answer built on it says since when it indexes.
//
// Each page of blocks: the PoolManager's Swap events (and Initialize, which names a new pool's two currencies), the
// launchpad curves' Buy and Sell events, the other exchanges' Swap events (_smpools.js; since `exchanges_since` in the
// state, and not at all in an index that hasn't been rebuilt with them, _smrebuild.js), every Transfer event (kept only for transactions holding a trade) and the ERC-4337 EntryPoints' UserOperationEvents. The addresses taken
// as traders are checked once: what kind of address each is, and whether a contract is in fact a pool (it answers
// token0 and token1), which is never a trader. A page and the cursor move are written in one guarded transaction, so a
// page is never counted twice, even when two runs overlap.
//
// The chain is read through SM_RPC_URL, or the public RPC when it isn't set, and not through the APIs' own provider
// (ROBINHOOD_RPC_URL): following every block all day would use up its monthly allowance. Only while that node keeps
// failing does a run read through the provider, up to a daily limit (_backup.js). Measured Dec 6, 2026: reading
// the newest blocks every few seconds with these three searches drew no refusals from the public RPC.

import { decodeFunctionResult, encodeFunctionData, parseAbi, toHex } from "viem";
import { backupClient, usualClient } from "./_backup.js";
import { CURVE_BUY, CURVE_SELL, POOL_MANAGER, V4_INITIALIZE } from "./_chart.js";
import { initOf, multicall, v4Keys } from "./_chartindex.js";
import { addr, CHAINS, FACTORY, kindOfCode, limited, logsBetween, patient, TRANSFER, V4_SWAP } from "./_lib.js";
import { smPricer, syncRounds } from "./_smeth.js";
import {
  applyTrade, emptyPosition, ensureSmSchema, getSmState, guardSmCursor, knownKinds, knownPools, knownV4Pools, knownVenues, positionsOf, pruneSm, setSmState,
  smLock, smRaced, smUnlock, tooOld, walletOwn, writeDaily, writeHourly, writeKinds, writePositions, writeTrades, writeV4Pools, writeVenues,
} from "./_smstore.js";
import { POOL_SWAPS } from "./_smpools.js";
import { loadStocks, refreshReferences, valueTrades, writeStocks } from "./_smstocks.js";
import { byTx, ENTRY_POINTS, tradesOfTx, USER_OP } from "./_smtrades.js";

let client = null;
/** The index's own connection to Robinhood Chain, or the backup's inside a run that reads through it. */
export function smClient() {
  const backup = backupClient();
  if (backup) return backup;
  client ??= usualClient(process.env.SM_RPC_URL);
  return client;
}
/** Runs `fn` over a list, `width` at a time. */
export async function inTurns(list, width, fn) {
  const out = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, list.length) }, async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await fn(list[i]);
    }
  }));
  return out;
}
const chain = () => ({ ...CHAINS.robinhood, client: smClient() });

/** Blocks per page at most: about 2 minutes, some 3,000 to 6,000 Transfer events (2 to 4 MB) at Dec 11, 2026's pace,
 * so a minute of the chain is one page. Each page has a fixed cost (two block reads, the kind checks, the database
 * reads): pages of 300 blocks read 1,000 blocks in 10 to 20 s, pages of 1,000 in about 4.5 s, so only these catch up
 * after the index falls behind. A busier stretch gets smaller pages (nextSpan). */
export const PAGE = 1_000n;
/** The Transfer events a page aims to hold: about 3.7 MB, a third of viem's 10 MB answer cap. */
export const PAGE_TRANSFERS = 6_000;

const smaller = (...xs) => xs.reduce((m, x) => (x < m ? x : m));
/** The next page's size after a page of `blocks` blocks held `transfers` Transfer events: at once down to what a
 * stretch this busy fits in PAGE_TRANSFERS, back up by doubling, never above PAGE or below one block. During Dec 7,
 * 2026's burst (77 Transfer events a block, against 3 to 6 usually) a page of 1,000 blocks took 25 to 50 s. A rebuild
 * has its own `most` blocks and Transfer events (`moves`). */
export function nextSpan(span, blocks, transfers, { most = PAGE, moves = PAGE_TRANSFERS } = {}) {
  const fit = transfers > 0 ? (BigInt(blocks) * BigInt(moves)) / BigInt(transfers) : most;
  const n = smaller(most, span * 2n, fit);
  return n < 1n ? 1n : n;
}

/** The page size a run starts with: the stored one, halved when a run already tried a page of that size from this
 * same cursor and never wrote it (it failed, or the function was stopped first). So no page holds the index for good:
 * each failure at the same place halves it, down to one block. */
export function startSpan(stored, trying, cursor) {
  const span = stored ? BigInt(stored) : PAGE;
  return trying === `${cursor}:${span}` && span > 1n ? span / 2n : span;
}
/** How long a page may search for the pools the PositionManager doesn't know, by their Initialize event: one to several
 * seconds each. A pool is searched once, so only the first pages after a start need all of it. */
const NAMING_MS = 5_000;
const SAFE_BEHIND = 2n;
const FIRST_RUN_BACK = 540n; // about a minute
const BLOCK_SECONDS = 0.112; // measured Dec 6, 2026, for how far behind the index is
/** How far behind the chain (seconds) counts as falling behind, for the logs. The APIs refuse to answer at 30 minutes. */
export const BEHIND_WARN = 600;

const low = (a) => String(a ?? "").toLowerCase();
const ZERO = "0x0000000000000000000000000000000000000000";

// ---------------------------------------------------------------- reading

/** A page's logs, and the transactions holding a trade. A read whose answer is too big is read again in halves, down to
 * a single block: on Dec 7, 2026 at 04:00 UTC a burst put 23,024 Transfer events (14.5 MB) in one page, over viem's
 * 10 MB answer cap, and the index stopped on that page for 4.5 days. `exchanges`: the other exchanges' trades too. */
export async function readPage(a, b, between = logsBetween, { exchanges = true } = {}) {
  const c = chain();
  const read = (filter) => patient(() => between(filter, a, b, c, { minSpan: 1n }));
  // Two searches, not one for each kind of event: the public RPC counts requests. The PoolManager's and the EntryPoints'
  // events are told from others' by their address here.
  const [events, transfers] = await Promise.all([
    read({ topics: [[V4_SWAP, V4_INITIALIZE, CURVE_BUY, CURVE_SELL, USER_OP, ...(exchanges ? POOL_SWAPS : [])]] }),
    read({ topics: [TRANSFER] }),
  ]);
  const of = (...topics) => events.filter((l) => topics.includes(l.topics[0]));
  const pools = of(V4_SWAP, V4_INITIALIZE).filter((l) => low(l.address) === POOL_MANAGER);
  const [curves, others] = [of(CURVE_BUY, CURVE_SELL), of(...POOL_SWAPS)];
  const userOps = of(USER_OP).filter((l) => ENTRY_POINTS.includes(low(l.address)));
  const swaps = pools.filter((l) => l.topics[0] === V4_SWAP);
  const made = new Map(pools.filter((l) => l.topics[0] === V4_INITIALIZE).map((l) => [low(l.topics[1]), [addr(l.topics[2]), addr(l.topics[3])]]));
  const traded = new Set([...swaps, ...curves, ...others].map((l) => low(l.transactionHash)));
  const logs = [...swaps, ...curves, ...others, ...transfers, ...userOps].filter((l) => traded.has(low(l.transactionHash)));
  return { logs, curves: [...new Set(curves.map((l) => low(l.address)))], transfers: transfers.length, made, to: b };
}

/** The two currencies of v4 pools, by id: Map(id -> [currency0, currency1]), without those not found. One read asks
 * Uniswap's PositionManager for all of them, then the others' Initialize events are searched for, up to block `to`, three
 * at a time. After NAMING_MS it answers with what it has: a search still under way is left, and its pool is asked for
 * again by the next page it trades in. */
export async function currenciesOf(ids, to, { keys = v4Keys, init = initOf, ms = NAMING_MS } = {}) {
  const on = chain();
  const out = new Map([...(await patient(() => keys(ids, to, { chain: on })))].map(([id, { key }]) => [id, [key.currency0, key.currency1]]));
  const rest = ids.filter((id) => !out.has(id));
  if (!rest.length) return out;
  const until = Date.now() + ms;
  let over;
  const searches = inTurns(rest, 3, async (id) => {
    if (Date.now() >= until) return;
    const l = await init(id, to, on).catch(() => null);
    if (l) out.set(id, [addr(l.topics[2]), addr(l.topics[3])]);
  });
  await Promise.race([searches, new Promise((done) => (over = setTimeout(done, ms)))]);
  clearTimeout(over);
  return new Map(out);
}

/** Block times across a page, from its first and last block: the chain keeps a steady pace, so the blocks between are
 * filled in (logs from the public RPC carry a blockTimestamp of 0). `startTime`: the first one's time when it is known
 * already, a promise or a number: the block before it, a tenth of a second earlier, says it too. */
export async function pageTimer(a, b, startTime = null) {
  const time = async (blockNumber) => Number((await patient(() => smClient().getBlock({ blockNumber }))).timestamp);
  const [ta, tb] = await Promise.all([startTime ?? time(a), time(b)]);
  return (block) => (b === a ? ta : Math.round(ta + (Number(BigInt(block) - a) / Number(b - a)) * (tb - ta)));
}

const poolAbi = parseAbi(["function token0() view returns (address)", "function token1() view returns (address)"]);
const MULTICALL = "0xca11bde05977b3631167028862be2a173976ca11";
const mcAbi = parseAbi([
  "struct Call { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call[] calls) payable returns (Result[] returnData)",
]);

/** Which of these contracts are pools: those that answer both token0() and token1() with an address. */
async function poolsAmong(contracts) {
  const out = new Set();
  for (let i = 0; i < contracts.length; i += 100) {
    const group = contracts.slice(i, i + 100);
    const calls = group.flatMap((target) => ["token0", "token1"].map((fn) => ({ target, allowFailure: true, callData: encodeFunctionData({ abi: poolAbi, functionName: fn }) })));
    const r = await patient(() => smClient().call({ to: MULTICALL, data: encodeFunctionData({ abi: mcAbi, functionName: "aggregate3", args: [calls] }) }));
    const res = decodeFunctionResult({ abi: mcAbi, functionName: "aggregate3", data: r.data });
    group.forEach((a, j) => {
      const ok = (x) => x.success && x.returnData.length === 66 && !/^0x0{64}$/.test(x.returnData);
      if (ok(res[2 * j]) && ok(res[2 * j + 1])) out.add(a);
    });
  }
  return out;
}

// A contract that is never deployed: run by eth_call as a creation, with addresses appended as 32-byte words, it
// returns two words for each, its code size and the first 32 bytes of its code, which is all kindOfCode looks at.
// One call answers 200 addresses: one getCode each took 9-11 s of a page's 12 (Dec 11, 2026, ~100 new addresses a
// page), so the index couldn't catch up after falling behind. Checked against getCode on 300 addresses, 17 of them
// EIP-7702 smart wallets: the same kind and delegate for all. 200 keeps the answer (12,800 bytes) under the 24,576 a
// creation may return.
//   i=0; loop: off = 65 + 32i; if off >= codesize: return mem[32 .. 32 + 64i]
//   addr = code[off .. off+32]; mem[32+64i] = extcodesize(addr); mem[64+64i ..] = extcodecopy(addr, 0, 32); i++
export const CODE_PROBE =
  "0x60005b8060200261004101803811156100395760209060003960005181604002602001813b8152" +
  "6020600082602001843c50506001016002565b506040026020f3";
const PROBE_GROUP = 200;

/** Each address's code, as much of it as kindOfCode needs (the first 32 bytes), in one read for every 200. */
export async function codesOf(addresses, call = (data) => smClient().request({ method: "eth_call", params: [{ data }, "latest"] })) {
  const out = new Map();
  for (let i = 0; i < addresses.length; i += PROBE_GROUP) {
    const group = addresses.slice(i, i + PROBE_GROUP);
    const hex = String(await patient(() => call(CODE_PROBE + group.map((a) => a.slice(2).padStart(64, "0")).join("")))).slice(2);
    if (hex.length !== group.length * 128) {
      const said = `code probe answered ${hex.length / 2} bytes for ${group.length} addresses`;
      throw Object.assign(new Error(said), { shortMessage: said });
    }
    group.forEach((a, j) => {
      const size = BigInt(`0x${hex.slice(128 * j, 128 * j + 64)}`);
      const head = hex.slice(128 * j + 64, 128 * j + 128);
      out.set(a, size === 0n ? "0x" : `0x${head.slice(0, Number(size < 32n ? size : 32n) * 2)}`);
    });
  }
  return out;
}

/** What each address is: wallet, smart_wallet, contract or pool. Throws when the chain can't say for one of them, so
 * the page is read again by the next run rather than written with a guess. */
export async function classify(addresses) {
  if (!addresses.length) return new Map();
  const c = smClient();
  const probed = await codesOf(addresses).catch((e) => {
    if (limited(e)) throw e;
    // shortMessage leaves out the RPC address, which can carry a provider key.
    console.error("smart money index: code probe failed, reading codes one by one:", e?.shortMessage ?? e?.name ?? "error");
    return null;
  });
  const codes = probed
    ? addresses.map((a) => probed.get(a))
    : await inTurns(addresses, 6, (a) => patient(() => c.getCode({ address: a })).then((code) => code ?? "0x"));
  const kinds = new Map(addresses.map((a, i) => [a, kindOfCode(codes[i]).kind]));
  const contracts = addresses.filter((a) => kinds.get(a) === "contract");
  for (const p of contracts.length ? await poolsAmong(contracts) : []) kinds.set(p, "pool");
  return kinds;
}

/** Launchpad curves not known yet: a curve counts when the factory lists it for the token it says it sells. Its quote is
 * kept whatever it is; _smtrades.js decides which ones it reads. Checked through the index's own connection. */
export async function resolveCurves(curves) {
  if (!curves.length) return [];
  const c = smClient();
  const tokens = await patient(() => multicall(curves.map((target) => ({ target, fn: "token" })), c));
  const launches = await patient(() => multicall(tokens.map((t) => ({ target: FACTORY, fn: "getLaunchedToken", args: [t ?? ZERO] })), c));
  return curves.map((id, i) => {
    const l = launches[i];
    const quote = low(l?.pairToken);
    const ok = tokens[i] && l?.exists && low(l.curve) === id && low(l.token) === low(tokens[i]);
    return ok ? { id, venue: "curve", token: low(l.token), quote } : { id, venue: "none" };
  });
}

// ---------------------------------------------------------------- one page

const dayOf = (sec) => new Date(sec * 1000).toISOString().slice(0, 10);

/**
 * The trades of a page, with their trader's kind, time and value, worked out with what the database already knows
 * (pools, kinds, curves) and what had to be read. Returns { trades, kinds, venues }: the trades (with a wallet or not) and
 * the kinds and curves to store. A trade in a pool whose currencies aren't found is left out: guessing
 * them made millions of a token pass for ETH (v4Trades). `stocks` (loadStocks) is updated in place with the prices the page gave.
 * `skip`: the addresses known to be pools (knownPools), kept by the run from page to page and added to here. `kindsAt`: the
 * time (ms) a wallet's kind must have been read within a week of; 0 takes any, for a rebuild.
 */
export async function tradesOfPage(db, page, { now, timer, ethAt, stocks = new Map(), skip = null, kindsAt = now, read = { classify, resolveCurves, currenciesOf } }) {
  const venues = await knownVenues(db, page.curves);
  const freshVenues = await read.resolveCurves(page.curves.filter((c) => !venues.has(c)));
  for (const v of freshVenues) venues.set(v.id, v);
  const curves = new Map([...venues.values()].filter((v) => v.venue === "curve").map((v) => [v.id, { token: v.token, quote: v.quote }]));

  const ids = [...new Set(page.logs.filter((l) => l.topics?.[0] === V4_SWAP).map((l) => low(l.topics[1])))];
  const currencies = await knownV4Pools(db, ids);
  const freshPools = new Map([...(page.made ?? [])]);
  const unread = ids.filter((id) => !currencies.has(id) && !freshPools.has(id));
  if (unread.length && read.currenciesOf) for (const [id, c] of await read.currenciesOf(unread, page.to)) freshPools.set(id, c);
  for (const [id, c] of freshPools) currencies.set(id, c);
  // Kept at once, not with the page: they never change, and a page that fails needn't look for them again.
  if (freshPools.size) await db.tx([writeV4Pools(freshPools)]);

  skip ??= await knownPools(db);
  const txs = byTx(page.logs);
  const learned = new Map();
  let results = new Map();
  let todo = [...txs.keys()];
  // A trader that turns out to be a pool means reading its transaction again with it passed over; three rounds are
  // more than a route has hops in practice.
  for (let round = 0; round < 3 && todo.length; round++) {
    for (const h of todo) results.set(h, tradesOfTx(txs.get(h), { curves, skip, stocks, pools: currencies }));
    const candidates = [...new Set(todo.flatMap((h) => results.get(h).candidates))];
    const stored = await knownKinds(db, candidates, kindsAt);
    const unknown = candidates.filter((a) => !stored.has(a) && !learned.has(a));
    for (const [a, k] of await read.classify(unknown)) learned.set(a, k);
    const pools = new Set(candidates.filter((a) => (stored.get(a) ?? learned.get(a)) === "pool"));
    for (const p of pools) skip.add(p);
    todo = todo.filter((h) => results.get(h).candidates.some((a) => pools.has(a)));
  }

  const rows = [...results.values()].flatMap((r) => r.trades);
  const traders = [...new Set(rows.map((r) => r.wallet).filter(Boolean))];
  const kinds = new Map([...(await knownKinds(db, traders, kindsAt)), ...learned]);
  // ERC-4337 accounts weren't candidates (the rule names them, not the flow): read their kind too.
  const missing = traders.filter((a) => !kinds.has(a));
  for (const [a, k] of await read.classify(missing)) {
    kinds.set(a, k);
    learned.set(a, k);
  }

  await refreshReferences(stocks, rows.map((r) => r.quote).filter((q) => stocks.has(q)), { read: read.readReferences });
  const trades = valueTrades(rows, { stocks, timer, ethAt }).map((r) => {
    // An ERC-4337 account is a contract on the chain but a person's wallet: it trades as one ("account"). Any other
    // contract is a bot or a vault, and a pool still taken as a trader after three rounds is no person either.
    const raw = r.wallet ? kinds.get(r.wallet) : null;
    const kind = r.via === "userop" && raw === "contract" ? "account" : raw === "pool" ? "contract" : raw;
    return { ...r, kind };
  });
  return { trades, kinds: learned, venues: freshVenues };
}

/**
 * The writes for a page's trades: the trades with a trader, positions and daily rows for wallets (contracts get
 * neither), every trade in its token's hour. Positions are read first and written back whole. `keep` (tooOld): the times
 * before which trades, daily rows and token hours aren't kept, so an old page doesn't write what is deleted within the hour.
 */
export async function pageWrites(db, trades, keep = { trades: 0, daily: 0, hourly: 0 }) {
  const withTrader = trades.filter((t) => t.wallet && t.kind);
  const ofWallets = withTrader.filter((t) => t.kind !== "contract");
  const pairs = [...new Map(ofWallets.map((t) => [`${t.wallet}|${t.token}`, [t.wallet, t.token]])).values()];
  const positions = await positionsOf(db, pairs);
  const days = new Map();
  for (const t of [...ofWallets].sort((a, b) => a.block - b.block || a.index - b.index)) {
    const key = `${t.wallet}|${t.token}`;
    const p = positions.get(key) ?? emptyPosition(t.wallet, t.token);
    positions.set(key, p);
    const gain = applyTrade(p, t);
    if (t.time < keep.daily) continue;
    const dayKey = `${key}|${dayOf(t.time)}`;
    const d = days.get(dayKey) ?? {
      wallet: t.wallet, token: t.token, day: dayOf(t.time), buys: 0, sells: 0, boughtTokens: 0n, soldTokens: 0n,
      boughtUsd: 0, soldUsd: 0, boughtEth: 0, soldEth: 0, realizedUsd: 0, realizedEth: 0, closed: false,
    };
    const buy = t.side === "buy";
    d[buy ? "buys" : "sells"]++;
    d[buy ? "boughtTokens" : "soldTokens"] += walletOwn(t);
    d[buy ? "boughtUsd" : "soldUsd"] += t.usd ?? 0;
    d[buy ? "boughtEth" : "soldEth"] += t.eth ?? 0;
    d.realizedUsd += gain.usd;
    d.realizedEth += gain.eth;
    d.closed ||= gain.closed;
    days.set(dayKey, d);
  }
  const hours = new Map();
  for (const t of trades) {
    const hour = t.time - (t.time % 3600);
    if (hour < keep.hourly) continue;
    const key = `${t.token}|${hour}`;
    const h = hours.get(key) ?? { token: t.token, hour, trades: 0, volumeUsd: 0, buyUsd: 0, sellUsd: 0, walletUsd: 0, contractUsd: 0, unattributedUsd: 0 };
    const usd = t.usd ?? 0;
    h.trades++;
    h.volumeUsd += usd;
    h[t.side === "buy" ? "buyUsd" : "sellUsd"] += usd;
    h[!t.wallet || !t.kind ? "unattributedUsd" : t.kind === "contract" ? "contractUsd" : "walletUsd"] += usd;
    hours.set(key, h);
  }
  return [writeTrades(withTrader.filter((t) => t.time >= keep.trades)), writePositions(positions), writeDaily(days), writeHourly(hours)].filter(Boolean);
}

// ---------------------------------------------------------------- the run

/**
 * One run of the index: pages from the cursor on, until the newest block or the time is up. Each trade gets ETH's price
 * of its own time, from the rounds the run stores first (_smeth.js). Returns what it did. `ahead` reads
 * that many pages while the ones before them are still being worked out, for a rebuild (_smrebuild.js), which is far behind
 * on purpose. `sizes` are its pages' own (nextSpan).
 */
export async function runSmIndex(db, { budgetMs = 45_000, now = Date.now(), read, stocks: known = null, ahead = 0, sizes } = {}) {
  const summary = { pages: 0, trades: 0, withTrader: 0, from: null, to: null, behindSeconds: null };
  await ensureSmSchema(db);
  if (!(await smLock(db, now + budgetMs + 15_000, now))) return { ...summary, skipped: "Another run holds the lock." };
  try {
    const latest = (await patient(() => smClient().getBlockNumber())) - SAFE_BEHIND;
    let cursor = await getSmState(db, "cursor");
    if (cursor === null) {
      const start = latest - FIRST_RUN_BACK;
      const startTime = Number((await smClient().getBlock({ blockNumber: start })).timestamp);
      await db.tx([setSmState("start_block", start), setSmState("indexed_since", startTime), setSmState("exchanges_since", startTime), setSmState("cursor", start - 1n)]);
      cursor = String(start - 1n);
    }
    let at = BigInt(cursor);
    summary.from = Number(at + 1n);
    let span = startSpan(await getSmState(db, "span"), await getSmState(db, "trying"), cursor);
    const [round, stocks] = await Promise.all([syncRounds(db), known ?? loadStocks(db)]);
    // Since when trades against Stock Tokens are read: the APIs say so, as they do for indexed_since.
    let stocksSince = await getSmState(db, "stocks_since");
    const exchanges = (await getSmState(db, "exchanges_since")) !== null;
    const skip = await knownPools(db);
    const keep = tooOld(now);
    const load = (a, b, before) => {
      const got = Promise.all([readPage(a, b, logsBetween, { exchanges }), pageTimer(a, b, before && before.got.then(([, timer]) => timer(before.b)))]);
      got.catch(() => {}); // seen when its turn comes, or never
      return { a, b, got };
    };
    const early = []; // the next pages, being read
    // A page isn't started when one as slow as the slowest so far wouldn't end within the budget: the function is
    // stopped at 60 s (vercel.json), and a page cut off there is lost work.
    let slowest = 0;
    while (at < latest && Date.now() + slowest < now + budgetMs) {
      const pageStart = Date.now();
      const a = at + 1n;
      const mine = early.shift() ?? load(a, a + span - 1n < latest ? a + span - 1n : latest);
      const { b } = mine;
      for (let last = early.at(-1) ?? mine; early.length < ahead && last.b + span <= latest; last = early.at(-1)) early.push(load(last.b + 1n, last.b + span, last));
      // Kept outside the page's transaction, so it stays when the page fails: the next run then halves the page.
      await db.tx([setSmState("span", span), setSmState("trying", `${at}:${span}`)]);
      const work = async () => {
        const [page, timer] = await mine.got;
        const [ta, tb] = [timer(a), timer(b)];
        const ethAt = await smPricer(db, ta - 60, tb, round);
        const { trades, kinds, venues } = await tradesOfPage(db, page, { now, timer, ethAt, stocks, skip, kindsAt: ahead ? 0 : now, read });
        const next = nextSpan(span, b - a + 1n, page.transfers, sizes);
        const writes = [
          ...guardSmCursor(at),
          ...[writeKinds(kinds, now), writeVenues(venues), writeStocks(stocks)].filter(Boolean),
          ...(await pageWrites(db, trades, keep)),
          setSmState("span", next),
          setSmState("cursor", b),
          setSmState("indexed_to", tb),
          ...(stocksSince === null && stocks.size ? [setSmState("stocks_since", ta)] : []),
        ];
        return { trades, writes, next, ta };
      };
      // The failing page goes with the error, for the logs.
      const { trades, writes, next, ta } = await work().catch((e) => {
        throw Object.assign(e, { smPage: `${a}-${b}` });
      });
      try {
        await db.tx(writes);
      } catch (e) {
        if (smRaced(e)) return { ...summary, skipped: "Another run moved the cursor." };
        throw e;
      }
      if (stocks.size) stocksSince ??= String(ta);
      for (const s of stocks.values()) s.changed = false;
      at = b;
      span = next;
      slowest = Math.max(slowest, Date.now() - pageStart);
      summary.pages++;
      summary.trades += trades.length;
      summary.withTrader += trades.filter((t) => t.wallet).length;
    }
    summary.to = Number(at);
    summary.span = Number(span);
    summary.behindSeconds = Math.round(Number(latest - at) * BLOCK_SECONDS);
    if (summary.behindSeconds > BEHIND_WARN && !ahead) console.error(`smart money index is ${summary.behindSeconds}s behind the chain`);
    // Old rows go once an hour.
    const pruned = Number((await getSmState(db, "pruned_at")) ?? 0);
    if (now - pruned > 3_600_000) await db.tx([...pruneSm(now), setSmState("pruned_at", now)]);
    return summary;
  } finally {
    await smUnlock(db);
  }
}
