// Trader Profile: one wallet's trading record on Robinhood Chain, read from the Smart Money index (_smindex.js,
// _smstore.js). Facts only: what it traded, what it paid and got back, what it realized and how long it held.
//
// Gains leave out every token whose launch exempted this wallet from its anti-snipe tax (_smlaunch.js): it bought before
// everyone and paid no tax, so what it made there says nothing about skill. Its activity still counts those trades, and
// `launch_exemptions` says what was left out. A wallet two launches or more chose to exempt gets the one label there is
// so far, `launch_insider`. The others (smart money, whale, early buyer) come once they have been checked by hand.
//
// The index starts on the day it was switched on (indexed_since) and never reads further back, so every figure covers
// the time since then, at most 30 days. A gain is counted only on tokens the index saw the wallet buy: tokens that
// arrived another way, or were bought before indexed_since or on an exchange the index doesn't read, add nothing (sold_unbought says how many were sold). The
// answer refuses (stale) when the index is more than 30 minutes behind the chain, so old data is never sold as current.

import { formatUnits } from "viem";
import { multicall } from "./_chartindex.js";
import { kindOfCode } from "./_lib.js";
import { smClient } from "./_smindex.js";
import { INSIDER_LAUNCHES, NOT_EXEMPTED } from "./_smstore.js";

/** How far behind the chain the index may be before the answer refuses: 30 minutes. */
export const STALE_SECONDS = 1_800;
export const WINDOW_DAYS = 30;
export const MAX_POSITIONS = 20;
export const MAX_TRADES = 20;
export const MAX_EXEMPTIONS = 20;
/** How `positions` can be ordered, and the 20 shown picked: the newest trade first, or the most dollars bought or sold. */
export const SORTS = { recent: "last_trade_time desc", size: "greatest(bought_usd, sold_usd) desc, last_trade_time desc" };
/** The last day on which a token on the way of a trade could be counted as ETH (fixed Dec 23, 2026, 05:57 UTC). The index
 * built again since then (exchanges_since) has these trades right. */
const WRONG_ETH_UNTIL = "2026-12-23";

const DAY = 86_400;
const low = (a) => String(a ?? "").toLowerCase();
export const iso = (sec) => (sec === null || sec === undefined ? null : new Date(Number(sec) * 1000).toISOString());
export const usd = (v) => Math.round(Number(v ?? 0) * 100) / 100;
export const eth = (v) => Math.round(Number(v ?? 0) * 1e6) / 1e6;
const QUOTE_DECIMALS = { eth: 18, usdg: 6 };
export const amount = (raw, decimals) => {
  const whole = String(raw ?? "0").split(".")[0];
  return decimals === null ? null : formatUnits(BigInt(whole), decimals);
};
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** What an address is, read from the chain through the index's own connection: wallet, smart_wallet or contract. */
export async function kindFromChain(address) {
  const code = await smClient().getCode({ address }).catch(() => null);
  return code === null ? null : kindOfCode(code ?? "0x").kind;
}

/** Symbols and decimals for tokens, in one multicall through the index's own connection: Map(token -> { symbol,
 * decimals }). A token that can't be read maps to nulls. Never throws. */
export async function tokenFacts(tokens) {
  const out = new Map(tokens.map((t) => [t, { symbol: null, decimals: null }]));
  if (!tokens.length) return out;
  try {
    const calls = tokens.flatMap((t) => [{ target: t, fn: "symbol" }, { target: t, fn: "decimals" }]);
    const got = await multicall(calls, smClient());
    tokens.forEach((t, i) => {
      const [symbol, decimals] = [got[2 * i], got[2 * i + 1]];
      out.set(t, { symbol: typeof symbol === "string" ? symbol : null, decimals: decimals === null || decimals === undefined ? null : Number(decimals) });
    });
  } catch {
    // Symbols are a courtesy: the answer goes out without them.
  }
  return out;
}

/** What the wallet holds of each of these tokens now: Map(token -> raw), without those that couldn't be read. */
async function balancesNow(wallet, tokens) {
  const out = new Map();
  if (!tokens.length) return out;
  try {
    const got = await multicall(tokens.map((t) => ({ target: t, fn: "balanceOf", args: [wallet] })), smClient());
    tokens.forEach((t, i) => { if (got[i] !== null && got[i] !== undefined) out.set(t, BigInt(got[i])); });
  } catch {
    // Without them the answer still goes out, saying null.
  }
  return out;
}

/** Where the index stands: { since, to } in seconds, with the stretch whose launches have been read (`launches`, null
 * until the first has been), or null before its first run. */
export async function indexState(db) {
  const rows = await db.query(`select name, value from sm_state where name in ('indexed_since', 'indexed_to', 'cursor', 'launches_from_time', 'launches_to_time', 'stocks_since', 'exchanges_since')`);
  const state = Object.fromEntries(rows.map((r) => [r.name, Number(r.value)]));
  if (!state.indexed_since || !state.indexed_to) return null;
  const launches = state.launches_from_time && state.launches_to_time ? { from: state.launches_from_time, to: state.launches_to_time } : null;
  // block: the last block read, the one indexed_to is the time of. Null in a database that never stored it.
  // stocks: since when trades against Stock Tokens are read. Null until the index has read its first page with them.
  // exchanges: since when every exchange is read. Null in an index that reads Uniswap v4 and the curves alone.
  return { since: state.indexed_since, to: state.indexed_to, block: state.cursor ?? null, launches, stocks: state.stocks_since ?? null, exchanges: state.exchanges_since ?? null };
}

/** The Stock Tokens among these addresses, as the index knows them: Map(address -> { symbol, decimals }). `state` is
 * indexState's: before stocks_since there is no table to read. */
export async function stocksAmong(db, state, addresses) {
  if (!state.stocks || !addresses.length) return new Map();
  const rows = await db.query(`select address, symbol, decimals from sm_stocks where address = any($1::text[])`, [addresses]);
  return new Map(rows.map((r) => [r.address, { symbol: r.symbol, decimals: Number(r.decimals) }]));
}

/** What the index reads, for an answer's notes. */
export const readsNote = (state) =>
  state.exchanges
    ? "Trades on Uniswap v2, v3 and v4, the launchpad's curves and the other exchanges built like them are read, against ETH, WETH, USDG or one of Robinhood's Stock Tokens. A trade against any other token isn't in here."
    : state.stocks
    ? `Only trades on Uniswap v4 and the launchpad's curves are read, against ETH, WETH, USDG or one of Robinhood's Stock Tokens, those against Stock Tokens since ${iso(state.stocks)}. Trades on Uniswap v3, v2 and other exchanges, or against any other token, aren't in here.`
    : "Only trades on Uniswap v4 and the launchpad's curves are read, against ETH, WETH or USDG. Trades on Uniswap v3, v2 and other exchanges, or against another token, such as a Stock Token, aren't in here.";
/** What a trade without a dollar value means, for an answer's notes. `when`: "in the last 7 days". */
export const unpricedNote = (n, when) => `${n === 1 ? "One trade" : `${n} trades`} ${when} could not be priced in dollars: in the counts, but in no dollar figure and no gain.`;

/** The answer instead of data when the index hasn't run yet or is more than STALE_SECONDS behind at `now` (ms), as
 * { status, body }; null when it is fresh enough. */
export function staleAnswer(state, now) {
  if (!state) return { status: 503, body: { error: "not_ready", message: "The Smart Money index hasn't started yet." } };
  const behind = Math.max(0, Math.floor(now / 1000) - state.to);
  if (behind <= STALE_SECONDS) return null;
  return {
    status: 503,
    body: { error: "index_behind", message: "The Smart Money index is behind the chain, so this answer would be out of date. Try again later.", indexed_to: iso(state.to), behind_seconds: behind },
  };
}

/**
 * The profile of `wallet` at `now` (ms). Returns { status, body }: 200 with the profile, or 503 when the index hasn't
 * run yet or is more than STALE_SECONDS behind. `sort` is one of SORTS. `kindOf` and `facts` read the chain (stood in for by tests).
 */
export async function traderProfile(db, wallet, { now = Date.now(), sort = "recent", kindOf = kindFromChain, facts = tokenFacts, balances = balancesNow } = {}) {
  const w = low(wallet);
  const state = await indexState(db);
  const stale = staleAnswer(state, now);
  if (stale) return stale;
  const nowSec = Math.floor(now / 1000);
  const from = Math.max(state.since, nowSec - WINDOW_DAYS * DAY);
  const fromDay = new Date(from * 1000).toISOString().slice(0, 10);

  const [kindRows, totals, busiest, closedRows, openCount, positionRows, tradeRows, exemptRows, [{ n: unpriced }]] = await Promise.all([
    db.query(`select kind from sm_kinds where address = $1`, [w]),
    db.query(
      `select count(distinct token)::int as tokens, coalesce(sum(buys), 0)::int as buys, coalesce(sum(sells), 0)::int as sells,
         coalesce(sum(bought_usd), 0) as bought_usd, coalesce(sum(sold_usd), 0) as sold_usd, coalesce(sum(bought_eth), 0) as bought_eth,
         coalesce(sum(sold_eth), 0) as sold_eth, count(distinct day)::int as active_days, min(day)::text as first_day,
         coalesce(sum(realized_usd) filter (where ${NOT_EXEMPTED("d")}), 0) as realized_usd,
         coalesce(sum(realized_eth) filter (where ${NOT_EXEMPTED("d")}), 0) as realized_eth,
         coalesce(sum(realized_usd) filter (where not ${NOT_EXEMPTED("d")}), 0) as exempt_usd,
         coalesce(sum(realized_eth) filter (where not ${NOT_EXEMPTED("d")}), 0) as exempt_eth
       from sm_daily d where wallet = $1 and day >= $2::date`,
      [w, fromDay],
    ),
    db.query(`select coalesce(max(n), 0)::int as most from (select sum(buys + sells) as n from sm_daily where wallet = $1 and day >= $2::date group by day) d`, [w, fromDay]),
    db.query(`select realized_usd, first_buy_time, closed_time from sm_positions p where wallet = $1 and closed_time >= $2 and ${NOT_EXEMPTED("p")}`, [w, from]),
    db.query(`select count(*)::int as n from sm_positions where wallet = $1 and open_tokens > 0`, [w]),
    db.query(
      `select token, bought_tokens, bought_usd, bought_eth, sold_tokens, sold_usd, sold_eth, realized_usd, realized_eth, open_tokens, open_cost_usd,
         open_cost_eth, sold_unbought_tokens, buys, sells, first_buy_time, last_trade_time, closed_time
       from sm_positions where wallet = $1 and last_trade_time >= $2 order by ${SORTS[sort] ?? SORTS.recent} limit $3`,
      [w, from, MAX_POSITIONS],
    ),
    db.query(
      `select tx, token, side, time, venue, coalesce(wallet_amount, token_amount) as token_amount, quote, quote_amount, usd, eth from sm_trades where wallet = $1 order by time desc, idx desc limit $2`,
      [w, MAX_TRADES],
    ),
    db.query(
      `select x.token, x.chosen, x.tx, x.time, exists (select 1 from sm_daily d where d.wallet = x.account and d.token = x.token and d.day >= $2::date) as traded
       from sm_exemptions x where x.account = $1 order by x.time, x.token`,
      [w, fromDay],
    ),
    db.query(`select count(*)::int as n from sm_trades where wallet = $1 and usd is null`, [w]),
  ]);

  const stocks = await stocksAmong(db, state, [...new Set(tradeRows.map((r) => r.quote).filter((q) => !QUOTE_DECIMALS[q]))]);
  const kind = kindRows[0]?.kind ?? (await kindOf(w));
  const exempted = new Set(exemptRows.map((x) => x.token));
  const chosen = exemptRows.filter((x) => x.chosen);
  // The tokens it traded first, then the newest launches.
  const exemptShown = [...exemptRows].sort((a, b) => Number(b.traded) - Number(a.traded) || Number(b.time) - Number(a.time)).slice(0, MAX_EXEMPTIONS);
  const tokens = [...new Set([...positionRows.map((p) => p.token), ...tradeRows.map((t) => t.token), ...exemptShown.map((x) => x.token)])];
  const [meta, holdsNow] = await Promise.all([facts(tokens), balances(w, positionRows.map((p) => p.token))]);
  const symbol = (t) => meta.get(t)?.symbol ?? null;
  const decimals = (t) => meta.get(t)?.decimals ?? null;

  const t = totals[0];
  const holds = closedRows.filter((p) => p.first_buy_time !== null).map((p) => (Number(p.closed_time) - Number(p.first_buy_time)) / 3600);
  const tradedAtAll = t.buys + t.sells > 0 || tradeRows.length > 0;
  // A contract a launch exempted (a vault, a locker) proves nothing. An ERC-4337 account is a contract too, but a
  // person's wallet: it has stats, which other contracts never get.
  const isPerson = kind !== "contract" || t.buys + t.sells > 0;
  const insider = isPerson && chosen.length >= INSIDER_LAUNCHES;
  const tradedExempted = exemptRows.filter((x) => x.traded).length;

  const body = {
    wallet: w,
    chain: "robinhood",
    kind,
    indexed_since: iso(state.since),
    indexed_to: iso(state.to),
    window: { from: iso(from), days: Math.round(((nowSec - from) / DAY) * 10) / 10 },
    stats: {
      tokens: t.tokens,
      trades: t.buys + t.sells,
      buys: t.buys,
      sells: t.sells,
      bought_usd: usd(t.bought_usd),
      sold_usd: usd(t.sold_usd),
      bought_eth: eth(t.bought_eth),
      sold_eth: eth(t.sold_eth),
      realized_usd: usd(t.realized_usd),
      realized_eth: eth(t.realized_eth),
      closed_positions: closedRows.length,
      closed_in_profit: closedRows.filter((p) => Number(p.realized_usd) > 0).length,
      open_positions: openCount[0].n,
      median_hold_hours: holds.length ? Math.round(median(holds) * 10) / 10 : null,
      active_days: t.active_days,
      most_trades_in_a_day: busiest[0].most,
    },
    positions: positionRows.map((p) => ({
      token: p.token,
      symbol: symbol(p.token),
      buys: Number(p.buys),
      sells: Number(p.sells),
      bought_usd: usd(p.bought_usd),
      sold_usd: usd(p.sold_usd),
      bought_eth: eth(p.bought_eth),
      sold_eth: eth(p.sold_eth),
      realized_usd: usd(p.realized_usd),
      realized_eth: eth(p.realized_eth),
      held_tokens: amount(p.open_tokens, decimals(p.token)),
      // held_tokens is what its trades leave it with. A sale the index has no trader for, or tokens sent away, aren't in it, so the
      // balance itself is beside it (null when it couldn't be read).
      balance_now: holdsNow.has(p.token) ? amount(holdsNow.get(p.token), decimals(p.token)) : null,
      still_holds: holdsNow.has(p.token) ? holdsNow.get(p.token) > 0n : null,
      held_cost_usd: usd(p.open_cost_usd),
      sold_unbought_tokens: amount(p.sold_unbought_tokens, decimals(p.token)),
      first_buy: iso(p.first_buy_time),
      last_trade: iso(p.last_trade_time),
      closed_at: iso(p.closed_time),
      exempted_at_launch: exempted.has(p.token),
    })),
    recent_trades: tradeRows.map((r) => ({
      time: iso(r.time),
      tx: r.tx,
      token: r.token,
      symbol: symbol(r.token),
      side: Number(r.side) === 1 ? "buy" : "sell",
      tokens: amount(r.token_amount, decimals(r.token)),
      // eth, usdg, or a Stock Token by its symbol, with its address beside it.
      paid_in: QUOTE_DECIMALS[r.quote] ? r.quote : (stocks.get(r.quote)?.symbol ?? r.quote),
      paid_in_token: QUOTE_DECIMALS[r.quote] ? null : r.quote,
      quote_amount: amount(r.quote_amount, QUOTE_DECIMALS[r.quote] ?? stocks.get(r.quote)?.decimals ?? null),
      usd: r.usd === null ? null : usd(r.usd),
      eth: r.eth === null ? null : eth(r.eth),
      venue: r.venue,
    })),
    // Null until the index has read its first launches: "none found" would be a guess.
    launch_exemptions: state.launches && {
      launches: chosen.length,
      own_launches: exemptRows.length - chosen.length,
      traded: tradedExempted,
      left_out_realized_usd: usd(t.exempt_usd),
      left_out_realized_eth: eth(t.exempt_eth),
      tokens: exemptShown.map((x) => ({ token: x.token, symbol: symbol(x.token), launched_at: iso(x.time), launch_tx: x.tx, own_launch: !x.chosen, traded: x.traded })),
      launches_read_from: iso(state.launches.from),
      launches_read_to: iso(state.launches.to),
    },
    labels: state.launches && (insider ? [{ label: "launch_insider", since: iso(chosen[INSIDER_LAUNCHES - 1].time), launches: chosen.length }] : []),
    notes: [
      ...(state.exchanges === null && t.first_day !== null && t.first_day <= WRONG_ETH_UNTIL
        ? ["Dollar and ETH amounts from before Dec 23, 2026 can be far too high here: in some trades another token was counted as ETH. We are reading those trades again to correct them, and this note goes away once that is done."]
        : []),
      `Covers ${iso(from).slice(0, 10)} on: the index starts on the day it was switched on and keeps at most ${WINDOW_DAYS} days of stats. Single trades are kept 7 days.`,
      "held_tokens comes from the trades that were read; balance_now is the wallet's balance on the chain. When they differ, trust balance_now.",
      "Gains count only tokens the index saw this wallet buy. Tokens that arrived another way, or were bought before indexed_since or on an exchange that isn't read, add nothing (sold_unbought_tokens).",
      readsNote(state),
      ...(unpriced ? [unpricedNote(unpriced, "in the last 7 days")] : []),
      ...(tradedExempted
        ? [
            `The launch of ${tradedExempted === 1 ? "one token" : `${tradedExempted} tokens`} it traded exempted this wallet from the anti-snipe tax, so it could buy before everyone without paying it. Gains and closed positions in stats leave ${tradedExempted === 1 ? "that token" : "those tokens"} out (left_out_realized_usd).`,
          ]
        : []),
      ...(insider ? [`launch_insider: whoever launched ${chosen.length} tokens chose to exempt this wallet from the anti-snipe tax, beyond the launch's own people.`] : []),
      ...(state.launches && state.to - state.launches.to > STALE_SECONDS ? ["The newest launches haven't been read yet (launches_read_to), so gains on them may still count."] : []),
      "launch_insider is the only label so far. Smart money, whale, early buyer and others come later, once they have been checked.",
      ...(kind === "contract" ? ["This is a contract: contracts' trades are listed, but they get no positions or stats."] : []),
      ...(tradedAtAll ? [] : ["No trades by this wallet since indexed_since."]),
    ],
  };
  return { status: 200, body };
}
