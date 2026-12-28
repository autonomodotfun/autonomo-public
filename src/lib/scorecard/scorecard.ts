// The scorecard: what the price did after a Token Report was sold, by the light the report gave.
//
// A light is only worth something if a green one is followed by fewer crashes than a red one. Nobody knew whether
// that holds, so every Token Report that is sold leaves one row: the light, its flags and the price then. A cron
// reads the price again 6, 24 and 72 hours later, for free, and /scorecard adds the rows up by light.
//
// The rules, all of them here so the page can state them:
//   - A token counts once per UTC day: its first report sold that day. Asking about a token fifty times doesn't
//     make it weigh fifty times.
//   - Only reports with a price from a pool count. A token still on its bonding curve has no price published
//     anywhere free, and counting only the ones that later graduate would count the winners alone.
//   - The later price comes from the same pool while DexScreener lists it, otherwise from the token's deepest pool.
//   - A mark that is read too long after its time isn't a fair reading and counts as no price.
//   - Who paid is never stored.
//
// This file is the arithmetic, with no database in it (scorecard-store.ts has that).

export const LIGHTS = ["green", "orange", "red"] as const;
export type Light = (typeof LIGHTS)[number];

/** The marks: how long after the report the price is read again, and how late a reading may be and still count. */
export const MARKS = [
  { key: "6h", hours: 6, graceHours: 1 },
  { key: "24h", hours: 24, graceHours: 2 },
  { key: "72h", hours: 72, graceHours: 4 },
] as const;
export type MarkKey = (typeof MARKS)[number]["key"];

/** A fall this deep from the report's price is a crash: the same line Token Report's own `price_crash` draws. */
export const CRASH_PERCENT = -30;
/** Under this many readings a share says little, and the page says so instead of showing it. */
export const MIN_READINGS = 20;

const HOUR = 3_600_000;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const isLight = (v: unknown): v is Light => (LIGHTS as readonly string[]).includes(v as string);

export type NewOutcome = {
  chain: string;
  token: string;
  day: string;
  at: Date;
  symbol: string | null;
  light: Light;
  flags: string[];
  priceUsd: number;
  pool: string | null;
  exitUsd: number | null;
  roundTripPct: number | null;
};

/** The row a sold Token Report leaves, or null when it doesn't count: no light, or no price from a pool. */
export function outcomeFromReport(body: unknown, now = Date.now()): NewOutcome | null {
  const b = body as Record<string, any> | null;
  const token = String(b?.token?.address ?? "").toLowerCase();
  const chain = String(b?.token?.chain ?? "");
  const light = b?.verdict?.light;
  const price = num(b?.price?.usd);
  if (!/^0x[0-9a-f]{40}$/.test(token) || (chain !== "robinhood" && chain !== "base") || !isLight(light)) return null;
  if (b?.price?.from !== "DexScreener" || price === null || price <= 0) return null;
  const flags = Array.isArray(b?.verdict?.flags) ? b.verdict.flags.map((f: any) => String(f?.code ?? "")).filter((c: string) => /^[a-z0-9_]{1,40}$/.test(c)) : [];
  const at = new Date(now);
  const pool = String(b?.price?.pool ?? "").toLowerCase();
  return {
    chain,
    token,
    day: at.toISOString().slice(0, 10),
    at,
    symbol: typeof b?.token?.symbol === "string" ? b.token.symbol.replace(/[^\x20-\x7e]/g, "").slice(0, 20) || null : null,
    light,
    flags: flags.slice(0, 20),
    priceUsd: price,
    pool: /^0x[0-9a-f]{40,64}$/.test(pool) ? pool : null,
    exitUsd: num(b?.price?.exitLiquidityUsd),
    // Kept as what $100 lost: a report that could only give the loss on $10 has none.
    roundTripPct: b?.cost?.forUsd === 100 ? num(b.cost.roundTripLossPercent) : null,
  };
}

export type MarkState = { at: Date; read6hAt: Date | null; read24hAt: Date | null; read72hAt: Date | null };

/**
 * The marks of a row that are due and not yet read. `fair` is false once the reading would come too long after the
 * mark: it is then closed with no price, so a cron that was down for a day doesn't pass off a 30 hour price as the
 * 6 hour one.
 */
export function dueMarks(row: MarkState, now = Date.now()): { key: MarkKey; fair: boolean }[] {
  const read: Record<MarkKey, Date | null> = { "6h": row.read6hAt, "24h": row.read24hAt, "72h": row.read72hAt };
  const out: { key: MarkKey; fair: boolean }[] = [];
  for (const m of MARKS) {
    if (read[m.key]) continue;
    const due = row.at.getTime() + m.hours * HOUR;
    if (now < due) continue;
    out.push({ key: m.key, fair: now <= due + m.graceHours * HOUR });
  }
  return out;
}

export type MarketPrice = { priceUsd: number | null; exitUsd: number | null };

const low = (v: unknown) => String(v ?? "").toLowerCase();
const parsed = (v: unknown) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
// Dollar tokens a pool can be paired with, and ETH in its forms, on both chains.
const DOLLARS = new Set(["0x5fc5360d0400a0fd4f2af552add042d716f1d168", "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"]); // USDG, USDC on Base
const ETHERS = new Set(["0x0000000000000000000000000000000000000000", "0x0bd7d308f8e1639fab988df18a8011f41eacad73", "0x4200000000000000000000000000000000000006"]);

/**
 * Each asked token's price from one DexScreener answer: from the pool the report read when it is still listed
 * (`pools`: token -> pool), otherwise from the token's deepest pool. Tokens with no pool are left out.
 */
export function pricesFrom(pairs: unknown, pools: Map<string, string | null> = new Map()): Map<string, MarketPrice> {
  const best = new Map<string, { same: boolean; liquidity: number; price: MarketPrice }>();
  if (!Array.isArray(pairs)) return new Map();
  for (const p of pairs as Record<string, any>[]) {
    const token = low(p.baseToken?.address);
    if (!token) continue;
    const liquidity = parsed(p.liquidity?.usd) ?? 0;
    const same = Boolean(pools.get(token)) && low(p.pairAddress) === pools.get(token);
    const have = best.get(token);
    if (have && (have.same || (!same && have.liquidity >= liquidity))) continue;
    const quote = low(p.quoteToken?.address);
    const side = parsed(p.liquidity?.quote);
    const priceUsd = parsed(p.priceUsd);
    const priceNative = parsed(p.priceNative);
    // The other side of the pool in dollars: a dollar token as it is, ETH at the pair's own ETH price.
    const exitUsd = side === null ? null : DOLLARS.has(quote) ? side : ETHERS.has(quote) && priceUsd && priceNative ? (side * priceUsd) / priceNative : null;
    best.set(token, { same, liquidity, price: { priceUsd: priceUsd !== null && priceUsd > 0 ? priceUsd : null, exitUsd } });
  }
  return new Map([...best].map(([token, b]) => [token, b.price]));
}

export type OutcomeRow = {
  token: string;
  light: string;
  house: boolean;
  priceUsd: number;
  at: Date;
  read6hAt: Date | null;
  price6h: number | null;
  read24hAt: Date | null;
  price24h: number | null;
  read72hAt: Date | null;
  price72h: number | null;
};

export type MarkSummary = {
  /** Reports whose mark has been read, with a price or without. */
  read: number;
  /** Of those, the ones with a price: the readings the shares below are of. */
  priced: number;
  /** The share that fell CRASH_PERCENT or more, from 0 to 1. Null under MIN_READINGS readings. */
  crashed: number | null;
  /** The share that ended above the report's price. Null under MIN_READINGS readings. */
  rose: number | null;
  /** The middle change, in percent. Null under MIN_READINGS readings. */
  medianPercent: number | null;
};
export type LightSummary = { light: Light; reports: number; tokens: number; marks: Record<MarkKey, MarkSummary> };
export type Scorecard = { reports: number; tokens: number; house: number; since: string | null; lights: LightSummary[] };

function median(values: number[]) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** The scorecard from the rows: for each light and each mark, how many readings and what the price had done. */
export function summarize(rows: OutcomeRow[]): Scorecard {
  const counted = rows.filter((r) => isLight(r.light) && r.priceUsd > 0);
  const priceAt = (r: OutcomeRow, key: MarkKey) => (key === "6h" ? [r.read6hAt, r.price6h] : key === "24h" ? [r.read24hAt, r.price24h] : [r.read72hAt, r.price72h]) as [Date | null, number | null];
  const lights = LIGHTS.map((light) => {
    const mine = counted.filter((r) => r.light === light);
    const marks = {} as Record<MarkKey, MarkSummary>;
    for (const m of MARKS) {
      const read = mine.filter((r) => priceAt(r, m.key)[0]);
      // Rounded to a hundredth of a percent, so a fall of exactly 30% is on the line whatever the floats say.
      const changes = read
        .map((r) => priceAt(r, m.key)[1])
        .map((p, i) => (p === null ? null : Math.round((p / read[i].priceUsd - 1) * 10_000) / 100))
        .filter((c): c is number => c !== null);
      const enough = changes.length >= MIN_READINGS;
      marks[m.key] = {
        read: read.length,
        priced: changes.length,
        crashed: enough ? changes.filter((c) => c <= CRASH_PERCENT).length / changes.length : null,
        rose: enough ? changes.filter((c) => c > 0).length / changes.length : null,
        medianPercent: enough ? median(changes) : null,
      };
    }
    return { light, reports: mine.length, tokens: new Set(mine.map((r) => r.token)).size, marks };
  });
  const first = counted.reduce<Date | null>((min, r) => (!min || r.at < min ? r.at : min), null);
  return {
    reports: counted.length,
    tokens: new Set(counted.map((r) => r.token)).size,
    house: counted.filter((r) => r.house).length,
    since: first ? first.toISOString() : null,
    lights,
  };
}
