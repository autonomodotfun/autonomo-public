// Official Autonomo API: Sell Check. What selling a token from one wallet would really bring right now, and what could stop it.
//
// GET /v1/sell-check/<token>?wallet=0x…&pct=100&max_cost_pct=5     (header: x-api-key: <TOOLS_API_KEY>)
// GET /v1/sell-check/<token>?wallet=0x…&amount=1500
//
// Robinhood Chain only. `wallet` is the one that holds the tokens: only its public balances are read, and nothing is signed or
// sent. `pct` is the share of what it holds, `amount` a number of tokens instead. The work is in _exitcheck.js; the answer is
// facts and a verdict on the sale itself, never on whether to sell.
//
// Charged only when it answers: a bad input, an empty wallet or too large an amount is a 400; no token or no pool a 404; prices
// that can't be read a 503 with Retry-After. A sale that would fail is an answer. So is one that couldn't be simulated: that
// check says unknown, and the verdict can't be clear.
//
// Env: ROBINHOOD_RPC_URL, a node with eth_simulateV1 (Tx Preview's) and past state for the liquidity check. SM_DATABASE_URL for
// who else is selling: without it those checks say unknown.

import { NOT_TOKENS } from "./_depth.js";
import { checkExit, DEFAULT_MAX_COST_PCT } from "./_exitcheck.js";
import { authorized, sendJson } from "./_lib.js";

const CACHE_MS = 5_000;
const cache = new Map(); // the whole question -> { until, body }
const pending = new Map(); // the same key -> the read under way, so callers at the same moment share one

/** The sale asked for, or { error }. */
export function saleAsked(query) {
  const bad = (error, message) => ({ error: { error, message } });
  const text = (name) => String(query[name] ?? "").trim();
  const token = text("token").toLowerCase();
  const chain = text("chain").toLowerCase();
  if (chain && !["robinhood", "robinhood-chain", "4663"].includes(chain)) return bad("bad_chain", "Sell Check reads Robinhood Chain only.");
  if (!/^0x[0-9a-f]{40}$/.test(token)) return bad("bad_token", "Pass a token contract address: /v1/sell-check/0x…?wallet=0x…");
  if (NOT_TOKENS.has(token)) return bad("bad_token", "USDG, WETH and ETH are what a sale is paid in. Pass the token to sell.");
  const wallet = text("wallet").toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(wallet) || /^0x0{40}$/.test(wallet) || wallet === token) return bad("bad_wallet", "wallet must be the address that holds the tokens, 0x and 40 characters.");
  const [pct, amount] = [text("pct"), text("amount")];
  if (pct && amount) return bad("bad_amount", "Pass pct or amount, not both.");
  if (pct && !(/^\d{1,3}(\.\d{1,2})?$/.test(pct) && Number(pct) > 0 && Number(pct) <= 100)) return bad("bad_pct", "pct is the share of what the wallet holds, above 0 and up to 100.");
  if (amount && !(/^\d{1,30}(\.\d{1,36})?$/.test(amount) && /[1-9]/.test(amount))) return bad("bad_amount", "amount is a number of tokens, like 1500 or 0.25.");
  const limit = text("max_cost_pct") || String(DEFAULT_MAX_COST_PCT);
  const maxCostPct = /^\d{1,2}(\.\d{1,2})?$/.test(limit) ? Number(limit) : -1;
  if (maxCostPct < 0) return bad("bad_max_cost_pct", "max_cost_pct must be a number from 0 to 99.");
  return { token, wallet, pct: pct ? Number(pct) : 100, amount: amount || null, maxCostPct };
}

export default async function handler(req, res) {
  if (req.method && req.method !== "GET") return sendJson(res, 405, { error: "method_not_allowed" });
  if (!authorized(req)) return sendJson(res, 401, { error: "unauthorized" });
  const asked = saleAsked(req.query);
  if (asked.error) return sendJson(res, 400, asked.error);

  const unavailable = (message) => {
    res.setHeader("Retry-After", "30");
    return sendJson(res, 503, { error: "source_unavailable", message });
  };
  const key = [asked.token, asked.wallet, asked.pct, asked.amount, asked.maxCostPct].join(":");
  const hit = cache.get(key);
  if (hit && Date.now() < hit.until) return sendJson(res, 200, hit.body);
  try {
    if (!pending.has(key)) pending.set(key, checkExit(asked.token, asked).finally(() => pending.delete(key)));
    const result = await pending.get(key);
    if (result.status === 503) return unavailable(result.body.message);
    if (result.status === 200) {
      if (cache.size > 2000) cache.clear();
      cache.set(key, { until: Date.now() + CACHE_MS, body: result.body });
    }
    return sendJson(res, result.status, result.body);
  } catch (e) {
    // shortMessage leaves out the RPC address, which carries our provider key.
    console.error("sell check:", e?.shortMessage ?? e?.name ?? "error");
    return unavailable("Couldn't read Robinhood Chain right now. Try again in a moment.");
  }
}
