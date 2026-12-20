// Official Autonomo API: Address Profile. What an address is, before an agent pays it, approves it or trusts it.
//
// GET /v1/address/<address>?chain=robinhood|base   (header: x-api-key: <TOOLS_API_KEY>)
//
// The kind of address (wallet, EIP-7702 smart wallet with the contract it delegates to, or contract), and for a
// contract: verified or not, creator and age, proxy and implementation, Safe (version, threshold, owners, modules),
// token (standard, symbol, supply, holders), plus activity, the roles Autonomo knows it by and plain warnings. On
// Robinhood Chain, the owner or a key of an Upoch agent also gets an `upoch` block (_upoch.js). The
// work is in _profile.js. Left out, the chain is Robinhood Chain; there is no fallback to Base, since every address
// exists on both chains.
//
// Charged only when it answers: a malformed address or chain is a 400, a chain that can't be read a 503 with
// Retry-After. Every well-formed address has a profile, even one that has never been used.

import { authorized, badChain, chainOf, sendJson } from "./_lib.js";
import { profileOf } from "./_profile.js";

export default async function handler(req, res) {
  if (!authorized(req)) return sendJson(res, 401, { error: "unauthorized" });
  const address = String(req.query.address ?? "").trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return sendJson(res, 400, { error: "bad_address", message: "Pass an address: /v1/address/0x… (40 hex characters)." });
  const chain = chainOf(req.query);
  if (!chain) return sendJson(res, 400, badChain);
  try {
    return sendJson(res, 200, await profileOf(address.toLowerCase(), chain));
  } catch (e) {
    // shortMessage leaves out the RPC address, which carries our provider key.
    console.error("address profile:", e?.shortMessage ?? e?.name ?? "error");
    res.setHeader("Retry-After", "30");
    return sendJson(res, 503, { error: "chain_unavailable", message: `Couldn't read ${chain.name} right now. Try again in a moment.` });
  }
}
