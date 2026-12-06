// The Smart Money index: every trade on Robinhood Chain, attached to the wallet that really made it (_smtrades.js),
// written to its own database (_smstore.js). Run every minute by Vercel's cron (sm-index.js). It starts from the
// minute before its first run and never reads further back: every answer built on it says since when it indexes.
//
// Each page of blocks: the PoolManager's Swap events, the launchpad curves' Buy and Sell events, every Transfer event
// (kept only for transactions holding a trade) and the ERC-4337 EntryPoints' UserOperationEvents. The addresses taken
// as traders are checked once: what kind of address each is, and whether a contract is in fact a pool (it answers
// token0 and token1), which is never a trader. A page and the cursor move are written in one guarded transaction, so a
// page is never counted twice, even when two runs overlap.
//
// The chain is read through SM_RPC_URL, or the public RPC when it isn't set, and never through the APIs' own provider
// (ROBINHOOD_RPC_URL): following every block all day would use up its monthly allowance. Measured Dec 6, 2026: reading
// the newest blocks every few seconds with these three searches drew no refusals from the public RPC.

import { createPublicClient, decodeFunctionResult, defineChain, encodeFunctionData, http, parseAbi, toHex } from "viem";
import { CURVE_BUY, CURVE_SELL, POOL_MANAGER } from "./_chart.js";
import { ethPricer, latestRound, multicall } from "./_chartindex.js";
import { CHAINS, FACTORY, kindOfCode, logsBetween, TRANSFER, USDG, V4_SWAP, WETH } from "./_lib.js";
import {
  applyTrade, emptyPosition, ensureSmSchema, getSmState, guardSmCursor, knownKinds, knownPools, knownVenues, positionsOf, pruneSm, setSmState,
  smLock, smRaced, smUnlock, writeDaily, writeHourly, writeKinds, writePositions, writeTrades, writeVenues,
} from "./_smstore.js";
import { byTx, ENTRY_POINTS, tradesOfTx, USER_OP } from "./_smtrades.js";

const PUBLIC_RPC = "https://rpc.mainnet.chain.robinhood.com";
let client = null;
/** The index's own connection to Robinhood Chain. */
export function smClient() {
  client ??= createPublicClient({
    chain: defineChain({ id: 4663, name: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [process.env.SM_RPC_URL?.trim() || PUBLIC_RPC] } } }),
    // One request per call: the public RPC refuses batches of several (429).
    transport: http(),
  });
  return client;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const limited = (e) => e?.status === 429 || e?.cause?.code === 429 || /too many requests|rate.?limit/i.test(String(e?.details ?? e?.message ?? ""));
/** Tries a read again after a pause when the RPC says too many requests, up to three times. */
async function patient(fn) {
  for (let tries = 0; ; tries++) {
    try {
      return await fn();
    } catch (e) {
      if (!limited(e) || tries >= 3) throw e;
      await sleep(1_500 * (tries + 1));
    }
  }
}
/** Runs `fn` over a list, `width` at a time. */
async function inTurns(list, width, fn) {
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

/** Blocks per page: about 34 seconds, some 1,500 Transfer events at Dec 6, 2026's pace, far under the 10,000 logs one
 * answer may hold. */
export const PAGE = 300n;
const SAFE_BEHIND = 2n;
const FIRST_RUN_BACK = 540n; // about a minute
const BLOCK_SECONDS = 0.112; // measured Dec 6, 2026, for how far behind the index is
/** How far behind the chain (seconds) counts as falling behind, for the logs. The APIs refuse to answer at 30 minutes. */
export const BEHIND_WARN = 600;

const low = (a) => String(a ?? "").toLowerCase();
const ZERO = "0x0000000000000000000000000000000000000000";

// ---------------------------------------------------------------- reading

/** A page's logs, and the transactions holding a trade. */
export async function readPage(a, b) {
  const c = chain();
  const [swaps, curves, transfers, userOps] = await Promise.all([
    patient(() => logsBetween({ address: POOL_MANAGER, topics: [V4_SWAP] }, a, b, c)),
    patient(() => logsBetween({ topics: [[CURVE_BUY, CURVE_SELL]] }, a, b, c)),
    patient(() => logsBetween({ topics: [TRANSFER] }, a, b, c)),
    patient(() => logsBetween({ address: ENTRY_POINTS, topics: [USER_OP] }, a, b, c)),
  ]);
  const traded = new Set([...swaps, ...curves].map((l) => low(l.transactionHash)));
  const logs = [...swaps, ...curves, ...transfers, ...userOps].filter((l) => traded.has(low(l.transactionHash)));
  return { logs, curves: [...new Set(curves.map((l) => low(l.address)))] };
}

/** Block times across a page, from its first and last block: the chain keeps a steady pace, so the blocks between are
 * filled in (logs from the public RPC carry a blockTimestamp of 0). */
export async function pageTimer(a, b) {
  const c = smClient();
  const [ba, bb] = await Promise.all([patient(() => c.getBlock({ blockNumber: a })), patient(() => c.getBlock({ blockNumber: b }))]);
  const [ta, tb] = [Number(ba.timestamp), Number(bb.timestamp)];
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

/** What each address is: wallet, smart_wallet, contract or pool. Throws when the chain can't say for one of them, so
 * the page is read again by the next run rather than written with a guess. */
export async function classify(addresses) {
  if (!addresses.length) return new Map();
  const c = smClient();
  const codes = await inTurns(addresses, 6, (a) => patient(() => c.getCode({ address: a })).then((code) => code ?? "0x"));
  const kinds = new Map(addresses.map((a, i) => [a, kindOfCode(codes[i]).kind]));
  const contracts = addresses.filter((a) => kinds.get(a) === "contract");
  for (const p of contracts.length ? await poolsAmong(contracts) : []) kinds.set(p, "pool");
  return kinds;
}

/** Launchpad curves not known yet: a curve counts when the factory lists it for the token it says it sells, with a
 * quote of ETH, WETH or USDG. As Token Chart's index checks them, through the index's own connection. */
export async function resolveCurves(curves) {
  if (!curves.length) return [];
  const c = smClient();
  const tokens = await patient(() => multicall(curves.map((target) => ({ target, fn: "token" })), c));
  const launches = await patient(() => multicall(tokens.map((t) => ({ target: FACTORY, fn: "getLaunchedToken", args: [t ?? ZERO] })), c));
  return curves.map((id, i) => {
    const l = launches[i];
    const quote = low(l?.pairToken);
    const ok = tokens[i] && l?.exists && low(l.curve) === id && low(l.token) === low(tokens[i]) && [ZERO, WETH, USDG].includes(quote);
    return ok ? { id, venue: "curve", token: low(l.token), quote } : { id, venue: "other" };
  });
}

// ---------------------------------------------------------------- one page

const dayOf = (sec) => new Date(sec * 1000).toISOString().slice(0, 10);

/**
 * The trades of a page, with their trader's kind, time and value, worked out with what the database already knows
 * (pools, kinds, curves) and what had to be read. Returns { trades, kinds, venues }: the trades (with a wallet or not)
 * and the kinds and curves to store.
 */
export async function tradesOfPage(db, page, { now, timer, ethAt, read = { classify, resolveCurves } }) {
  const venues = await knownVenues(db);
  const freshVenues = await read.resolveCurves(page.curves.filter((c) => !venues.has(c)));
  for (const v of freshVenues) venues.set(v.id, v);
  const curves = new Map([...venues.values()].filter((v) => v.venue === "curve").map((v) => [v.id, { token: v.token, quote: v.quote }]));

  const skip = await knownPools(db);
  const txs = byTx(page.logs);
  const learned = new Map();
  let results = new Map();
  let todo = [...txs.keys()];
  // A trader that turns out to be a pool means reading its transaction again with it passed over; three rounds are
  // more than a route has hops in practice.
  for (let round = 0; round < 3 && todo.length; round++) {
    for (const h of todo) results.set(h, tradesOfTx(txs.get(h), { curves, skip }));
    const candidates = [...new Set(todo.flatMap((h) => results.get(h).candidates))];
    const stored = await knownKinds(db, candidates, now);
    const unknown = candidates.filter((a) => !stored.has(a) && !learned.has(a));
    for (const [a, k] of await read.classify(unknown)) learned.set(a, k);
    const pools = new Set(candidates.filter((a) => (stored.get(a) ?? learned.get(a)) === "pool"));
    for (const p of pools) skip.add(p);
    todo = todo.filter((h) => results.get(h).candidates.some((a) => pools.has(a)));
  }

  const rows = [...results.values()].flatMap((r) => r.trades);
  const traders = [...new Set(rows.map((r) => r.wallet).filter(Boolean))];
  const kinds = new Map([...(await knownKinds(db, traders, now)), ...learned]);
  // ERC-4337 accounts weren't candidates (the rule names them, not the flow): read their kind too.
  const missing = traders.filter((a) => !kinds.has(a));
  for (const [a, k] of await read.classify(missing)) {
    kinds.set(a, k);
    learned.set(a, k);
  }

  const trades = rows.map((r) => {
    const time = timer(r.block);
    const ethUsd = ethAt(time);
    const [usd, eth] =
      r.quote === "eth"
        ? [ethUsd ? (Number(r.quoteAmount) / 1e18) * ethUsd : null, Number(r.quoteAmount) / 1e18]
        : [Number(r.quoteAmount) / 1e6, ethUsd ? Number(r.quoteAmount) / 1e6 / ethUsd : null];
    // An ERC-4337 account is a contract on the chain but a person's wallet: it trades as one ("account"). Any other
    // contract is a bot or a vault, and a pool still taken as a trader after three rounds is no person either.
    const raw = r.wallet ? kinds.get(r.wallet) : null;
    const kind = r.via === "userop" && raw === "contract" ? "account" : raw === "pool" ? "contract" : raw;
    return { ...r, time, usd, eth, kind };
  });
  return { trades, kinds: learned, venues: freshVenues };
}

/**
 * The writes for a page's trades: the trades with a trader, positions and daily rows for wallets (contracts get
 * neither), every trade in its token's hour. Positions are read first and written back whole.
 */
export async function pageWrites(db, trades) {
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
    const dayKey = `${key}|${dayOf(t.time)}`;
    const d = days.get(dayKey) ?? {
      wallet: t.wallet, token: t.token, day: dayOf(t.time), buys: 0, sells: 0, boughtTokens: 0n, soldTokens: 0n,
      boughtUsd: 0, soldUsd: 0, boughtEth: 0, soldEth: 0, realizedUsd: 0, realizedEth: 0, closed: false,
    };
    const buy = t.side === "buy";
    d[buy ? "buys" : "sells"]++;
    d[buy ? "boughtTokens" : "soldTokens"] += t.tokenAmount;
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
    const key = `${t.token}|${hour}`;
    const h = hours.get(key) ?? { token: t.token, hour, trades: 0, volumeUsd: 0, buyUsd: 0, sellUsd: 0, walletUsd: 0, contractUsd: 0, unattributedUsd: 0 };
    const usd = t.usd ?? 0;
    h.trades++;
    h.volumeUsd += usd;
    h[t.side === "buy" ? "buyUsd" : "sellUsd"] += usd;
    h[!t.wallet || !t.kind ? "unattributedUsd" : t.kind === "contract" ? "contractUsd" : "walletUsd"] += usd;
    hours.set(key, h);
  }
  return [writeTrades(withTrader), writePositions(positions), writeDaily(days), writeHourly(hours)].filter(Boolean);
}

// ---------------------------------------------------------------- the run

/**
 * One run of the index: pages from the cursor on, until the newest block or the time is up. `chartDb` (Token Chart's
 * database) gives ETH's price at each trade's time; without it, the newest Chainlink round is used. Returns what it did.
 */
export async function runSmIndex(db, { chartDb = null, budgetMs = 45_000, now = Date.now(), read } = {}) {
  const summary = { pages: 0, trades: 0, withTrader: 0, from: null, to: null, behindSeconds: null };
  await ensureSmSchema(db);
  if (!(await smLock(db, now + budgetMs + 15_000, now))) return { ...summary, skipped: "Another run holds the lock." };
  try {
    const latest = (await patient(() => smClient().getBlockNumber())) - SAFE_BEHIND;
    let cursor = await getSmState(db, "cursor");
    if (cursor === null) {
      const start = latest - FIRST_RUN_BACK;
      const startTime = Number((await smClient().getBlock({ blockNumber: start })).timestamp);
      await db.tx([setSmState("start_block", start), setSmState("indexed_since", startTime), setSmState("cursor", start - 1n)]);
      cursor = String(start - 1n);
    }
    let at = BigInt(cursor);
    summary.from = Number(at + 1n);
    const round = await latestRound();
    while (at < latest && Date.now() < now + budgetMs) {
      const a = at + 1n;
      const b = a + PAGE - 1n < latest ? a + PAGE - 1n : latest;
      const [page, timer] = await Promise.all([readPage(a, b), pageTimer(a, b)]);
      const [ta, tb] = [timer(a), timer(b)];
      // Token Chart's stored rounds give each trade the price of its own time; without them, the newest round.
      const now1 = () => round.usd;
      const ethAt = chartDb ? await ethPricer(chartDb, ta - 60, tb, [round]).catch(() => now1) : now1;
      const { trades, kinds, venues } = await tradesOfPage(db, page, { now, timer, ethAt, read });
      const writes = [
        ...guardSmCursor(at),
        ...[writeKinds(kinds, now), writeVenues(venues)].filter(Boolean),
        ...(await pageWrites(db, trades)),
        setSmState("cursor", b),
        setSmState("indexed_to", tb),
      ];
      try {
        await db.tx(writes);
      } catch (e) {
        if (smRaced(e)) return { ...summary, skipped: "Another run moved the cursor." };
        throw e;
      }
      at = b;
      summary.pages++;
      summary.trades += trades.length;
      summary.withTrader += trades.filter((t) => t.wallet).length;
    }
    summary.to = Number(at);
    summary.behindSeconds = Math.round(Number(latest - at) * BLOCK_SECONDS);
    if (summary.behindSeconds > BEHIND_WARN) console.error(`smart money index is ${summary.behindSeconds}s behind the chain`);
    // Old rows go once an hour.
    const pruned = Number((await getSmState(db, "pruned_at")) ?? 0);
    if (now - pruned > 3_600_000) await db.tx([...pruneSm(now), setSmState("pruned_at", now)]);
    return summary;
  } finally {
    await smUnlock(db);
  }
}
