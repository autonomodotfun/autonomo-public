// The Smart Money index's database: its own Neon database (SM_DATABASE_URL), apart from the site's and Token Chart's.
//
// Tables (created by ensureSmSchema, so a new database needs nothing run by hand):
//   sm_trades        one row per trade with a trader, kept 7 days (TRADE_DAYS). Contracts' trades are kept too, marked
//                    trader_kind = 'contract'; they get no positions or daily rows. token_amount is the pool's, for the
//                    price; wallet_amount what the wallet got or gave, when that differs
//   sm_positions     one row per wallet and token, kept for good: running totals and gains at average cost
//   sm_daily         one row per wallet, token and UTC day, kept 35 days: what the 30-day stats and labels are made of
//                    once the trades themselves are gone
//   sm_token_hourly  per token and hour: volume, and how much of it has a wallet, a contract or nobody behind it
//   sm_kinds         what an address is (wallet, smart_wallet, contract, pool), read once and kept
//   sm_venues        the launchpad curves seen trading: their token and quote, whatever it is, as the factory lists them;
//                    'none' for a contract the factory doesn't list
//   sm_v4pools       the two currencies of each Uniswap v4 pool seen trading, read once and kept
//   sm_exemptions    the accounts each launch exempted from its anti-snipe tax (_smlaunch.js), kept for good
//   sm_stocks        Robinhood's Stock Tokens, with the last trades and the reference that price them (_smstocks.js)
//   sm_eth           Chainlink's ETH/USD rounds, to value trades against ETH at their own time (_smeth.js), kept for good:
//                    about 260 a day
//   sm_funders       who first sent ETH to a wallet, and sm_first_transfers when a token first moved: facts Holders &
//                    Bundles and Dev Wallet Tracker ask Blockscout for once (_facts.js), kept for good
//   sm_state         the cursor, the lock, when indexing started
//
// Every function takes a `db` with the shape _chartstore.js describes: { query(text, params), tx([[text, params], ...]) }.

import { neonDb } from "./_chartstore.js";

/** Production's database, or null when SM_DATABASE_URL isn't set (then the index does nothing). The "" matters: without an
 * address, neonDb takes Token Chart's. */
export const smDb = () => neonDb(process.env.SM_DATABASE_URL?.trim() ?? "");

export const TRADE_DAYS = 7;
export const DAILY_DAYS = 35;
const HOURLY_DAYS = 8;

/** A column that came later (both on Dec 27, 2026). Asked for first: altering a table waits for everyone reading it. */
const added = (table, column, type) => `do $$ begin
    if not exists (select 1 from information_schema.columns where table_schema = current_schema() and table_name = '${table}' and column_name = '${column}') then
      alter table ${table} add column if not exists ${column} ${type};
    end if;
  end $$`;

export const SM_SCHEMA = [
  `create table if not exists sm_state (name text primary key, value text not null)`,
  `create table if not exists sm_trades (
    tx text not null,
    pool text not null,
    wallet text not null,
    side smallint not null,
    block bigint not null,
    idx integer not null,
    time bigint not null,
    venue text not null,
    token text not null,
    token_amount numeric not null,
    quote text not null,
    quote_amount numeric not null,
    usd double precision,
    eth double precision,
    trader_kind text not null,
    via text not null,
    wallet_amount numeric,
    primary key (tx, pool, wallet, side)
  )`,
  added("sm_trades", "wallet_amount", "numeric"),
  `create index if not exists sm_trades_wallet on sm_trades (wallet, time desc)`,
  `create index if not exists sm_trades_token on sm_trades (token, time desc)`,
  `create index if not exists sm_trades_time on sm_trades (time)`,
  `create table if not exists sm_positions (
    wallet text not null,
    token text not null,
    bought_tokens numeric not null default 0,
    bought_usd double precision not null default 0,
    bought_eth double precision not null default 0,
    sold_tokens numeric not null default 0,
    sold_usd double precision not null default 0,
    sold_eth double precision not null default 0,
    realized_usd double precision not null default 0,
    realized_eth double precision not null default 0,
    open_tokens numeric not null default 0,
    open_cost_usd double precision not null default 0,
    open_cost_eth double precision not null default 0,
    sold_unbought_tokens numeric not null default 0,
    buys integer not null default 0,
    sells integer not null default 0,
    first_buy_time bigint,
    first_buy_block bigint,
    last_trade_time bigint not null,
    closed_time bigint,
    unpriced_tokens numeric not null default 0,
    primary key (wallet, token)
  )`,
  added("sm_positions", "unpriced_tokens", "numeric not null default 0"),
  `create index if not exists sm_positions_token on sm_positions (token)`,
  `create table if not exists sm_daily (
    wallet text not null,
    token text not null,
    day date not null,
    buys integer not null,
    sells integer not null,
    bought_tokens numeric not null,
    sold_tokens numeric not null,
    bought_usd double precision not null,
    sold_usd double precision not null,
    bought_eth double precision not null,
    sold_eth double precision not null,
    realized_usd double precision not null,
    realized_eth double precision not null,
    closed boolean not null,
    primary key (wallet, token, day)
  )`,
  `create index if not exists sm_daily_day on sm_daily (day)`,
  `create table if not exists sm_token_hourly (
    token text not null,
    hour bigint not null,
    trades integer not null,
    volume_usd double precision not null,
    buy_usd double precision not null,
    sell_usd double precision not null,
    wallet_usd double precision not null,
    contract_usd double precision not null,
    unattributed_usd double precision not null,
    primary key (token, hour)
  )`,
  `create table if not exists sm_kinds (address text primary key, kind text not null, checked_at bigint not null)`,
  `create table if not exists sm_venues (id text primary key, venue text not null, token text, quote text)`,
  `create table if not exists sm_v4pools (id text primary key, currency0 text not null, currency1 text not null)`,
  `create table if not exists sm_stocks (
    address text primary key,
    symbol text not null,
    decimals integer not null,
    points text not null default '[]',
    ref_usd double precision,
    ref_at bigint,
    ref_source text
  )`,
  `create table if not exists sm_eth (t bigint primary key, usd double precision not null)`,
  `create table if not exists sm_exemptions (
    token text not null,
    account text not null,
    chosen boolean not null,
    tx text not null,
    block bigint not null,
    time bigint not null,
    primary key (token, account)
  )`,
  `create index if not exists sm_exemptions_account on sm_exemptions (account)`,
  `create table if not exists sm_funders (
    wallet text primary key,
    funder text not null,
    wei numeric not null,
    time bigint not null,
    tx text
  )`,
  `create table if not exists sm_first_transfers (token text primary key, time bigint not null)`,
];

const ready = new Map(); // the index's tables, and a rebuild's (`db.tables`, _smrebuild.js)
/** The tables, created once per instance. */
export function ensureSmSchema(db) {
  const which = db.tables ?? "sm";
  if (!ready.has(which)) {
    ready.set(which, (async () => {
      for (const statement of SM_SCHEMA) await db.query(statement);
    })().catch((e) => {
      ready.delete(which);
      throw e;
    }));
  }
  return ready.get(which);
}
export const resetSmSchemaFlag = () => ready.clear();

// ---------------------------------------------------------------- state, lock and cursor

export async function getSmState(db, name) {
  const [row] = await db.query(`select value from sm_state where name = $1`, [name]);
  return row?.value ?? null;
}
export const setSmState = (name, value) => [`insert into sm_state (name, value) values ($1, $2) on conflict (name) do update set value = excluded.value`, [name, String(value)]];

/** Takes the index's lock until `until` (ms), unless another run holds it. */
export async function smLock(db, until, now) {
  const rows = await db.query(
    `insert into sm_state (name, value) values ('lock', $1) on conflict (name) do update set value = excluded.value
     where sm_state.value::bigint < $2 returning name`,
    [String(until), now],
  );
  return rows.length > 0;
}
export const smUnlock = (db) => db.query(`update sm_state set value = '0' where name = 'lock'`);

/** Locks the cursor row and stops the transaction (division by zero, as in _chartstore.js) unless the cursor still says
 * what this run read: a page is never written twice. */
export const guardSmCursor = (cursor) => [
  [`select name from sm_state where name = 'cursor' for update`, []],
  [`select 1 / (value::bigint = $1)::int from sm_state where name = 'cursor'`, [String(cursor)]],
];
export const smRaced = (e) => /division by zero/i.test(String(e?.message ?? e));

// ---------------------------------------------------------------- kinds and venues

/** What the stored addresses are: Map(address -> kind). Wallets checked more than a week ago are left out, to be read
 * again: a wallet can become a smart wallet (EIP-7702) at any time. */
export async function knownKinds(db, addresses, now) {
  if (!addresses.length) return new Map();
  const rows = await db.query(`select address, kind, checked_at from sm_kinds where address = any($1::text[])`, [addresses]);
  const week = 7 * 86_400_000;
  return new Map(rows.filter((r) => r.kind !== "wallet" || now - Number(r.checked_at) < week).map((r) => [r.address, r.kind]));
}

/** Every address stored as a pool: never a trader. */
export async function knownPools(db) {
  const rows = await db.query(`select address from sm_kinds where kind = 'pool'`);
  return new Set(rows.map((r) => r.address));
}

export function writeKinds(kinds, now) {
  if (!kinds.size) return null;
  // In one order everywhere: two runs that store the same addresses the other way round would wait for each other.
  kinds = new Map([...kinds].sort(([a], [b]) => (a < b ? -1 : 1)));
  return [
    `insert into sm_kinds (address, kind, checked_at) select * from unnest($1::text[], $2::text[], $3::bigint[])
     on conflict (address) do update set kind = excluded.kind, checked_at = excluded.checked_at`,
    [[...kinds.keys()], [...kinds.values()], [...kinds.keys()].map(() => now)],
  ];
}

/** Of these curves, the ones already looked up. Rows saying 'other' are from before Dec 23, 2026, when a curve paired with a Stock
 * Token was stored like a contract that isn't a curve at all: they are left out, to be looked up once more. */
export async function knownVenues(db, ids) {
  if (!ids.length) return new Map();
  const rows = await db.query(`select id, venue, token, quote from sm_venues where id = any($1::text[]) and venue <> 'other'`, [ids]);
  return new Map(rows.map((r) => [r.id, r]));
}
export function writeVenues(venues) {
  if (!venues.length) return null;
  venues = [...venues].sort((a, b) => (a.id < b.id ? -1 : 1));
  return [
    `insert into sm_venues (id, venue, token, quote) select * from unnest($1::text[], $2::text[], $3::text[], $4::text[])
     on conflict (id) do update set venue = excluded.venue, token = excluded.token, quote = excluded.quote`,
    [venues.map((v) => v.id), venues.map((v) => v.venue), venues.map((v) => v.token ?? null), venues.map((v) => v.quote ?? null)],
  ];
}

/** The currencies of these v4 pools, those that are stored: Map(id -> [currency0, currency1]). */
export async function knownV4Pools(db, ids) {
  if (!ids.length) return new Map();
  const rows = await db.query(`select id, currency0, currency1 from sm_v4pools where id = any($1::text[])`, [ids]);
  return new Map(rows.map((r) => [r.id, [r.currency0, r.currency1]]));
}
export function writeV4Pools(pools) {
  const list = [...pools].sort(([a], [b]) => (a < b ? -1 : 1));
  if (!list.length) return null;
  return [
    `insert into sm_v4pools (id, currency0, currency1) select * from unnest($1::text[], $2::text[], $3::text[]) on conflict (id) do nothing`,
    [list.map(([id]) => id), list.map(([, c]) => c[0]), list.map(([, c]) => c[1])],
  ];
}

// ---------------------------------------------------------------- ETH in dollars

/** Stores rounds: [{ t, usd }]. One already stored is left as it is. */
export function writeRounds(rounds) {
  if (!rounds.length) return null;
  return [`insert into sm_eth (t, usd) select * from unnest($1::bigint[], $2::float8[]) on conflict (t) do nothing`, [rounds.map((r) => r.t), rounds.map((r) => r.usd)]];
}

/** The rounds from the last one before `from` to `to` (seconds), oldest first. */
export async function smRounds(db, from, to) {
  const rows = await db.query(
    `(select t, usd from sm_eth where t < $1 order by t desc limit 1) union all (select t, usd from sm_eth where t >= $1 and t <= $2) order by t`,
    [from, to],
  );
  return rows.map((r) => ({ t: Number(r.t), usd: Number(r.usd) }));
}

// ---------------------------------------------------------------- launch exemptions

/** Stores the accounts launches exempted. `chosen` is false for the launch's own people. A launch read twice is left
 * as it is. */
export function writeExemptions(rows) {
  if (!rows.length) return null;
  return [
    `insert into sm_exemptions (token, account, chosen, tx, block, time)
     select * from unnest($1::text[], $2::text[], $3::bool[], $4::text[], $5::bigint[], $6::bigint[]) on conflict (token, account) do nothing`,
    [rows.map((r) => r.token), rows.map((r) => r.account), rows.map((r) => r.chosen), rows.map((r) => r.tx), rows.map((r) => r.block), rows.map((r) => r.time)],
  ];
}

/** The launches that must have chosen a wallet before it is a `launch_insider`. */
export const INSIDER_LAUNCHES = 2;

/** SQL that keeps the rows of sm_daily or sm_positions (aliased `t`) whose gains count: those on a token whose launch
 * didn't exempt the wallet. Anything that adds up or ranks gains must use it. */
export const NOT_EXEMPTED = (t) => `not exists (select 1 from sm_exemptions x where x.token = ${t}.token and x.account = ${t}.wallet)`;

// ---------------------------------------------------------------- trades

const col = (rows, f) => rows.map(f);

/** Stores trades with a trader. A trade already stored (same transaction, pool, wallet and side) is left as it is. */
export function writeTrades(trades) {
  if (!trades.length) return null;
  return [
    `insert into sm_trades (tx, pool, wallet, side, block, idx, time, venue, token, token_amount, quote, quote_amount, usd, eth, trader_kind, via, wallet_amount)
     select * from unnest($1::text[], $2::text[], $3::text[], $4::smallint[], $5::bigint[], $6::int[], $7::bigint[], $8::text[], $9::text[],
       $10::numeric[], $11::text[], $12::numeric[], $13::float8[], $14::float8[], $15::text[], $16::text[], $17::numeric[])
     on conflict (tx, pool, wallet, side) do nothing`,
    [
      col(trades, (t) => t.tx), col(trades, (t) => t.pool), col(trades, (t) => t.wallet), col(trades, (t) => (t.side === "buy" ? 1 : -1)),
      col(trades, (t) => t.block), col(trades, (t) => t.index), col(trades, (t) => t.time), col(trades, (t) => t.venue), col(trades, (t) => t.token),
      col(trades, (t) => String(t.tokenAmount)), col(trades, (t) => t.quote), col(trades, (t) => String(t.quoteAmount)), col(trades, (t) => t.usd),
      col(trades, (t) => t.eth), col(trades, (t) => t.kind), col(trades, (t) => t.via),
      col(trades, (t) => (t.walletAmount == null ? null : String(t.walletAmount))),
    ],
  ];
}

// ---------------------------------------------------------------- positions and gains

const POSITION_FIELDS = `wallet, token, bought_tokens, bought_usd, bought_eth, sold_tokens, sold_usd, sold_eth, realized_usd, realized_eth,
  open_tokens, open_cost_usd, open_cost_eth, sold_unbought_tokens, buys, sells, first_buy_time, first_buy_block, last_trade_time, closed_time, unpriced_tokens`;
const big = (v) => BigInt(String(v ?? 0).split(".")[0]);
const opt = (v) => (v === null || v === undefined ? null : Number(v));
export const positionRow = (r) => ({
  wallet: r.wallet, token: r.token,
  boughtTokens: big(r.bought_tokens), boughtUsd: Number(r.bought_usd), boughtEth: Number(r.bought_eth),
  soldTokens: big(r.sold_tokens), soldUsd: Number(r.sold_usd), soldEth: Number(r.sold_eth),
  realizedUsd: Number(r.realized_usd), realizedEth: Number(r.realized_eth),
  openTokens: big(r.open_tokens), openCostUsd: Number(r.open_cost_usd), openCostEth: Number(r.open_cost_eth),
  soldUnboughtTokens: big(r.sold_unbought_tokens), buys: Number(r.buys), sells: Number(r.sells),
  firstBuyTime: opt(r.first_buy_time), firstBuyBlock: opt(r.first_buy_block), lastTradeTime: Number(r.last_trade_time), closedTime: opt(r.closed_time),
  unpricedTokens: big(r.unpriced_tokens),
});

/** The stored positions of these wallet-token pairs: Map("wallet|token" -> position). */
export async function positionsOf(db, pairs) {
  if (!pairs.length) return new Map();
  const rows = await db.query(
    `select ${POSITION_FIELDS} from sm_positions p join unnest($1::text[], $2::text[]) as k(wallet, token) using (wallet, token)`,
    [pairs.map((p) => p[0]), pairs.map((p) => p[1])],
  );
  return new Map(rows.map((r) => [`${r.wallet}|${r.token}`, positionRow(r)]));
}

export const emptyPosition = (wallet, token) => ({
  wallet, token, boughtTokens: 0n, boughtUsd: 0, boughtEth: 0, soldTokens: 0n, soldUsd: 0, soldEth: 0, realizedUsd: 0, realizedEth: 0,
  openTokens: 0n, openCostUsd: 0, openCostEth: 0, soldUnboughtTokens: 0n, buys: 0, sells: 0, firstBuyTime: null, firstBuyBlock: null, lastTradeTime: 0, closedTime: null,
  unpricedTokens: 0n,
});

/** The tokens a trade gave or took from its wallet: the pool's amount unless the wallet's differs (_smtrades.js). */
export const walletOwn = (t) => t.walletAmount ?? t.tokenAmount;

/** A share of a whole, for bigints: part / whole as a number. */
const ratio = (part, whole) => (whole > 0n ? Number(part) / Number(whole) : 0);

/**
 * Applies one trade to a position, at average cost, and returns what it realized: { usd, eth, closed }.
 * A buy adds to what is held and to what it cost (what the wallet paid, a hook's cut included). A sell realizes
 * its proceeds minus the average cost of what it sells, counted only on tokens the index saw the wallet buy: anything
 * sold beyond them (tokens that arrived by plain transfer, or were bought before the index started) goes to
 * sold_unbought_tokens and counts for nothing. The position is closed when nothing bought is left.
 *
 * A trade without a dollar value (`usd` null) never makes a gain. Tokens bought for an unknown price are kept apart
 * (`unpricedTokens`): a cost of 0 would turn their sale into pure profit, and calling them not bought would be untrue. They
 * are sold after the others, for no gain. A sale for an unknown price takes the tokens and their
 * cost out without realizing anything, nor counting as a closed position.
 *
 * The tokens are the wallet's own (walletOwn), not the pool's: a hook that keeps 1% of each buy would otherwise leave 1% of
 * every position open for good.
 */
export function applyTrade(p, trade) {
  const t = { ...trade, tokenAmount: walletOwn(trade) };
  const unpriced = t.usd === null || t.usd === undefined;
  p.lastTradeTime = Math.max(p.lastTradeTime, t.time);
  if (t.side === "buy") {
    p.buys++;
    p.boughtTokens += t.tokenAmount;
    p.boughtUsd += t.usd ?? 0;
    p.boughtEth += t.eth ?? 0;
    p[unpriced ? "unpricedTokens" : "openTokens"] += t.tokenAmount;
    p.openCostUsd += t.usd ?? 0;
    p.openCostEth += t.eth ?? 0;
    if (p.firstBuyTime === null) [p.firstBuyTime, p.firstBuyBlock] = [t.time, t.block];
    p.closedTime = null;
    return { usd: 0, eth: 0, closed: false };
  }
  p.sells++;
  p.soldTokens += t.tokenAmount;
  p.soldUsd += t.usd ?? 0;
  p.soldEth += t.eth ?? 0;
  const matched = t.tokenAmount < p.openTokens ? t.tokenAmount : p.openTokens;
  const rest = t.tokenAmount - matched;
  const fromUnpriced = rest < p.unpricedTokens ? rest : p.unpricedTokens;
  p.unpricedTokens -= fromUnpriced;
  p.soldUnboughtTokens += rest - fromUnpriced;
  if (matched === 0n) return { usd: 0, eth: 0, closed: false };
  const ofSale = ratio(matched, t.tokenAmount);
  const ofOpen = ratio(matched, p.openTokens);
  const [costUsd, costEth] = [p.openCostUsd * ofOpen, p.openCostEth * ofOpen];
  const usd = unpriced ? 0 : t.usd * ofSale - costUsd;
  const eth = unpriced ? 0 : (t.eth ?? 0) * ofSale - costEth;
  p.realizedUsd += usd;
  p.realizedEth += eth;
  p.openTokens -= matched;
  p.openCostUsd -= costUsd;
  p.openCostEth -= costEth;
  // Dust left by rounding (under a millionth of what was bought) counts as nothing left.
  const closed = p.openTokens * 1_000_000n <= p.boughtTokens;
  if (closed) [p.openTokens, p.openCostUsd, p.openCostEth, p.closedTime] = [0n, 0, 0, unpriced ? null : t.time];
  return { usd, eth, closed: closed && !unpriced };
}

export function writePositions(positions) {
  const list = [...positions.values()];
  if (!list.length) return null;
  const s = (f) => col(list, (p) => String(f(p)));
  return [
    `insert into sm_positions (${POSITION_FIELDS})
     select * from unnest($1::text[], $2::text[], $3::numeric[], $4::float8[], $5::float8[], $6::numeric[], $7::float8[], $8::float8[], $9::float8[], $10::float8[],
       $11::numeric[], $12::float8[], $13::float8[], $14::numeric[], $15::int[], $16::int[], $17::bigint[], $18::bigint[], $19::bigint[], $20::bigint[], $21::numeric[])
     on conflict (wallet, token) do update set
       bought_tokens = excluded.bought_tokens, bought_usd = excluded.bought_usd, bought_eth = excluded.bought_eth,
       sold_tokens = excluded.sold_tokens, sold_usd = excluded.sold_usd, sold_eth = excluded.sold_eth,
       realized_usd = excluded.realized_usd, realized_eth = excluded.realized_eth,
       open_tokens = excluded.open_tokens, open_cost_usd = excluded.open_cost_usd, open_cost_eth = excluded.open_cost_eth,
       sold_unbought_tokens = excluded.sold_unbought_tokens, buys = excluded.buys, sells = excluded.sells,
       first_buy_time = excluded.first_buy_time, first_buy_block = excluded.first_buy_block,
       last_trade_time = excluded.last_trade_time, closed_time = excluded.closed_time, unpriced_tokens = excluded.unpriced_tokens`,
    [
      col(list, (p) => p.wallet), col(list, (p) => p.token), s((p) => p.boughtTokens), col(list, (p) => p.boughtUsd), col(list, (p) => p.boughtEth),
      s((p) => p.soldTokens), col(list, (p) => p.soldUsd), col(list, (p) => p.soldEth), col(list, (p) => p.realizedUsd), col(list, (p) => p.realizedEth),
      s((p) => p.openTokens), col(list, (p) => p.openCostUsd), col(list, (p) => p.openCostEth), s((p) => p.soldUnboughtTokens),
      col(list, (p) => p.buys), col(list, (p) => p.sells), col(list, (p) => p.firstBuyTime), col(list, (p) => p.firstBuyBlock),
      col(list, (p) => p.lastTradeTime), col(list, (p) => p.closedTime), s((p) => p.unpricedTokens),
    ],
  ];
}

// ---------------------------------------------------------------- daily rows and token volume

/** Adds to each wallet's day on each token. `days`: Map("wallet|token|YYYY-MM-DD" -> totals). */
export function writeDaily(days) {
  const list = [...days.values()];
  if (!list.length) return null;
  return [
    `insert into sm_daily (wallet, token, day, buys, sells, bought_tokens, sold_tokens, bought_usd, sold_usd, bought_eth, sold_eth, realized_usd, realized_eth, closed)
     select * from unnest($1::text[], $2::text[], $3::date[], $4::int[], $5::int[], $6::numeric[], $7::numeric[], $8::float8[], $9::float8[], $10::float8[], $11::float8[],
       $12::float8[], $13::float8[], $14::bool[])
     on conflict (wallet, token, day) do update set
       buys = sm_daily.buys + excluded.buys, sells = sm_daily.sells + excluded.sells,
       bought_tokens = sm_daily.bought_tokens + excluded.bought_tokens, sold_tokens = sm_daily.sold_tokens + excluded.sold_tokens,
       bought_usd = sm_daily.bought_usd + excluded.bought_usd, sold_usd = sm_daily.sold_usd + excluded.sold_usd,
       bought_eth = sm_daily.bought_eth + excluded.bought_eth, sold_eth = sm_daily.sold_eth + excluded.sold_eth,
       realized_usd = sm_daily.realized_usd + excluded.realized_usd, realized_eth = sm_daily.realized_eth + excluded.realized_eth,
       closed = sm_daily.closed or excluded.closed`,
    [
      col(list, (d) => d.wallet), col(list, (d) => d.token), col(list, (d) => d.day), col(list, (d) => d.buys), col(list, (d) => d.sells),
      col(list, (d) => String(d.boughtTokens)), col(list, (d) => String(d.soldTokens)), col(list, (d) => d.boughtUsd), col(list, (d) => d.soldUsd),
      col(list, (d) => d.boughtEth), col(list, (d) => d.soldEth), col(list, (d) => d.realizedUsd), col(list, (d) => d.realizedEth), col(list, (d) => d.closed),
    ],
  ];
}

/** Adds to each token's hour. `hours`: Map("token|hour" -> totals). */
export function writeHourly(hours) {
  const list = [...hours.values()];
  if (!list.length) return null;
  return [
    `insert into sm_token_hourly (token, hour, trades, volume_usd, buy_usd, sell_usd, wallet_usd, contract_usd, unattributed_usd)
     select * from unnest($1::text[], $2::bigint[], $3::int[], $4::float8[], $5::float8[], $6::float8[], $7::float8[], $8::float8[], $9::float8[])
     on conflict (token, hour) do update set
       trades = sm_token_hourly.trades + excluded.trades, volume_usd = sm_token_hourly.volume_usd + excluded.volume_usd,
       buy_usd = sm_token_hourly.buy_usd + excluded.buy_usd, sell_usd = sm_token_hourly.sell_usd + excluded.sell_usd,
       wallet_usd = sm_token_hourly.wallet_usd + excluded.wallet_usd, contract_usd = sm_token_hourly.contract_usd + excluded.contract_usd,
       unattributed_usd = sm_token_hourly.unattributed_usd + excluded.unattributed_usd`,
    [
      col(list, (h) => h.token), col(list, (h) => h.hour), col(list, (h) => h.trades), col(list, (h) => h.volumeUsd), col(list, (h) => h.buyUsd),
      col(list, (h) => h.sellUsd), col(list, (h) => h.walletUsd), col(list, (h) => h.contractUsd), col(list, (h) => h.unattributedUsd),
    ],
  ];
}

/** What is old enough to go: trades after 7 days, daily rows after 35, token hours after 8. `now` in ms. */
export function pruneSm(now) {
  const old = tooOld(now);
  return [
    [`delete from sm_trades where time < $1`, [old.trades]],
    [`delete from sm_daily where day < (to_timestamp($1) at time zone 'UTC')::date`, [old.daily]],
    [`delete from sm_token_hourly where hour < $1`, [old.hourly]],
  ];
}

/** The time (seconds) before which trades, daily rows and token hours aren't kept. */
export function tooOld(now) {
  const sec = Math.floor(now / 1000);
  return { trades: sec - TRADE_DAYS * 86_400, daily: sec - DAILY_DAYS * 86_400, hourly: sec - HOURLY_DAYS * 86_400 };
}
