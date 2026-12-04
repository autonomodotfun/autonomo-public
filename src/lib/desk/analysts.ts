import type { AnalystName } from "@/lib/desk/mandate";

// The desk's analysts. Version 1 analysts are rules, not models: fixed thresholds (starting from Safe Swap's) and
// template sentences, so every signal is deterministic, cheap and easy to audit. Four read one Token Report
// (official-apis/tools/api/report.js); the market analyst reads the free DexScreener numbers.
//
// Each returns the same shape: a signal, a confidence from 0 to 100 and the reasons behind it.

export type Signal = { signal: "bullish" | "neutral" | "bearish"; confidence: number; reasons: string[] };
export type Signals = Record<AnalystName, Signal>;

/** The parts of a Token Report the desk reads. Every block can be missing, as in the API. */
export type TokenReport = {
  token: { address: string; symbol?: string | null; ageHours?: number | null; creator?: string | null };
  verdict: { light: "green" | "orange" | "red"; facts?: string[]; flags?: { level: string; code: string; message: string }[] };
  price?: { usd?: number | null; liquidityUsd?: number | null; exitLiquidityUsd?: number | null } | null;
  risk?: { level?: string | null; score?: number | null; flags?: { severity: string; text: string }[] } | null;
  holders?: {
    count?: number | null;
    largestWalletPercent?: number;
    top10WalletsPercent?: number;
    linkedGroupsPercent?: number;
    snipersStillHoldPercent?: number;
  } | null;
  dev?: {
    holdsPercent?: number;
    boughtPercent?: number;
    soldPercent?: number;
    sentPercent?: number;
    burnedPercent?: number;
    lockedPercent?: number;
    otherLaunches?: number | null;
    flags?: { code: string; severity: string; text: string }[];
    movesSince?: { outPercent: number; soldPercent: number; sentPercent: number; complete: boolean } | null;
  } | null;
  /** `showsToken`: whether the listed website prints this token's address; null when the page couldn't be read. */
  site?: { domain?: string; caution?: string; ageDays?: number | null; showsToken?: boolean | null } | null;
};

/** Free market numbers for one token, from its deepest DexScreener pool. */
export type Market = {
  priceUsd: number | null;
  liquidityUsd: number | null;
  exitUsd: number | null;
  volume24hUsd: number | null;
  change1h: number | null;
  change24h: number | null;
};

const pct = (v: number) => `${v.toFixed(1)}%`;
const usd = (v: number) => (v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(1)}k` : `$${Math.round(v)}`);
const say = (signal: Signal["signal"], confidence: number, ...reasons: string[]): Signal => ({ signal, confidence, reasons });

// Safe Swap's thresholds (official-apis/tools/api/swap.js, T): caution, then block.
const HOLDER_LIMITS = {
  largestWalletPercent: { at: [8, 15], label: "the largest wallet holds" },
  top10WalletsPercent: { at: [25, 40], label: "the ten largest wallets hold" },
  linkedGroupsPercent: { at: [5, 15], label: "wallets sharing a funder hold" },
  snipersStillHoldPercent: { at: [3, 10], label: "launch snipers still hold" },
} as const;

/** Risk: the Risk Checker's level and the report's light. */
export function riskAnalyst(r: TokenReport): Signal {
  if (r.verdict.light === "red") return say("bearish", 95, `The report's light is red: ${r.verdict.facts?.[0] ?? "a check blocks it"}`);
  const level = r.risk?.level;
  const flags = (r.risk?.flags ?? []).filter((f) => f.severity !== "info").map((f) => f.text);
  if (level === "high") return say("bearish", 90, "The Risk Checker scores it high risk", ...flags.slice(0, 2));
  if (level === "medium") return say("neutral", 50, "The Risk Checker scores it medium risk", ...flags.slice(0, 2));
  if (level !== "low") return say("neutral", 30, "No Risk Checker score: not a launchpad token");
  if (r.verdict.light === "green" && !(r.verdict.flags ?? []).length) return say("bullish", 70, "Low risk score and a green light with no flags");
  return say("bullish", 55, `Low risk score, ${r.verdict.light} light`);
}

/** Holders: concentration, wallets with a shared funder and snipers, against Safe Swap's limits. */
export function holdersAnalyst(r: TokenReport): Signal {
  const h = r.holders;
  if (!h) return say("neutral", 20, "No holder data");
  const blocks: string[] = [];
  const cautions: string[] = [];
  for (const [key, { at, label }] of Object.entries(HOLDER_LIMITS)) {
    const v = h[key as keyof typeof HOLDER_LIMITS];
    if (typeof v !== "number") continue;
    if (v >= at[1]) blocks.push(`${label} ${pct(v)}`);
    else if (v >= at[0]) cautions.push(`${label} ${pct(v)}`);
  }
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  if (blocks.length) return say("bearish", 85, ...[...blocks, ...cautions].map(cap));
  if (cautions.length >= 2) return say("bearish", 60, ...cautions.map(cap));
  if (cautions.length === 1) return say("neutral", 50, cap(cautions[0]));
  const largest = h.largestWalletPercent ?? 100;
  const top10 = h.top10WalletsPercent ?? 100;
  if (largest < 4 && top10 < 15) return say("bullish", 70, `Spread out: the largest wallet holds ${pct(largest)}, the top 10 ${pct(top10)}`);
  return say("bullish", 55, `No holder limit reached: the largest wallet holds ${pct(largest)}, the top 10 ${pct(top10)}`);
}

/** Dev: what the creator holds, sold and launched before, and what they moved since the last report. */
export function devAnalyst(r: TokenReport): Signal {
  const d = r.dev;
  if (!d) return say("neutral", 30, "Creator unknown");
  const out = d.movesSince?.outPercent ?? 0;
  if (out >= 1) return say("bearish", 85, `The creator moved ${pct(out)} of the supply out since the last report`);
  const bought = d.boughtPercent ?? 0;
  const moved = (d.soldPercent ?? 0) + (d.sentPercent ?? 0);
  const bearish: Signal[] = [];
  if (bought >= 1 && moved >= 0.5 * bought) bearish.push(say("bearish", 70, `The creator bought ${pct(bought)} and sold or sent ${pct(moved)}`));
  const holds = d.holdsPercent ?? 0;
  if (holds >= 10) bearish.push(say("bearish", 60, `The creator still holds ${pct(holds)}`));
  const codes = new Set((d.flags ?? []).map((f) => f.code));
  if (codes.has("earlier_launches_sold")) bearish.push(say("bearish", 55, "The creator sold out of earlier launches"));
  if ((d.otherLaunches ?? 0) >= 3) bearish.push(say("bearish", 50, `The creator launched ${d.otherLaunches} other tokens`));
  if (bearish.length) {
    const top = bearish.sort((a, b) => b.confidence - a.confidence)[0];
    return say("bearish", top.confidence, ...bearish.flatMap((s) => s.reasons));
  }
  if (holds >= 5) return say("neutral", 40, `The creator holds ${pct(holds)}`);
  if ((d.burnedPercent ?? 0) > 0 || (d.lockedPercent ?? 0) > 0) return say("bullish", 60, "The creator burned or locked part of the supply and sold nothing");
  return say("bullish", 50, `The creator holds ${pct(holds)} and sold nothing`);
}

/** A site registered more recently than this is a minus: it was set up for the launch. */
const NEW_SITE_DAYS = 14;

/**
 * Site: the website the token lists, if any. Only a site with some age counts in the token's favour: a site that
 * doesn't show the token, or one registered days ago, is a minus, and a young one with nothing flagged says nothing.
 */
export function siteAnalyst(r: TokenReport): Signal {
  const s = r.site;
  if (!s) return say("neutral", 20, "No website listed");
  if (s.caution === "high") return say("bearish", 60, `Website Check warns about ${s.domain}`);
  if (s.showsToken === false) return say("bearish", 60, `${s.domain} doesn't show this token's address`);
  const age = s.ageDays ?? null;
  if (age !== null && age < NEW_SITE_DAYS) return say("bearish", 50, `${s.domain} was registered ${age} ${age === 1 ? "day" : "days"} ago`);
  if (s.caution === "medium") return say("neutral", 40, `Website Check says to look closer at ${s.domain}`);
  if (age !== null && age >= 180) return say("bullish", 50, `${s.domain} has been registered for ${age} days`);
  return say("neutral", 30, age === null ? `Nothing stands out about ${s.domain}; its age is unknown` : `Nothing stands out about ${s.domain}, registered ${age} days ago`);
}

/** Market: trend, liquidity and volume, from free reads. */
export function marketAnalyst(m: Market | null): Signal {
  if (!m || m.priceUsd === null) return say("neutral", 20, "No market data");
  const exit = m.exitUsd ?? (m.liquidityUsd ?? 0) / 2;
  if (exit < 5_000) return say("bearish", 60, `Thin pool: a seller could get about ${usd(exit)} out`);
  const h1 = m.change1h ?? 0;
  const h24 = m.change24h ?? 0;
  if (h24 <= -30) return say("bearish", 60, `Down ${pct(-h24)} in 24 hours`);
  if (h1 <= -10) return say("bearish", 55, `Down ${pct(-h1)} in the last hour`);
  if (h24 >= 100) return say("neutral", 40, `Already up ${pct(h24)} in 24 hours`);
  const turnover = m.liquidityUsd ? (m.volume24hUsd ?? 0) / m.liquidityUsd : 0;
  if (turnover < 0.02) return say("neutral", 40, "Little trading in the last 24 hours");
  if (h24 > 0 && h1 > -3 && turnover >= 0.1) return say("bullish", 55, `Up ${pct(h24)} in 24 hours with ${usd(m.volume24hUsd ?? 0)} traded`);
  return say("neutral", 30, `${h24 >= 0 ? "Up" : "Down"} ${pct(Math.abs(h24))} in 24 hours`);
}

export function analyze(report: TokenReport, market: Market | null): Signals {
  return {
    risk: riskAnalyst(report),
    holders: holdersAnalyst(report),
    dev: devAnalyst(report),
    site: siteAnalyst(report),
    market: marketAnalyst(market),
  };
}
