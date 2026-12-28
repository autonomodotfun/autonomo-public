// Token Chart: how much of a token's trading its candles are made of (files starting with "_" aren't routes).
//
// The index prices Uniswap v4 pools and launchpad curves against ETH, WETH or USDG, and since Dec 28, 2026 those against a Stock
// Token once a chart needs them (_chartshares.js). A token can trade elsewhere: on another exchange, or against another token. On Dec 27, 2026 NI's NVDA pool held $22,000 and its six pools against ETH
// and USDG under $10 together: its chart had no candle, said it was complete, and was charged. So a chart now says what
// it leaves out, is never called complete when it leaves something out, and is refused when it would say nothing.
//
// Refused only when next to nothing is read: that day 71 of 89 tokens looked at had less than half of their volume in the
// pools read, PONS, CASHCAT and NVDA among them, and the pools read for those three held hundreds of thousands of dollars.
// They keep their chart, with `volume_read_percent` beside it.
//
// A chart can also stand still while the token moves: that day CLAWDE's pools read here had no trade for four hours, its main
// one (against ANT) did, and the chart's flat price was 5% too high. An empty chart is easy to see, a flat one looks real:
// so that is refused too (frozen), and any chart without its main pool gives that pool's price beside its own.

import { ETH, fetchPairs } from "./_pools.js";
import { USDG, WETH } from "./_lib.js";
import { otherPair } from "./_smbuyers.js";

/** Below this share (percent) of the last 24 hours' volume, a chart without the token's main pool isn't sold. */
export const MIN_READ_PERCENT = 1;
/** Without a trade for this long, a chart whose last price is further than this (percent) from the main pool's isn't sold. */
export const FROZEN_SECONDS = 3_600;
export const FROZEN_OFF_PCT = 3;
const MAX_LISTED = 10;
/** A pool paired with a Stock Token is looked for again, not a day later, from this share (percent) of the volume on. */
const MISSING_PERCENT = 5;
const KEEP_MS = 300_000;
const kept = new Map(); // token -> { until, value }

const low = (a) => String(a ?? "").toLowerCase();
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const QUOTED = new Set([ETH, WETH, USDG]);

/** Where a token trades: { pairs, pair }, `pairs` as DexScreener lists them (null when it doesn't answer) and `pair` what its
 * launch is paired with when that isn't ETH, WETH or USDG, { address, symbol }. Kept for five minutes. Never throws. */
export async function tradingOf(token, { pairsOf = fetchPairs, pairOf = otherPair, now = Date.now() } = {}) {
  const hit = kept.get(token);
  if (hit && hit.until > now) return hit.value;
  const [pairs, pair] = await Promise.all([pairsOf(token), pairOf(token)]);
  const value = { pairs, pair };
  if (pairs !== null) {
    if (kept.size > 2_000) kept.clear();
    kept.set(token, { until: now + KEEP_MS, value });
  }
  return value;
}

/**
 * What a chart made from the pools in `read` (a Set of ids) covers of the token's trading. Pure.
 *   percent   the share of the last 24 hours' volume that is read; null when there was none, or when it isn't known
 *   notRead   the others by pair and exchange, busiest first; null when the pools couldn't be listed
 *   main      the token's main pool when it isn't read: { paired_with, exchange, coming, priceUsd }, else null; `priceUsd` as DexScreener has it, or null; `coming` when it is one the
 *             index reads and doesn't have yet, `wanted` when it could: it is paired with a Stock Token (`stocks`) whose price isn't kept yet. The main pool is the one with the most volume that day, then the most liquidity. A launch paired with something the index doesn't read trades on a
 *             curve DexScreener may not list: that is then the main one, and what the listed pools add up to says nothing
 *   missing   whether a Uniswap v4 pool paired with a Stock Token isn't read and holds MISSING_PERCENT of that volume or more
 * `shares` are the Stock Tokens whose prices are kept, `against` what the pools in `read` are paired with, all of them Sets of
 * addresses.
 */
export function coverOf({ pairs, pair = null }, token, read, { shares = new Set(), stocks = new Set(), against = new Set() } = {}) {
  const own = (pairs ?? []).filter((p) => low(p.baseToken?.address) === token);
  const others = new Map();
  let [all, seen, top, unread] = [0, 0, null, 0];
  for (const p of own) {
    const quote = low(p.quoteToken?.address);
    const [volume, liquidity] = [num(p.volume?.h24), num(p.liquidity?.usd)];
    const version = (p.labels ?? []).find((l) => /^v\d+$/.test(l)) ?? null;
    const pool = { quote, volume, liquidity, priceUsd: num(p.priceUsd) || null, read: read.has(low(p.pairAddress)), paired_with: p.quoteToken?.symbol ?? quote, exchange: [p.dexId, version].filter(Boolean).join(" ") || "unknown" };
    all += volume;
    if (!pool.read && pool.exchange === "uniswap v4" && !QUOTED.has(quote) && (shares.has(quote) || stocks.has(quote))) unread = Math.max(unread, volume);
    if (!top || volume > top.volume || (volume === top.volume && liquidity > top.liquidity)) top = pool;
    if (pool.read) {
      seen += volume;
      continue;
    }
    const key = `${quote}|${pool.exchange}`;
    const o = others.get(key) ?? { paired_with: pool.paired_with, exchange: pool.exchange, pools: 0, volume_24h_usd: 0 };
    others.set(key, { ...o, pools: o.pools + 1, volume_24h_usd: o.volume_24h_usd + volume });
  }
  // The launch's own pair, when DexScreener lists no pool against it (it is still on its curve, or the list failed).
  const unlisted = pair && !against.has(pair.address) && !own.some((p) => low(p.quoteToken?.address) === pair.address) ? { paired_with: pair.symbol ?? pair.address, exchange: "launchpad", coming: false, wanted: stocks.has(pair.address), priceUsd: null } : null;
  const notRead = [...others.values()].sort((a, b) => b.volume_24h_usd - a.volume_24h_usd || b.pools - a.pools).map((o) => ({ ...o, volume_24h_usd: Math.round(o.volume_24h_usd * 100) / 100 }));
  const main = unlisted ?? (top && !top.read ? { paired_with: top.paired_with, exchange: top.exchange, coming: top.exchange === "uniswap v4" && (QUOTED.has(top.quote) || shares.has(top.quote)), wanted: top.exchange === "uniswap v4" && stocks.has(top.quote) && !shares.has(top.quote), priceUsd: top.priceUsd } : null);
  return {
    percent: pairs === null || unlisted || !(all > 0) ? null : Math.floor((seen / all) * 1_000) / 10,
    notRead: pairs === null && !unlisted ? null : [...(unlisted ? [{ paired_with: unlisted.paired_with, exchange: unlisted.exchange, pools: null, volume_24h_usd: null }] : []), ...notRead].slice(0, MAX_LISTED),
    main,
    unlisted: Boolean(unlisted),
    missing: !stocks.has(token) && unread > 0 && (unread / all) * 100 >= MISSING_PERCENT,
  };
}

/** Whether a chart would say next to nothing: the main pool isn't read, and the others hardly traded that day or, once the
 * candles are there, didn't trade in them (`trades`, null before). */
export const tooLittle = (cover, trades = null) => cover.main !== null && (cover.unlisted || (cover.percent !== null && cover.percent < MIN_READ_PERCENT) || trades === 0);

/** How far (percent) the chart's last price is from the main pool's, when that one isn't read and its price is known; else null. */
export const offMain = (cover, close) => (cover.main?.priceUsd > 0 && close > 0 ? Math.round((close / cover.main.priceUsd - 1) * 1_000) / 10 : null);

/** Whether the chart stands still at a price the token has left: `candles` as mergePools gives them, `now` in seconds. */
export function frozen(cover, candles, seconds, now) {
  const last = candles.findLast((c) => c.trades > 0);
  const off = offMain(cover, candles.at(-1)?.close);
  return Boolean(last) && off !== null && Math.abs(off) > FROZEN_OFF_PCT && now - Math.min(last.t + seconds, now) >= FROZEN_SECONDS;
}

/** The answer in place of such a chart, never charged. */
export function frozenRefusal(cover, symbol, close) {
  const { paired_with, exchange, priceUsd } = cover.main;
  const off = offMain(cover, close);
  return {
    status: 404,
    body: {
      error: "main_pool_unread",
      message:
        `${symbol ?? "This token"} trades mainly against ${paired_with} on ${exchange}, which Token Chart doesn't read. The pools it reads haven't traded for over an hour, ` +
        `and their last price is ${Math.abs(off)}% ${off > 0 ? "above" : "below"} the main pool's: the chart would show a price the token has left.`,
      main_pool_price_usd: priceUsd,
      not_read: cover.notRead,
    },
  };
}

/** The answer in place of a chart that would say next to nothing, never charged. */
export function refusal(cover, symbol) {
  const { paired_with, exchange } = cover.main;
  const where = cover.unlisted ? `against ${paired_with}` : `against ${paired_with} on ${exchange}`;
  return {
    status: 404,
    body: {
      error: "main_pool_unread",
      message:
        `${symbol ?? "This token"} trades mainly ${where}, which Token Chart doesn't read. It reads Uniswap v4 pools and launchpad curves against ETH, WETH, USDG or one of Robinhood's Stock Tokens, ` +
        `and those had ${cover.percent === null || cover.percent >= MIN_READ_PERCENT ? "too little trading" : cover.percent < 0.1 ? "next to none of its volume in the last 24 hours" : `${cover.percent}% of its volume in the last 24 hours`}: not enough for a chart.`,
      not_read: cover.notRead,
    },
  };
}

/** Why a chart isn't complete, in a sentence each. `stored` is whether the pools it reads are read back far enough. */
export function coverNotes(cover, stored, off = null, unpricedTo = null) {
  return [
    ...(unpricedTo ? [`Some trades up to ${unpricedTo} are left out: what the Stock Token they were paid in was worth then isn't known.`] : []),
    ...(stored ? [] : ["Older trades of this token are still being read: the first candles may miss some. Ask again in a few minutes."]),
    ...(cover.notRead === null ? ["The list of this token's pools couldn't be read just now, so trades may be missing."] : []),
    ...(cover.notRead?.length
      ? [`This token also trades where Token Chart doesn't read (not_read). ${cover.percent === null ? "" : `The candles hold ${cover.percent}% of its volume of the last 24 hours. `}Volumes and trade counts are of the pools listed here only.`]
      : []),
    ...(off !== null && Math.abs(off) > FROZEN_OFF_PCT ? [`The last price here is ${Math.abs(off)}% ${off > 0 ? "above" : "below"} the main pool's (main_pool_price_usd).`] : []),
  ];
}
