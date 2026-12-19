// U.S. macro numbers from the agencies that publish them. Used by Macro Brief (api/macro.js).
//
// Sources, both U.S. federal agencies, whose published data is in the public domain:
//   - Bureau of Labor Statistics (BLS), Public Data API: consumer prices (CPI), unemployment, payrolls. Its terms ask
//     every product to say that "BLS.gov cannot vouch for the data or analyses derived from these data after the data
//     have been retrieved from BLS.gov", and not to use its logo. The sentence goes out in every answer (`notices`).
//     BLS_API_KEY (free, registered with a team email, renewed yearly) gives version 2 and 500 queries a day; without it
//     version 1 is used, 25 queries a day, which the cache below keeps us under.
//   - U.S. Treasury, Daily Treasury Par Yield Curve Rates, from its XML feed on home.treasury.gov.
// Neither agency is named in a way that suggests it endorses Autonomo.
//
// Nothing here goes through FRED: FRED's terms require a notice, a link to its terms, and permission for the series it
// republishes under a third party's copyright. These are the agencies' own numbers, read where they publish them.

const BLS_V2 = "https://api.bls.gov/publicAPI/v2/timeseries/data/";
const BLS_V1 = "https://api.bls.gov/publicAPI/v1/timeseries/data/";
const TREASURY = "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml";
const TIMEOUT_MS = 10_000;

export const BLS_NOTICE = "BLS.gov cannot vouch for the data or analyses derived from these data after the data have been retrieved from BLS.gov.";

export const SERIES = {
  cpi: "CUUR0000SA0", // CPI-U, all items, not seasonally adjusted: year-over-year change
  core: "CUUR0000SA0L1E", // CPI-U less food and energy, not seasonally adjusted
  cpiSa: "CUSR0000SA0", // CPI-U, all items, seasonally adjusted: month-over-month change
  unemployment: "LNS14000000", // unemployment rate, seasonally adjusted
  payrolls: "CES0000000001", // total nonfarm payrolls, thousands, seasonally adjusted
};

const MONTH = /^M(0[1-9]|1[0-2])$/;
const round = (x, d = 2) => (x === null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);

/** Map(seriesID -> monthly points, newest first: { year, month, value, preliminary }). Throws when BLS refused. Pure. */
export function blsSeries(json) {
  if (json?.status !== "REQUEST_SUCCEEDED") throw new Error(`BLS: ${json?.status ?? "no status"} ${[json?.message].flat().join(" ")}`.trim());
  const out = new Map();
  for (const s of json.Results?.series ?? []) {
    const points = (s.data ?? [])
      .filter((d) => MONTH.test(d.period) && d.value !== "-" && Number.isFinite(Number(d.value)))
      .map((d) => ({ year: Number(d.year), month: Number(d.period.slice(1)), value: Number(d.value), preliminary: (d.footnotes ?? []).some((f) => f?.code === "P") }))
      .sort((a, b) => b.year - a.year || b.month - a.month);
    out.set(s.seriesID, points);
  }
  return out;
}

const period = (p) => (p ? `${p.year}-${String(p.month).padStart(2, "0")}` : null);
const sameMonthBefore = (points, p, years = 1) => points.find((x) => x.year === p.year - years && x.month === p.month) ?? null;

/** Inflation and the labor market, from blsSeries' Map. Pure. */
export function blsBrief(series) {
  const yoy = (id) => {
    const pts = series.get(id) ?? [];
    const last = pts[0];
    const before = last && sameMonthBefore(pts, last);
    return last && before ? { value: round((last.value / before.value - 1) * 100), period: period(last), preliminary: last.preliminary } : null;
  };
  const sa = series.get(SERIES.cpiSa) ?? [];
  const u = series.get(SERIES.unemployment) ?? [];
  const p = series.get(SERIES.payrolls) ?? [];
  return {
    inflation: {
      cpiYoY: yoy(SERIES.cpi),
      coreCpiYoY: yoy(SERIES.core),
      cpiMoM: sa[0] && sa[1] ? { value: round((sa[0].value / sa[1].value - 1) * 100), period: period(sa[0]), seasonallyAdjusted: true } : null,
      unit: "percent",
    },
    labor: {
      unemploymentRate: u[0] ? { value: u[0].value, previous: u[1]?.value ?? null, period: period(u[0]), preliminary: u[0].preliminary } : null,
      payrollsChange: p[0] && p[1] ? { value: round(p[0].value - p[1].value, 0), period: period(p[0]), preliminary: p[0].preliminary, unit: "thousands of jobs" } : null,
    },
  };
}

// The tenors in Treasury's feed (its element names) and how they're given out.
const TENORS = [["BC_1MONTH", "1m"], ["BC_3MONTH", "3m"], ["BC_6MONTH", "6m"], ["BC_1YEAR", "1y"], ["BC_2YEAR", "2y"], ["BC_5YEAR", "5y"], ["BC_10YEAR", "10y"], ["BC_30YEAR", "30y"]];

/** The daily curves in one month's feed, newest first: [{ date, '1m': 4.2, … }]. Pure. */
export function treasuryCurves(xml) {
  const out = [];
  for (const [, props] of String(xml ?? "").matchAll(/<m:properties>([\s\S]*?)<\/m:properties>/g)) {
    const date = props.match(/<d:NEW_DATE(?:\s[^>]*)?>([^<]+)</)?.[1]?.slice(0, 10);
    if (!date) continue;
    const row = { date };
    for (const [el, key] of TENORS) {
      const v = props.match(new RegExp(`<d:${el}(?:\\s[^>]*)?>([^<]*)<`))?.[1]; // the name must end there: BC_30YEAR is not BC_30YEARDISPLAY
      row[key] = v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null;
    }
    out.push(row);
  }
  return out.sort((a, b) => (a.date < b.date ? 1 : -1));
}

/** The newest curve, its spreads, and the day before for comparison. Null when there is no curve. Pure. */
export function ratesBrief(curves) {
  const [now, before] = curves;
  if (!now) return null;
  const spread = (a, b) => (now[a] !== null && now[b] !== null ? round((now[a] - now[b]) * 100, 0) : null);
  const s10_2 = spread("10y", "2y");
  const s10_3m = spread("10y", "3m");
  const { date, ...yields } = now;
  return {
    date,
    yields,
    unit: "percent",
    spreadsBps: { "10y-2y": s10_2, "10y-3m": s10_3m },
    inverted: { "10y-2y": s10_2 === null ? null : s10_2 < 0, "10y-3m": s10_3m === null ? null : s10_3m < 0 },
    previous: before ? { date: before.date, "2y": before["2y"], "10y": before["10y"] } : null,
  };
}

// ---------------------------------------------------------------- reading the agencies

/** Monthly points of some BLS series for this year and the last: Map(seriesID -> points, newest first). One query. */
export async function fetchBls(ids, nowMs = Date.now()) {
  const year = new Date(nowMs).getUTCFullYear();
  const key = process.env.BLS_API_KEY?.trim();
  const body = { seriesid: ids, startyear: String(year - 1), endyear: String(year), ...(key ? { registrationkey: key } : {}) };
  const res = await fetch(key ? BLS_V2 : BLS_V1, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`BLS answered ${res.status}`);
  return blsSeries(await res.json());
}

export const readBls = async (nowMs = Date.now()) => blsBrief(await fetchBls(Object.values(SERIES), nowMs));

/** Treasury's daily par yield curves, newest first: this month's feed, and last month's when this one has fewer than
 * `want` days (Macro Brief wants 2: today and the day before; Public Data up to 20). */
export async function fetchCurves(nowMs = Date.now(), want = 2) {
  const month = (d) => `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  const now = new Date(nowMs);
  const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const get = async (m) => {
    const res = await fetch(`${TREASURY}?data=daily_treasury_yield_curve&field_tdr_date_value_month=${m}`, { headers: { accept: "application/xml" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`Treasury answered ${res.status}`);
    return treasuryCurves(await res.text());
  };
  let curves = await get(month(now));
  if (curves.length < want) curves = [...curves, ...(await get(month(last)))];
  if (!curves.length) throw new Error("Treasury's feed had no curve");
  return curves;
}

export const readTreasury = async (nowMs = Date.now()) => ratesBrief(await fetchCurves(nowMs));
