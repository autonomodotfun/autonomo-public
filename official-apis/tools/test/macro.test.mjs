// Offline tests for Macro Brief (api/_macro.js, api/macro.js): no network. BLS answers are built in the shape of its
// Public Data API (status, Results.series[].data[] with year, period "M01"…"M12", value and footnotes), and Treasury's in
// the shape of its daily par yield curve XML feed (Atom entries with m:properties and d:BC_… elements). The numbers are
// made up for the tests. Run from official-apis/tools: node --test test/

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import handler, { macroAnswer, setMacroForTest } from "../api/macro.js";
import { BLS_NOTICE, blsBrief, blsSeries, ratesBrief, SERIES, treasuryCurves } from "../api/_macro.js";

const pt = (year, month, value, prelim = false) => ({ year: String(year), period: `M${String(month).padStart(2, "0")}`, periodName: "x", value: String(value), footnotes: prelim ? [{ code: "P", text: "preliminary" }] : [{}] });
const BLS = {
  status: "REQUEST_SUCCEEDED",
  responseTime: 120,
  message: [],
  Results: {
    series: [
      { seriesID: SERIES.cpi, data: [pt(2026, 11, 330.0), pt(2026, 10, 329.5), { year: "2025", period: "M13", value: "320.0", footnotes: [] }, pt(2025, 11, 320.0)] },
      { seriesID: SERIES.core, data: [pt(2026, 11, 336.6), pt(2025, 11, 327.0)] },
      { seriesID: SERIES.cpiSa, data: [pt(2026, 11, 331.0), pt(2026, 10, 330.34)] },
      { seriesID: SERIES.unemployment, data: [pt(2026, 11, 4.3), pt(2026, 10, 4.2)] },
      { seriesID: SERIES.payrolls, data: [pt(2026, 11, 160_250, true), pt(2026, 10, 160_100, true), pt(2026, 9, 160_000)] },
    ],
  },
};

// The display column comes first here on purpose: it must not be read as the 30-year yield.
const entry = (date, y) => `<entry><content type="application/xml"><m:properties><d:Id m:type="Edm.Int32">1</d:Id><d:NEW_DATE m:type="Edm.DateTime">${date}T00:00:00</d:NEW_DATE><d:BC_30YEARDISPLAY m:type="Edm.Double">9.99</d:BC_30YEARDISPLAY>${Object.entries(y)
  .map(([k, v]) => `<d:${k} m:type="Edm.Double">${v}</d:${k}>`)
  .join("")}</m:properties></content></entry>`;
const curve = (shift) => ({ BC_1MONTH: 4.2 + shift, BC_1_5MONTH: 4.19, BC_3MONTH: 4.1 + shift, BC_6MONTH: 3.95, BC_1YEAR: 3.8, BC_2YEAR: 3.62 + shift, BC_5YEAR: 3.7, BC_10YEAR: 4.05 + shift, BC_30YEAR: 4.6 });
const FEED = `<?xml version="1.0" encoding="utf-8" standalone="yes"?><feed xml:base="https://home.treasury.gov/" xmlns="http://www.w3.org/2005/Atom" xmlns:d="http://schemas.microsoft.com/ado/2007/08/dataservices" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata">${entry("2026-12-10", curve(0.01))}${entry("2026-12-11", curve(0))}</feed>`;

test("BLS: monthly points only (no annual average), newest first, preliminary marked; a refusal throws", () => {
  const s = blsSeries(BLS);
  assert.deepEqual(s.get(SERIES.cpi).map((p) => `${p.year}-${p.month}`), ["2026-11", "2026-10", "2025-11"]);
  assert.equal(s.get(SERIES.payrolls)[0].preliminary, true);
  assert.throws(() => blsSeries({ status: "REQUEST_NOT_PROCESSED", message: ["daily threshold reached"] }), /REQUEST_NOT_PROCESSED daily threshold/);
});

test("BLS brief: year-over-year against the same month, month-over-month seasonally adjusted, payroll change", () => {
  const b = blsBrief(blsSeries(BLS));
  assert.deepEqual(b.inflation.cpiYoY, { value: 3.13, period: "2026-11", preliminary: false });
  assert.deepEqual(b.inflation.coreCpiYoY, { value: 2.94, period: "2026-11", preliminary: false });
  assert.deepEqual(b.inflation.cpiMoM, { value: 0.2, period: "2026-11", seasonallyAdjusted: true });
  assert.deepEqual(b.labor.unemploymentRate, { value: 4.3, previous: 4.2, period: "2026-11", preliminary: false });
  assert.deepEqual(b.labor.payrollsChange, { value: 150, period: "2026-11", preliminary: true, unit: "thousands of jobs" });
  // A missing month a year back: no year-over-year, rather than a wrong one.
  const gap = blsBrief(blsSeries({ status: "REQUEST_SUCCEEDED", Results: { series: [{ seriesID: SERIES.cpi, data: [pt(2026, 11, 330), pt(2025, 10, 320)] }] } }));
  assert.equal(gap.inflation.cpiYoY, null);
});

test("Treasury: newest curve first, the 1.5-month and display columns ignored, spreads in basis points", () => {
  const curves = treasuryCurves(FEED);
  assert.deepEqual(curves.map((c) => c.date), ["2026-12-11", "2026-12-10"]);
  assert.deepEqual(curves[0], { date: "2026-12-11", "1m": 4.2, "3m": 4.1, "6m": 3.95, "1y": 3.8, "2y": 3.62, "5y": 3.7, "10y": 4.05, "30y": 4.6 });
  const r = ratesBrief(curves);
  assert.deepEqual(r.spreadsBps, { "10y-2y": 43, "10y-3m": -5 });
  assert.deepEqual(r.inverted, { "10y-2y": false, "10y-3m": true });
  assert.deepEqual(r.previous, { date: "2026-12-10", "2y": 3.63, "10y": 4.06 });
  assert.equal(ratesBrief([]), null);
});

test("answer: the BLS notice always, stale after an hour, nothing after a day", () => {
  const now = Date.parse("2026-12-14T12:00:00Z");
  const state = (age) => ({ bls: { at: now - age, value: blsBrief(blsSeries(BLS)) }, treasury: { at: now, value: ratesBrief(treasuryCurves(FEED)) } });
  const a = macroAnswer(state(10 * 60_000), now);
  assert.equal(a.notices[0], BLS_NOTICE);
  assert.equal(a.stale, false);
  assert.equal(macroAnswer(state(2 * 3_600_000), now).stale, true);
  assert.equal(macroAnswer(state(25 * 3_600_000), now), null);
  assert.equal(macroAnswer({ bls: null, treasury: state(0).treasury }, now), null);
});

// ---------------------------------------------------------------- the route

const call = async () => {
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await handler({ headers: {}, query: {} }, res);
  return res;
};
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  setMacroForTest(null);
  delete process.env.BLS_API_KEY;
});

test("end to end: one read of each agency shared by callers, v2 with a key, v1 without; a failure is a 503 then a pause", async () => {
  delete process.env.TOOLS_API_KEY;
  process.env.BLS_API_KEY = "test-key";
  const asked = [];
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    asked.push(u);
    if (u.startsWith("https://api.bls.gov/")) {
      const body = JSON.parse(init.body);
      assert.deepEqual(body.seriesid, Object.values(SERIES));
      assert.equal(body.registrationkey, u.includes("/v2/") ? "test-key" : undefined);
      return new Response(JSON.stringify(BLS), { status: 200 });
    }
    assert.match(u, /^https:\/\/home\.treasury\.gov\/resource-center\/data-chart-center\/interest-rates\/pages\/xml\?data=daily_treasury_yield_curve&field_tdr_date_value_month=\d{6}$/);
    return new Response(FEED, { status: 200 });
  };
  const [a, b] = await Promise.all([call(), call()]);
  assert.deepEqual([a.code, b.code], [200, 200]);
  assert.equal(asked.filter((u) => u.includes("bls.gov")).length, 1, "callers at the same moment share one read");
  assert.ok(asked[0].includes("/v2/"));
  assert.equal(a.body.rates.date, "2026-12-11");
  assert.equal(a.body.inflation.cpiYoY.value, 3.13);
  assert.equal((await call()).code, 200);
  assert.equal(asked.filter((u) => u.includes("bls.gov")).length, 1, "the hour's answer is reused");

  // Without a key: version 1.
  setMacroForTest(null);
  delete process.env.BLS_API_KEY;
  asked.length = 0;
  assert.equal((await call()).code, 200);
  assert.ok(asked.find((u) => u.includes("bls.gov")).includes("/v1/"));

  // Both agencies down and nothing kept: 503, then no new request for 5 minutes.
  setMacroForTest(null);
  asked.length = 0;
  globalThis.fetch = async (url) => (asked.push(String(url)), new Response("down", { status: 500 }));
  const down = await call();
  assert.deepEqual([down.code, down.headers["Retry-After"]], [503, "300"]);
  const n = asked.length;
  assert.equal((await call()).code, 503);
  assert.equal(asked.length, n, "not asked again right away");
});
