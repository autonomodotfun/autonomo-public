// Token Chart, the part that reads nothing: intervals and inputs, trades out of logs, candles out of trades, several
// pools merged into one series, and the indicators. The index and the chain reads are in _chartindex.js, the database
// in _chartstore.js.
//
// Prices are in dollars per token, valued at the moment of each trade: a pool against ETH is turned into dollars with
// the ETH price of that minute (Chainlink's, as Token Lookup uses), not today's, and a pool against one of Robinhood's Stock
// Tokens with what that share was worth at that block (_chartshares.js).

import { signed, words } from "./_lib.js";

export const POOL_MANAGER = "0x8366a39cc670b4001a1121b8f6a443a643e40951";
export const V4_SWAP = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f"; // topics: id, sender; data: amount0, amount1, sqrtPriceX96, liquidity, tick, fee
export const V4_INITIALIZE = "0xdd466e674ea557f56295e2d0218a125ea4b4f0f6f3307b95f85e6110838d6438"; // topics: id, currency0, currency1; data: fee, tickSpacing, hooks, sqrtPriceX96, tick
export const CURVE_BUY = "0xec36bf571f136799e8dc0b0b8bea4b04d8bd3d43de838aab0d5fc21d4cbfc455"; // data: quoteIn, tokensOut, fee, fee
export const CURVE_SELL = "0x8113d738abdcb6b38357e9d53a54a7157861a09031b453651f0fe7fe151f59df"; // data: tokensIn, quoteOut, fee, fee

// ---------------------------------------------------------------- intervals

// Each interval is read from one stored table: 5m and 15m are built from 1m candles at read time. A table keeps its
// rows as long as the longest interval read from it needs, warm-up included (see MAX_LIMIT and warmUp).
export const TABLES = {
  "1m": { seconds: 60, keepDays: 8 },
  "1h": { seconds: 3_600, keepDays: 35 },
  "4h": { seconds: 14_400, keepDays: 140 },
  "1d": { seconds: 86_400, keepDays: null }, // kept for good
};
export const INTERVALS = {
  "1m": { seconds: 60, table: "1m" },
  "5m": { seconds: 300, table: "1m" },
  "15m": { seconds: 900, table: "1m" },
  "1h": { seconds: 3_600, table: "1h" },
  "4h": { seconds: 14_400, table: "4h" },
  "1d": { seconds: 86_400, table: "1d" },
};
export const DEFAULT_INTERVAL = "1h";
export const DEFAULT_LIMIT = 200;
export const MAX_LIMIT = 500;
export const MAX_INDICATORS = 6;
const MAX_PERIOD = 200;

/** The bucket a time (seconds) falls in, for a candle of `seconds`: its start, in seconds. Buckets start at the epoch,
 * so a day starts at 00:00 UTC and a 4-hour candle at 00:00, 04:00 and so on. */
export const bucket = (time, seconds) => Math.floor(time / seconds) * seconds;

/** The interval asked for, or null when it isn't one of the six. Case doesn't matter, except that "1M" is refused: in
 * many charting APIs it means a month, which a minute chart would answer wrongly. */
export const intervalOf = (raw) => {
  const given = String(raw ?? "").trim();
  if (given.includes("M")) return null;
  const v = given.toLowerCase() || DEFAULT_INTERVAL;
  return Object.hasOwn(INTERVALS, v) ? v : null;
};

/** The number of candles asked for, or null when it isn't a whole number from 1 to 500. */
export const limitOf = (raw) => {
  const v = String(raw ?? "").trim();
  if (!v) return DEFAULT_LIMIT;
  if (!/^\d{1,4}$/.test(v)) return null;
  const n = Number(v);
  return n >= 1 && n <= MAX_LIMIT ? n : null;
};

/**
 * The indicators asked for, from the fixed menu: sma{n} and ema{n} (n from 2 to 200), rsi, macd, atr, vwap. In the order
 * given, without repeats. [] when none; null when one isn't on the menu or there are too many.
 */
export function indicatorsOf(raw) {
  const text = String(raw ?? "").trim().toLowerCase();
  if (!text) return [];
  const names = [...new Set(text.split(",").map((s) => s.trim()).filter(Boolean))];
  if (names.length > MAX_INDICATORS) return null;
  for (const name of names) {
    const m = /^(sma|ema)(\d{1,3})$/.exec(name);
    if (m ? Number(m[2]) < 2 || Number(m[2]) > MAX_PERIOD : !["rsi", "macd", "atr", "vwap"].includes(name)) return null;
  }
  return names;
}

/** How many earlier candles the indicators asked for need, so the first candle shown has valid values: see validFrom.
 * VWAP starts each UTC day, so it needs the day so far. */
export function warmUp(names, interval) {
  return Math.max(0, ...names.map((name) => (name === "vwap" ? Math.ceil(86_400 / INTERVALS[interval].seconds) - 1 : validFrom(name))));
}

// ---------------------------------------------------------------- trades

/**
 * The trades in a batch of logs, oldest first: Uniswap v4 swaps of known pools and the launchpad's curve trades. `pools`
 * maps a pool id or a curve address to { n, tokenIs0, tokenDecimals, quoteDecimals, quoteUsd }; logs of anything else
 * are left out. `ethAt(seconds)` gives the dollar price of ETH at a time, `shareAt(address, block)` that of a Stock Token, for
 * a pool whose quoteUsd is its address. A trade is { pool, time, price, usd, block, index }: price in dollars per token, usd the
 * size in dollars. One paid in a share without a known price is left out, and its time put in `unpriced` (Map n -> newest).
 */
export function tradesFrom(logs, pools, ethAt, blockTime, { shareAt = () => null, unpriced = new Map() } = {}) {
  const out = [];
  for (const l of logs) {
    const topic = l.topics?.[0];
    let pool;
    let tokenRaw;
    let quoteRaw;
    if (topic === V4_SWAP) {
      pool = pools.get(String(l.topics[1]).toLowerCase());
      if (!pool || pool.venue !== "uniswap-v4") continue;
      const w = words(l.data);
      const [a0, a1] = [signed(w[0]), signed(w[1])];
      [tokenRaw, quoteRaw] = pool.tokenIs0 ? [a0, a1] : [a1, a0];
    } else if (topic === CURVE_BUY || topic === CURVE_SELL) {
      pool = pools.get(String(l.address).toLowerCase());
      if (!pool || pool.venue !== "curve") continue;
      const w = words(l.data);
      [quoteRaw, tokenRaw] = topic === CURVE_BUY ? [w[0], w[1]] : [w[1], w[0]];
    } else continue;
    const tokens = Math.abs(Number(tokenRaw)) / 10 ** pool.tokenDecimals;
    const quote = Math.abs(Number(quoteRaw)) / 10 ** pool.quoteDecimals;
    if (!(tokens > 0) || !(quote > 0)) continue;
    const time = Number(l.blockTimestamp ?? 0) || blockTime(l.blockNumber); // the public RPC sends a blockTimestamp of 0
    const share = typeof pool.quoteUsd === "string" && pool.quoteUsd !== "eth";
    const perQuote = share ? shareAt(pool.quoteUsd, Number(l.blockNumber)) : pool.quoteUsd === "eth" ? ethAt(time) : pool.quoteUsd;
    if (!(perQuote > 0)) {
      if (share) unpriced.set(pool.n, Math.max(time, unpriced.get(pool.n) ?? 0));
      continue;
    }
    out.push({ pool: pool.n, time, price: (quote / tokens) * perQuote, usd: quote * perQuote, block: Number(l.blockNumber), index: Number(l.logIndex) });
  }
  return out.sort((a, b) => a.block - b.block || a.index - b.index);
}

// ---------------------------------------------------------------- candles

const median = (values) => {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** A trade under $1 whose price is more than 10 times away from the pool's price: a dust trade that would only draw a
 * false wick. */
export const DUST_USD = 1;
const isDust = (t, ref) => t.usd < DUST_USD && (t.price > ref * 10 || t.price < ref / 10);

/**
 * Marks the dust trades (dust: true), against the pool's price: the median of its trades in that minute when there are 3
 * or more, otherwise its last good price before the trade. `refs` (pool -> price) gives each pool's price at the edge of
 * the batch, from what is stored, so the rule doesn't change with how trades are split into batches. `backward`: the
 * trades come before what is stored (a backfill), so the price that counts is the next good one after. Returns trades.
 */
export function markDust(trades, refs = new Map(), backward = false) {
  const minutes = new Map();
  for (const t of trades) {
    const key = `${t.pool}:${bucket(t.time, 60)}`;
    if (!minutes.has(key)) minutes.set(key, []);
    minutes.get(key).push(t.price);
  }
  const medians = new Map([...minutes].filter(([, prices]) => prices.length >= 3).map(([key, prices]) => [key, median(prices)]));
  const last = new Map(refs);
  for (const t of backward ? [...trades].reverse() : trades) {
    const ref = medians.get(`${t.pool}:${bucket(t.time, 60)}`) ?? last.get(t.pool) ?? null;
    t.dust = ref !== null && isDust(t, ref);
    if (t.dust) t.ref = ref;
    else last.set(t.pool, t.price);
  }
  return trades;
}

/**
 * Candles of `seconds` per pool from trades sorted oldest first: [{ pool, t, open, high, low, close, volume, trades }],
 * t the bucket's start in seconds. Dust trades (markDust) are left out of the prices; their volume still counts. A
 * period with only dust trades stands at the pool's price.
 */
export function candlesOf(trades, seconds) {
  const groups = new Map();
  for (const t of trades) {
    const key = `${t.pool}:${bucket(t.time, seconds)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  }
  const out = [];
  for (const list of groups.values()) {
    const priced = list.filter((t) => !t.dust);
    const p = priced.length ? priced : list.map((t) => ({ ...t, price: t.ref }));
    out.push({
      pool: list[0].pool,
      t: bucket(list[0].time, seconds),
      open: p[0].price,
      high: Math.max(...p.map((t) => t.price)),
      low: Math.min(...p.map((t) => t.price)),
      close: p.at(-1).price,
      volume: list.reduce((s, t) => s + t.usd, 0),
      trades: list.length,
    });
  }
  return out.sort((a, b) => a.t - b.t || a.pool - b.pool);
}

/** Candles of a smaller size rolled up into `seconds` (1m into 5m or 15m), per pool. Rows sorted by time. */
export function rollUp(rows, seconds) {
  const out = new Map();
  for (const r of rows) {
    const key = `${r.pool}:${bucket(r.t, seconds)}`;
    const c = out.get(key);
    if (!c) out.set(key, { ...r, t: bucket(r.t, seconds) });
    else Object.assign(c, { high: Math.max(c.high, r.high), low: Math.min(c.low, r.low), close: r.close, volume: c.volume + r.volume, trades: c.trades + r.trades });
  }
  return [...out.values()].sort((a, b) => a.t - b.t || a.pool - b.pool);
}

/**
 * Two sets of candles of the same pools and size as one: the stored ones and those read since (the newest blocks). Where
 * both have a candle, the later set's trades came after: the open stays, the close is the later one, highs, lows,
 * volumes and trade counts add up.
 */
export function addLater(rows, later) {
  const out = new Map(rows.map((r) => [`${r.pool}:${r.t}`, { ...r }]));
  for (const r of later) {
    const c = out.get(`${r.pool}:${r.t}`);
    if (!c) out.set(`${r.pool}:${r.t}`, { ...r });
    else Object.assign(c, { high: Math.max(c.high, r.high), low: Math.min(c.low, r.low), close: r.close, volume: c.volume + r.volume, trades: c.trades + r.trades });
  }
  return [...out.values()].sort((a, b) => a.t - b.t || a.pool - b.pool);
}

/**
 * Several pools' candles as one series, from `from` to `to` (bucket starts, seconds). Where more than one pool traded in
 * a period, each price is the volume-weighted average of theirs; volumes and trades add up. A period with no trade
 * repeats the last close with volume 0. The series starts at `from` when a close before it is known (`seed`), else at
 * the first trade.
 */
export function mergePools(rows, seconds, from, to, seed = null) {
  const byT = new Map();
  for (const r of rows) {
    if (r.t < from || r.t > to) continue;
    if (!byT.has(r.t)) byT.set(r.t, []);
    byT.get(r.t).push(r);
  }
  const out = [];
  let last = seed;
  const first = seed !== null ? from : Math.min(...byT.keys());
  if (!Number.isFinite(first)) return out;
  for (let t = first; t <= to; t += seconds) {
    const list = byT.get(t);
    if (!list) {
      if (last !== null) out.push({ t, open: last, high: last, low: last, close: last, volume: 0, trades: 0 });
      continue;
    }
    const volume = list.reduce((s, r) => s + r.volume, 0);
    const weigh = (field) => (volume > 0 ? list.reduce((s, r) => s + r[field] * r.volume, 0) / volume : list.reduce((s, r) => s + r[field], 0) / list.length);
    const c = { t, open: weigh("open"), high: weigh("high"), low: weigh("low"), close: weigh("close"), volume, trades: list.reduce((s, r) => s + r.trades, 0) };
    // A weighted high can't sit under the weighted open or close; keep the candle whole.
    c.high = Math.max(c.high, c.open, c.close);
    c.low = Math.min(c.low, c.open, c.close);
    out.push(c);
    last = c.close;
  }
  return out;
}

// ---------------------------------------------------------------- indicators

/** Simple moving average of n: null for the first n-1 values. */
export function sma(values, n) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= n) sum -= values[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

/** Exponential moving average of n, started from the simple average of the first n values (as StockCharts and most
 * libraries do): null before that. Null values in the input are skipped until the first n real ones. */
export function ema(values, n) {
  const out = new Array(values.length).fill(null);
  const k = 2 / (n + 1);
  let prev = null;
  let seen = 0;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === null) continue;
    if (prev === null) {
      sum += v;
      if (++seen === n) out[i] = prev = sum / n;
      continue;
    }
    out[i] = prev = v * k + prev * (1 - k);
  }
  return out;
}

/** Wilder's RSI of 14 periods (Welles Wilder, 1978): the first average gain and loss are simple averages of 14 changes,
 * then smoothed by 13/14. 100 when there were no losses, 50 when nothing moved. */
export function rsi(closes, n = 14) {
  const out = new Array(closes.length).fill(null);
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < closes.length; i++) {
    const change = closes[i] - closes[i - 1];
    const up = Math.max(change, 0);
    const down = Math.max(-change, 0);
    if (i <= n) {
      gain += up / n;
      loss += down / n;
      if (i < n) continue;
    } else {
      gain = (gain * (n - 1) + up) / n;
      loss = (loss * (n - 1) + down) / n;
    }
    out[i] = loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss);
  }
  return out;
}

/** MACD 12, 26, 9: the line (EMA 12 less EMA 26), its signal (EMA 9 of the line) and the histogram (line less signal). */
export function macd(closes) {
  const fast = ema(closes, 12);
  const slow = ema(closes, 26);
  const line = closes.map((_, i) => (fast[i] === null || slow[i] === null ? null : fast[i] - slow[i]));
  const signal = ema(line, 9);
  return line.map((m, i) => (m === null ? null : { macd: m, signal: signal[i], histogram: signal[i] === null ? null : m - signal[i] }));
}

/** Wilder's Average True Range of 14 periods: the first is the simple average of 14 true ranges, then smoothed by 13/14. */
export function atr(candles, n = 14) {
  const out = new Array(candles.length).fill(null);
  let value = 0;
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const prev = candles[i - 1].close;
    const tr = Math.max(c.high - c.low, Math.abs(c.high - prev), Math.abs(c.low - prev));
    if (i <= n) {
      value += tr / n;
      if (i < n) continue;
    } else value = (value * (n - 1) + tr) / n;
    out[i] = value;
  }
  return out;
}

/** Volume-weighted average price of each UTC day so far, from the typical price (high + low + close) / 3. Daily candles
 * have one candle a day, so theirs runs from the first candle instead. Null until the day has traded. */
export function vwap(candles, seconds) {
  let day = null;
  let pv = 0;
  let v = 0;
  return candles.map((c) => {
    const d = seconds >= 86_400 ? 0 : bucket(c.t, 86_400);
    if (d !== day) [day, pv, v] = [d, 0, 0];
    pv += ((c.high + c.low + c.close) / 3) * c.volume;
    v += c.volume;
    return v > 0 ? pv / v : null;
  });
}

/** The series each indicator asked for, over the whole series given (warm-up included). */
export function indicatorsFor(names, candles, seconds) {
  const closes = candles.map((c) => c.close);
  const out = {};
  for (const name of names) {
    const m = /^(sma|ema)(\d+)$/.exec(name);
    if (m) out[name] = (m[1] === "sma" ? sma : ema)(closes, Number(m[2]));
    else if (name === "rsi") out[name] = rsi(closes);
    else if (name === "macd") out[name] = macd(closes);
    else if (name === "atr") out[name] = atr(candles);
    else if (name === "vwap") out[name] = vwap(candles, seconds);
  }
  return out;
}

/**
 * The first position at which an indicator's value is valid: enough candles before it in the series, which starts at
 * the token's first trade or where the stored history starts. Values without their warm-up are given as null rather
 * than as numbers that a longer history would change. An EMA (and the RSI and ATR, smoothed the same way) never quite
 * forgets its start, so it is given several periods: after 4n candles the start weighs under 0.1% in an EMA of n.
 */
export function validFrom(name) {
  const m = /^(sma|ema)(\d+)$/.exec(name);
  if (m) return m[1] === "sma" ? Number(m[2]) - 1 : 4 * Number(m[2]);
  if (name === "rsi" || name === "atr") return 4 * 14;
  if (name === "macd") return 4 * 26 + 9;
  return 0; // vwap: each value covers its own day so far
}

// ---------------------------------------------------------------- numbers

export const sig = (n, d = 6) => (n === null || n === undefined || !Number.isFinite(n) ? null : Number(n.toPrecision(d)));
export const iso = (seconds) => new Date(seconds * 1000).toISOString().replace(".000Z", "Z");
