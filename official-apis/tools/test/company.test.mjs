// Offline tests for Stock Company (api/_sec.js, api/company.js): no network. The SEC's answers are built in the shapes
// EDGAR documents for company_tickers.json, submissions/CIK##########.json, api/xbrl/companyfacts and the Form 4 XML
// schema (X0508). Names, numbers and dates are made up for the tests, except Apple's CIK (320193) and the AAPL Stock
// Token's address on Robinhood Chain. Run from official-apis/tools: node --test test/

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import handler from "../api/company.js";
import { clearSecCache, figuresNoteOf, filingsSummary, form4Docs, fundamentals, insiderSummary, parseForm4, removalOf, removalsFor, secTicker, tickerMap } from "../api/_sec.js";
import { setStockTokensForTest } from "../api/_stocks.js";

const AAPL_TOKEN = "0xaf3d76f1834a1d425780943c99ea8a608f8a93f9";
const DAY = 86_400_000;
const NOW = Date.parse("2026-12-14T12:00:00Z");
const ago = (d, now = NOW) => new Date(now - d * DAY).toISOString().slice(0, 10);

// ---------------------------------------------------------------- fixtures in EDGAR's shapes

const tickers = (extra = {}) => {
  const out = { 0: { cik_str: 320193, ticker: "AAPL", title: "Apple Inc." }, 1: { cik_str: 1067983, ticker: "BRK-B", title: "BERKSHIRE HATHAWAY INC" }, ...extra };
  for (let i = 0; i < 1200; i++) out[10 + i] = { cik_str: 900000 + i, ticker: `T${i}`, title: `Company ${i}` };
  return out;
};

function submissionsFor(now) {
  const rows = [
    ["4", 2, "0000320193-26-000101", "xslF345X05/wk-form4_1.xml", ""],
    ["8-K", 5, "0000320193-26-000100", "aapl-20261209.htm", "5.02,9.01"],
    ["4", 9, "0000320193-26-000099", "xslF345X05/wk-form4_2.xml", ""],
    ["4", 30, "0000320193-26-000098", "xslF345X05/wk-form4_3.xml", ""],
    ["10-K", 45, "0000320193-26-000097", "aapl-20260926.htm", ""],
    ["8-K", 50, "0000320193-26-000096", "aapl-20261030.htm", "2.02,9.01"],
    ["NT 10-Q", 60, "0000320193-26-000095", "nt10q.htm", ""],
    ["4", 120, "0000320193-26-000090", "xslF345X05/wk-form4_old.xml", ""], // outside 90 days
    ["8-K", 200, "0000320193-26-000080", "old.htm", "4.02"], // outside 90 days: not a flag
    ["10-Q", 140, "0000320193-26-000070", "aapl-20260627.htm", ""],
  ];
  const col = (i) => rows.map((r) => r[i]);
  return {
    cik: "320193",
    entityType: "operating",
    sic: "3571",
    sicDescription: "Electronic Computers",
    name: "Apple Inc.",
    tickers: ["AAPL"],
    exchanges: ["Nasdaq"],
    fiscalYearEnd: "0926",
    stateOfIncorporation: "CA",
    stateOfIncorporationDescription: "CA",
    category: "Large accelerated filer",
    filings: {
      recent: {
        accessionNumber: col(2),
        filingDate: rows.map((r) => ago(r[1], now)),
        reportDate: rows.map((r) => (r[0] === "10-K" ? "2026-09-26" : r[0] === "10-Q" ? "2026-06-27" : "")),
        form: col(0),
        items: col(4),
        primaryDocument: col(3),
      },
      files: [],
    },
  };
}

const form4 = ({ name, roles = "<isOfficer>1</isOfficer><officerTitle>Chief Financial Officer</officerTitle>", plan = "", txs }) => `<?xml version="1.0"?>
<ownershipDocument>
  <schemaVersion>X0508</schemaVersion>
  <documentType>4</documentType>
  ${plan}
  <issuer><issuerCik>0000320193</issuerCik><issuerName>Apple Inc.</issuerName><issuerTradingSymbol>AAPL</issuerTradingSymbol></issuer>
  <reportingOwner>
    <reportingOwnerId><rptOwnerCik>0001111111</rptOwnerCik><rptOwnerName>${name}</rptOwnerName></reportingOwnerId>
    <reportingOwnerRelationship>${roles}</reportingOwnerRelationship>
  </reportingOwner>
  <nonDerivativeTable>${txs
    .map(
      ([date, code, shares, price, ad, after]) => `
    <nonDerivativeTransaction>
      <securityTitle><value>Common Stock</value></securityTitle>
      <transactionDate><value>${date}</value></transactionDate>
      <transactionCoding><transactionFormType>4</transactionFormType><transactionCode>${code}</transactionCode><equitySwapInvolved>0</equitySwapInvolved><footnoteId id="F1"/></transactionCoding>
      <transactionAmounts>
        <transactionShares><value>${shares}</value></transactionShares>
        <transactionPricePerShare>${price === null ? '<footnoteId id="F2"/>' : `<value>${price}</value><footnoteId id="F3"/>`}</transactionPricePerShare>
        <transactionAcquiredDisposedCode><value>${ad}</value></transactionAcquiredDisposedCode>
      </transactionAmounts>
      <postTransactionAmounts><sharesOwnedFollowingTransaction><value>${after}</value></sharesOwnedFollowingTransaction></postTransactionAmounts>
      <ownershipNature><directOrIndirectOwnership><value>D</value></directOrIndirectOwnership></ownershipNature>
    </nonDerivativeTransaction>`,
    )
    .join("")}
  </nonDerivativeTable>
</ownershipDocument>`;

const FORM4 = {
  "wk-form4_1.xml": form4({ name: "Doe Jane", plan: "<aff10b5One>1</aff10b5One>", txs: [[ago(3), "S", "10000", "250.50", "D", "90000"], [ago(3), "F", "2000", "250", "D", "88000"]] }),
  "wk-form4_2.xml": form4({ name: "Roe Rich &amp; Co", roles: "<isDirector>true</isDirector>", txs: [[ago(10), "P", "1,000", "240", "A", "5000"], [ago(10), "G", "300", null, "D", "4700"]] }),
  "wk-form4_3.xml": form4({ name: "Doe Jane", txs: [[ago(31), "A", "5000", "0", "A", "100000"], [ago(31), "S", "4000", "245", "D", "96000"]] }),
};

const fact = (val, start, end, form, filed, accn = `acc-${end}-${form}`) => ({ val, ...(start ? { start } : {}), end, form, filed, accn, fy: 2026, fp: "FY" });
const FACTS = {
  cik: 320193,
  entityName: "Apple Inc.",
  facts: {
    dei: { EntityCommonStockSharesOutstanding: { units: { shares: [fact(15_000_000_000, null, "2026-07-18", "10-Q", "2026-08-01", "q3"), fact(14_800_000_000, null, "2026-10-17", "10-K", "2026-10-30", "k26")] } } },
    "us-gaap": {
      // Older tag, older periods: the newer tag wins.
      SalesRevenueNet: { units: { USD: [fact(200e9, "2017-10-01", "2018-09-29", "10-K", "2018-11-05")] } },
      RevenueFromContractWithCustomerExcludingAssessedTax: {
        units: {
          USD: [
            fact(390e9, "2024-09-29", "2025-09-27", "10-K", "2025-10-31"),
            fact(410e9, "2025-09-28", "2026-09-26", "10-K", "2026-10-30", "k26"),
            fact(95e9, "2026-06-28", "2026-09-26", "10-K", "2026-10-30", "k26"), // the 4th quarter, in the 10-K
            fact(300e9, "2025-09-28", "2026-06-27", "10-Q", "2026-08-01"), // 9 months: neither a year nor a quarter
            fact(90e9, "2026-03-29", "2026-06-27", "10-Q", "2026-08-01"),
          ],
        },
      },
      NetIncomeLoss: { units: { USD: [fact(100e9, "2025-09-28", "2026-09-26", "10-K", "2026-10-30", "k26"), fact(101e9, "2025-09-28", "2026-09-26", "10-K/A", "2026-12-01", "k26a")] } },
      EarningsPerShareDiluted: { units: { "USD/shares": [fact(6.75, "2025-09-28", "2026-09-26", "10-K", "2026-10-30", "k26")] } },
      Assets: { units: { USD: [fact(350e9, null, "2025-09-27", "10-K", "2025-10-31"), fact(360e9, null, "2026-09-26", "10-K", "2026-10-30", "k26")] } },
      LongTermDebtNoncurrent: { units: { USD: [fact(85e9, null, "2026-09-26", "10-K", "2026-10-30", "k26")] } },
      Liabilities: { units: { EUR: [fact(1, null, "2026-09-26", "10-K", "2026-10-30")], USD: [fact(280e9, null, "2026-09-26", "10-K", "2026-10-30", "k26")] } },
    },
  },
};

// ---------------------------------------------------------------- pure parts

test("tickers: BRK.B is BRK-B at the SEC, and a short file is refused", () => {
  assert.equal(secTicker("brk.b"), "BRK-B");
  const map = tickerMap(tickers());
  assert.deepEqual(map.get("BRK-B"), { cik: 1067983, title: "BERKSHIRE HATHAWAY INC" });
  assert.throws(() => tickerMap({ 0: { cik_str: 1, ticker: "A" } }), /too short/);
});

test("filings: plain names, 8-K items in words, flags only within 90 days, the worst first", () => {
  const f = filingsSummary(submissionsFor(NOW), NOW);
  assert.equal(f.recent.some((r) => r.form === "4"), false, "Form 4s are counted, not listed");
  assert.deepEqual(f.recent[0], {
    form: "8-K",
    name: "Current report (a material event)",
    filed: ago(5),
    period: null,
    items: [{ code: "5.02", name: "Director or officer change" }, { code: "9.01", name: "Financial statements and exhibits" }],
    url: "https://www.sec.gov/Archives/edgar/data/320193/000032019326000100/0000320193-26-000100-index.htm",
  });
  assert.deepEqual(f.flags.map((x) => [x.code, x.severity]), [["late_filing", "medium"], ["leadership_change", "low"]]);
  assert.deepEqual(f.latestAnnual, { form: "10-K", filed: ago(45), period: "2026-09-26" });
  assert.equal(f.insiderFilings, 3);
});

test("Form 4: the raw XML's address, owner, roles, codes, prices and the 10b5-1 box", () => {
  const docs = form4Docs(submissionsFor(NOW), NOW);
  assert.equal(docs.length, 3);
  assert.equal(docs[0].xml, "https://www.sec.gov/Archives/edgar/data/320193/000032019326000101/wk-form4_1.xml");
  const one = parseForm4(FORM4["wk-form4_1.xml"]);
  assert.deepEqual([one.owner, one.roles, one.plan10b5_1], ["Doe Jane", ["Chief Financial Officer"], true]);
  assert.deepEqual(one.transactions[0], { date: ago(3), code: "S", kind: "open-market sell", shares: 10000, price: 250.5, value: 2505000, acquired: false, sharesAfter: 90000, direct: true });
  const two = parseForm4(FORM4["wk-form4_2.xml"]);
  assert.deepEqual([two.owner, two.roles], ["Roe Rich & Co", ["director"]]);
  assert.deepEqual([two.transactions[0].shares, two.transactions[1].price, two.transactions[1].value], [1000, null, null], "1,000 read as 1000; a gift has no price");
  assert.equal(parseForm4("<html>not a form</html>"), null);
});

test("insiders: open-market buys and sells apart from awards, tax and gifts; sells under a plan counted", () => {
  const forms = Object.entries(FORM4).map(([k, xml], i) => ({ filed: ago(i), url: `u${i}`, parsed: parseForm4(xml) }));
  const s = insiderSummary(forms, { filingsInWindow: 3, read: 3 });
  assert.deepEqual(s.openMarket, {
    buys: { transactions: 1, shares: 1000, valueUsd: 240000, insiders: 1 },
    sells: { transactions: 2, shares: 14000, valueUsd: 2505000 + 980000, insiders: 1 },
    sellsUnderPlan: 1,
  });
  assert.deepEqual(s.other, { "shares withheld for tax": 1, gift: 1, "award or grant": 1 });
  assert.equal(s.complete, true);
  assert.deepEqual(s.latest.map((l) => l.date), [ago(3), ago(3), ago(10), ago(10), ago(31), ago(31)]);
});

test("figures: the newest tag wins, a year is a year, a restatement replaces, USD first, classes of shares", () => {
  const f = fundamentals(FACTS);
  assert.deepEqual([f.latestYear.revenue.value, f.latestYear.revenue.tag, f.latestYear.revenue.periodEnd], [410e9, "RevenueFromContractWithCustomerExcludingAssessedTax", "2026-09-26"]);
  assert.deepEqual([f.latestQuarter.revenue.value, f.latestQuarter.revenue.periodStart], [95e9, "2026-06-28"], "the 4th quarter from the 10-K, not 9 months");
  assert.deepEqual([f.latestYear.netIncome.value, f.latestYear.netIncome.form], [101e9, "10-K/A"]);
  assert.deepEqual([f.latestYear.epsDiluted.value, f.latestYear.epsDiluted.unit], [6.75, "USD/shares"]);
  assert.deepEqual([f.balanceSheet.totalAssets.value, f.balanceSheet.totalLiabilities.unit, f.balanceSheet.cash], [360e9, "USD", null]);
  assert.deepEqual(f.sharesOutstanding, { value: 14_800_000_000, unit: "shares", asOf: "2026-10-17", classes: 1, filed: "2026-10-30", accession: "k26" });
  // Two classes on the same day add up.
  const two = fundamentals({ facts: { dei: { EntityCommonStockSharesOutstanding: { units: { shares: [fact(5, null, "2026-10-01", "10-K", "2026-10-20", "x"), fact(7, null, "2026-10-01", "10-K", "2026-10-20", "x")] } } } } });
  assert.deepEqual([two.sharesOutstanding.value, two.sharesOutstanding.classes], [12, 2]);
  // Without the 10-K's 4th quarter, a 10-Q gives a 3-month and a 9-month figure ending the same day: the quarter is the 3 months.
  const noQ4 = structuredClone(FACTS);
  const rev = noQ4.facts["us-gaap"].RevenueFromContractWithCustomerExcludingAssessedTax.units.USD;
  rev.splice(rev.findIndex((x) => x.val === 95e9), 1);
  assert.equal(fundamentals(noQ4).latestQuarter.revenue.value, 90e9);
  assert.equal(fundamentals({ facts: {} }), null);
  assert.equal(fundamentals(null), null);
});

// Apple's Form 25-NSE of Nov 9, 2026, as EDGAR serves it (primary_doc.xml): Nasdaq removing a bond series paid at maturity.
const APPLE_25 = `<?xml version="1.0"?>
<notificationOfRemoval>
    <schemaVersion>X0203</schemaVersion>
    <exchange><cik>0001354457</cik><entityName>Nasdaq Stock Market LLC</entityName></exchange>
    <issuer><cik>0000320193</cik><entityName>Apple Inc.</entityName><fileNumber>000-10030</fileNumber></issuer>
    <descriptionClassSecurity>Senior Notes Due 2026</descriptionClassSecurity>
    <ruleProvision>17 CFR 240.12d2-2(a)(2)</ruleProvision>
</notificationOfRemoval>`;
const SHARES_25 = APPLE_25.replace("Senior Notes Due 2026", "Common Stock, par value $0.001 per share").replace("12d2-2(a)(2)", "12d2-2(b)");
const NOTES_15 = `<html><body><p>FORM 15</p><p>CERTIFICATION AND NOTICE OF TERMINATION OF REGISTRATION UNDER SECTION 12(b)</p><p>1.375% Notes due 2026</p><p>(Title of each class of securities covered by this Form)</p></body></html>`;

test("removals: what a Form 25 or 15 removes is read from the filing; a paid-off bond series is not a delisting", () => {
  assert.deepEqual(removalOf(APPLE_25), { security: "Senior Notes Due 2026", rule: "17 CFR 240.12d2-2(a)(2)", reason: "paid off or redeemed", paidOff: true, kind: "debt" });
  assert.deepEqual(removalOf(SHARES_25), { security: "Common Stock, par value $0.001 per share", rule: "17 CFR 240.12d2-2(b)", reason: "the exchange's decision", paidOff: false, kind: "shares" });
  assert.equal(removalOf(NOTES_15).kind, "debt");
  assert.equal(removalOf(NOTES_15.replace("1.375% Notes due 2026", "American Depositary Shares")).kind, "shares");
  const kind = (security) => removalOf(APPLE_25.replace("Senior Notes Due 2026", security)).kind;
  assert.equal(kind("Warrants to purchase Class A shares"), "other");
  assert.equal(kind("Redeemable warrants, each whole warrant exercisable for one share of Class A common stock"), "other");
  assert.equal(kind("Units, each consisting of one share of Class A common stock and one-half of one warrant"), "other");
  assert.equal(kind("Common Stock and Preferred Stock Purchase Rights"), "shares");
  assert.equal(kind("American Depositary Shares, each representing one ordinary share"), "shares");
  assert.equal(kind("Class A Ordinary Shares, par value $0.0001"), "shares");
  assert.equal(kind("0.000% Notes due 2025"), "debt");

  const sub = submissionsFor(NOW);
  const r = sub.filings.recent;
  r.form.unshift("25-NSE", "25-NSE", "15-12B");
  r.accessionNumber.unshift("0001354457-26-001062", "0001354457-26-001063", "0000320193-26-000102");
  r.filingDate.unshift(ago(1), ago(2), ago(3));
  r.reportDate.unshift("", "", "");
  r.items.unshift("", "", "");
  r.primaryDocument.unshift("xslF25X02/primary_doc.xml", "xslF25X02/primary_doc.xml", "d15.htm");
  const removals = new Map([["0001354457-26-001062", removalOf(APPLE_25)], ["0001354457-26-001063", removalOf(SHARES_25)]]); // the 15 couldn't be read
  const f = filingsSummary(sub, NOW, { removals });
  assert.deepEqual(f.recent[0].removes, { security: "Senior Notes Due 2026", reason: "paid off or redeemed" });
  assert.deepEqual(
    f.flags.map((x) => [x.code, x.severity, x.form]),
    [["delisting", "high", "25-NSE"], ["deregistration", "medium", "15-12B"], ["late_filing", "medium", "NT 10-Q"], ["leadership_change", "low", "8-K"]],
  );
  assert.equal(f.flags[0].text, "A filing to remove Common Stock, par value $0.001 per share from an exchange (the exchange's decision).");
  assert.match(f.flags[1].text, /couldn't be read/);
  // Without the reads (a caller that didn't ask), a removal is still flagged, as one that couldn't be read.
  assert.deepEqual(filingsSummary(sub, NOW).flags.filter((x) => x.form === "25-NSE").map((x) => x.severity), ["medium"]);
});

test("removals: each filing of the window read once, from its raw document; a failed read is left out", async () => {
  process.env.SEC_USER_AGENT = "Autonomo team@autonomo.fun";
  const now = Date.now();
  const sub = submissionsFor(now);
  const r = sub.filings.recent;
  r.form.unshift("25-NSE", "15-12B");
  r.accessionNumber.unshift("0001354457-26-001062", "0000320193-26-000102");
  r.filingDate.unshift(ago(1, now), ago(2, now));
  r.reportDate.unshift("", "");
  r.items.unshift("", "");
  r.primaryDocument.unshift("xslF25X02/primary_doc.xml", "d15.htm");
  const seen = [];
  globalThis.fetch = async (url) => {
    seen.push(String(url));
    if (String(url).endsWith("/primary_doc.xml")) return new Response(APPLE_25, { status: 200 });
    return new Response("busy", { status: 500 });
  };
  const removals = await removalsFor(sub, now);
  assert.ok(seen.includes("https://www.sec.gov/Archives/edgar/data/320193/000135445726001062/primary_doc.xml"), "the raw XML, not the xsl view");
  assert.deepEqual([...removals.keys()], ["0001354457-26-001062"]);
  assert.equal(removals.get("0001354457-26-001062").kind, "debt");
});

test("figures: one period per group, a dead tag or a year-to-date figure left out, the newest period in any currency", () => {
  const f = structuredClone(FACTS);
  const g = f.facts["us-gaap"];
  // SPDR Gold, Dec 2026: OperatingIncomeLoss last tagged for 2017, StockholdersEquity for 2014.
  g.OperatingIncomeLoss = { units: { USD: [fact(-136e6, "2016-10-01", "2017-09-30", "10-K", "2017-11-20")] } };
  g.StockholdersEquity = { units: { USD: [fact(0, null, "2014-09-30", "10-Q", "2014-11-01")] } };
  // Apple, Dec 2026: cash flow in 10-Qs is year-to-date, so the only 3-month figure is the first quarter's.
  g.NetCashProvidedByUsedInOperatingActivities = { units: { USD: [fact(53.9e9, "2025-09-28", "2025-12-27", "10-Q", "2026-01-30"), fact(145e9, "2025-09-28", "2026-09-26", "10-K", "2026-10-30", "k26")] } };
  const out = fundamentals(f);
  assert.equal(out.latestYear.operatingIncome, null, "2017 doesn't sit beside 2026");
  assert.equal(out.balanceSheet.equity, null);
  assert.equal(out.latestYear.operatingCashFlow.value, 145e9);
  assert.equal(out.latestQuarter.operatingCashFlow, null, "the first quarter doesn't sit beside the fourth");
  assert.equal(out.latestQuarter.revenue.periodEnd, "2026-09-26");

  // TSMC: TWD every year, USD only some years. The newest period wins whatever its currency; on the same period, USD.
  const twd = { facts: { "ifrs-full": { Revenue: { units: { USD: [fact(88e9, "2024-01-01", "2024-12-31", "20-F", "2025-04-17")], TWD: [fact(2.89e12, "2024-01-01", "2024-12-31", "20-F", "2025-04-17"), fact(3.8e12, "2025-01-01", "2025-12-31", "20-F", "2026-04-16")] } } } } };
  assert.deepEqual([fundamentals(twd).latestYear.revenue.value, fundamentals(twd).latestYear.revenue.unit], [3.8e12, "TWD"]);
  twd.facts["ifrs-full"].Revenue.units.TWD.pop();
  assert.deepEqual([fundamentals(twd).latestYear.revenue.value, fundamentals(twd).latestYear.revenue.unit], [88e9, "USD"]);
});

test("figures note: none yet, or older than the latest annual report", () => {
  assert.match(figuresNoteOf(null, null), /newly listed/);
  const figs = fundamentals(FACTS);
  assert.doesNotMatch(figuresNoteOf(figs, { form: "10-K", period: "2026-09-26" }), /isn't in them/);
  assert.match(figuresNoteOf(figs, { form: "20-F", period: "2027-09-30" }), /end at the year to 2026-09-26: its latest annual report \(20-F, year to 2027-09-30\) isn't in them yet/);
});

test("insiders: a Form 4 about another company is left out; trades on a home market are noted", async () => {
  process.env.SEC_USER_AGENT = "Autonomo team@autonomo.fun";
  const one = parseForm4(FORM4["wk-form4_1.xml"]);
  assert.deepEqual([one.issuerCik, one.foreignSymbol], [320193, null]);
  const foreign = parseForm4(FORM4["wk-form4_1.xml"].replace("<issuerTradingSymbol>AAPL</issuerTradingSymbol>", "<issuerTradingSymbol>TSM</issuerTradingSymbol><issuerForeignTradingSymbol>2330.TW</issuerForeignTradingSymbol>"));
  assert.match(insiderSummary([{ filed: ago(1), url: "u", parsed: foreign }], { filingsInWindow: 1, read: 1 }).note, /2330\.TW/);
  assert.equal(insiderSummary([{ filed: ago(1), url: "u", parsed: one }], { filingsInWindow: 1, read: 1 }).note, undefined);

  // The company's own list holds one Form 4 it filed as an owner of another company's shares.
  const now = Date.now();
  const sub = submissionsFor(now);
  const other = FORM4["wk-form4_3.xml"].replace("<issuerCik>0000320193</issuerCik>", "<issuerCik>0001234567</issuerCik>");
  globalThis.fetch = async (url) => {
    const file = String(url).split("/").pop();
    return new Response(file === "wk-form4_3.xml" ? other : FORM4[file], { status: 200 });
  };
  const { insidersFor } = await import("../api/_sec.js");
  const s = await insidersFor(sub, now);
  assert.deepEqual([s.filings, s.filingsRead, s.complete], [2, 2, true]);
  assert.equal(s.openMarket.sells.transactions, 1, "the other company's sale isn't counted");
});

// ---------------------------------------------------------------- the route

const call = async (req) => {
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await handler({ headers: {}, ...req }, res);
  return res;
};
const LIST = { assets: [{ tokenSymbol: "AAPL", tokenName: "Apple • Robinhood Token", deployments: [{ chainId: 4663, contractAddress: AAPL_TOKEN }], currentMultiplier: "1.0", tokenDecimals: 18, status: "ASSET_STATUS_ACTIVE" }, { tokenSymbol: "ZZZZ", deployments: [{ chainId: 4663, contractAddress: "0x9999999999999999999999999999999999999999" }] }] };

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.SEC_USER_AGENT;
  setStockTokensForTest(null);
  clearSecCache();
});

test("bad input is a 400, no SEC_USER_AGENT a 503, a token off Robinhood's list a 404, all before the SEC is asked", async () => {
  delete process.env.TOOLS_API_KEY;
  globalThis.fetch = async () => assert.fail("nothing should be fetched");
  setStockTokensForTest(LIST);
  assert.equal((await call({ query: { token: "0x12" } })).body.error, "bad_token");
  assert.equal((await call({ query: {} })).body.error, "bad_symbol");
  const off = await call({ query: { symbol: "AAPL" } });
  assert.deepEqual([off.code, off.body.error], [503, "not_configured"]);
  process.env.SEC_USER_AGENT = "no email here";
  assert.equal((await call({ query: { symbol: "AAPL" } })).body.error, "not_configured");
  process.env.SEC_USER_AGENT = "Autonomo team@autonomo.fun";
  const r = await call({ query: { token: "0x1234567890123456789012345678901234567890" } });
  assert.deepEqual([r.code, r.body.error], [404, "not_listed"]);
});

test("end to end: every request names us, Form 4s read from their raw XML, the answer traces each figure", async () => {
  delete process.env.TOOLS_API_KEY;
  process.env.SEC_USER_AGENT = "Autonomo team@autonomo.fun";
  setStockTokensForTest(LIST);
  const now = Date.now();
  const sub = submissionsFor(now);
  const seen = [];
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    seen.push(u);
    assert.equal(init.headers["user-agent"], "Autonomo team@autonomo.fun");
    const json = (b) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
    if (u === "https://www.sec.gov/files/company_tickers.json") return json(tickers());
    if (u === "https://data.sec.gov/submissions/CIK0000320193.json") return json(sub);
    if (u === "https://data.sec.gov/api/xbrl/companyfacts/CIK0000320193.json") return json(FACTS);
    const file = u.split("/").pop();
    if (FORM4[file]) return new Response(FORM4[file], { status: 200 });
    return new Response("not found", { status: 404 });
  };
  const r = await call({ query: { token: AAPL_TOKEN } });
  assert.equal(r.code, 200, JSON.stringify(r.body));
  const b = r.body;
  assert.deepEqual([b.token.symbol, b.company.name, b.company.cik, b.company.fiscalYearEnd], ["AAPL", "Apple Inc.", 320193, "09-26"]);
  assert.equal(b.insiders.filings, 3);
  assert.equal(b.insiders.filingsRead, 3);
  assert.equal(b.figures.latestYear.revenue.accession, "k26");
  assert.deepEqual(b.flags.map((f) => f.code), ["late_filing", "leadership_change"]);
  assert.equal(seen.length, 6, "tickers, submissions, facts and three Form 4s");
  assert.ok(seen.every((u) => /^https:\/\/(www|data)\.sec\.gov\//.test(u)));

  // Again within 15 minutes: nothing is asked.
  seen.length = 0;
  assert.equal((await call({ query: { symbol: "AAPL" } })).code, 200);
  assert.equal(seen.length, 0);

  // A Stock Token whose ticker no SEC filer has: 404.
  const none = await call({ query: { symbol: "ZZZZ" } });
  assert.deepEqual([none.code, none.body.error], [404, "no_sec_filings"]);
});

test("the SEC limiting us is a 503 that says so", async () => {
  delete process.env.TOOLS_API_KEY;
  process.env.SEC_USER_AGENT = "Autonomo team@autonomo.fun";
  setStockTokensForTest({ assets: [{ tokenSymbol: "MSFT", deployments: [{ chainId: 4663, contractAddress: "0x8888888888888888888888888888888888888888" }] }] });
  globalThis.fetch = async () => new Response("Request Rate Threshold Exceeded", { status: 403 });
  const r = await call({ query: { symbol: "MSFT" } });
  assert.deepEqual([r.code, r.body.error, r.headers["Retry-After"]], [503, "source_unavailable", "60"]);
  assert.match(r.body.message, /limiting/);
});
