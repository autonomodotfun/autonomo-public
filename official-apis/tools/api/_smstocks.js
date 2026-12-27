// Smart Money: what a trade paid in a Stock Token was worth. Launchpad tokens can be paired with one of Robinhood's Stock
// Tokens instead of ETH or USDG: on Dec 23, 2026, 21% of a day's curve trades (3,388 of 15,963) were. Files starting
// with "_" aren't routes.
//
// Which tokens count: Robinhood's own list (_stocks.js) and nothing else, kept in sm_stocks so a run that can't read the
// list still knows them. A trade against any other token stays unread.
//
// The price, at the trade's own time, is the middle one of the Stock Token's last few trades against ETH or USDG, which
// the index reads anyway. Those pools trade on weekends too, when Chainlink's 24/5 feeds rest (over Dec 19-23, 2026
// they were within 0.5% of Chainlink's price on all five compared). But anyone can open a v4 pool and trade with themselves at any price, so a pool
// trade counts only near a reference: the token's Chainlink feed, or Robinhood's own quote where there is no feed (most
// of the list). When no pool trade is recent enough, the reference is the price. With no reference either, the trade is
// kept without a dollar value and counts for no gain (applyTrade in _smstore.js): never a guess.

import { multicall } from "./_chartindex.js";
import { fetchQuote, isStale, marketOpen, pickReference } from "./_gap.js";
import { patient } from "./_lib.js";
import { smClient } from "./_smindex.js";
import { STOCK_FEEDS } from "./_stockfeeds.js";
import { stockTokens } from "./_stocks.js";

/** How old a pool trade or a reference may be to price a trade: an hour. SPCX, NVDA and ANT, most of this volume, went
 * at most 45 to 75 minutes without a USDG trade over four days (Dec 19-23, 2026). */
export const FRESH_SECONDS = 3_600;
/** The pool trades kept per Stock Token; the price is the middle one. */
export const POINTS = 5;
/** A pool trade smaller than this says little about the price. */
export const MIN_POINT_USD = 1;
/** How far from the reference a pool trade may be, in percent; more when the reference isn't of the same hour, as when
 * the index is catching up, and more again when it is days away, as in a rebuild: ANT rose by over a third in the 18 days
 * to Dec 27, 2026, and with 25% none of its trades of Dec 9 had a price. 60% still leaves out a pool at twice the price. */
export const OFF_PCT = 10;
export const OFF_PCT_OLD = 25;
export const OFF_PCT_DAYS = 60;
/** A reference is read again after this long. */
export const REFERENCE_SECONDS = 600;
/** A feed silent for longer than a long weekend says nothing. */
const FEED_MAX_AGE = 5 * 86_400;

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** The Stock Tokens the index knows: Map(address -> { address, symbol, decimals, points: [{ t, usd }], ref: { usd, t,
 * source } | null }), the stored ones with Robinhood's list on top. Those new or renamed are marked to be stored. */
export async function loadStocks(db, { list = stockTokens } = {}) {
  const rows = await db.query(`select address, symbol, decimals, points, ref_usd, ref_at, ref_source from sm_stocks`);
  const stocks = new Map(
    rows.map((r) => [r.address, {
      address: r.address, symbol: r.symbol, decimals: Number(r.decimals), points: JSON.parse(r.points),
      ref: r.ref_usd === null ? null : { usd: Number(r.ref_usd), t: Number(r.ref_at), source: r.ref_source }, changed: false,
    }]),
  );
  for (const s of (await list())?.byAddress.values() ?? []) {
    const known = stocks.get(s.address);
    const decimals = s.decimals ?? 18;
    if (!known) stocks.set(s.address, { address: s.address, symbol: s.symbol, decimals, points: [], ref: null, changed: true });
    else if (known.symbol !== s.symbol || known.decimals !== decimals) Object.assign(known, { symbol: s.symbol, decimals, changed: true });
  }
  return stocks;
}

/** The write for the Stock Tokens that changed, or null. */
export function writeStocks(stocks) {
  const list = [...stocks.values()].filter((s) => s.changed);
  if (!list.length) return null;
  const col = (f) => list.map(f);
  return [
    `insert into sm_stocks (address, symbol, decimals, points, ref_usd, ref_at, ref_source)
     select * from unnest($1::text[], $2::text[], $3::int[], $4::text[], $5::float8[], $6::bigint[], $7::text[])
     on conflict (address) do update set symbol = excluded.symbol, decimals = excluded.decimals, points = excluded.points,
       ref_usd = excluded.ref_usd, ref_at = excluded.ref_at, ref_source = excluded.ref_source`,
    [
      col((s) => s.address), col((s) => s.symbol), col((s) => s.decimals), col((s) => JSON.stringify(s.points)),
      col((s) => s.ref?.usd ?? null), col((s) => s.ref?.t ?? null), col((s) => s.ref?.source ?? null),
    ],
  ];
}

/** The references of these Stock Tokens, from the chain and Robinhood: Map(address -> { usd, source, stale, at }), `stale` when it has
 * stopped moving (the weekend, say) and `at` when Chainlink last moved it, in seconds, null for Robinhood's quote. One that can't be
 * read is left out. Never throws. */
export async function readReferences(list, { client = smClient(), quote = fetchQuote, now = Date.now() } = {}) {
  const out = new Map();
  const open = marketOpen(now);
  const calls = list.flatMap((s) => {
    const f = STOCK_FEEDS[s.address];
    return f ? [f.feed, f.feed247].filter(Boolean).map((feed) => ({ stock: s.address, is247: feed === f.feed247, target: feed, fn: "latestRoundData" })) : [];
  });
  const rounds = calls.length ? await patient(() => multicall(calls, client)).catch(() => []) : [];
  const feeds = new Map();
  calls.forEach((c, i) => {
    const r = rounds[i];
    // Every feed in _stockfeeds.js answers in 8 decimals.
    if (!r || !(r[1] > 0n) || now / 1000 - Number(r[3]) > FEED_MAX_AGE) return;
    feeds.set(c.stock, { ...feeds.get(c.stock), [c.is247 ? "feed247" : "feed"]: { priceUsd: Number(r[1]) / 1e8, updatedAt: Number(r[3]) } });
  });
  await Promise.all(
    list.map(async (s) => {
      const f = feeds.get(s.address);
      const chain = { feed: f?.feed ?? f?.feed247 ?? null, feed247: f?.feed247 ?? null };
      const ref = pickReference(chain, chain.feed ? null : await quote(s), open);
      if (ref) out.set(s.address, { usd: ref.priceUsd, source: ref.kind === "feed" ? "chainlink" : "robinhood", stale: isStale(ref, open, now / 1000), at: ref.updatedAt ?? null });
    }),
  );
  return out;
}

/** Reads the references again of the Stock Tokens in `addresses` whose last one is older than REFERENCE_SECONDS. */
export async function refreshReferences(stocks, addresses, { read = readReferences, now = nowSeconds() } = {}) {
  const old = [...new Set(addresses)].map((a) => stocks.get(a)).filter((s) => s && !(s.ref && now - s.ref.t < REFERENCE_SECONDS));
  if (!old.length) return;
  for (const [address, ref] of await read(old)) Object.assign(stocks.get(address), { ref: { ...ref, t: now }, changed: true });
}

/** Keeps a Stock Token's own trade against ETH or USDG as a price point, unless the reference already says it is off (by
 * more when the reference isn't of the same hour, as in stockPriceAt): a pool trading at odd prices would push the good ones out (Dec 23, 2026: AMZN at twice its price in one
 * pool, PLTR at $3 billion in another). */
export function addPoint(stock, { t, usd }) {
  if (stock.ref && Math.abs(usd / stock.ref.usd - 1) * 100 > offPct(stock.ref, t)) return;
  stock.points = [...stock.points, { t, usd }].slice(-POINTS);
  stock.changed = true;
}

const isNear = (ref, t) => Math.abs(t - ref.t) <= FRESH_SECONDS;
const offPct = (ref, t) => (isNear(ref, t) ? OFF_PCT : Math.abs(t - ref.t) <= 2 * 86_400 ? OFF_PCT_OLD : OFF_PCT_DAYS);

/** What one Stock Token was worth at time `t` (seconds), in dollars, or null when nothing says. */
export function stockPriceAt(stock, t) {
  if (!stock?.ref) return null;
  const near = isNear(stock.ref, t);
  const off = offPct(stock.ref, t);
  const good = stock.points
    .filter((p) => p.t <= t && t - p.t <= FRESH_SECONDS && Math.abs(p.usd / stock.ref.usd - 1) * 100 <= off)
    .map((p) => p.usd)
    .sort((a, b) => a - b);
  if (good.length) return good.length % 2 ? good[(good.length - 1) / 2] : (good[good.length / 2 - 1] + good[good.length / 2]) / 2;
  return near ? stock.ref.usd : null;
}

/**
 * Puts a value on a page's trades, in block order: each gets { time, usd, eth }, null when it can't be known. A trade of a
 * Stock Token against ETH or USDG prices the ones after it.
 */
export function valueTrades(rows, { stocks, timer, ethAt }) {
  return [...rows]
    .sort((a, b) => a.block - b.block || a.index - b.index)
    .map((r) => {
      const time = timer(r.block);
      const ethUsd = ethAt(time);
      if (r.quote === "eth") {
        const eth = Number(r.quoteAmount) / 1e18;
        return point({ ...r, time, usd: ethUsd ? eth * ethUsd : null, eth });
      }
      const paid = stocks.get(r.quote);
      const price = paid ? stockPriceAt(paid, time) : null;
      const usd = r.quote === "usdg" ? Number(r.quoteAmount) / 1e6 : price === null ? null : (Number(r.quoteAmount) / 10 ** paid.decimals) * price;
      return point({ ...r, time, usd, eth: usd !== null && ethUsd ? usd / ethUsd : null });
    });

  function point(t) {
    const stock = stocks.get(t.token);
    if (stock && !stocks.has(t.quote) && t.usd >= MIN_POINT_USD) addPoint(stock, { t: t.time, usd: t.usd / (Number(t.tokenAmount) / 10 ** stock.decimals) });
    return t;
  }
}
