// Official Autonomo API: Macro Brief. The U.S. numbers a trading agent checks before it sizes a position: inflation, the
// job market and the Treasury yield curve, each with its period and the agency it came from.
//
// GET /v1/macro      (header: x-api-key: <TOOLS_API_KEY>)
//
// The work is in api/_macro.js. Read at most once an hour, shared by every caller; when an agency can't be read, the last
// good answer is given for up to a day, marked `stale`. The BLS notice its terms require is in every answer (`notices`).
//
// Charged only when it answers: with neither a fresh nor a stale answer for both agencies, a 503 with Retry-After.

import { authorized, sendJson } from "./_lib.js";
import { BLS_NOTICE, readBls, readTreasury } from "./_macro.js";

const FRESH_MS = 60 * 60_000;
const STALE_MS = 24 * 3_600_000;
let kept = { bls: null, treasury: null }; // each { at, value }
let pending = null;
let lastTry = 0;
const RETRY_MS = 5 * 60_000; // after a failed read, the agencies aren't asked again for 5 minutes (BLS counts queries a day)

const SOURCES = [
  { name: "U.S. Bureau of Labor Statistics, Public Data API", url: "https://www.bls.gov/developers/", series: ["CUUR0000SA0", "CUUR0000SA0L1E", "CUSR0000SA0", "LNS14000000", "CES0000000001"] },
  { name: "U.S. Department of the Treasury, Daily Treasury Par Yield Curve Rates", url: "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve" },
];

async function refresh() {
  const now = Date.now();
  const [bls, treasury] = await Promise.allSettled([readBls(now), readTreasury(now)]);
  if (bls.status === "fulfilled") kept.bls = { at: now, value: bls.value };
  else console.error("macro bls:", bls.reason?.message);
  if (treasury.status === "fulfilled") kept.treasury = { at: now, value: treasury.value };
  else console.error("macro treasury:", treasury.reason?.message);
}

/** The answer from what is kept, or null when one of the two is missing or older than a day. Pure but for the clock. */
export function macroAnswer(state, nowMs) {
  const { bls, treasury } = state;
  if (!bls || !treasury || nowMs - bls.at > STALE_MS || nowMs - treasury.at > STALE_MS) return null;
  const stale = nowMs - bls.at > FRESH_MS || nowMs - treasury.at > FRESH_MS;
  return {
    inflation: bls.value.inflation,
    labor: bls.value.labor,
    rates: treasury.value,
    readAt: { bls: new Date(bls.at).toISOString(), treasury: new Date(treasury.at).toISOString() },
    stale,
    notices: [BLS_NOTICE, "Numbers as the agencies published them. Neither agency endorses this service."],
    sources: SOURCES,
  };
}

export default async function handler(req, res) {
  if (!authorized(req)) return sendJson(res, 401, { error: "unauthorized" });
  const now = Date.now();
  const fresh = kept.bls && kept.treasury && now - kept.bls.at < FRESH_MS && now - kept.treasury.at < FRESH_MS;
  if (!fresh && (pending || now - lastTry >= RETRY_MS)) {
    if (!pending) {
      lastTry = now;
      pending = refresh().finally(() => (pending = null));
    }
    await pending;
  }
  const body = macroAnswer(kept, Date.now());
  if (!body) {
    res.setHeader("Retry-After", "300");
    return sendJson(res, 503, { error: "source_unavailable", message: "Couldn't read the BLS or the Treasury right now. Try again in a few minutes." });
  }
  return sendJson(res, 200, body);
}

/** For tests. */
export function setMacroForTest(state) {
  kept = state ?? { bls: null, treasury: null };
  lastTry = 0;
}
