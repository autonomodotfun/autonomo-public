// SEC EDGAR, read for the companies behind Robinhood's Stock Tokens. Used by Stock Company (api/company.js).
//
// Source: the U.S. Securities and Exchange Commission's EDGAR system. Filings are public records the SEC publishes for
// anyone to download free. Its fair access rules apply to every automated reader: say who you are in the User-Agent
// (a name and a contact email, SEC_USER_AGENT, e.g. "Autonomo team@autonomo.fun"), stay under 10 requests a second, and
// download only what you need. Without SEC_USER_AGENT this API answers 503 and asks nothing.
//
// What is read, per company:
//   - company_tickers.json (ticker -> CIK), once a day
//   - submissions/CIK##########.json (who the company is, its newest filings), kept 15 minutes
//   - api/xbrl/companyfacts/CIK##########.json (every figure tagged in its 10-K and 10-Q), kept 6 hours
//   - each Form 4 of the last 90 days, newest first, at most MAX_FORM4, kept for good (a filing never changes)
// A first call for a company is 3 to 17 requests; the same company again within 15 minutes is none.

const SEC = "https://www.sec.gov";
const DATA = "https://data.sec.gov";
const GAP_MS = 125; // 8 requests a second at most, under the SEC's 10
const TIMEOUT_MS = 10_000;
export const MAX_FORM4 = 15;
export const INSIDER_DAYS = 90;

export const secReady = () => /\S+@\S+\.\S+/.test(String(process.env.SEC_USER_AGENT ?? ""));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let queue = Promise.resolve();
let lastSent = 0;
function turn() {
  queue = queue.then(async () => {
    const wait = lastSent + GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastSent = Date.now();
  });
  return queue;
}

/** One request to the SEC: parsed JSON or text, null for a 404. Two tries. Throws when the SEC can't be read. */
export async function secGet(url, as = "json") {
  for (let attempt = 0; attempt < 2; attempt++) {
    await turn();
    let res;
    try {
      res = await fetch(url, { headers: { "user-agent": process.env.SEC_USER_AGENT.trim(), accept: as === "json" ? "application/json" : "application/xml,text/xml,*/*", "accept-encoding": "gzip, deflate" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      continue;
    }
    if (res.status === 404) return null;
    // 403 is how the SEC answers a reader it rate limits or doesn't recognise: not worth a second try right away.
    if (res.status === 403 || res.status === 429) throw Object.assign(new Error(`SEC answered ${res.status}`), { busy: true });
    if (res.status >= 500) {
      await sleep(400);
      continue;
    }
    if (!res.ok) throw new Error(`SEC answered ${res.status}`);
    return as === "json" ? res.json() : res.text();
  }
  throw new Error("SEC didn't answer");
}

// ---------------------------------------------------------------- caches

const kept = new Map(); // url -> { at, value }
async function cached(url, ms, as = "json") {
  const hit = kept.get(url);
  if (hit && Date.now() - hit.at < ms) return hit.value;
  const value = await secGet(url, as);
  if (kept.size > 3000) kept.clear();
  kept.set(url, { at: Date.now(), value });
  return value;
}

/** For tests: forget what was read. */
export const clearSecCache = () => kept.clear();

export const cik10 = (cik) => String(cik).padStart(10, "0");
/** Tickers the way the SEC writes them: BRK.B is BRK-B. */
export const secTicker = (symbol) => String(symbol ?? "").trim().toUpperCase().replace(/\./g, "-");

/** Map(TICKER -> { cik, title }) from company_tickers.json. Throws when it isn't that file. */
export function tickerMap(json) {
  const out = new Map();
  for (const row of Object.values(json ?? {})) {
    if (row?.ticker && Number.isInteger(row.cik_str)) out.set(secTicker(row.ticker), { cik: row.cik_str, title: row.title ?? null });
  }
  if (out.size < 1000) throw new Error("the SEC's ticker list came back too short");
  return out;
}

export async function companyFor(symbol) {
  const map = tickerMap(await cached(`${SEC}/files/company_tickers.json`, 86_400_000));
  return map.get(secTicker(symbol)) ?? null;
}

export const submissions = (cik) => cached(`${DATA}/submissions/CIK${cik10(cik)}.json`, 15 * 60_000);
export const companyFacts = (cik) => cached(`${DATA}/api/xbrl/companyfacts/CIK${cik10(cik)}.json`, 6 * 3_600_000);

// ---------------------------------------------------------------- filings

// Plain names for the forms an investor meets most. Anything else keeps its form code.
export const FORM_NAMES = {
  "10-K": "Annual report",
  "10-K/A": "Annual report (amended)",
  "10-Q": "Quarterly report",
  "10-Q/A": "Quarterly report (amended)",
  "8-K": "Current report (a material event)",
  "8-K/A": "Current report (amended)",
  "20-F": "Annual report (foreign company)",
  "40-F": "Annual report (Canadian company)",
  "6-K": "Report of a foreign company",
  "DEF 14A": "Proxy statement (shareholder vote)",
  "S-1": "Registration of new shares",
  "S-3": "Registration of new shares (shelf)",
  "424B5": "Prospectus for an offering",
  "SC 13D": "Over 5% owner, may seek influence",
  "SC 13G": "Over 5% owner, passive",
  "SCHEDULE 13D": "Over 5% owner, may seek influence",
  "SCHEDULE 13G": "Over 5% owner, passive",
  "NT 10-K": "Annual report will be late",
  "NT 10-Q": "Quarterly report will be late",
  "4": "Insider trade",
  "144": "Notice of a planned insider sale",
  "25-NSE": "Removal from an exchange",
  "25": "Removal from an exchange (asked by the company)",
  "15-12B": "Deregistration",
  "SC 13D/A": "Over 5% owner, may seek influence (amended)",
  "SC 13G/A": "Over 5% owner, passive (amended)",
  "SCHEDULE 13D/A": "Over 5% owner, may seek influence (amended)",
  "SCHEDULE 13G/A": "Over 5% owner, passive (amended)",
  "424B2": "Prospectus for an offering",
  "424B3": "Prospectus for an offering",
  "424B4": "Prospectus for an offering",
  FWP: "Offering material (free writing prospectus)",
  "S-1/A": "Registration of new shares (amended)",
  "S-3ASR": "Registration of new shares (shelf)",
  "S-4": "Registration of shares for a merger",
  "S-8": "Registration of shares for employee plans",
  "S-8 POS": "Registration of shares for employee plans (amended)",
  "DEFA14A": "Proxy material (shareholder vote)",
  "PRE 14A": "Draft proxy statement (shareholder vote)",
  "8-A12B": "Registration of shares on an exchange",
  "11-K": "Annual report of an employee share plan",
  "N-CSR": "Annual report to fund shareholders",
  "N-CSRS": "Half-year report to fund shareholders",
  NPORT: "Fund holdings report",
  "NPORT-P": "Fund holdings report",
  "N-CEN": "Fund census report",
  "485BPOS": "Fund prospectus update",
  "497": "Fund prospectus supplement",
  "497K": "Fund summary prospectus",
  "N-30D": "Report to fund shareholders",
  SD: "Specialized disclosure (conflict minerals)",
};

// 8-K items, in plain words, with the ones a holder must hear about flagged.
export const EIGHT_K_ITEMS = {
  "1.01": ["Entered a material agreement"],
  "1.02": ["Ended a material agreement"],
  "1.03": ["Bankruptcy or receivership", "high", "bankruptcy"],
  "1.05": ["Material cybersecurity incident", "medium", "cyber_incident"],
  "2.01": ["Completed an acquisition or sale of assets"],
  "2.02": ["Results of operations (earnings)"],
  "2.03": ["New debt or obligation"],
  "2.04": ["Event that speeds up a debt or obligation", "medium", "debt_accelerated"],
  "2.05": ["Costs of exit or restructuring"],
  "2.06": ["Material impairment"],
  "3.01": ["Notice of delisting or failure to meet listing rules", "high", "delisting_notice"],
  "3.02": ["Unregistered sale of shares"],
  "3.03": ["Change to shareholders' rights"],
  "4.01": ["Change of auditor", "medium", "auditor_change"],
  "4.02": ["Past financial statements can no longer be relied on", "high", "restatement"],
  "5.01": ["Change in control"],
  "5.02": ["Director or officer change", "low", "leadership_change"],
  "5.03": ["Charter or bylaws changed"],
  "5.07": ["Shareholder vote results"],
  "7.01": ["Regulation FD disclosure"],
  "8.01": ["Other events"],
  "9.01": ["Financial statements and exhibits"],
};

const FLAG_FORMS = {
  "NT 10-K": ["high", "late_filing", "The company said its annual report will be late."],
  "NT 10-Q": ["medium", "late_filing", "The company said its quarterly report will be late."],
};

// A Form 25 removes one class of securities from an exchange, a Form 15-12B deregisters one, and most are about a bond
// series that was paid off (Apple, Nov 2026: Nasdaq removing its "Senior Notes Due 2026" under Rule 12d2-2(a)(2)). So
// each one of the window is read (removalsFor) and flagged only when it is about the shares, or can't be read.
const REMOVAL_FORMS = { "25-NSE": "delisting", "25": "delisting", "15-12B": "deregistration" };
const COMMON = /common stock|common shares|ordinary shares|american depositary|shares of beneficial interest/i;
const DEBT = /\bnotes?\b|debentures?|\bbonds?\b|\d\s?%|\bdue\s+(19|20)\d\d\b/i;
const NOT_COMMON = /preferred|warrants?|\brights?\b|\bunits?\b/i;
const CLASS_SHARES = /\bclass [a-z] (stock|shares)\b/i;

/** What a class of securities is: shares, debt, other (preferred, warrants, units, rights) or null. Its head words decide
 * ("Redeemable warrants, each exercisable for one share of Class A common stock" is warrants), then the whole text. */
function kindOf(text) {
  const head = text.split(/[,;(]|\s+(?:each|exercisable|representing|to purchase|convertible|consisting)\b/i)[0];
  for (const x of [head, text]) {
    if (COMMON.test(x)) return "shares";
    if (DEBT.test(x)) return "debt";
    if (NOT_COMMON.test(x)) return "other";
    if (CLASS_SHARES.test(x)) return "shares";
  }
  return null;
}
// Rule 12d2-2: (a)(1)-(2) the whole class was redeemed or paid at maturity, (a)(3)-(4) replaced by other securities (a
// merger), (b) the exchange's own decision, (c) the company's request.
const RULES = [
  [/12d2-2\s*\(a\)\s*\((1|2)\)/i, "paid off or redeemed", true],
  [/12d2-2\s*\(a\)\s*\((3|4)\)/i, "replaced by other securities, as in a merger", false],
  [/12d2-2\s*\(b\)/i, "the exchange's decision", false],
  [/12d2-2\s*\(c\)/i, "the company's request", false],
];

/** What a Form 25 or 15 removes, from its document: { security, rule, reason, kind } where kind is debt, other (preferred,
 * warrants, units, rights), shares, or null when it can't be told. Pure. */
export function removalOf(doc) {
  const text = String(doc ?? "");
  const security = decode(tag(text, "descriptionClassSecurity") ?? "").replace(/\s+/g, " ").trim() || null;
  const rule = (tag(text, "ruleProvision") ?? "").trim() || null;
  const [, reason = null, paidOff = false] = RULES.find(([re]) => re.test(rule ?? "")) ?? [];
  // A Form 15 has no structured class: its text names it, next to the form's own words.
  const about = security ?? decode(text.replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#160;/gi, " "));
  return { security, rule, reason, paidOff, kind: security ? kindOf(security) : COMMON.test(about) ? "shares" : DEBT.test(about) ? "debt" : NOT_COMMON.test(about) ? "other" : null };
}

/** The removals (Forms 25, 25-NSE, 15-12B) of the last `days`, each read from its filing: Map(accession -> removalOf).
 * A filing that can't be read is left out, and flagged as a possible delisting. At most 3; kept for good. Never throws. */
export async function removalsFor(sub, nowMs, { days = INSIDER_DAYS } = {}) {
  const since = new Date(nowMs - days * 86_400_000).toISOString().slice(0, 10);
  const docs = filingRows(sub)
    .filter((f) => REMOVAL_FORMS[f.form] && f.filed >= since && f.accession && f.primaryDocument)
    .slice(0, 3);
  const out = new Map();
  await Promise.all(
    docs.map(async (f) => {
      try {
        const doc = await cached(`${SEC}/Archives/edgar/data/${Number(sub.cik)}/${f.accession.replace(/-/g, "")}/${f.primaryDocument.replace(/^xsl[^/]+\//i, "")}`, 365 * 86_400_000, "text");
        if (doc) out.set(f.accession, removalOf(doc));
      } catch {
        // unread: flagged below as a possible delisting
      }
    }),
  );
  return out;
}

/** The flag for one removal, or null when it is about a bond series or another class than the shares. */
function removalFlag(form, removal) {
  const code = REMOVAL_FORMS[form];
  const what = code === "delisting" ? "remove" : "deregister";
  if (!removal) return ["medium", code, `A filing to ${what} a class of its securities${code === "delisting" ? " from an exchange" : ""}; which class couldn't be read: see the filing.`];
  if (removal.kind === "debt" || removal.kind === "other" || (removal.paidOff && removal.kind !== "shares")) return null;
  const why = removal.reason ? ` (${removal.reason})` : "";
  return ["high", code, `A filing to ${what} ${removal.security ?? "its shares"}${code === "delisting" ? " from an exchange" : ""}${why}.`];
}

const accessionUrl = (cik, accession) => `${SEC}/Archives/edgar/data/${Number(cik)}/${accession.replace(/-/g, "")}/${accession}-index.htm`;

/** The newest filings as rows, from submissions' parallel arrays. Form 4s are counted, not listed. Pure. */
export function filingRows(sub) {
  const r = sub?.filings?.recent ?? {};
  const n = Array.isArray(r.form) ? r.form.length : 0;
  const rows = [];
  for (let i = 0; i < n; i++) {
    rows.push({
      form: r.form[i],
      filed: r.filingDate?.[i] ?? null,
      reportDate: r.reportDate?.[i] || null,
      accession: r.accessionNumber?.[i] ?? null,
      primaryDocument: r.primaryDocument?.[i] ?? null,
      items: String(r.items?.[i] ?? "").split(",").map((x) => x.trim()).filter(Boolean),
    });
  }
  return rows;
}

/** Recent filings in plain words and the flags among the last `days`. `removals` is removalsFor's Map. Pure; `nowMs` is
 * the time of the answer. */
export function filingsSummary(sub, nowMs, { limit = 10, days = INSIDER_DAYS, removals = new Map() } = {}) {
  const cik = sub.cik;
  const rows = filingRows(sub);
  const since = new Date(nowMs - days * 86_400_000).toISOString().slice(0, 10);
  const recent = rows
    .filter((f) => f.form !== "4" && f.form !== "4/A" && f.form !== "3" && f.form !== "5")
    .slice(0, limit)
    .map((f) => ({
      form: f.form,
      name: FORM_NAMES[f.form] ?? null,
      filed: f.filed,
      period: f.reportDate,
      items: f.items.length ? f.items.map((code) => ({ code, name: EIGHT_K_ITEMS[code]?.[0] ?? null })) : undefined,
      ...(REMOVAL_FORMS[f.form] && removals.get(f.accession) ? { removes: { security: removals.get(f.accession).security, reason: removals.get(f.accession).reason } } : {}),
      url: f.accession ? accessionUrl(cik, f.accession) : null,
    }));
  const flags = [];
  const seen = new Set();
  for (const f of rows) {
    if (!f.filed || f.filed < since) continue;
    const add = (severity, code, text) => {
      if (seen.has(code)) return;
      seen.add(code);
      flags.push({ code, severity, text, filed: f.filed, form: f.form, url: f.accession ? accessionUrl(cik, f.accession) : null });
    };
    const byForm = FLAG_FORMS[f.form] ?? (REMOVAL_FORMS[f.form] ? removalFlag(f.form, removals.get(f.accession)) : null);
    if (byForm) add(byForm[0], byForm[1], byForm[2]);
    if (f.form.startsWith("8-K"))
      for (const code of f.items) {
        const item = EIGHT_K_ITEMS[code];
        if (item?.[1]) add(item[1], item[2], `8-K item ${code}: ${item[0]}.`);
      }
  }
  const order = { high: 0, medium: 1, low: 2 };
  flags.sort((a, b) => order[a.severity] - order[b.severity] || (a.filed < b.filed ? 1 : -1));
  const last = (forms) => rows.find((f) => forms.includes(f.form)) ?? null;
  const annual = last(["10-K", "20-F", "40-F"]);
  const quarterly = last(["10-Q"]);
  return {
    recent,
    flags,
    latestAnnual: annual && { form: annual.form, filed: annual.filed, period: annual.reportDate },
    latestQuarterly: quarterly && { form: quarterly.form, filed: quarterly.filed, period: quarterly.reportDate },
    insiderFilings: rows.filter((f) => f.form === "4" && f.filed >= since).length,
  };
}

// ---------------------------------------------------------------- Form 4

/** The Form 4s of the last `days`, newest first, with the address of their raw XML. Pure. */
export function form4Docs(sub, nowMs, { days = INSIDER_DAYS, max = MAX_FORM4 } = {}) {
  const since = new Date(nowMs - days * 86_400_000).toISOString().slice(0, 10);
  return filingRows(sub)
    .filter((f) => f.form === "4" && f.filed >= since && f.accession && /\.xml$/i.test(f.primaryDocument ?? ""))
    .slice(0, max)
    .map((f) => ({
      accession: f.accession,
      filed: f.filed,
      // The listed document is the SEC's rendered view ("xslF345X05/form4.xml"); the raw XML is the same name without it.
      xml: `${SEC}/Archives/edgar/data/${Number(sub.cik)}/${f.accession.replace(/-/g, "")}/${f.primaryDocument.replace(/^xsl[^/]+\//i, "")}`,
      url: accessionUrl(sub.cik, f.accession),
    }));
}

const tag = (xml, name) => {
  const m = String(xml ?? "").match(new RegExp(`<${name}>\\s*([\\s\\S]*?)\\s*</${name}>`, "i"));
  return m ? m[1] : null;
};
const valueOf = (xml, name) => {
  const inner = tag(xml, name);
  if (inner === null) return null;
  const v = tag(inner, "value");
  return (v ?? inner).replace(/<[^>]+>/g, "").trim();
};
const decode = (s) => String(s ?? "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");
const num = (s) => {
  const n = Number(String(s ?? "").replace(/,/g, ""));
  return Number.isFinite(n) && String(s ?? "").trim() !== "" ? n : null;
};
const yes = (s) => /^(1|true)$/i.test(String(s ?? "").trim());

// Transaction codes from the Form 4 instructions, in plain words. P and S are trades on the market; the rest are
// awards, option exercises, tax withholding and the like, which say much less about what an insider thinks.
export const TX_CODES = { P: "open-market buy", S: "open-market sell", A: "award or grant", M: "option exercise", F: "shares withheld for tax", G: "gift", D: "returned to the company", C: "conversion", X: "option exercise", J: "other" };

/** What one Form 4 says: who filed, their role, and the non-derivative transactions. Null when it isn't a Form 4. Pure. */
export function parseForm4(xml) {
  if (!/<ownershipDocument[\s>]/i.test(String(xml ?? ""))) return null;
  const owner = tag(xml, "reportingOwner") ?? "";
  const rel = tag(owner, "reportingOwnerRelationship") ?? "";
  const roles = [];
  if (yes(tag(rel, "isDirector"))) roles.push("director");
  if (yes(tag(rel, "isOfficer"))) roles.push(decode(tag(rel, "officerTitle") ?? "officer").trim() || "officer");
  if (yes(tag(rel, "isTenPercentOwner"))) roles.push("10% owner");
  if (yes(tag(rel, "isOther"))) roles.push(decode(tag(rel, "otherText") ?? "other").trim() || "other");
  const issuer = tag(xml, "issuer") ?? "";
  const table = tag(xml, "nonDerivativeTable") ?? "";
  const transactions = [...table.matchAll(/<nonDerivativeTransaction>([\s\S]*?)<\/nonDerivativeTransaction>/gi)].map(([, t]) => {
    const code = (tag(tag(t, "transactionCoding") ?? "", "transactionCode") ?? "").trim().toUpperCase();
    const shares = num(valueOf(t, "transactionShares"));
    const price = num(valueOf(t, "transactionPricePerShare"));
    return {
      date: valueOf(t, "transactionDate")?.slice(0, 10) ?? null,
      code,
      kind: TX_CODES[code] ?? "other",
      shares,
      price,
      value: shares !== null && price !== null ? Math.round(shares * price * 100) / 100 : null,
      acquired: valueOf(t, "transactionAcquiredDisposedCode") === "A",
      sharesAfter: num(valueOf(t, "sharesOwnedFollowingTransaction")),
      direct: valueOf(t, "directOrIndirectOwnership") !== "I",
    };
  });
  return {
    issuerCik: num(tag(issuer, "issuerCik")),
    // Foreign companies' insiders file Form 4s since 2026; their trades may be on the home market, in its currency.
    foreignSymbol: decode(tag(issuer, "issuerForeignTradingSymbol") ?? "").trim() || null,
    owner: decode(tag(tag(owner, "reportingOwnerId") ?? "", "rptOwnerName") ?? "").trim() || null,
    roles,
    // Since April 2023 the form has a box for trades made under a plan set in advance (Rule 10b5-1).
    plan10b5_1: yes(tag(xml, "aff10b5One")),
    transactions,
  };
}

/** Open-market buys and sells of the last 90 days, from the Form 4s read, plus the latest lines. Pure. */
export function insiderSummary(forms, { filingsInWindow, read }) {
  const side = () => ({ transactions: 0, shares: 0, valueUsd: 0, insiders: new Set() });
  const buys = side();
  const sells = side();
  const other = {};
  const lines = [];
  let planned = 0;
  for (const f of forms) {
    if (!f?.parsed) continue;
    for (const t of f.parsed.transactions) {
      const s = t.code === "P" ? buys : t.code === "S" ? sells : null;
      if (s) {
        s.transactions++;
        s.shares += t.shares ?? 0;
        s.valueUsd += t.value ?? 0;
        s.insiders.add(f.parsed.owner);
        if (t.code === "S" && f.parsed.plan10b5_1) planned++;
      } else other[t.kind] = (other[t.kind] ?? 0) + 1;
      lines.push({ date: t.date, insider: f.parsed.owner, roles: f.parsed.roles, kind: t.kind, shares: t.shares, price: t.price, valueUsd: t.value, plan10b5_1: f.parsed.plan10b5_1, filed: f.filed, url: f.url });
    }
  }
  const out = (s) => ({ transactions: s.transactions, shares: s.shares, valueUsd: Math.round(s.valueUsd), insiders: s.insiders.size });
  lines.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const foreign = [...new Set(forms.map((f) => f?.parsed?.foreignSymbol).filter(Boolean))];
  return {
    windowDays: INSIDER_DAYS,
    filings: filingsInWindow,
    filingsRead: read,
    complete: read >= filingsInWindow,
    openMarket: { buys: out(buys), sells: out(sells), sellsUnderPlan: planned },
    other,
    latest: lines.slice(0, 10),
    ...(foreign.length ? { note: `Some trades are in the shares on the home market (${foreign.join(", ")}): their prices, and so valueUsd, may be in that market's currency.` } : {}),
  };
}

export async function insidersFor(sub, nowMs) {
  const docs = form4Docs(sub, nowMs);
  const forms = await Promise.all(
    docs.map(async (d) => {
      try {
        const parsed = parseForm4(await cached(d.xml, 365 * 86_400_000, "text"));
        // A filer's list also holds the Form 4s it files as an owner of another company's shares: those aren't its insiders.
        return { ...d, parsed: parsed && parsed.issuerCik !== null && parsed.issuerCik !== Number(sub.cik) ? null : parsed, other: Boolean(parsed && parsed.issuerCik !== null && parsed.issuerCik !== Number(sub.cik)) };
      } catch {
        return { ...d, parsed: null };
      }
    }),
  );
  const own = forms.filter((f) => !f.other);
  const filingsInWindow = filingsSummary(sub, nowMs).insiderFilings - (forms.length - own.length);
  return insiderSummary(own, { filingsInWindow, read: own.filter((f) => f.parsed).length });
}

// ---------------------------------------------------------------- figures from XBRL

// Each figure from the first tag that has it, newest period first. Companies change tags over the years (Apple went from
// SalesRevenueNet to RevenueFromContractWithCustomerExcludingAssessedTax), so the tag with the newest period wins.
const FLOWS = {
  revenue: { gaap: ["RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues", "SalesRevenueNet", "RevenueFromContractWithCustomerIncludingAssessedTax"], ifrs: ["Revenue"] },
  operatingIncome: { gaap: ["OperatingIncomeLoss"], ifrs: ["ProfitLossFromOperatingActivities"] },
  netIncome: { gaap: ["NetIncomeLoss", "ProfitLoss"], ifrs: ["ProfitLossAttributableToOwnersOfParent", "ProfitLoss"] },
  epsDiluted: { gaap: ["EarningsPerShareDiluted"], ifrs: ["DilutedEarningsLossPerShare"], perShare: true },
  operatingCashFlow: { gaap: ["NetCashProvidedByUsedInOperatingActivities"], ifrs: ["CashFlowsFromUsedInOperatingActivities"] },
};
const INSTANTS = {
  cash: { gaap: ["CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"], ifrs: ["CashAndCashEquivalents"] },
  totalAssets: { gaap: ["Assets"], ifrs: ["Assets"] },
  totalLiabilities: { gaap: ["Liabilities"], ifrs: ["Liabilities"] },
  longTermDebt: { gaap: ["LongTermDebtNoncurrent", "LongTermDebt"], ifrs: ["NoncurrentPortionOfNoncurrentBorrowings"] },
  equity: { gaap: ["StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"], ifrs: ["EquityAttributableToOwnersOfParent", "Equity"] },
};
const ANNUAL_FORMS = new Set(["10-K", "10-K/A", "20-F", "20-F/A", "40-F", "40-F/A"]);
const REPORT_FORMS = new Set([...ANNUAL_FORMS, "10-Q", "10-Q/A", "6-K"]);
const days = (start, end) => (Date.parse(end) - Date.parse(start)) / 86_400_000;

/** The facts of one tag in every currency it is reported in: [{ f, unit }]. A foreign company may tag its own currency
 * every year and a dollar translation only some years (TSMC: TWD, and USD up to 2024), so no currency is chosen here. */
function factsOf(facts, taxonomy, name, perShare) {
  const units = facts?.facts?.[taxonomy]?.[name]?.units ?? {};
  const out = [];
  for (const [unit, list] of Object.entries(units)) {
    if (!(perShare ? /^[A-Z]{3}\/shares$/.test(unit) : /^[A-Z]{3}$/.test(unit))) continue;
    for (const f of list) if (REPORT_FORMS.has(f.form) && Number.isFinite(f.val) && f.end) out.push({ f, unit });
  }
  return out;
}
const isUsd = (unit) => unit === "USD" || unit === "USD/shares";

const asFigure = (f, unit, tagName) => ({ value: f.val, unit, periodStart: f.start ?? null, periodEnd: f.end, form: f.form, filed: f.filed, accession: f.accn, tag: tagName });

/** The newest fact of a figure that `pick` accepts: the newest period, in dollars when the period is also in dollars,
 * the latest filed when the same period was reported twice (a restatement replaces the first). */
function newest(def, facts, pick) {
  let best = null;
  for (const [taxonomy, names] of [["us-gaap", def.gaap], ["ifrs-full", def.ifrs]]) {
    for (const name of names ?? []) {
      for (const { f, unit } of factsOf(facts, taxonomy, name, def.perShare)) {
        if (!pick(f)) continue;
        const better =
          !best || f.end > best.f.end || (f.end === best.f.end && (isUsd(unit) !== isUsd(best.unit) ? isUsd(unit) : f.filed > best.f.filed));
        if (better) best = { f, unit, name };
      }
    }
  }
  return best ? asFigure(best.f, best.unit, best.name) : null;
}

/** One period per group: a figure from an older period than the group's newest is left out (null), so a figure a
 * company stopped tagging (SPDR Gold's operating income, last in 2017) or one a 10-Q only gives for the year so far
 * (cash flow: Apple's latest 3-month figure was its first quarter) never sits beside newer ones. Pure. */
function onePeriod(group) {
  const ends = Object.values(group).filter(Boolean).map((v) => v.periodEnd);
  if (!ends.length) return group;
  const end = ends.reduce((a, b) => (b > a ? b : a));
  return Object.fromEntries(Object.entries(group).map(([k, v]) => [k, v && v.periodEnd === end ? v : null]));
}

/** Key figures, each traced to its filing: the latest fiscal year, the latest quarter, the latest balance sheet. Null when
 * the company tags nothing (funds and ETFs don't file 10-Ks). Pure. */
export function fundamentals(facts) {
  if (!facts?.facts) return null;
  const year = (f) => f.start && ANNUAL_FORMS.has(f.form) && days(f.start, f.end) >= 340 && days(f.start, f.end) <= 390;
  const quarter = (f) => f.start && days(f.start, f.end) >= 80 && days(f.start, f.end) <= 100;
  const instant = (f) => !f.start;
  const pickAll = (defs, pick) => onePeriod(Object.fromEntries(Object.entries(defs).map(([k, d]) => [k, newest(d, facts, pick)])));
  const shareFacts = (facts.facts.dei?.EntityCommonStockSharesOutstanding?.units?.shares ?? []).filter((f) => Number.isFinite(f.val) && f.end);
  // A company with several classes reports one line per class on the same date: they add up.
  let sharesOutstanding = null;
  if (shareFacts.length) {
    const last = shareFacts.reduce((a, f) => (f.end > a ? f.end : a), "");
    const sameDay = shareFacts.filter((f) => f.end === last);
    const byFiling = new Map();
    for (const f of sameDay) byFiling.set(f.accn, (byFiling.get(f.accn) ?? []).concat(f));
    const lines = [...byFiling.values()].sort((a, b) => (a[0].filed < b[0].filed ? 1 : -1))[0];
    sharesOutstanding = { value: lines.reduce((s, f) => s + f.val, 0), unit: "shares", asOf: last, classes: lines.length, filed: lines[0].filed, accession: lines[0].accn };
  }
  const out = { latestYear: pickAll(FLOWS, year), latestQuarter: pickAll(FLOWS, quarter), balanceSheet: pickAll(INSTANTS, instant), sharesOutstanding };
  const any = [out.latestYear, out.latestQuarter, out.balanceSheet].some((g) => Object.values(g).some(Boolean));
  return any || sharesOutstanding ? out : null;
}

/** What to know about the figures: where they come from, or why there are none, and whether the SEC's figures are
 * older than the company's latest annual report (TSMC and Nu, Dec 2026: their 2026 20-Fs added no figures). Pure. */
export function figuresNoteOf(figures, latestAnnual) {
  if (!figures)
    return "No figures tagged in its filings yet: funds and ETFs don't file 10-Ks, a newly listed company may not have filed a 10-Q or 10-K yet, and some foreign companies tag nothing.";
  const note = "Each figure names its period, the form and the filing it came from (accession). latestYear and latestQuarter are separate periods: don't add them. A figure the latest period doesn't have is null.";
  const yearEnd = Object.values(figures.latestYear).find(Boolean)?.periodEnd;
  if (latestAnnual?.period && (!yearEnd || yearEnd < latestAnnual.period))
    return `${note} The SEC's figures for this company end ${yearEnd ? `at the year to ${yearEnd}` : "before its latest year"}: its latest annual report (${latestAnnual.form}, year to ${latestAnnual.period}) isn't in them yet.`;
  return note;
}
