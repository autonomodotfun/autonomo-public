// Official Autonomo API: Token Chart. Price candles and volume for a token on Robinhood Chain, with optional indicators.
//
// GET /v1/chart/<token>?interval=1h&limit=200&indicators=rsi,ema20     (header: x-api-key: <TOOLS_API_KEY>)
//
// interval: 1m, 5m, 15m, 1h (the default), 4h or 1d. limit: up to 500 candles (200 by default). indicators, from a fixed
// menu: sma{n}, ema{n} (n from 2 to 200), rsi, macd, atr, vwap. Robinhood Chain only.
//
// The candles come from Token Chart's own index of the chain's trades (_chartindex.js, kept by the cron in
// chart-index.js), plus the blocks since its last run, read here, so the newest candle is current. A pool's older
// trades are read back the first time a chart reaches that far; until they are all in, coverage.complete is false.
// A token traded against one of Robinhood's Stock Tokens is priced with what that share was worth at each trade's block
// (_chartshares.js), from the first time a chart of one paired with it is asked for.
// It is false too when the token trades in pools the index doesn't read: coverage.not_read names them, and
// coverage.volume_read_percent says how much of the last 24 hours' volume the candles hold (_chartcover.js).
//
// Charged only when it answers: bad input is a 400 before any read; no token is a 404 `not_found`, a token with no pool
// or curve a 404 `no_pool`, one whose main pool isn't read and that hardly trades in the others a 404 `main_pool_unread`,
// one without a single candle a 404 `no_trades`; a source that can't be read is a 503 with Retry-After.

import { addLater, bucket, candlesOf, indicatorsFor, indicatorsOf, intervalOf, INTERVALS, iso, limitOf, mergePools, rollUp, sig, TABLES, validFrom, warmUp } from "./_chart.js";
import { coverNotes, coverOf, frozen, frozenRefusal, offMain, refusal, tooLittle, tradingOf } from "./_chartcover.js";
import { backfill, launchPools, quotesWith, resolveV4, tail, withDecimals } from "./_chartindex.js";
import { addShare, sharesOf, unpricedAt } from "./_chartshares.js";
import { addPools, discoveredAt, ensureSchema, getState, lock, neonDb, poolsOfToken, PRICED, readChart, retryPending, setDiscovered, settle, unlock, want } from "./_chartstore.js";
import { readToken, NOT_TOKENS } from "./_depth.js";
import { authorized, blocksIn, CHAINS, ethUsd, sendJson, tokenMeta, USDG, WETH } from "./_lib.js";
import { ETH, fetchPairs } from "./_pools.js";
import { stocksPaid } from "./_stockpaid.js";
import { stockTokens } from "./_stocks.js";

const rh = CHAINS.robinhood.client;
const BACKFILL_MS = 8_000; // of a request's time, for reading a pool's past; the gateway waits 25 s in all
const SEARCH_MS = 4_000; // for finding the keys of a new token's pools
const ANSWER_MS = 16_000; // from the start of a request, no more past is read after this
const REDISCOVER_MS = 86_400_000; // a token's pools are looked up again after a day
const LOOK_AGAIN_MS = 300_000; // or after this long when its main pool, or a busy one, is missing
const SHARES = 3; // Stock Tokens looked up for one token
const SHARE_MS = 7_000; // for finding the pool that prices one
const cache = new Map(); // key -> { until, body }
const pending = new Map(); // key -> the answer being made, so callers at the same moment share one
const low = (a) => String(a ?? "").toLowerCase();

const notFound = { status: 404, body: { error: "not_found", message: "No token found at this address on Robinhood Chain." } };
const unavailable = (message) => ({ status: 503, body: { error: "source_unavailable", message } });

/**
 * Makes sure the price of this Stock Token is kept: finds the pool that prices it, the deepest one against USDG on Uniswap v3 or
 * v4 that is near the share's own price, and stores it. Looked at again a day later, since trading moves. A share without such
 * a pool isn't stored, and its pairs stay unread. Never throws.
 */
export async function keepShare(db, stock, known, latest, now, { priced = stocksPaid, ethPriceOf = ethUsd } = {}) {
  if (known && now - known.checkedAt < REDISCOVER_MS) return;
  const find = async () => {
    const found = await priced([stock.address], { block: latest, ethPrice: await ethPriceOf() });
    const s = found.stocks.get(stock.address);
    const pool = s?.pools.find((p) => p.quote === USDG && (p.version === "v3" || p.version === "v4"));
    if (pool) await db.query(...addShare({ address: stock.address, symbol: stock.symbol, decimals: s.decimals, pool: pool.id, version: pool.version }, now));
  };
  await Promise.race([find().catch((e) => console.error("token chart share:", e?.shortMessage ?? e?.name ?? "error")), new Promise((r) => setTimeout(r, SHARE_MS).unref?.())]);
}

/** Settles pools the index stored without pricing them, now that it can. Under the indexer's lock, as settle asks: false when a
 * run of it holds the lock. */
async function takeUp(db, pools, now) {
  if (!(await lock(db, Date.now() + 15_000, Date.now()))) return false;
  try {
    await db.tx(settle(pools, now));
  } finally {
    await unlock(db);
  }
  return true;
}

/**
 * A token's pools, looked up the first time its chart is asked for (and again after a day): its launchpad curve and
 * graduated pool (from its launch), and the other v4 pools DexScreener lists, each checked on the chain. Those the
 * index doesn't have yet are added. The index stores every pool it sees trading, so these had no trade since it
 * started: their stored history starts there. A pool the index saw trading but whose key it is
 * still looking for (`pending`) is left out until the indexer settles it, within its next run. One it left unpriced, paired with
 * a Stock Token, is taken up here. A list of pools, or { status, body } when there is no token or no pool.
 */
export async function discoverPools(db, token, latest, { stocks = stockTokens, keep = keepShare, now = Date.now() } = {}) {
  const start = await getState(db, "start_block");
  if (start === null) return unavailable("Token Chart's index is starting. Try again in a few minutes.");
  const [info, pairs, list, had] = await Promise.all([readToken(token), fetchPairs(token), stocks().catch(() => null), sharesOf(db)]);
  if (!info) return notFound;
  if (pairs === null && !info.launch) return unavailable("Couldn't read this token's pools right now. Try again in a moment.");
  const v4 = (pairs ?? []).filter((p) => low(p.baseToken?.address) === token && (p.labels ?? []).includes("v4") && /^0x[0-9a-f]{64}$/.test(low(p.pairAddress)));
  // The Stock Tokens it trades against, its launch's first, then by the day's volume. Not for a Stock Token itself.
  const busy = [...v4].sort((a, b) => (Number(b.volume?.h24) || 0) - (Number(a.volume?.h24) || 0)).map((p) => low(p.quoteToken?.address));
  const against = list?.byAddress.has(token) ? [] : [...new Set([low(info.launch?.pairToken), ...busy])].map((a) => list?.byAddress.get(a)).filter(Boolean);
  await Promise.all(against.slice(0, SHARES).map((s) => keep(db, s, had.get(s.address), latest, now)));
  const quotes = quotesWith(against.length ? await sharesOf(db) : had);
  const launched = info.launch ? await launchPools(token, info.launch, quotes) : [];
  const ids = new Set(v4.map((p) => low(p.pairAddress)));
  for (const p of launched) ids.delete(p.id);
  const found = [...launched, ...(await resolveV4([...ids], latest, { deadline: Date.now() + SEARCH_MS, quotes }))];
  await withDecimals(found);
  const mine = found.filter((p) => PRICED.has(p.venue) && p.token === token).map((p) => ({ ...p, historyFrom: Number(start) }));
  if (!mine.length) return { status: 404, body: { error: "no_pool", message: `${info.symbol ?? "This token"} has no Uniswap v4 pool or launchpad curve against ETH, WETH, USDG or one of Robinhood's Stock Tokens on Robinhood Chain.` } };
  let rows = await addPools(db, mine);
  const left = new Set(rows.filter((p) => p.venue === "other").map((p) => p.id));
  if (left.size) {
    if (!(await takeUp(db, mine.filter((p) => left.has(p.id)), now))) return unavailable("Token Chart is adding this token's pools. Try again in a minute.");
    rows = await addPools(db, mine);
  }
  const waiting = rows.filter((p) => p.venue === "pending").map((p) => p.id);
  if (waiting.length) await db.query(...retryPending(waiting));
  const ready = rows.filter((p) => PRICED.has(p.venue) && p.token === token);
  return ready.length ? ready : unavailable("Token Chart is adding this token's pools. Try again in a few minutes.");
}

/** A token's pools for a chart: as stored, after looking them up when that is due, or longer ago than `after` (ms).
 * { pools } or { status, body }. */
async function poolsFor(db, token, latest, now, discover, after = REDISCOVER_MS) {
  const pools = await poolsOfToken(db, token);
  const at = await discoveredAt(db, token);
  if (at !== null && now - at < after && pools.length) return { pools };
  const d = await discover(db, token, latest);
  if (!Array.isArray(d)) return pools.length ? { pools } : d;
  await db.query(...setDiscovered(token, now));
  return { pools: await poolsOfToken(db, token) };
}

/** A pool's history reaches back to its creation. */
const whole = (p) => p.createdBlock !== null && p.historyFrom <= p.createdBlock;
/** A pool's stored history covers everything from `block` on. */
const covers = (p, block) => p.historyFrom <= block || whole(p);

/** One chart: { status, body }. */
export async function chartFor(db, { token, interval, limit, names, now = Date.now(), backfillMs = BACKFILL_MS, discover = discoverPools, trading = tradingOf, stocks = stockTokens }) {
  const began = Date.now();
  await ensureSchema(db);
  const [latest, traded, list] = await Promise.all([rh.getBlockNumber(), trading(token), stocks().catch(() => null)]);
  const look = async (after) => {
    const found = await poolsFor(db, token, latest, now, discover, after);
    if (!found.pools) return { found };
    const shares = await sharesOf(db);
    const [read, against] = [new Set(found.pools.map((p) => p.id)), new Set(found.pools.map((p) => p.quote))];
    return { found, shares, cover: coverOf(traded, token, read, { shares: new Set(shares.keys()), stocks: new Set(list?.byAddress.keys()), against }) };
  };
  let { found, shares, cover } = await look();
  // Its main pool, or a busy one paired with a Stock Token, can be read and isn't yet: looked for now, not tomorrow.
  if (cover?.main?.coming || cover?.main?.wanted || cover?.missing) ({ found, shares, cover } = await look(LOOK_AGAIN_MS));
  if (!found.pools) return found;
  let { pools } = found;

  // Refused before anything more is read when the token's trading is elsewhere.
  const refuse = async () => {
    // A later try may answer: with the list of its pools, or once its main one has been added.
    if (traded.pairs === null) return unavailable("Couldn't read this token's pools right now. Try again in a moment.");
    if (cover.main.coming) {
      await db.query(...setDiscovered(token, 0));
      return unavailable("Token Chart is still adding this token's main pool. Try again in a few minutes.");
    }
    return refusal(cover, (await tokenMeta(token)).symbol);
  };
  if (tooLittle(cover)) return refuse();

  const { seconds, table } = INTERVALS[interval];
  const nowSec = Math.floor(now / 1000);
  const last = bucket(nowSec, seconds);
  const warm = warmUp(names, interval);
  let from = last - (limit - 1 + warm) * seconds;
  const keep = TABLES[table].keepDays;
  if (keep) from = Math.max(from, bucket(nowSec - keep * 86_400, seconds) + seconds);
  // The block the window starts at, a little early: blocks come at a steady pace, but not an exact one.
  const fromBlock = Math.max(0, Number(latest) - Math.ceil(Number(await blocksIn(nowSec - from, CHAINS.robinhood)) * 1.05));

  // Older trades the window needs and the index doesn't have yet: read now, for a few seconds, and the cron carries on.
  // When the chain can't be read for them just now, the chart is made from what is stored, marked incomplete.
  const short = pools.filter((p) => !covers(p, fromBlock));
  if (short.length) {
    await db.query(...want(short.map((p) => p.n), fromBlock, now));
    const deadline = Math.min(Date.now() + backfillMs, began + ANSWER_MS);
    try {
      for (const p of short) {
        if (Date.now() > deadline) break;
        await backfill(db, p, fromBlock, deadline, now);
      }
    } catch (e) {
      console.error("token chart backfill:", e?.shortMessage ?? e?.name ?? "error");
    }
    pools = await poolsOfToken(db, token);
  }

  const ns = pools.map((p) => p.n);
  const stored = await readChart(db, table, ns, from);
  if (stored.cursor === null) return unavailable("Token Chart's index is starting. Try again in a few minutes.");
  const newest = candlesOf(await tail(db, pools, BigInt(stored.cursor), latest), TABLES[table].seconds);
  let rows = addLater(stored.rows, newest);
  if (seconds !== TABLES[table].seconds) rows = rollUp(rows, seconds);
  const series = mergePools(rows, seconds, from, last, stored.seed);

  // Indicators over the whole series, warm-up included. When the series doesn't start at the token's first trade (older
  // history isn't all read yet), values without their full warm-up are left out: a longer history would change them.
  const reached = pools.every((p) => covers(p, fromBlock));
  const fromTheStart = stored.seed === null && pools.every(whole);
  const all = indicatorsFor(names, series, seconds);
  if (!fromTheStart) {
    for (const name of names) {
      const n = name === "vwap" ? series.findIndex((c) => c.t % 86_400 === 0 || seconds >= 86_400) : validFrom(name, interval);
      for (let i = 0; i < Math.min(n < 0 ? series.length : n, series.length); i++) all[name][i] = null;
    }
  }
  const skip = Math.max(0, series.length - limit);
  const candles = series.slice(skip);
  const trades = candles.reduce((n, c) => n + c.trades, 0);
  // Not one trade to show: nothing is sold. While older ones are still being read, that says nothing about the token.
  if (!trades && !reached) return unavailable("Token Chart is still reading this token's older trades. Try again in a few minutes.");
  if (tooLittle(cover, trades)) return refuse();
  if (!candles.length) return { status: 404, body: { error: "no_trades", message: "Token Chart hasn't seen a trade of this token in this window." } };
  const close = candles.at(-1).close;
  if (frozen(cover, candles, seconds, nowSec)) return frozenRefusal(cover, (await tokenMeta(token)).symbol, close);
  const indicators = Object.fromEntries(names.map((name) => [name, all[name].slice(skip).map((v) => (v === null || typeof v === "number" ? sig(v) : { macd: sig(v.macd), signal: sig(v.signal), histogram: sig(v.histogram) }))]));

  const shown = candles.length ? candles[0].t : last;
  const volumes = new Map(ns.map((n) => [n, 0]));
  for (const r of rows) if (r.t >= shown) volumes.set(r.pool, volumes.get(r.pool) + r.volume);
  const total = [...volumes.values()].reduce((a, b) => a + b, 0);
  const info = await tokenMeta(token);
  const firsts = pools.map((p) => p.firstTrade).filter((t) => t !== null);
  const lost = pools.some((p) => shares.has(p.quote)) ? await unpricedAt(db, ns) : null;
  const notes = coverNotes(cover, reached, offMain(cover, close), lost !== null && lost >= shown ? iso(lost) : null);
  const busy = pools.filter((p) => volumes.get(p.n) > 0);

  return {
    status: 200,
    body: {
      chain: "robinhood",
      block: Number(latest),
      as_of: iso(nowSec),
      token: { address: token, symbol: info.symbol, name: info.name, decimals: info.decimals },
      interval,
      candles: candles.map((c) => ({ time: iso(c.t), open: sig(c.open), high: sig(c.high), low: sig(c.low), close: sig(c.close), volume_usd: Math.round(c.volume * 100) / 100, trades: c.trades })),
      // Those that traded in the candles shown: a token can have over a hundred, nearly all empty.
      pools: (busy.length ? busy : pools.slice(0, 1))
        .map((p) => ({
          pool: p.id,
          venue: p.venue,
          paired_with: shares.get(p.quote)?.symbol ?? pairName(p.quote),
          volume_usd: Math.round(volumes.get(p.n) * 100) / 100,
          volume_share: total > 0 ? Math.round((volumes.get(p.n) / total) * 1000) / 1000 : null,
        }))
        .sort((a, b) => b.volume_usd - a.volume_usd),
      indicators,
      coverage: {
        // The first trade of all is known only when no pool is left out.
        first_trade: cover.notRead?.length === 0 && lost === null && pools.every(whole) && firsts.length ? iso(Math.min(...firsts)) : null,
        complete: !notes.length,
        volume_read_percent: cover.percent,
        not_read: cover.notRead,
        ...(cover.main?.priceUsd ? { main_pool_price_usd: sig(cover.main.priceUsd) } : {}),
        ...(notes.length ? { note: notes.join(" ") } : {}),
      },
    },
  };
}

const pairName = (quote) => (quote === ETH ? "ETH" : quote === WETH ? "WETH" : "USDG");

/** How long an answer is kept: until the current candle closes, and never over a minute. */
export const keepFor = (interval, now = Date.now()) => {
  const ms = INTERVALS[interval].seconds * 1000;
  return Math.min(60_000, ms - (now % ms));
};

export default async function handler(req, res) {
  if (!authorized(req)) return sendJson(res, 401, { error: "unauthorized" });
  const token = low(String(req.query.token ?? "").trim());
  const chain = low(String(req.query.chain ?? "").trim());
  if (chain && !["robinhood", "robinhood-chain", "4663"].includes(chain)) return sendJson(res, 400, { error: "bad_chain", message: "Token Chart reads Robinhood Chain only." });
  if (!/^0x[0-9a-f]{40}$/.test(token)) return sendJson(res, 400, { error: "bad_token", message: "Pass a token contract address: /v1/chart/0x…" });
  if (NOT_TOKENS.has(token)) return sendJson(res, 400, { error: "bad_token", message: "ETH, WETH and USDG are what tokens are priced in. Pass the token you want a chart of." });
  const interval = intervalOf(req.query.interval);
  if (!interval) return sendJson(res, 400, { error: "bad_interval", message: `interval is one of ${Object.keys(INTERVALS).join(", ")}.` });
  const limit = limitOf(req.query.limit);
  if (!limit) return sendJson(res, 400, { error: "bad_limit", message: "limit is a whole number of candles from 1 to 500." });
  const names = indicatorsOf(req.query.indicators);
  if (!names) return sendJson(res, 400, { error: "bad_indicators", message: "indicators are up to 6 of: sma{n}, ema{n} (n from 2 to 200), rsi, macd, atr, vwap. For example indicators=rsi,ema20." });

  const db = neonDb();
  const unready = (message) => {
    res.setHeader("Retry-After", "30");
    return sendJson(res, 503, { error: "source_unavailable", message });
  };
  if (!db) return unready("Token Chart isn't set up yet.");
  const key = `${token}:${interval}:${limit}:${names.join(",")}`;
  const hit = cache.get(key);
  if (hit && Date.now() < hit.until) return sendJson(res, 200, hit.body);
  try {
    if (!pending.has(key)) pending.set(key, chartFor(db, { token, interval, limit, names }).finally(() => pending.delete(key)));
    const result = await pending.get(key);
    if (result.status === 503) return unready(result.body.message);
    if (result.status === 200) {
      if (cache.size > 2000) cache.clear();
      cache.set(key, { until: Date.now() + keepFor(interval), body: result.body });
    }
    return sendJson(res, result.status, result.body);
  } catch (e) {
    // shortMessage leaves out the RPC address, which carries our provider key.
    console.error("token chart:", e?.shortMessage ?? e?.name ?? "error");
    return unready("Couldn't read Robinhood Chain or the chart index right now. Try again in a moment.");
  }
}

