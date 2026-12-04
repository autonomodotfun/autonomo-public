// Official Autonomo API: Tx Preview. What unsigned calls would do if they were sent now.
//
// POST /v1/preview   { "chain": "robinhood" | "base", "from": "0x…", "calls": [{ "to", "data", "value" }] }
// GET  /v1/preview?request=<the same JSON, base64url or URL-encoded>      (header: x-api-key: <TOOLS_API_KEY>)
//
// 1 to 3 calls, in order on the same state, stopping at the first that reverts. Never a key, a signature or a signed
// transaction, and nothing is sent. The GET is for clients that only send GETs. The work is in _preview.js; the answer
// is facts, never a suggestion.
//
// Charged only when it answers: a bad input is a 400 before any read; calls over the gas cap a 422 `cannot_simulate`; a
// simulator that can't run or takes over 5 seconds a 503 with Retry-After. A call that reverts is an answer. Nothing is
// kept: each request is its own simulation.

import { authorized, chainNotReady, chainReady, sendJson } from "./_lib.js";
import { CannotSimulate, parseRequest, preview, requestFromQuery } from "./_preview.js";

/** The request's JSON, from the body of a POST or the `request` of a GET. Null when there's none that reads as JSON. */
export function inputOf(req) {
  if (req.method === "GET") return requestFromQuery(req.query?.request);
  try {
    const body = req.body; // Vercel reads it here, and throws on broken JSON
    if (body && typeof body === "object" && !Buffer.isBuffer(body)) return body;
    return body ? JSON.parse(Buffer.isBuffer(body) ? body.toString("utf8") : String(body)) : null;
  } catch {
    return null;
  }
}

export default async function handler(req, res) {
  if (!authorized(req)) return sendJson(res, 401, { error: "unauthorized" });
  if (req.method !== "POST" && req.method !== "GET") {
    res.setHeader("Allow", "GET, POST");
    return sendJson(res, 405, { error: "method_not_allowed", message: "POST the request as JSON, or GET /v1/preview?request=…" });
  }
  const input = inputOf(req);
  if (!input) return sendJson(res, 400, { error: "bad_request", message: 'Pass { "chain", "from", "calls": [{ "to", "data", "value" }] }: as the JSON body of a POST (content-type: application/json), or base64url in ?request= of a GET.' });
  const asked = parseRequest(input);
  if (asked.error) return sendJson(res, 400, asked);
  if (!chainReady(asked.chain)) return sendJson(res, 503, chainNotReady);

  const later = (error, message) => {
    res.setHeader("Retry-After", "30");
    return sendJson(res, 503, { error, message });
  };
  try {
    return sendJson(res, 200, await preview(asked));
  } catch (e) {
    if (e instanceof CannotSimulate) return e.retry ? later("cannot_simulate", `${e.message} Nothing was charged.`) : sendJson(res, 422, { error: "cannot_simulate", message: `${e.message} Nothing was charged.` });
    // shortMessage leaves out the RPC address, which carries our provider key, and the calls themselves.
    console.error("tx preview:", e?.shortMessage ?? e?.name ?? "error");
    return later("simulator_unavailable", `Couldn't simulate on ${asked.chain.name} right now. Try again in a moment.`);
  }
}
