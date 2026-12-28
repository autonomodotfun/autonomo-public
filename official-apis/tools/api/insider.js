// Official Autonomo API: Insider Check. Who really controls a token's launch, and what else they launched.
//
// GET /v1/insider/<token address>?depth=full   (header: x-api-key: <TOOLS_API_KEY>)
//
// Holders & Bundles says which top holders share a first funder, and the Dev Wallet Tracker follows the creator's own
// wallet. Both miss an operator who funds every wallet through an exchange and burns the visible buy. This check
// reads what such an operator can't hide (the work is in _insider.js):
//   1. the wallets the launch transaction itself exempted from the anti-snipe tax, beyond its own plumbing: proof
//   2. the blocks right after the launch where several wallets bought together, with their positions and gas price
//   3. the address the creator, the exempted and the bundled wallets all send ETH to
//   4. other launches that exempted the same wallets, or whose creators pay the same address
//   5. the wallets that five or more others sent the token to, and how many tokens this creator launched
//   ?depth=full adds 6. twins: wallets that claim creator fees and sweep to a bridge at the same moments
// and ends on two answers, each "proven", "probable", "possible" or "none_found": does the launcher control other wallets
// (`control`), and has it launched before (`serial`). Every reason comes with the addresses behind it.
//
// Robinhood Chain's launchpad only. The creator's launches come from the launchpads' events (the chain's RPC, as in Dev Wallet
// Tracker), everything else from the Blockscout PRO API (BLOCKSCOUT_KEY): about 40 to 110
// requests a call, up to about 150 with depth=full, so it is slower and dearer than the other checks, and cached for
// ten minutes. It needs the 60 second limit in vercel.json. A step that would start too late is left out and named
// in `checks.incomplete`, so the answer always says what it didn't read.
//
// Charged only when it answers: a bad address is a 400, a token with no launch on the launchpad a 404, and a 503
// when the key is missing or the launch itself can't be read. It states facts, never advice.

import { launchesBy } from "./dev.js";
import { addressKinds, authorized, CHAINS, hasBlockscout, rh, sendJson } from "./_lib.js";
import { blockscoutReads, insiderCheck } from "./_insider.js";

export const DONE_BY_MS = 48_000; // the function may run 60 seconds; the gateway must wait as long
const CACHE_MS = 10 * 60_000;
const cache = new Map(); // token:depth -> { until, status, body }
const pending = new Map(); // the same key -> the read under way, so callers at the same moment share one

export default async function handler(req, res) {
  if (req.method !== "GET") return sendJson(res, 405, { error: "method_not_allowed" });
  if (!authorized(req)) return sendJson(res, 401, { error: "unauthorized" });
  const token = String(req.query.token ?? "").trim().toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(token)) return sendJson(res, 400, { error: "bad_token", message: "token must be a 0x address." });
  const chain = String(req.query.chain ?? "robinhood").trim().toLowerCase();
  if (chain !== "robinhood") return sendJson(res, 400, { error: "bad_chain", message: "Insider Check reads Robinhood Chain's launchpad only." });
  const depth = String(req.query.depth ?? "basic").trim().toLowerCase();
  if (depth !== "basic" && depth !== "full") return sendJson(res, 400, { error: "bad_depth", message: "depth can be basic (the default) or full." });
  if (!hasBlockscout()) return sendJson(res, 503, { error: "not_configured", message: "Insider Check isn't set up yet." });

  const key = `${token}:${depth}`;
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return sendJson(res, hit.status, hit.body);

  let run = pending.get(key);
  if (!run) {
    run = insiderCheck(token, {
      io: { ...blockscoutReads(CHAINS.robinhood), launchesBy: async (wallet) => launchesBy(wallet, await rh.getBlockNumber()) },
      kindsOf: addressKinds,
      chain: CHAINS.robinhood,
      full: depth === "full",
      deadline: Date.now() + DONE_BY_MS,
    }).finally(() => pending.delete(key));
    pending.set(key, run);
  }
  try {
    const out = await run;
    // An answer with steps left out isn't kept: the next call may read them.
    if (out.status === 404 || (out.status === 200 && !out.body.checks.incomplete.length)) cache.set(key, { until: Date.now() + CACHE_MS, ...out });
    return sendJson(res, out.status, out.body);
  } catch {
    res.setHeader("Retry-After", "30");
    return sendJson(res, 503, { error: "upstream_unavailable", message: "The launch couldn't be read. Try again shortly." });
  }
}
