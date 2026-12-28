// Token Chart: what a Robinhood Stock Token was worth at a block, for tokens traded against one instead of ETH or USDG
// (files starting with "_" aren't routes). On Dec 28, 2026 Token Chart refused every one of them, though 94% of that trading is
// on Uniswap v4, which its index reads anyway.
//
// The price is the share's own main pool against USDG, on Uniswap v3 or v4. A pool's price only moves when somebody trades in it,
// so its last trade before a block says exactly what the share was worth there, however long ago that was, and past trades can be
// read from any node. That pool is chosen once a chart needs it (chart.js): the deepest one against USDG that is near Chainlink's
// or Robinhood's own price (_stockpaid.js), as anyone can open a pool at any price.
//
// Kept in Token Chart's database: chart_shares, the shares a chart needed and their pool, and chart_share_prices, one price for
// each 3,000 blocks (about 5 minutes) with a trade. From the block a share is added, the index adds its prices as it goes
// (sharePoints in runIndex); older ones are read back when a chart reaches that far (reachBack).

import { POOL_MANAGER, V4_SWAP } from "./_chart.js";
import { CHAINS, logsBetween, USDG, words } from "./_lib.js";
import { priceFromSqrt } from "./_pools.js";

export const V3_SWAP = "0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67"; // data: amount0, amount1, sqrtPriceX96, liquidity, tick
/** One price is kept per this many blocks, the last one in them. */
export const POINT_BLOCKS = 3_000;
/** Blocks read back at once: about 11 hours. Also the most a backfill of a pool paired with a share takes per page, so a request
 * that has a few seconds for it can stop in between. */
export const SHARE_PAGE = 400_000;
const PROBE = 36_000; // about an hour: how busy the pool is
const LIGHT = 5_000; // up to this many trades are all read; a busier stretch is looked at in short windows instead
const WINDOW_EVERY = 12_000; // one window per 20 minutes
const TOGETHER = 8; // requests at a time
/** A trade from before the share's first known price may use that one when it came within this many blocks (a day). */
const AFTER = 864_000;

const low = (a) => String(a ?? "").toLowerCase();
const num = Number;

// ---------------------------------------------------------------- storage

export const SHARE_SCHEMA = [
  `create table if not exists chart_shares (
    address text primary key,
    symbol text not null,
    decimals integer not null,
    pool text not null,
    version text not null,
    from_block bigint not null,
    checked_at bigint not null
  )`,
  `create table if not exists chart_share_prices (
    share text not null,
    block bigint not null,
    usd double precision not null,
    primary key (share, block)
  )`,
  // The newest trade of a pool left out because the share it was paid in had no known price then.
  `create table if not exists chart_unpriced (pool integer primary key, t bigint not null)`,
];

/** The shares whose prices are kept: Map(address -> { address, symbol, decimals, pool, version, from, checkedAt }), prices being
 * known from block `from` on. */
export async function sharesOf(db) {
  const rows = await db.query(`select address, symbol, decimals, pool, version, from_block, checked_at from chart_shares`);
  return new Map(rows.map((r) => [r.address, { address: r.address, symbol: r.symbol, decimals: num(r.decimals), pool: r.pool, version: r.version, from: num(r.from_block), checkedAt: num(r.checked_at) }]));
}

/** Adds a share, its prices known from the block after the indexer's cursor on, or changes the pool of one already there. */
export const addShare = ({ address, symbol, decimals, pool, version }, now) => [
  `insert into chart_shares (address, symbol, decimals, pool, version, from_block, checked_at)
   select $1, $2, $3::int, $4, $5, value::bigint + 1, $6::bigint from chart_state where name = 'cursor'
   on conflict (address) do update set symbol = excluded.symbol, decimals = excluded.decimals, pool = excluded.pool, version = excluded.version, checked_at = excluded.checked_at`,
  [address, symbol, decimals, pool, version, now],
];

/** The write for these prices, thinned to one per POINT_BLOCKS, or null. */
export function writePoints(points) {
  const last = new Map();
  for (const p of points) last.set(`${p.share}:${Math.floor(p.block / POINT_BLOCKS)}`, p);
  if (!last.size) return null;
  const list = [...last.values()];
  return [
    `insert into chart_share_prices (share, block, usd) select * from unnest($1::text[], $2::bigint[], $3::float8[]) on conflict (share, block) do nothing`,
    [list.map((p) => p.share), list.map((p) => p.block), list.map((p) => p.usd)],
  ];
}

/** What is stored of these shares' prices for blocks `from` to `to`, with the last one before and the first one after. */
export async function storedPoints(db, shares, from, to) {
  if (!shares.length) return [];
  const rows = await db.query(
    `select share, block, usd from chart_share_prices where share = any($1::text[]) and block between $2 and $3
     union all (select distinct on (share) share, block, usd from chart_share_prices where share = any($1::text[]) and block < $2 order by share, block desc)
     union all (select distinct on (share) share, block, usd from chart_share_prices where share = any($1::text[]) and block > $3 order by share, block)`,
    [shares, from, to],
  );
  return rows.map((r) => ({ share: r.share, block: num(r.block), usd: num(r.usd) }));
}

/** That these pools' trades up to a time couldn't be priced: Map(n -> seconds), the newest kept. Null when there are none. */
export function writeUnpriced(newest) {
  if (!newest.size) return null;
  return [
    `insert into chart_unpriced (pool, t) select * from unnest($1::int[], $2::bigint[]) on conflict (pool) do update set t = greatest(chart_unpriced.t, excluded.t)`,
    [[...newest.keys()], [...newest.values()]],
  ];
}
/** The newest such trade of these pools, in seconds, or null. */
export async function unpricedAt(db, ns) {
  const [row] = await db.query(`select max(t) as t from chart_unpriced where pool = any($1::int[])`, [ns]);
  return row?.t === null || row?.t === undefined ? null : num(row.t);
}

// ---------------------------------------------------------------- prices

/** The prices in a batch of logs: the swaps in these shares' own pools, oldest first. Anything else is left out. Pure. */
export function sharePoints(logs, shares) {
  const byPool = new Map([...shares.values()].map((s) => [s.pool, s]));
  const out = [];
  for (const l of logs) {
    const topic = l.topics?.[0];
    const s = topic === V3_SWAP ? byPool.get(low(l.address)) : topic === V4_SWAP ? byPool.get(low(l.topics[1])) : null;
    if (!s) continue;
    const usd = priceFromSqrt(words(l.data)[2], BigInt(s.address) < BigInt(USDG), s.decimals, 6);
    if (usd > 0) out.push({ share: s.address, block: num(l.blockNumber), index: num(l.logIndex), usd });
  }
  return out.sort((a, b) => a.block - b.block || a.index - b.index);
}

/** A share's price at a block from these prices: (share, block) -> dollars, or null when nothing says. Pure. */
export function sharePricer(points) {
  const by = new Map();
  for (const p of [...points].sort((a, b) => a.block - b.block || (a.index ?? 0) - (b.index ?? 0))) by.set(p.share, [...(by.get(p.share) ?? []), p]);
  return (share, block) => {
    const list = by.get(share) ?? [];
    let [lo, hi, at] = [0, list.length - 1, -1];
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].block <= block) [at, lo] = [mid, mid + 1];
      else hi = mid - 1;
    }
    if (at >= 0) return list[at].usd;
    return list.length && list[0].block - block <= AFTER ? list[0].usd : null;
  };
}

const filterOf = (s) => (s.version === "v3" ? { address: s.pool, topics: [V3_SWAP] } : { address: POOL_MANAGER, topics: [V4_SWAP, s.pool] });

/** The swaps of several shares' v3 pools in one search, for the index, which has read the v4 ones already. */
export const v3Swaps = (shares, from, to, chain) => {
  const pools = [...shares.values()].filter((s) => s.version === "v3").map((s) => s.pool);
  return pools.length ? logsBetween({ address: pools, topics: [V3_SWAP] }, from, to, chain) : Promise.resolve([]);
};

/** A share's prices in [from, to], both included: all of them, or for a busy pool those of a short window every 20 minutes. */
export async function readShare(share, from, to, chain = CHAINS.robinhood) {
  const read = async (a, b) => sharePoints(await logsBetween(filterOf(share), BigInt(a), BigInt(b), chain), new Map([[share.address, share]]));
  const near = Math.max(from, to - PROBE + 1);
  const newest = await read(near, to);
  if (near === from) return newest;
  if ((newest.length * (near - from)) / PROBE <= LIGHT) return [...(await read(from, near - 1)), ...newest];
  const width = Math.max(300, Math.ceil((PROBE * 8) / newest.length));
  const ends = [];
  for (let b = near - 1; b >= from; b -= WINDOW_EVERY) ends.push(b);
  const parts = new Array(ends.length);
  let next = 0;
  const work = async () => {
    while (next < ends.length) {
      const i = next++;
      parts[i] = await read(Math.max(from, ends[i] - width + 1), ends[i]);
    }
  };
  await Promise.all(Array.from({ length: TOGETHER }, work));
  return [...parts.reverse().flat(), ...newest];
}

/** Makes sure a share's prices are stored from block `need` on, with the one that stood there. False when the time was up first: what
 * was read is kept, and the next one goes on from there. Safe when two do it at once. */
export async function reachBack(db, share, need, deadline = Infinity, chain = CHAINS.robinhood) {
  while (share.from > need) {
    if (Date.now() > deadline) return false;
    const hi = share.from - 1;
    const lo = Math.max(need, hi - SHARE_PAGE + 1);
    const w = writePoints(await readShare(share, lo, hi, chain));
    await db.tx([...(w ? [w] : []), [`update chart_shares set from_block = least(from_block, $2) where address = $1`, [share.address, lo]]]);
    share.from = lo;
  }
  const [before] = await db.query(`select 1 as is from chart_share_prices where share = $1 and block <= $2 limit 1`, [share.address, need]);
  // The last trade before it: within the hour for most, within three days for a quiet share.
  for (const span of before ? [] : [PROBE, PROBE * 8, PROBE * 72]) {
    if (need <= 0) break;
    const points = await readShare(share, Math.max(0, need - span), need - 1, chain);
    const w = writePoints(points.slice(-1));
    if (w) {
      await db.query(...w);
      break;
    }
  }
  return true;
}
