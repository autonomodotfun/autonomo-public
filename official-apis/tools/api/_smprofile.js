// Trader Profile: one wallet's trading record on Robinhood Chain, read from the Smart Money index (_smindex.js,
// _smstore.js). Facts only: what it traded, what it paid and got back, what it realized and how long it held. No
// labels yet: they come once they have been checked by hand.
//
// The index starts on the day it was switched on (indexed_since) and never reads further back, so every figure covers
// the time since then, at most 30 days. A gain is counted only on tokens the index saw the wallet buy: tokens that
// arrived another way, or were bought before indexed_since, add nothing (sold_unbought says how many were sold). The
// answer refuses (stale) when the index is more than 30 minutes behind the chain, so old data is never sold as current.

import { formatUnits } from "viem";
import { multicall } from "./_chartindex.js";
import { kindOfCode } from "./_lib.js";
import { smClient } from "./_smindex.js";

/** How far behind the chain the index may be before the answer refuses: 30 minutes. */
export const STALE_SECONDS = 1_800;
export const WINDOW_DAYS = 30;
export const MAX_POSITIONS = 20;
export const MAX_TRADES = 20;

const DAY = 86_400;
const low = (a) => String(a ?? "").toLowerCase();
const iso = (sec) => (sec === null || sec === undefined ? null : new Date(Number(sec) * 1000).toISOString());
const usd = (v) => Math.round(Number(v ?? 0) * 100) / 100;
const eth = (v) => Math.round(Number(v ?? 0) * 1e6) / 1e6;
const QUOTE_DECIMALS = { eth: 18, usdg: 6 };
const amount = (raw, decimals) => {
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

/** Where the index stands: { since, to } in seconds, or null before its first run. */
export async function indexState(db) {
  const rows = await db.query(`select name, value from sm_state where name in ('indexed_since', 'indexed_to')`);
  const state = Object.fromEntries(rows.map((r) => [r.name, Number(r.value)]));
  return state.indexed_since && state.indexed_to ? { since: state.indexed_since, to: state.indexed_to } : null;
}

/**
 * The profile of `wallet` at `now` (ms). Returns { status, body }: 200 with the profile, or 503 when the index hasn't
 * run yet or is more than STALE_SECONDS behind. `kindOf` and `facts` read the chain (stood in for by tests).
 */
export async function traderProfile(db, wallet, { now = Date.now(), kindOf = kindFromChain, facts = tokenFacts } = {}) {
  const w = low(wallet);
  const state = await indexState(db);
  if (!state) return { status: 503, body: { error: "not_ready", message: "The Smart Money index hasn't started yet." } };
  const nowSec = Math.floor(now / 1000);
  const behind = Math.max(0, nowSec - state.to);
  if (behind > STALE_SECONDS) {
    return {
      status: 503,
      body: { error: "index_behind", message: "The Smart Money index is behind the chain, so this answer would be out of date. Try again later.", indexed_to: iso(state.to), behind_seconds: behind },
    };
  }
  const from = Math.max(state.since, nowSec - WINDOW_DAYS * DAY);
  const fromDay = new Date(from * 1000).toISOString().slice(0, 10);

  const [kindRows, totals, busiest, closedRows, openCount, positionRows, tradeRows] = await Promise.all([
    db.query(`select kind from sm_kinds where address = $1`, [w]),
    db.query(
      `select count(distinct token)::int as tokens, coalesce(sum(buys), 0)::int as buys, coalesce(sum(sells), 0)::int as sells,
         coalesce(sum(bought_usd), 0) as bought_usd, coalesce(sum(sold_usd), 0) as sold_usd, coalesce(sum(bought_eth), 0) as bought_eth,
         coalesce(sum(sold_eth), 0) as sold_eth, coalesce(sum(realized_usd), 0) as realized_usd, coalesce(sum(realized_eth), 0) as realized_eth,
         count(distinct day)::int as active_days
       from sm_daily where wallet = $1 and day >= $2::date`,
      [w, fromDay],
    ),
    db.query(`select coalesce(max(n), 0)::int as most from (select sum(buys + sells) as n from sm_daily where wallet = $1 and day >= $2::date group by day) d`, [w, fromDay]),
    db.query(`select realized_usd, first_buy_time, closed_time from sm_positions where wallet = $1 and closed_time >= $2`, [w, from]),
    db.query(`select count(*)::int as n from sm_positions where wallet = $1 and open_tokens > 0`, [w]),
    db.query(
      `select token, bought_tokens, bought_usd, bought_eth, sold_tokens, sold_usd, sold_eth, realized_usd, realized_eth, open_tokens, open_cost_usd,
         open_cost_eth, sold_unbought_tokens, buys, sells, first_buy_time, last_trade_time, closed_time
       from sm_positions where wallet = $1 and last_trade_time >= $2 order by last_trade_time desc limit $3`,
      [w, from, MAX_POSITIONS],
    ),
    db.query(
      `select tx, token, side, time, venue, token_amount, quote, quote_amount, usd, eth from sm_trades where wallet = $1 order by time desc, idx desc limit $2`,
      [w, MAX_TRADES],
    ),
  ]);

  const kind = kindRows[0]?.kind ?? (await kindOf(w));
  const tokens = [...new Set([...positionRows.map((p) => p.token), ...tradeRows.map((t) => t.token)])];
  const meta = await facts(tokens);
  const symbol = (t) => meta.get(t)?.symbol ?? null;
  const decimals = (t) => meta.get(t)?.decimals ?? null;

  const t = totals[0];
  const holds = closedRows.filter((p) => p.first_buy_time !== null).map((p) => (Number(p.closed_time) - Number(p.first_buy_time)) / 3600);
  const tradedAtAll = t.buys + t.sells > 0 || tradeRows.length > 0;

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
      held_cost_usd: usd(p.open_cost_usd),
      sold_unbought_tokens: amount(p.sold_unbought_tokens, decimals(p.token)),
      first_buy: iso(p.first_buy_time),
      last_trade: iso(p.last_trade_time),
      closed_at: iso(p.closed_time),
    })),
    recent_trades: tradeRows.map((r) => ({
      time: iso(r.time),
      tx: r.tx,
      token: r.token,
      symbol: symbol(r.token),
      side: Number(r.side) === 1 ? "buy" : "sell",
      tokens: amount(r.token_amount, decimals(r.token)),
      paid_in: r.quote,
      quote_amount: amount(r.quote_amount, QUOTE_DECIMALS[r.quote] ?? null),
      usd: r.usd === null ? null : usd(r.usd),
      eth: r.eth === null ? null : eth(r.eth),
      venue: r.venue,
    })),
    labels: null,
    notes: [
      `Covers ${iso(from).slice(0, 10)} on: the index starts on the day it was switched on and keeps at most ${WINDOW_DAYS} days of stats. Single trades are kept 7 days.`,
      "Gains count only tokens the index saw this wallet buy. Tokens that arrived another way, or were bought before indexed_since, add nothing (sold_unbought_tokens).",
      "Labels (smart money, whale, early buyer and others) come later, once they have been checked.",
      ...(kind === "contract" ? ["This is a contract: contracts' trades are listed, but they get no positions or stats."] : []),
      ...(tradedAtAll ? [] : ["No trades by this wallet since indexed_since."]),
    ],
  };
  return { status: 200, body };
}
