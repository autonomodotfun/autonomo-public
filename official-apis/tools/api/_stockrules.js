// Robinhood's Stock Tokens and their copies, for every API that judges a token (files starting with "_" aren't routes): Safe Swap,
// Trade Check, Token Report, Risk Checker and Token Compare.
//
// The rules made for new memecoins say little about a Stock Token: its price should follow the share, and large wallets are common.
// On Dec 27, 2026 Safe Swap blocked SPCX, NFLX and RDDT for one large holder, while Trade Check prepared the same buys. What matters is
// whether its price is near the share's, how old that price is, and whether there is money to sell into: stockState.
//
// Many tokens copy a real one's symbol. One whose name says Robinhood too is made to be mistaken for it, and is blocked (copyOf). The
// symbol alone only earns a warning: some memecoins share a ticker, and one of them had 32,068 holders that day.
//
// Which tokens are real is decided by address, from Robinhood's own list (_stocks.js), never by name. Without the list the usual rules hold.

import { gapFor } from "./_gap.js";
import { impostorOf, symbolKey } from "./_profile.js";

const ABOVE_PCT = [2, 10]; // percent above the share's price: a caution, a block
const BELOW_PCT = 10;
const THIN_USD = 1_000;
const STATE_MS = 9_000;
const low = (a) => String(a ?? "").toLowerCase();

/** The real token this one copies: { level: "block" | "caution", code, message }, or null. Robinhood Chain only. Pure. */
export function copyOf({ address, symbol, name } = {}, stocks) {
  const real = symbol && address ? impostorOf(symbol, low(address), "robinhood", stocks) : null;
  if (!real) return null;
  if (stocks?.bySymbol.has(symbolKey(symbol)) && symbolKey(name).includes("ROBINHOOD")) {
    return { level: "block", code: "stock_copy", message: `A copy of ${real.name}: the same symbol and a name that says Robinhood, at another address. The real one is ${real.address}.` };
  }
  return { level: "caution", code: "same_symbol", message: `Its symbol is also the symbol of ${real.name} (${real.address}). This is a different token.` };
}

/** The flags on a real Stock Token, from Stock Token Gap's answer. Pure. */
export function stockFlags({ status, body } = {}, stock) {
  const out = [];
  const flag = (level, code, message) => out.push({ level, code, message });
  if (stock?.status && stock.status !== "active") flag("caution", "stock_not_active", `Robinhood lists this Stock Token as ${stock.status}.`);
  if (status !== 200) {
    flag("caution", "reference_unread", "The share's own price or this Stock Token's pools couldn't be read, so whether it is fairly priced isn't known.");
    return out;
  }
  const { state, gap_pct: gap, reference, pool } = body;
  if (state === "oracle_paused") flag("block", "oracle_paused", "The issuer has paused this Stock Token's price while a split or a dividend is applied. Wait until it is back.");
  if (state === "sequencer_down") flag("block", "chain_stopped", "Robinhood Chain's newest block is minutes old, so no price here is current.");
  if (state === "trading_halt") flag("caution", "trading_halt", "Trading in the share is halted, so its next price may be very different.");
  if (state === "reference_stale") flag("caution", "reference_stale", `The share's price is ${reference?.updatedAt ? `from ${reference.updatedAt.slice(0, 16).replace("T", " ")} UTC` : "not moving"}: this Stock Token is trading without it.`);
  if (gap > ABOVE_PCT[0]) flag(gap > ABOVE_PCT[1] ? "block" : "caution", "above_share_price", `It trades ${gap.toFixed(1)}% above the share's price.`);
  else if (gap !== null && gap < -BELOW_PCT) flag("caution", "below_share_price", `It trades ${(-gap).toFixed(1)}% below the share's price: one of the two may be wrong.`);
  if (pool?.exitLiquidityUsd < THIN_USD) flag("caution", "thin_liquidity", `Its main pool holds only about $${pool.exitLiquidityUsd} to sell into.`);
  return out;
}

/** What matters on a real Stock Token: { flags, report }, `report` the figures behind them (null when they couldn't be read). Never throws. */
export async function stockState(stock, { gapOf = gapFor, ms = STATE_MS } = {}) {
  const read = Promise.resolve()
    .then(() => gapOf(stock))
    .catch((e) => (console.error("stock state:", stock.symbol, e?.shortMessage ?? e?.name ?? "error"), {})); // never the RPC's address
  const answer = await Promise.race([read, new Promise((resolve) => setTimeout(() => resolve({}), ms).unref?.())]);
  const b = answer.status === 200 ? answer.body : null;
  return {
    flags: stockFlags(answer, stock),
    report: b && {
      symbol: stock.symbol, state: b.state, gap_pct: b.gap_pct, reference_usd: b.reference?.priceUsd ?? null, reference_updated_at: b.reference?.updatedAt ?? null,
      pool_usd: b.pool?.priceUsd ?? null, exit_liquidity_usd: b.pool?.exitLiquidityUsd ?? null,
    },
  };
}
