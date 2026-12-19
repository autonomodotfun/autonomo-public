// Official Autonomo API: Public Data. One door to public U.S. government data, as each agency publishes it: lightly
// shaped, cached, with the source and any notice the agency requires in every answer.
//
// GET /v1/data/sec?ticker=AAPL&what=filings|figures     a company's newest filings, or its key figures (SEC EDGAR)
// GET /v1/data/ofac?address=0x…                          whether OFAC's sanctions list names an EVM address
// GET /v1/data/bls?series=CUUR0000SA0,LNS14000000        up to 5 BLS series, monthly, this year and the last
// GET /v1/data/treasury                                  the Treasury par yield curve, the newest days first
// (header: x-api-key: <TOOLS_API_KEY>)
//
// Only sources whose terms allow reuse: federal agencies' own publications. What each one asks is kept here:
//   SEC      a User-Agent naming us (SEC_USER_AGENT), under 10 requests a second (api/_sec.js paces and caches)
//   OFAC     nothing but care: its address listings aren't exhaustive, so the answer never says "clean"
//   BLS      its sentence in every answer, no logo, and a daily number of queries: answers are kept 6 hours per series
//            and the queries of a day are counted (BLS_DAILY_MAX), so callers can't use up the allowance
//   Treasury named as the source, never as endorsing us
// Nothing from FRED, FINRA, exchanges or data vendors goes through here: their terms restrict resale.
//
// Charged only when it answers: bad input is a 400, an unknown ticker a 404, a source that can't be read a 503.

import { authorized, sendJson } from "./_lib.js";
import { BLS_NOTICE, fetchBls, fetchCurves } from "./_macro.js";
import { listedAs, sanctionsList } from "./_sanctions.js";
import { companyFacts, companyFor, figuresNoteOf, filingsSummary, fundamentals, removalsFor, secReady, submissions } from "./_sec.js";

const SOURCES = {
  sec: { name: "SEC EDGAR (U.S. Securities and Exchange Commission)", url: "https://www.sec.gov/edgar/search/" },
  ofac: { name: "OFAC Specially Designated Nationals list (U.S. Treasury)", url: "https://sanctionslist.ofac.treas.gov/Home/static/sdn.html" },
  bls: { name: "U.S. Bureau of Labor Statistics, Public Data API", url: "https://www.bls.gov/developers/" },
  treasury: { name: "U.S. Department of the Treasury, Daily Treasury Par Yield Curve Rates", url: "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve" },
};
const NO_ENDORSEMENT = "Data as the agency published it. The agency doesn't endorse this service.";
const OFAC_NOTE = "OFAC says its digital currency address listings are not likely to be exhaustive. Not listed is not a clearance.";

const bad = (error, message) => ({ status: 400, body: { error, message } });
const down = (message, error = "source_unavailable") => ({ status: 503, body: { error, message } });

// ---------------------------------------------------------------- SEC

async function sec(q) {
  const ticker = String(q.ticker ?? "").trim().toUpperCase();
  const what = String(q.what ?? "filings").trim().toLowerCase();
  if (!/^[A-Z0-9.-]{1,10}$/.test(ticker)) return bad("bad_ticker", "Pass a ticker: /v1/data/sec?ticker=AAPL");
  if (what !== "filings" && what !== "figures") return bad("bad_what", "what can be filings (the default) or figures.");
  if (!secReady()) return down("The SEC source isn't set up on this server yet.", "not_configured");
  const company = await companyFor(ticker);
  if (!company) return { status: 404, body: { error: "not_found", message: `No SEC filer has the ticker ${ticker}.` } };
  const head = { source: "sec", ticker, company: { name: company.title, cik: company.cik } };
  if (what === "figures") {
    const figures = fundamentals(await companyFacts(company.cik));
    return { status: 200, body: { ...head, what, figures, note: figuresNoteOf(figures, null) } };
  }
  const sub = await submissions(company.cik);
  if (!sub) return { status: 404, body: { error: "not_found", message: `The SEC has no filings for ${ticker}.` } };
  const now = Date.now();
  const f = filingsSummary(sub, now, { limit: 20, removals: await removalsFor(sub, now) });
  return { status: 200, body: { ...head, what, latestAnnual: f.latestAnnual, latestQuarterly: f.latestQuarterly, flags: f.flags, filings: f.recent } };
}

// ---------------------------------------------------------------- OFAC

async function ofac(q) {
  const address = String(q.address ?? "").trim().toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(address)) return bad("bad_address", "Pass an EVM address: /v1/data/ofac?address=0x…");
  const list = await sanctionsList();
  if (!list) return down("Couldn't read OFAC's sanctions list right now. Try again in a minute.");
  const entries = listedAs(list, address);
  return { status: 200, body: { source: "ofac", address, listed: entries.length > 0, entries, list: { readAt: list.readAt, publishedAt: list.lastModified, stale: list.stale, evmAddressesOnList: list.byAddress.size }, note: OFAC_NOTE } };
}

// ---------------------------------------------------------------- BLS

const BLS_KEEP_MS = 6 * 3_600_000;
const blsKept = new Map(); // series -> { at, points }
let blsDay = { day: "", queries: 0 };
const blsDailyMax = () => Number(process.env.BLS_DAILY_MAX) || (process.env.BLS_API_KEY?.trim() ? 400 : 20); // BLS allows 500 with a key, 25 without

async function bls(q, now) {
  const ids = [...new Set(String(q.series ?? "").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean))];
  if (!ids.length || ids.length > 5 || !ids.every((id) => /^[A-Z0-9_#-]{6,24}$/.test(id))) return bad("bad_series", "Pass 1 to 5 BLS series ids: /v1/data/bls?series=CUUR0000SA0,LNS14000000");
  const missing = ids.filter((id) => !(blsKept.get(id) && now - blsKept.get(id).at < BLS_KEEP_MS));
  if (missing.length) {
    const day = new Date(now).toISOString().slice(0, 10);
    if (blsDay.day !== day) blsDay = { day, queries: 0 };
    if (blsDay.queries >= blsDailyMax()) return down("Today's allowance of BLS queries is used up. Series already read today still answer; try the others tomorrow.", "daily_limit");
    blsDay.queries++;
    const got = await fetchBls(missing, now);
    if (blsKept.size > 2000) blsKept.clear();
    // A series BLS doesn't know comes back empty: kept too, so asking for it again costs no query.
    for (const id of missing) blsKept.set(id, { at: now, points: got.get(id) ?? [] });
  }
  const series = ids.map((id) => {
    const points = blsKept.get(id).points;
    return { id, found: points.length > 0, points: points.map((p) => ({ period: `${p.year}-${String(p.month).padStart(2, "0")}`, value: p.value, preliminary: p.preliminary })) };
  });
  if (!series.some((s) => s.found)) return { status: 404, body: { error: "not_found", message: "BLS has no monthly data for these series ids in the last two years." } };
  return { status: 200, body: { source: "bls", series, note: "Monthly values, newest first, this year and the last." } };
}

// ---------------------------------------------------------------- Treasury

const TREASURY_KEEP_MS = 60 * 60_000;
const TREASURY_MAX_DAYS = 20;
let curvesKept = null; // { at, curves }, enough days for the most anyone may ask

async function treasury(q, now) {
  const days = q.days === undefined ? 5 : Number(q.days);
  if (!Number.isInteger(days) || days < 1 || days > TREASURY_MAX_DAYS) return bad("bad_days", `days can be 1 to ${TREASURY_MAX_DAYS} (the default is 5).`);
  if (!curvesKept || now - curvesKept.at > TREASURY_KEEP_MS) curvesKept = { at: now, curves: await fetchCurves(now, TREASURY_MAX_DAYS) };
  return { status: 200, body: { source: "treasury", unit: "percent", curves: curvesKept.curves.slice(0, days), note: "Par yields by maturity, one row per business day, newest first." } };
}

const READERS = { sec, ofac, bls, treasury };

export default async function handler(req, res) {
  if (!authorized(req)) return sendJson(res, 401, { error: "unauthorized" });
  const source = String(req.query.source ?? "").trim().toLowerCase();
  if (!Object.hasOwn(READERS, source)) return sendJson(res, 400, { error: "bad_source", message: "source can be sec, ofac, bls or treasury: /v1/data/<source>", sources: Object.keys(READERS) });
  let result;
  try {
    result = await READERS[source](req.query, Date.now());
  } catch (e) {
    console.error(`public data ${source}:`, e?.message ?? "error");
    result = down(e?.busy ? "The SEC is limiting requests right now. Try again in a minute." : "Couldn't read the source right now. Try again in a moment.");
  }
  if (result.status === 503) res.setHeader("Retry-After", "60");
  if (result.status !== 200) return sendJson(res, result.status, result.body);
  const notices = source === "bls" ? [BLS_NOTICE, NO_ENDORSEMENT] : [NO_ENDORSEMENT];
  return sendJson(res, 200, { ...result.body, notices, sourceInfo: SOURCES[source] });
}

/** For tests: forget what was kept. */
export function resetPublicDataForTest() {
  blsKept.clear();
  blsDay = { day: "", queries: 0 };
  curvesKept = null;
}
