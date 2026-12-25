// Official Autonomo API: Key Exposure. Is a wallet's public key already visible on a chain, and what made it visible.
//
// GET /v1/exposure/<address>     (header: x-api-key: <TOOLS_API_KEY>)
//
// An address hides its public key until the wallet signs something that lands on a chain. Receiving doesn't reveal it.
// The reads and what counts as a trace are in api/_exposure.js. `verdict`:
//
//   visible           a signature of this key is public; the trace is listed. For a Safe: enough of its owners' keys
//   below_threshold   a Safe that has executed and signed nothing yet: fewer visible owners than it needs to move money
//   no_trace_found    nothing on the chains read. Not "hidden" and not "safe": see `limits`
//   not_a_wallet      a contract without readable owners: it has no key of its own
//   unknown           nothing found, but not everything could be read; or a Safe whose own transactions carry signatures
//                     that aren't matched to its owners
//
// A visible key isn't a stolen one, and the answer never says a wallet is safe or at risk. Charged only when it answers:
// a malformed address is a 400; Robinhood Chain and Base both unreadable is a 503.

import { authorized, hasBlockscout, sendJson } from "./_lib.js";
import { EXPOSURE_CHAINS, exposureOf } from "./_exposure.js";

const CACHE_MS = 5 * 60_000;
const cache = new Map();

export const LIMITS = [
  "Only the chains listed in chainsRead are covered. The same address on BNB Chain, Avalanche or another chain isn't.",
  "A signature given off chain, such as a login or an order, also reveals the key to whoever received it, and leaves no trace here.",
  "Signed payments are looked up in USDG on Robinhood Chain and in USDC on Base, Ethereum, Arbitrum One and Polygon, not in other tokens or on the other chains.",
  "A visible public key isn't a leaked private key. This isn't a security audit of the wallet.",
];

const HOW = {
  sent_transactions: (e, name) => e.orDelegations ? `it signed ${e.count === 1 ? "a transaction or delegation" : `${e.count} transactions or delegations`} on ${name}` : `it sent ${e.count === 1 ? "a transaction" : `${e.count} transactions`} on ${name}`,
  signed_delegation: (_, name) => `it signed a delegation on ${name}`,
  signed_payment: (e, name) => `it signed a ${e.token} payment on ${name}`,
  signed_permit: (e, name) => `it signed a ${e.token} permit on ${name}`,
};
const nameOf = (key) => EXPOSURE_CHAINS.find((c) => c.key === key)?.name ?? key;

/** One or two sentences. Never says "safe", "hidden" or "at risk". Pure. */
export function summaryOf(r) {
  if (r.kind === "multisig") {
    const of = `${r.visibleOwners} of its ${r.ownerCount} owners' public keys ${r.visibleOwners === 1 ? "is" : "are"} visible`;
    const need = `it takes ${r.threshold} to move money`;
    const where = r.alsoOn?.length ? ` This is the one on ${nameOf(r.chain)}; the same address is a contract on ${r.alsoOn.map(nameOf).join(", ")} too, not checked.` : "";
    if (r.verdict === "visible") return `A Safe: at least ${of}, and ${need}.${where}`;
    if (r.verdict === "below_threshold") return `A Safe: ${of}, and ${need}.${where}`;
    if (r.executed > 0) return `A Safe: at least ${of}, and ${need}. It has executed ${r.executed === 1 ? "a transaction" : `${r.executed} transactions`}, which made public the signatures of the owners who approved, so more of them may be visible.${where}`;
    if (r.evidence.length) return `A Safe: at least ${of}, and ${need}. It signed a ${r.evidence[0].token} ${r.evidence[0].how === "signed_permit" ? "permit" : "payment"}, which made public the signatures of the owners who approved, so more of them may be visible.${where}`;
    return `A Safe: ${of} so far, and ${need}. Not every owner could be checked.${where}`;
  }
  if (r.kind === "contract") return r.ownersUnread ? "A contract, whose owners couldn't be read. A contract has no key of its own." : "A contract: it has no key of its own. Who controls it isn't checked here.";
  if (r.verdict === "visible") {
    const only = r.evidence.every((e) => e.how === "signed_payment" || e.how === "signed_permit");
    const first = r.evidence[0];
    const more = r.evidence.length > 1 ? `, and ${r.evidence.length - 1} more ${r.evidence.length === 2 ? "trace" : "traces"}` : "";
    return `Its public key is visible: ${HOW[first.how](first, nameOf(first.chain))}${more}.${only ? " It never sent a transaction itself on the chains read, so its transaction count alone would miss this." : ""}`;
  }
  if (r.verdict === "no_trace_found") return "No trace of its public key on the chains read. That doesn't prove it was never revealed.";
  return "Nothing found so far, but not everything could be read. Try again in a minute.";
}

export default async function handler(req, res) {
  if (!authorized(req)) return sendJson(res, 401, { error: "unauthorized" });
  const address = String(req.query.address ?? "").trim().toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(address)) return sendJson(res, 400, { error: "bad_address", message: "Pass an address: /v1/exposure/0x… (40 hex characters)." });
  if (!hasBlockscout()) return sendJson(res, 503, { error: "not_configured", message: "This API isn't set up on this server yet." });
  const hit = cache.get(address);
  if (hit && Date.now() - hit.at < CACHE_MS) return sendJson(res, 200, hit.body);
  try {
    const { traces, ownersUnread, ...found } = await exposureOf(address);
    const body = {
      address,
      summary: summaryOf({ ...found, ownersUnread }),
      ...found,
      chainsRead: traces.filter((t) => !t.unread).map((t) => t.chain.key),
      chainsIncomplete: traces.filter((t) => !t.complete).map((t) => t.chain.key),
      limits: LIMITS,
      readAt: new Date().toISOString(),
    };
    // An answer with a read missing is asked afresh next time.
    if (found.verdict !== "unknown" && !ownersUnread && !body.chainsIncomplete.length) {
      if (cache.size > 2000) cache.clear();
      cache.set(address, { at: Date.now(), body });
    }
    return sendJson(res, 200, body);
  } catch (e) {
    console.error("key exposure:", e?.name ?? "error");
    res.setHeader("Retry-After", "60");
    return sendJson(res, 503, { error: "chain_unavailable", message: "Couldn't read the chains right now. Try again in a minute." });
  }
}
