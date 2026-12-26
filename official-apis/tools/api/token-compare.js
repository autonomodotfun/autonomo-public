// Official Autonomo API: Token Compare. Up to 10 Robinhood Chain tokens side by side: price, cost of a buy and a sale, money to sell into, and
// whether they can be sold.
//
// GET /v1/compare?tokens=0x…,0x…&usd=100     (header: x-api-key: <TOOLS_API_KEY>)
//
// The work is in _tokencompare.js. Facts in two orders, never a suggestion.
//
// Charged only when it answers: a bad input is a 400 before any read; no token with a pool among them a 404; a 503 with Retry-After
// when the chain can't be read, or at least as many tokens couldn't be read or sell-tested as could. A token that fails the sell test is an
// answer.
//
// Env: ROBINHOOD_RPC_URL, a node with eth_simulateV1 and its stateOverrides. Without them every answer is a 503.

import { compareTokens, DEFAULT_USD, MAX_TOKENS, MAX_USD, MIN_USD } from "./_tokencompare.js";
import { NOT_TOKENS } from "./_depth.js";
import { authorized, sendJson } from "./_lib.js";

const CACHE_MS = 20_000;
const cache = new Map(); // tokens:usd -> { until, body }
const pending = new Map(); // the same key -> the read under way, so callers at the same moment share one

/** What was asked: { tokens, usd } or { error }. */
export function compareAsked(query) {
  const bad = (error, message) => ({ error: { error, message } });
  const text = (name) => String(query[name] ?? "").trim();
  const chain = text("chain").toLowerCase();
  if (chain && !["robinhood", "robinhood-chain", "4663"].includes(chain)) return bad("bad_chain", "Token Compare reads Robinhood Chain only.");
  const tokens = [...new Set(text("tokens").toLowerCase().split(",").map((t) => t.trim()).filter(Boolean))];
  if (tokens.length < 2 || tokens.length > MAX_TOKENS || tokens.some((t) => !/^0x[0-9a-f]{40}$/.test(t))) return bad("bad_tokens", `tokens is 2 to ${MAX_TOKENS} token addresses, with commas between them: /v1/compare?tokens=0x…,0x…`);
  if (tokens.some((t) => NOT_TOKENS.has(t))) return bad("bad_tokens", "USDG, WETH and ETH are what a trade is paid in. Pass the tokens they're traded for.");
  const usd = text("usd") === "" ? DEFAULT_USD : /^\d{1,5}(\.\d{1,2})?$/.test(text("usd")) ? Number(text("usd")) : 0;
  if (!(usd >= MIN_USD && usd <= MAX_USD)) return bad("bad_usd", `usd is the dollars to compare for, from ${MIN_USD} to ${MAX_USD.toLocaleString("en-US")}.`);
  return { tokens, usd };
}

export default async function handler(req, res) {
  if (req.method && req.method !== "GET") return sendJson(res, 405, { error: "method_not_allowed" });
  if (!authorized(req)) return sendJson(res, 401, { error: "unauthorized" });
  const asked = compareAsked(req.query);
  if (asked.error) return sendJson(res, 400, asked.error);
  const key = `${asked.tokens.join(",")}:${asked.usd}`;
  const hit = cache.get(key);
  if (hit && Date.now() < hit.until) return sendJson(res, 200, hit.body);
  try {
    if (!pending.has(key)) pending.set(key, compareTokens(asked.tokens, asked.usd).finally(() => pending.delete(key)));
    const r = await pending.get(key);
    if (r.status === 503) res.setHeader("Retry-After", "30");
    if (r.status === 200) {
      if (cache.size > 500) cache.clear();
      cache.set(key, { until: Date.now() + CACHE_MS, body: r.body });
    }
    return sendJson(res, r.status, r.body);
  } catch (e) {
    // shortMessage leaves out the RPC address, which carries our provider key.
    console.error("token compare:", e?.shortMessage ?? e?.name ?? "error");
    res.setHeader("Retry-After", "30");
    return sendJson(res, 503, { error: "source_unavailable", message: "Couldn't read Robinhood Chain right now. Try again in a moment." });
  }
}
