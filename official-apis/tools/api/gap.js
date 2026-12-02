// Official Autonomo API: Stock Token Gap. How far a Stock Token's pool price is from its reference price.
//
// GET /v1/gap/<token address>?explain=1     (header: x-api-key: <TOOLS_API_KEY>)
// GET /v1/gap?symbol=AAPL
//
// Robinhood's Stock Tokens on Robinhood Chain only, from Robinhood's own list. A symbol is looked up in that list and
// nowhere else: searching by symbol finds impostors. The work is in _gap.js; the answer is facts, never a suggestion.
//
// Charged only when it answers: a bad input is a 400 and an unlisted token a 404 `not_listed`, both before any read; no
// pool is a 404 `no_pool`; a source that can't be read is a 503 with Retry-After.
//
// STOCK_REFERENCE_MODE=address leaves out the feed's value and Robinhood's quote, and keeps the gap, the state, the
// pool price and the feed's address. Anything else is the default, "value".

import { authorized, sendJson } from "./_lib.js";
import { gapFor } from "./_gap.js";
import { stockTokens } from "./_stocks.js";

const LIVE_MS = 15_000;
const REST_MS = 5 * 60_000;
const cache = new Map(); // token:mode:explain -> { until, body }
const pending = new Map(); // the same key -> the read under way, so callers at the same moment share one

const referenceMode = () => (String(process.env.STOCK_REFERENCE_MODE ?? "").trim().toLowerCase() === "address" ? "address" : "value");

export default async function handler(req, res) {
  if (!authorized(req)) return sendJson(res, 401, { error: "unauthorized" });
  const token = String(req.query.token ?? "").trim().toLowerCase();
  const symbol = String(req.query.symbol ?? "").trim().replace(/^\$/, "").toUpperCase();
  const chain = String(req.query.chain ?? "").trim().toLowerCase();
  if (chain && !["robinhood", "robinhood-chain", "4663"].includes(chain)) return sendJson(res, 400, { error: "bad_chain", message: "Stock Tokens are on Robinhood Chain only." });
  if (token && !/^0x[0-9a-f]{40}$/.test(token)) return sendJson(res, 400, { error: "bad_token", message: "Pass a token address, /v1/gap/0x…, or a symbol, /v1/gap?symbol=AAPL." });
  if (!token && !/^[A-Z0-9.]{1,12}$/.test(symbol)) return sendJson(res, 400, { error: "bad_symbol", message: "Pass a token address, /v1/gap/0x…, or a symbol, /v1/gap?symbol=AAPL." });

  const unavailable = (message) => {
    res.setHeader("Retry-After", "30");
    return sendJson(res, 503, { error: "source_unavailable", message });
  };
  const list = await stockTokens();
  if (!list) return unavailable("Couldn't read Robinhood's list of Stock Tokens right now. Try again in a moment.");
  const stock = token ? list.byAddress.get(token) : list.bySymbol.get(symbol);
  if (!stock) return sendJson(res, 404, { error: "not_listed", message: `${token || symbol} isn't on Robinhood's list of Stock Tokens.` });

  const mode = referenceMode();
  const explain = String(req.query.explain ?? "") === "1";
  const key = `${stock.address}:${mode}:${explain}`;
  const hit = cache.get(key);
  if (hit && Date.now() < hit.until) return sendJson(res, 200, hit.body);
  try {
    if (!pending.has(key)) pending.set(key, gapFor(stock, { mode, explain }).finally(() => pending.delete(key)));
    const result = await pending.get(key);
    if (result.status === 503) return unavailable(result.body.message);
    if (result.status === 200) {
      if (cache.size > 2000) cache.clear();
      cache.set(key, { until: Date.now() + (result.body.state === "live" ? LIVE_MS : REST_MS), body: result.body });
    }
    return sendJson(res, result.status, result.body);
  } catch (e) {
    // shortMessage leaves out the RPC address, which carries our provider key.
    console.error("stock token gap:", e?.shortMessage ?? e?.name ?? "error");
    return unavailable("Couldn't read Robinhood Chain right now. Try again in a moment.");
  }
}
