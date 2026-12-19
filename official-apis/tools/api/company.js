// Official Autonomo API: Stock Company. The company behind a Robinhood Stock Token, from its SEC filings: who it is, what
// it filed lately and what deserves attention in it, what its insiders bought and sold on the market, and its key figures,
// each traced to the filing it came from.
//
// GET /v1/company/<Stock Token address>      (header: x-api-key: <TOOLS_API_KEY>)
// GET /v1/company?symbol=AAPL
//
// Robinhood's Stock Tokens only, found in Robinhood's own list (api/_stocks.js), like Stock Token Gap: the token's
// address is the key, so an agent that holds a Stock Token asks about the company behind it in the same words. The work
// is in api/_sec.js. The answer is what the company filed, never a suggestion.
//
// Charged only when it answers: a bad input is a 400; a token not on Robinhood's list is a 404 `not_listed`; a company
// with no SEC filings under its ticker a 404 `no_sec_filings`; no SEC_USER_AGENT, or the SEC not answering, a 503.

import { authorized, sendJson } from "./_lib.js";
import { companyFacts, companyFor, figuresNoteOf, filingsSummary, fundamentals, insidersFor, removalsFor, secReady, submissions } from "./_sec.js";
import { stockTokens } from "./_stocks.js";

const CACHE_MS = 15 * 60_000;
const cache = new Map();
const pending = new Map();

const SOURCES = [
  {
    name: "SEC EDGAR (U.S. Securities and Exchange Commission)",
    url: "https://www.sec.gov/edgar/search/",
    note: "Public filings, read under the SEC's fair access rules. Figures are as the company tagged them in its filings; each one names the filing it came from.",
  },
  { name: "Robinhood's list of Stock Tokens", url: "https://api.robinhood.com/rhj/assets", note: "Which company a Stock Token stands for." },
];

/** The answer for one Stock Token, from what the SEC returned. `removals` is removalsFor's Map. Pure except for the
 * clock passed in. */
export function companyAnswer(stock, sub, facts, insiders, nowMs, removals = new Map()) {
  const filings = filingsSummary(sub, nowMs, { removals });
  const figures = fundamentals(facts);
  return {
    token: { address: stock.address, symbol: stock.symbol, name: stock.name, status: stock.status, multiplier: stock.multiplier },
    company: {
      name: sub.name ?? null,
      cik: Number(sub.cik),
      tickers: sub.tickers ?? [],
      exchanges: sub.exchanges ?? [],
      industry: sub.sicDescription ?? null,
      fiscalYearEnd: sub.fiscalYearEnd ? `${sub.fiscalYearEnd.slice(0, 2)}-${sub.fiscalYearEnd.slice(2)}` : null,
      incorporatedIn: sub.stateOfIncorporationDescription || sub.stateOfIncorporation || null,
      filerCategory: sub.category ?? null,
      secPage: `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${String(sub.cik).padStart(10, "0")}`,
    },
    flags: filings.flags,
    filings: { latestAnnual: filings.latestAnnual, latestQuarterly: filings.latestQuarterly, recent: filings.recent },
    insiders,
    figures,
    figuresNote: figuresNoteOf(figures, filings.latestAnnual),
    readAt: new Date(nowMs).toISOString(),
    sources: SOURCES,
  };
}

async function build(stock) {
  const company = await companyFor(stock.symbol);
  if (!company) return { status: 404, body: { error: "no_sec_filings", message: `No SEC filer has the ticker ${stock.symbol}. Some funds and foreign companies file under another name.` } };
  const now = Date.now();
  const sub = await submissions(company.cik);
  if (!sub) return { status: 404, body: { error: "no_sec_filings", message: `The SEC has no filings for ${stock.symbol}.` } };
  const [facts, insiders, removals] = await Promise.all([companyFacts(company.cik), insidersFor(sub, now), removalsFor(sub, now)]);
  return { status: 200, body: companyAnswer(stock, sub, facts, insiders, now, removals) };
}

export default async function handler(req, res) {
  if (!authorized(req)) return sendJson(res, 401, { error: "unauthorized" });
  const token = String(req.query.token ?? "").trim().toLowerCase();
  const symbol = String(req.query.symbol ?? "").trim().replace(/^\$/, "").toUpperCase();
  if (token && !/^0x[0-9a-f]{40}$/.test(token)) return sendJson(res, 400, { error: "bad_token", message: "Pass a Stock Token address, /v1/company/0x…, or a symbol, /v1/company?symbol=AAPL." });
  if (!token && !/^[A-Z0-9.]{1,12}$/.test(symbol)) return sendJson(res, 400, { error: "bad_symbol", message: "Pass a Stock Token address, /v1/company/0x…, or a symbol, /v1/company?symbol=AAPL." });

  const unavailable = (error, message) => {
    res.setHeader("Retry-After", "60");
    return sendJson(res, 503, { error, message });
  };
  if (!secReady()) return unavailable("not_configured", "Stock Company isn't set up on this server yet.");
  const list = await stockTokens();
  if (!list) return unavailable("source_unavailable", "Couldn't read Robinhood's list of Stock Tokens right now. Try again in a moment.");
  const stock = token ? list.byAddress.get(token) : list.bySymbol.get(symbol);
  if (!stock) return sendJson(res, 404, { error: "not_listed", message: `${token || symbol} isn't on Robinhood's list of Stock Tokens.` });

  const hit = cache.get(stock.address);
  if (hit && Date.now() - hit.at < CACHE_MS) return sendJson(res, hit.result.status, hit.result.body);
  try {
    if (!pending.has(stock.address)) pending.set(stock.address, build(stock).finally(() => pending.delete(stock.address)));
    const result = await pending.get(stock.address);
    if (cache.size > 1000) cache.clear();
    cache.set(stock.address, { at: Date.now(), result });
    return sendJson(res, result.status, result.body);
  } catch (e) {
    console.error("stock company:", e?.message ?? "error");
    return unavailable("source_unavailable", e?.busy ? "The SEC is limiting requests right now. Try again in a minute." : "Couldn't read the SEC's filings right now. Try again in a moment.");
  }
}
