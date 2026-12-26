// Official Autonomo API: Trade Check. One call that checks a trade on Robinhood Chain and hands back its unsigned transactions.
//
// GET /v1/trade/buy/<token>?wallet=0x…&usd=50&pay=auto|eth|usdg          (header: x-api-key: <TOOLS_API_KEY>)
// GET /v1/trade/sell/<token>?wallet=0x…&pct=100&receive=auto|eth|usdg    or &amount=1500
//     both: slippage_bps=100 (500 at most), max_cost_pct=5
//
// The work is in _tradecheck.js. Nothing is signed or sent and no key is asked for: the agent signs. A buy that a check stops comes
// back without transactions; a sale is only held back when it would fail.
//
// Charged only when it answers: a bad input, an empty wallet or too little money is a 400; no token, pool or route a 404; checks
// that couldn't run, or a buy that couldn't be run first, a 503 with Retry-After. A trade that would fail is an answer.
//
// Env: what Safe Swap (swap.js) and Sell Check (sell-check.js) already use: BLOCKSCOUT_KEY for the token checks, ROBINHOOD_RPC_URL
// with eth_simulateV1, SM_DATABASE_URL for who else is selling.

import { NOT_TOKENS } from "./_depth.js";
import { DEFAULT_MAX_COST_PCT } from "./_sellcheck.js";
import { authorized, sendJson } from "./_lib.js";
import { MAX_USD, MIN_USD, prepareBuy, prepareSale } from "./_tradecheck.js";
import { saleAsked } from "./sell-check.js";
import { DEFAULT_SLIPPAGE_BPS, MAX_SLIPPAGE_BPS } from "./swap.js";

const CURRENCIES = ["auto", "eth", "usdg"];

/** The trade asked for, or { error }. */
export function tradeAsked(query) {
  const bad = (error, message) => ({ error: { error, message } });
  const text = (name) => String(query[name] ?? "").trim();
  const side = text("side").toLowerCase();
  if (side !== "buy" && side !== "sell") return bad("bad_side", "Use /v1/trade/buy/<token> or /v1/trade/sell/<token>.");
  // The token, the wallet, the size of a sale and the limit are Sell Check's own words, with the same rules.
  const base = saleAsked(query);
  if (base.error) {
    const { error, message } = base.error;
    return bad(error, message.replace("Sell Check reads", "Trade Check works on").replace("/v1/sell-check/0x…", `/v1/trade/${side}/0x…`).replace("Pass the token to sell.", `Pass the token to ${side}.`).replace("the address that holds the tokens", side === "buy" ? "the address that buys and signs" : "the address that holds the tokens"));
  }
  const { token, wallet, maxCostPct, pct, amount } = base;
  if (NOT_TOKENS.has(wallet) || /^0x0{36}dead$/.test(wallet)) return bad("bad_wallet", "wallet must be the address that will sign.");
  const slippage = text("slippage_bps") || String(DEFAULT_SLIPPAGE_BPS);
  if (!/^\d{1,3}$/.test(slippage) || Number(slippage) < 1 || Number(slippage) > MAX_SLIPPAGE_BPS) return bad("bad_slippage", `slippage_bps is from 1 to ${MAX_SLIPPAGE_BPS} (100 = 1%).`);
  const common = { side, token, wallet, slippageBps: Number(slippage), maxCostPct: maxCostPct ?? DEFAULT_MAX_COST_PCT };
  const currency = (name) => (text(name) || "auto").toLowerCase();
  if (side === "sell") {
    if (text("usd") || text("pay")) return bad("bad_amount", "A sale takes pct or amount (tokens), and receive. usd and pay are for a buy.");
    if (!CURRENCIES.includes(currency("receive"))) return bad("bad_receive", "receive is eth, usdg or auto.");
    return { ...common, pct, amount, receive: currency("receive") };
  }
  if (text("pct") || text("amount") || text("receive")) return bad("bad_amount", "A buy takes usd, the dollars to spend, and pay. pct, amount and receive are for a sale.");
  if (!CURRENCIES.includes(currency("pay"))) return bad("bad_pay", "pay is eth, usdg or auto.");
  const usd = /^\d{1,6}(\.\d{1,2})?$/.test(text("usd")) ? Number(text("usd")) : 0;
  if (!(usd >= MIN_USD && usd <= MAX_USD)) return bad("bad_usd", `usd is the dollars to spend, from ${MIN_USD} to ${MAX_USD.toLocaleString("en-US")}.`);
  return { ...common, usd, pay: currency("pay") };
}

export default async function handler(req, res) {
  if (req.method && req.method !== "GET") return sendJson(res, 405, { error: "method_not_allowed" });
  if (!authorized(req)) return sendJson(res, 401, { error: "unauthorized" });
  const asked = tradeAsked(req.query);
  if (asked.error) return sendJson(res, 400, asked.error);
  if (asked.side === "buy" && !process.env.BLOCKSCOUT_KEY?.trim()) return sendJson(res, 503, { error: "not_configured", message: "This API isn't set up yet." });
  try {
    const r = await (asked.side === "buy" ? prepareBuy(asked) : prepareSale(asked));
    if (r.status === 503) res.setHeader("Retry-After", String(r.retryAfter ?? 30));
    return sendJson(res, r.status, r.body);
  } catch (e) {
    // shortMessage leaves out the RPC address, which carries our provider key.
    console.error("trade check:", e?.shortMessage ?? e?.name ?? "error");
    res.setHeader("Retry-After", "30");
    return sendJson(res, 503, { error: "source_unavailable", message: "Couldn't read Robinhood Chain right now. Try again in a moment." });
  }
}
