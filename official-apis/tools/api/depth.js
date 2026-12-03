// Official Autonomo API: Pool Depth. What a buy or a sell of a given size would really cost.
//
// GET /v1/depth/<token>?sizes=100,500,1000,5000     (header: x-api-key: <TOOLS_API_KEY>)
//
// Robinhood Chain only. `sizes` are dollars, up to 6 of them, each from 10 to 50,000. The work is in _depth.js; the
// answer is facts, never a suggestion.
//
// Charged only when it answers: a bad input is a 400 before any read; no token is a 404 `not_found`, no pool to quote a
// 404 `no_pool`; a source that can't be read is a 503 with Retry-After. A token that can't be sold is an answer.

import { authorized, sendJson } from "./_lib.js";
import { DEFAULT_SIZES, depthFor, MAX_SIZES, MAX_USD, MIN_USD, NOT_TOKENS } from "./_depth.js";

const DEPTH_MS = 30_000;
const cache = new Map(); // token:sizes -> { until, body }
const pending = new Map(); // the same key -> the read under way, so callers at the same moment share one

/** The sizes asked for, in order and without repeats, or null when they aren't valid. */
export function sizesOf(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return DEFAULT_SIZES;
  const parts = text.split(",").map((s) => s.trim());
  if (parts.length > MAX_SIZES || parts.some((s) => !/^\d{1,6}(\.\d{1,2})?$/.test(s))) return null;
  const sizes = [...new Set(parts.map(Number))].sort((a, b) => a - b);
  return sizes.every((n) => n >= MIN_USD && n <= MAX_USD) ? sizes : null;
}

export default async function handler(req, res) {
  if (!authorized(req)) return sendJson(res, 401, { error: "unauthorized" });
  const token = String(req.query.token ?? "").trim().toLowerCase();
  const chain = String(req.query.chain ?? "").trim().toLowerCase();
  if (chain && !["robinhood", "robinhood-chain", "4663"].includes(chain)) return sendJson(res, 400, { error: "bad_chain", message: "Pool Depth reads Robinhood Chain only." });
  if (!/^0x[0-9a-f]{40}$/.test(token)) return sendJson(res, 400, { error: "bad_token", message: "Pass a token contract address: /v1/depth/0x…" });
  if (NOT_TOKENS.has(token)) return sendJson(res, 400, { error: "bad_token", message: "USDG, WETH and ETH are what sizes are paid in. Pass the token they're traded for." });
  const sizes = sizesOf(req.query.sizes);
  if (!sizes) return sendJson(res, 400, { error: "bad_sizes", message: `sizes are dollars, up to ${MAX_SIZES}, each from ${MIN_USD} to ${MAX_USD}: sizes=100,500,1000.` });

  const unavailable = (message) => {
    res.setHeader("Retry-After", "30");
    return sendJson(res, 503, { error: "source_unavailable", message });
  };
  const key = `${token}:${sizes.join(",")}`;
  const hit = cache.get(key);
  if (hit && Date.now() < hit.until) return sendJson(res, 200, hit.body);
  try {
    if (!pending.has(key)) pending.set(key, depthFor(token, sizes).finally(() => pending.delete(key)));
    const result = await pending.get(key);
    if (result.status === 503) return unavailable(result.body.message);
    if (result.status === 200) {
      if (cache.size > 2000) cache.clear();
      cache.set(key, { until: Date.now() + DEPTH_MS, body: result.body });
    }
    return sendJson(res, result.status, result.body);
  } catch (e) {
    // shortMessage leaves out the RPC address, which carries our provider key.
    console.error("pool depth:", e?.shortMessage ?? e?.name ?? "error");
    return unavailable("Couldn't read Robinhood Chain right now. Try again in a moment.");
  }
}
