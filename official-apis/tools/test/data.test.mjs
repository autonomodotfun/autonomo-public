// Offline tests for Public Data (api/data.js): no network. Fixtures follow each agency's documented format; the numbers
// are made up. Run from official-apis/tools: node --test test/

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import handler, { resetPublicDataForTest } from "../api/data.js";
import { BLS_NOTICE } from "../api/_macro.js";
import { setSanctionsForTest } from "../api/_sanctions.js";
import { clearSecCache } from "../api/_sec.js";

const call = async (query) => {
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await handler({ headers: {}, query }, res);
  return res;
};
const LISTED = "0x4444444444444444444444444444444444444444";
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  resetPublicDataForTest();
  setSanctionsForTest(null);
  clearSecCache();
  for (const k of ["SEC_USER_AGENT", "BLS_API_KEY", "BLS_DAILY_MAX", "TOOLS_API_KEY"]) delete process.env[k];
});

test("bad input is a 400 before anything is fetched", async () => {
  globalThis.fetch = async () => assert.fail("nothing should be fetched");
  for (const [q, error] of [
    [{ source: "fred" }, "bad_source"],
    [{ source: "constructor" }, "bad_source"],
    [{ source: "sec", ticker: "../x" }, "bad_ticker"],
    [{ source: "sec", ticker: "AAPL", what: "prices" }, "bad_what"],
    [{ source: "ofac", address: "0x12" }, "bad_address"],
    [{ source: "bls" }, "bad_series"],
    [{ source: "bls", series: "A1,B2,C3,D4,E5,F6".replace(/(\w\d)/g, "$1XXXXX") }, "bad_series"],
    [{ source: "bls", series: "CUUR0000SA0;DROP" }, "bad_series"],
    [{ source: "treasury", days: "99" }, "bad_days"],
  ]) {
    const r = await call(q);
    assert.deepEqual([r.code, r.body.error], [400, error], JSON.stringify(q));
  }
  const off = await call({ source: "sec", ticker: "AAPL" });
  assert.deepEqual([off.code, off.body.error, off.headers["Retry-After"]], [503, "not_configured", "60"]);
});

test("ofac: listed or not, never 'clean', and a 503 without the list", async () => {
  globalThis.fetch = async () => new Response("down", { status: 500 });
  assert.equal((await call({ source: "ofac", address: LISTED })).code, 503);
  setSanctionsForTest(new Map([[LISTED, [{ entry: 9001, name: "EXAMPLE MIXER", type: "entity", programs: ["CYBER2"], currencies: ["ETH"] }]]]));
  const yes = await call({ source: "ofac", address: LISTED.toUpperCase().replace("0X", "0x") });
  assert.deepEqual([yes.code, yes.body.listed, yes.body.entries[0].name], [200, true, "EXAMPLE MIXER"]);
  const no = await call({ source: "ofac", address: "0x1111111111111111111111111111111111111111" });
  assert.deepEqual([no.body.listed, no.body.entries], [false, []]);
  assert.match(no.body.note, /not likely to be exhaustive/);
  assert.doesNotMatch(JSON.stringify(no.body), /clean|safe/i);
  assert.equal(no.body.sourceInfo.name, "OFAC Specially Designated Nationals list (U.S. Treasury)");
});

const pt = (year, month, value) => ({ year: String(year), period: `M${String(month).padStart(2, "0")}`, value: String(value), footnotes: [{}] });
const blsAnswer = (ids) => ({ status: "REQUEST_SUCCEEDED", Results: { series: ids.map((id) => ({ seriesID: id, data: id === "NOSUCH0001" ? [] : [pt(2026, 11, 330), pt(2026, 10, 329.5)] })) } });

test("bls: the notice in every answer, a series kept 6 hours, only the missing ones asked, the day's queries capped", async () => {
  const asked = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    asked.push(body.seriesid);
    return new Response(JSON.stringify(blsAnswer(body.seriesid)), { status: 200 });
  };
  const a = await call({ source: "bls", series: "cuur0000sa0, LNS14000000" });
  assert.equal(a.code, 200);
  assert.equal(a.body.notices[0], BLS_NOTICE);
  assert.deepEqual(a.body.series[0], { id: "CUUR0000SA0", found: true, points: [{ period: "2026-11", value: 330, preliminary: false }, { period: "2026-10", value: 329.5, preliminary: false }] });
  await call({ source: "bls", series: "LNS14000000,CES0000000001" });
  assert.deepEqual(asked, [["CUUR0000SA0", "LNS14000000"], ["CES0000000001"]]);
  // An unknown series is a 404, and asking again costs no query.
  assert.equal((await call({ source: "bls", series: "NOSUCH0001" })).code, 404);
  assert.equal((await call({ source: "bls", series: "NOSUCH0001" })).code, 404);
  assert.equal(asked.length, 3);
  // The cap: 3 queries used; with a cap of 3 a new series is refused, a kept one still answers.
  process.env.BLS_DAILY_MAX = "3";
  const over = await call({ source: "bls", series: "NEWSERIES01" });
  assert.deepEqual([over.code, over.body.error], [503, "daily_limit"]);
  assert.equal((await call({ source: "bls", series: "CUUR0000SA0" })).code, 200);
  assert.equal(asked.length, 3);
});

const entry = (date, ten) => `<entry><content><m:properties><d:NEW_DATE m:type="Edm.DateTime">${date}T00:00:00</d:NEW_DATE><d:BC_2YEAR m:type="Edm.Double">3.6</d:BC_2YEAR><d:BC_10YEAR m:type="Edm.Double">${ten}</d:BC_10YEAR></m:properties></content></entry>`;
test("treasury: the newest days first, last month's too when this one is short, read once an hour", async () => {
  const d = new Date();
  const thisMonth = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  const asked = [];
  globalThis.fetch = async (url) => {
    assert.match(String(url), /^https:\/\/home\.treasury\.gov\//);
    const month = String(url).match(/month=(\d{6})/)[1];
    asked.push(month);
    // Early in a month there are only a few days: 3 this month, 2 the month before.
    const body = month === thisMonth ? `${entry("2026-12-09", 4.0)}${entry("2026-12-10", 4.1)}${entry("2026-12-11", 4.2)}` : `${entry("2026-11-27", 3.8)}${entry("2026-11-30", 3.9)}`;
    return new Response(`<feed>${body}</feed>`, { status: 200 });
  };
  const r = await call({ source: "treasury", days: "2" });
  assert.deepEqual(r.body.curves.map((c) => [c.date, c["10y"]]), [["2026-12-11", 4.2], ["2026-12-10", 4.1]]);
  assert.deepEqual(r.body.notices, ["Data as the agency published it. The agency doesn't endorse this service."]);
  // Asking for more days than this month has gives last month's too, newest first, from the copy already read.
  assert.deepEqual((await call({ source: "treasury", days: "20" })).body.curves.map((c) => c.date), ["2026-12-11", "2026-12-10", "2026-12-09", "2026-11-30", "2026-11-27"]);
  assert.equal(asked.length, 2);
  assert.equal(asked[0], thisMonth);
});

test("sec: any ticker, filings or figures, every request naming us; an unknown ticker is a 404", async () => {
  process.env.SEC_USER_AGENT = "Autonomo team@autonomo.fun";
  const tickers = { 0: { cik_str: 320193, ticker: "AAPL", title: "Apple Inc." } };
  for (let i = 0; i < 1200; i++) tickers[i + 1] = { cik_str: 900000 + i, ticker: `T${i}`, title: `Company ${i}` };
  const today = new Date().toISOString().slice(0, 10);
  const sub = { cik: "320193", name: "Apple Inc.", filings: { recent: { accessionNumber: ["0000320193-26-000100", "0000320193-26-000101"], filingDate: [today, today], reportDate: ["", ""], form: ["8-K", "4"], items: ["4.02", ""], primaryDocument: ["a.htm", "xslF345X05/f4.xml"] } } };
  const facts = { facts: { "us-gaap": { Assets: { units: { USD: [{ val: 360e9, end: "2026-09-26", form: "10-K", filed: "2026-10-30", accn: "k26" }] } } } } };
  globalThis.fetch = async (url, init) => {
    assert.equal(init.headers["user-agent"], "Autonomo team@autonomo.fun");
    const u = String(url);
    const json = (b) => new Response(JSON.stringify(b), { status: 200 });
    if (u.endsWith("company_tickers.json")) return json(tickers);
    if (u.includes("/submissions/")) return json(sub);
    if (u.includes("/companyfacts/")) return json(facts);
    return assert.fail(`unexpected ${u}`);
  };
  const f = await call({ source: "sec", ticker: "aapl" });
  assert.equal(f.code, 200, JSON.stringify(f.body));
  assert.deepEqual([f.body.company, f.body.filings.length, f.body.filings[0].form, f.body.flags[0].code], [{ name: "Apple Inc.", cik: 320193 }, 1, "8-K", "restatement"]);
  const g = await call({ source: "sec", ticker: "AAPL", what: "figures" });
  assert.deepEqual([g.body.figures.balanceSheet.totalAssets.value, g.body.figures.balanceSheet.totalAssets.accession], [360e9, "k26"]);
  const none = await call({ source: "sec", ticker: "NOPE" });
  assert.deepEqual([none.code, none.body.error], [404, "not_found"]);
});
