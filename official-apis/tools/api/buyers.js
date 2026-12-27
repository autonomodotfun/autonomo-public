// Official Autonomo API: Buyers & Sellers. Who is buying and who is selling a token on Robinhood Chain.
//
// GET /v1/buyers/<token address>?window=1h|24h|7d   (24h when left out; header: x-api-key: <TOOLS_API_KEY>)
//
// Read from the Smart Money index (SM_DATABASE_URL), which records the trades on Uniswap v4 and the launchpad's curves with
// the wallet that really made each (coverage says how much of the token's trading that is): how many wallets are buying and selling, the net amount in dollars, ETH and tokens, the biggest buyers and
// sellers, what the wallets its launch let in early are doing, what its first-hour buyers did since, and how much of the
// volume has no wallet behind it. One read of the chain adds what the buyers hold now, so tokens moved away without a
// sale show. The work is in _smbuyers.js.
//
// Charged only when it answers: a bad address, window or chain is a 400, a token the index never saw trade a 404 (one
// paired with something the index doesn't read says which, `pair_not_read`), and a 503 when the index isn't set up,
// hasn't started, or is more than 30 minutes behind the chain (with `indexed_to`).

import { isAddress } from "viem";
import { authorized, sendJson } from "./_lib.js";
import { buyersAndSellers, DEFAULT_WINDOW, WINDOWS } from "./_smbuyers.js";
import { smDb } from "./_smstore.js";

const CACHE_MS = 30_000;
const cache = new Map(); // "token|window" -> { until, body }

export default async function handler(req, res) {
  if (req.method !== "GET") return sendJson(res, 405, { error: "method_not_allowed" });
  if (!authorized(req)) return sendJson(res, 401, { error: "unauthorized" });
  const token = String(req.query.token ?? "").trim().toLowerCase();
  if (!isAddress(token)) return sendJson(res, 400, { error: "bad_token", message: "Pass a token's contract address: /v1/buyers/0x…" });
  const window = String(req.query.window ?? DEFAULT_WINDOW).trim().toLowerCase();
  if (!Object.hasOwn(WINDOWS, window)) return sendJson(res, 400, { error: "bad_window", message: `window must be one of ${Object.keys(WINDOWS).join(", ")}.` });
  const chain = String(req.query.chain ?? "robinhood").trim().toLowerCase();
  if (chain !== "robinhood") return sendJson(res, 400, { error: "bad_chain", message: "Buyers & Sellers reads Robinhood Chain only." });
  const db = smDb();
  if (!db) return sendJson(res, 503, { error: "not_configured", message: "Buyers & Sellers isn't set up yet." });

  const key = `${token}|${window}`;
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return sendJson(res, 200, hit.body);
  try {
    const { status, body } = await buyersAndSellers(db, token, { window });
    if (status === 200) {
      if (cache.size > 2_000) cache.clear();
      cache.set(key, { until: Date.now() + CACHE_MS, body });
    } else if (status === 503) res.setHeader("Retry-After", "300");
    return sendJson(res, status, body);
  } catch (e) {
    console.error("buyers and sellers failed:", e?.shortMessage ?? e?.name ?? "error");
    res.setHeader("Retry-After", "30");
    return sendJson(res, 503, { error: "upstream_unavailable", message: "The Smart Money index couldn't be read. Try again shortly." });
  }
}
