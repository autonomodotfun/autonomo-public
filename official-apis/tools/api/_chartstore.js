// Token Chart's database: its own small Neon database (CHART_DATABASE_URL), apart from the site's. It holds candles
// per pool, never single trades: Robinhood Chain makes about 630,000 swaps a day (measured Dec 4, 2026), far too many
// to keep one by one, while a pool's 1-minute candle is one row whatever happens in that minute.
//
// Tables (created by ensureSchema, so a new database needs nothing run by hand):
//   chart_pools  every pool and curve seen trading: what it trades, and how far back its history is stored. A pool
//                is `pending` while its key is still being looked for, `other` when it can't be priced
//   chart_1m, chart_1h, chart_4h, chart_1d   candles per pool, in dollars; kept as long as TABLES in _chart.js says
//   chart_eth    Chainlink's ETH/USD rounds, to value trades against ETH at their own time
//   chart_tokens the tokens a chart was asked for, and when their pools were last looked up
//   chart_shares, chart_share_prices, chart_unpriced   for tokens traded against a Stock Token (_chartshares.js)
//   chart_state  the indexer's cursor and lock
//
// Every function takes a `db`: { query(text, params) -> rows, tx([[text, params], ...], options) -> rows of each }.
// neonDb() is production's; the tests give PGlite the same shape.

import { neon } from "@neondatabase/serverless";
import { TABLES } from "./_chart.js";
import { SHARE_SCHEMA } from "./_chartshares.js";

/** Production's database, or null when CHART_DATABASE_URL isn't set (then Token Chart answers 503). */
export function neonDb(url = process.env.CHART_DATABASE_URL?.trim()) {
  if (!url) return null;
  const sql = neon(url);
  return {
    query: (text, params = []) => sql.query(text, params),
    tx: (list, { readOnly = false } = {}) =>
      sql.transaction(list.map(([text, params]) => sql.query(text, params ?? [])), readOnly ? { readOnly: true, isolationLevel: "RepeatableRead" } : {}),
  };
}

const candleTable = (name) => `
  create table if not exists chart_${name} (
    pool integer not null,
    t bigint not null,
    open real not null, high real not null, low real not null, close real not null,
    volume_usd real not null,
    trades integer not null,
    primary key (pool, t)
  )`;

export const SCHEMA = [
  `create table if not exists chart_state (name text primary key, value text not null)`,
  `create table if not exists chart_pools (
    n serial primary key,
    id text not null unique,
    venue text not null,
    token text,
    quote text,
    token_decimals integer,
    quote_decimals integer,
    token_is0 boolean,
    fee integer,
    hooks text,
    created_block bigint,
    history_from bigint,
    first_trade bigint,
    want_from bigint,
    wanted_at bigint,
    tried_at bigint
  )`,
  `create index if not exists chart_pools_token on chart_pools (token) where token is not null`,
  // What each run asks for: the pending pools to look for (pendingPools) and the pools whose past is wanted (poolsToBackfill).
  `create index if not exists chart_pools_pending on chart_pools (tried_at nulls first, n) where venue = 'pending'`,
  `create index if not exists chart_pools_wanted on chart_pools (wanted_at desc) where want_from is not null`,
  ...Object.keys(TABLES).map(candleTable),
  `create table if not exists chart_eth (t bigint primary key, usd double precision not null)`,
  `create table if not exists chart_tokens (token text primary key, discovered_at bigint not null)`,
  ...SHARE_SCHEMA,
];

let ready = null;
/** The tables, created once per instance. */
export function ensureSchema(db) {
  ready ??= (async () => {
    for (const statement of SCHEMA) await db.query(statement);
  })().catch((e) => {
    ready = null;
    throw e;
  });
  return ready;
}
export const resetSchemaFlag = () => (ready = null);

// ---------------------------------------------------------------- state and lock

export async function getState(db, name) {
  const [row] = await db.query(`select value from chart_state where name = $1`, [name]);
  return row?.value ?? null;
}
export const setState = (name, value) => [`insert into chart_state (name, value) values ($1, $2) on conflict (name) do update set value = excluded.value`, [name, String(value)]];

/** Takes the indexer's lock until `until` (ms), unless another run holds it. */
export async function lock(db, until, now) {
  const rows = await db.query(
    `insert into chart_state (name, value) values ('lock', $1) on conflict (name) do update set value = excluded.value
     where chart_state.value::bigint < $2 returning name`,
    [String(until), now],
  );
  return rows.length > 0;
}
export const unlock = (db) => db.query(`update chart_state set value = '0' where name = 'lock'`);

// ---------------------------------------------------------------- pools

const POOL_FIELDS = `n, id, venue, token, quote, token_decimals, quote_decimals, token_is0, fee, hooks, created_block, history_from, first_trade, want_from, wanted_at, tried_at`;
/** Venues whose trades are priced. */
export const PRICED = new Set(["uniswap-v4", "curve"]);
const num = (v) => (v === null || v === undefined ? null : Number(v));
export const poolRow = (r) => ({
  n: Number(r.n),
  id: r.id,
  venue: r.venue,
  token: r.token,
  quote: r.quote,
  tokenDecimals: num(r.token_decimals),
  quoteDecimals: num(r.quote_decimals),
  tokenIs0: r.token_is0,
  fee: num(r.fee),
  hooks: r.hooks,
  createdBlock: num(r.created_block),
  historyFrom: num(r.history_from),
  firstTrade: num(r.first_trade),
  wantFrom: num(r.want_from),
  wantedAt: num(r.wanted_at),
  triedAt: num(r.tried_at),
});

/** These pools and curves, by id, as far as the index knows them, priced or not: Map(id -> pool). Never the whole table:
 * it only grows, and Neon refuses an answer over 64 MB. */
export async function poolsById(db, ids) {
  if (!ids.length) return new Map();
  const rows = await db.query(`select ${POOL_FIELDS} from chart_pools where id = any($1::text[])`, [ids]);
  return new Map(rows.map((r) => [r.id, poolRow(r)]));
}

/** When a token's pools were last looked up for a chart (ms), or null. */
export async function discoveredAt(db, token) {
  const [row] = await db.query(`select discovered_at from chart_tokens where token = $1`, [token]);
  return row ? Number(row.discovered_at) : null;
}
export const setDiscovered = (token, now) => [
  `insert into chart_tokens (token, discovered_at) values ($1, $2) on conflict (token) do update set discovered_at = excluded.discovered_at`,
  [token, now],
];

/** A token's pools and curve that can be priced. */
export async function poolsOfToken(db, token) {
  const rows = await db.query(`select ${POOL_FIELDS} from chart_pools where token = $1 and venue in ('uniswap-v4', 'curve') order by n`, [token]);
  return rows.map(poolRow);
}

/** Adds pools not known yet (an id already there is left as it is) and gives back every one asked for, with its n. */
export async function addPools(db, pools) {
  if (!pools.length) return [];
  const col = (f) => pools.map((p) => p[f] ?? null);
  await db.query(
    `insert into chart_pools (id, venue, token, quote, token_decimals, quote_decimals, token_is0, fee, hooks, created_block, history_from)
     select * from unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::int[], $6::int[], $7::boolean[], $8::int[], $9::text[], $10::bigint[], $11::bigint[])
     on conflict (id) do nothing`,
    [col("id"), col("venue"), col("token"), col("quote"), col("tokenDecimals"), col("quoteDecimals"), col("tokenIs0"), col("fee"), col("hooks"), col("createdBlock"), col("historyFrom")],
  );
  return [...(await poolsById(db, col("id"))).values()];
}

// ---------------------------------------------------------------- pools whose key is still being looked for

const RETRY_MS = 3_600_000;

/** Pools seen trading whose key wasn't found yet, those never tried (or asked for by a request) first. */
export async function pendingPools(db, limit, now) {
  const rows = await db.query(
    `select ${POOL_FIELDS} from chart_pools where venue = 'pending' and coalesce(tried_at, 0) < $2 order by tried_at nulls first, n limit $1`,
    [limit, now - RETRY_MS],
  );
  return rows.map(poolRow);
}

/** That a request wants these pending pools: the indexer looks for them first on its next run. */
export const retryPending = (ids) => [`update chart_pools set tried_at = null where id = any($1::text[]) and venue = 'pending'`, [ids]];

/**
 * The writes that settle pending pools once looked for. A pool found gets its key; when priced, its stored history
 * starts after the indexer's cursor, and everything from the index's start up to there is wanted, so the backfill
 * reads the trades the index passed over while the pool was pending. Only the indexer calls this, holding its lock,
 * so the cursor can't move in between. A pool still not found is tried again in an hour.
 *
 * A pool stored as `other` is settled the same way (chart.js, holding the lock too): one paired with a Stock Token whose price
 * wasn't kept yet when the index first saw it.
 */
export function settle(pools, now) {
  const found = pools.filter((p) => p.venue !== "pending");
  const missing = pools.filter((p) => p.venue === "pending").map((p) => p.id);
  const out = [];
  if (found.length) {
    const col = (f) => found.map((p) => p[f] ?? null);
    out.push([
      `update chart_pools p set venue = v.venue, token = v.token, quote = v.quote, token_decimals = v.td, quote_decimals = v.qd,
         token_is0 = v.t0, fee = v.fee, hooks = v.hooks, created_block = coalesce(v.created, p.created_block), tried_at = $11::bigint,
         history_from = case when v.venue in ('uniswap-v4', 'curve') then (select value::bigint + 1 from chart_state where name = 'cursor') end,
         want_from = case when v.venue in ('uniswap-v4', 'curve') then (select value::bigint from chart_state where name = 'start_block') end,
         wanted_at = case when v.venue in ('uniswap-v4', 'curve') then $11::bigint end
       from unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::int[], $6::int[], $7::boolean[], $8::int[], $9::text[], $10::bigint[])
         as v(id, venue, token, quote, td, qd, t0, fee, hooks, created)
       where p.id = v.id and p.venue in ('pending', 'other')`,
      [col("id"), col("venue"), col("token"), col("quote"), col("tokenDecimals"), col("quoteDecimals"), col("tokenIs0"), col("fee"), col("hooks"), col("createdBlock"), now],
    ]);
  }
  if (missing.length) out.push([`update chart_pools set tried_at = $2 where id = any($1::text[]) and venue = 'pending'`, [missing, now]]);
  return out;
}

/**
 * The first statements of a transaction that writes candles: they lock the row that says how far the writing has got
 * and stop the transaction (division by zero) unless it still says what this writer read. (The divisor is the
 * comparison itself: a constant 1 / 0 in a CASE would be worked out while planning and fail every time.) So when two writers read the
 * same stretch at once (a request and the indexer filling a pool's past), one commits and the other is undone,
 * instead of both counting the same trades.
 */
export const guardCursor = (cursor) => [
  [`select name from chart_state where name = 'cursor' for update`, []],
  [`select 1 / (value::bigint = $1)::int from chart_state where name = 'cursor'`, [cursor]],
];
export const guardPool = (n, historyFrom) => [
  [`select n from chart_pools where n = $1 for update`, [n]],
  [`select 1 / (history_from = $2)::int from chart_pools where n = $1`, [n, historyFrom]],
];
/** Whether a write was undone by a guard, because another writer got there first. */
export const raced = (e) => /division by zero/i.test(String(e?.message ?? e));

export const setCreated = (n, block) => [`update chart_pools set created_block = $2 where n = $1`, [n, block]];
export const setHistoryFrom = (n, block) => [`update chart_pools set history_from = $2 where n = $1`, [n, block]];

/** The earliest trade stored for each pool, kept as the smallest seen; a pool it changes nothing for isn't written.
 * `firsts`: Map(n -> seconds). */
export function setFirstTrades(firsts) {
  if (!firsts.size) return null;
  const ns = [...firsts.keys()];
  return [
    `update chart_pools p set first_trade = v.t
     from unnest($1::int[], $2::bigint[]) as v(n, t) where p.n = v.n and (p.first_trade is null or v.t < p.first_trade)`,
    [ns, ns.map((n) => firsts.get(n))],
  ];
}

/** That a request wanted this pool's history from a block: the indexer carries on reading it back between runs. */
export const want = (ns, fromBlock, now) => [
  `update chart_pools set want_from = least(coalesce(want_from, $2), $2), wanted_at = $3 where n = any($1::int[])`,
  [ns, fromBlock, now],
];

/** Pools whose history a request wanted further back than is stored, most recently wanted first. */
export async function poolsToBackfill(db, limit) {
  const rows = await db.query(
    `select ${POOL_FIELDS} from chart_pools
     where want_from is not null and venue in ('uniswap-v4', 'curve')
       and history_from > greatest(want_from, coalesce(created_block, 0))
     order by wanted_at desc limit $1`,
    [limit],
  );
  return rows.map(poolRow);
}

// ---------------------------------------------------------------- candles

/**
 * Writing candles into a table, merged with what is there. `later`: these trades came after the stored ones in the same
 * period (the indexer, moving forward), so the stored open stays and the close is replaced. Otherwise they came before
 * (a backfill, moving back): the open is replaced and the close stays. Highs and lows widen, volumes and counts add.
 */
export function writeCandles(table, rows, later) {
  if (!rows.length) return null;
  const col = (f) => rows.map((r) => r[f]);
  return [
    `insert into chart_${table} as c (pool, t, open, high, low, close, volume_usd, trades)
     select * from unnest($1::int[], $2::bigint[], $3::real[], $4::real[], $5::real[], $6::real[], $7::real[], $8::int[])
     on conflict (pool, t) do update set
       ${later ? "close = excluded.close" : "open = excluded.open"},
       high = greatest(c.high, excluded.high),
       low = least(c.low, excluded.low),
       volume_usd = c.volume_usd + excluded.volume_usd,
       trades = c.trades + excluded.trades`,
    [col("pool"), col("t"), col("open"), col("high"), col("low"), col("close"), col("volume"), col("trades")],
  ];
}

const candle = (r) => ({ pool: Number(r.pool), t: Number(r.t), open: Number(r.open), high: Number(r.high), low: Number(r.low), close: Number(r.close), volume: Number(r.volume_usd), trades: Number(r.trades) });

/**
 * What a chart needs from the database, read in one snapshot so the cursor matches the candles: the stored candles of
 * these pools from `from` on, the last close before `from` (to start the series there), and the indexer's cursor.
 */
export async function readChart(db, table, ns, from) {
  const [rows, seed, cursor] = await db.tx(
    [
      [`select pool, t, open, high, low, close, volume_usd, trades from chart_${table} where pool = any($1::int[]) and t >= $2 order by t, pool`, [ns, from]],
      [`select close from chart_${table} where pool = any($1::int[]) and t < $2 order by t desc limit 1`, [ns, from]],
      [`select value from chart_state where name = 'cursor'`, []],
    ],
    { readOnly: true },
  );
  return { rows: rows.map(candle), seed: seed[0] ? Number(seed[0].close) : null, cursor: cursor[0] ? Number(cursor[0].value) : null };
}

/** Each pool's newest stored price (Map n -> close), the price its next trades are checked against for dust. The daily
 * table keeps everything, so a pool quiet for months still has one. */
export async function lastPrices(db, ns) {
  if (!ns.length) return new Map();
  const rows = await db.query(`select distinct on (pool) pool, close from chart_1d where pool = any($1::int[]) order by pool, t desc`, [ns]);
  return new Map(rows.map((r) => [Number(r.pool), Number(r.close)]));
}

/** A pool's oldest stored price (Map n -> open), for checking a backfill's trades, which come before it. */
export async function firstPrice(db, n) {
  const [row] = await db.query(`select open from chart_1d where pool = $1 order by t limit 1`, [n]);
  return row ? new Map([[n, Number(row.open)]]) : new Map();
}

/** Drops candles older than each table keeps. */
export function pruneCandles(now) {
  return Object.entries(TABLES)
    .filter(([, t]) => t.keepDays)
    .map(([name, t]) => [`delete from chart_${name} where t < $1`, [Math.floor(now / 1000) - t.keepDays * 86_400]]);
}

// ---------------------------------------------------------------- ETH

export function addRounds(rounds) {
  if (!rounds.length) return null;
  return [`insert into chart_eth (t, usd) select * from unnest($1::bigint[], $2::float8[]) on conflict (t) do nothing`, [rounds.map((r) => r.t), rounds.map((r) => r.usd)]];
}

/** The ETH price rounds from a while before `from` to `to` (seconds), oldest first. */
export async function roundsBetween(db, from, to) {
  const rows = await db.query(
    `(select t, usd from chart_eth where t < $1 order by t desc limit 1) union all (select t, usd from chart_eth where t >= $1 and t <= $2) order by t`,
    [from, to],
  );
  return rows.map((r) => ({ t: Number(r.t), usd: Number(r.usd) }));
}
