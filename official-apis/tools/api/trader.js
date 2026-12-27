// Official Autonomo API: Trader Profile. One wallet's trading record on Robinhood Chain.
//
// GET /v1/trader/<wallet address>?sort=recent   (header: x-api-key: <TOOLS_API_KEY>)
//
// sort: which 20 positions come first, recent (the newest trade, the default) or size (the most dollars bought or sold).
//
// Read from the Smart Money index (SM_DATABASE_URL), which records every trade on the chain with the wallet that really
// made it: the tokens the wallet traded since the index started (at most 30 days), what it paid and got back in dollars
// and ETH, what it realized at average cost, its closed and open positions, how long it held, and its last 20 trades.
// The work is in _smprofile.js. Gains leave out tokens whose launch exempted the wallet from its anti-snipe tax, and a
// wallet two launches or more chose to exempt is labelled launch_insider; other labels come later.
//
// Charged only when it answers: a bad address is a 400, and a 503 when the index isn't set up, hasn't started, or is
// more than 30 minutes behind the chain (with `indexed_to`), so old data is never sold as current.

import { isAddress } from "viem";
import { authorized, sendJson } from "./_lib.js";
import { SORTS, traderProfile } from "./_smprofile.js";
import { smDb } from "./_smstore.js";

const CACHE_MS = 30_000;
const cache = new Map(); // wallet and sort -> { until, body }

export default async function handler(req, res) {
  if (req.method !== "GET") return sendJson(res, 405, { error: "method_not_allowed" });
  if (!authorized(req)) return sendJson(res, 401, { error: "unauthorized" });
  const wallet = String(req.query.wallet ?? "").trim().toLowerCase();
  if (!isAddress(wallet)) return sendJson(res, 400, { error: "bad_wallet", message: "Pass a wallet address: /v1/trader/0x…" });
  const chain = String(req.query.chain ?? "robinhood").trim().toLowerCase();
  if (chain !== "robinhood") return sendJson(res, 400, { error: "bad_chain", message: "Trader Profile reads Robinhood Chain only." });
  const sort = String(req.query.sort ?? "").trim().toLowerCase() || "recent";
  if (!Object.hasOwn(SORTS, sort)) return sendJson(res, 400, { error: "bad_sort", message: "sort is recent (the default) or size." });
  const db = smDb();
  if (!db) return sendJson(res, 503, { error: "not_configured", message: "Trader Profile isn't set up yet." });

  const key = `${wallet}:${sort}`;
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return sendJson(res, 200, hit.body);
  try {
    const { status, body } = await traderProfile(db, wallet, { sort });
    if (status === 200) {
      if (cache.size > 2_000) cache.clear();
      cache.set(key, { until: Date.now() + CACHE_MS, body });
    } else res.setHeader("Retry-After", "300");
    return sendJson(res, status, body);
  } catch (e) {
    console.error("trader profile failed:", e?.shortMessage ?? e?.name ?? "error");
    res.setHeader("Retry-After", "30");
    return sendJson(res, 503, { error: "upstream_unavailable", message: "The Smart Money index couldn't be read. Try again shortly." });
  }
}
