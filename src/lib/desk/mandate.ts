// Agent Desk (AGENT_DESK_SPEC.md, Nov 30, 2026): a trading desk that runs in simulation on Autonomo's own paid APIs.
// It never trades real funds; the only real money is what it pays for its reports and quotes.
//
// A mandate is a desk's settings: how much each analyst weighs, the score a buy needs, the exits and the trade size.
// It never names tokens. Phase 1 runs one desk, Careful, privately. The hard limits below apply to every desk and no
// analyst, model or mandate can change them.

export type AnalystName = "risk" | "holders" | "dev" | "site" | "market";

export type Mandate = {
  id: string;
  name: string;
  /** In plain words, for the page. */
  style: string;
  weights: Record<AnalystName, number>;
  /** The weighted score a buy needs, from -1 to 1. */
  buyScore: number;
  /** An analyst this bearish, or more, vetoes a buy whatever the score. */
  vetoConfidence: number;
  /** Only tokens whose Token Report light is green (and whose Safe Swap quote is ok). */
  greenOnly: boolean;
  /** Dollars per buy, before the limits cut it down. */
  tradeUsd: number;
  stopLossPercent: number;
  takeProfitPercent: number;
  maxHoldHours: number;
};

export const CAREFUL: Mandate = {
  id: "careful",
  name: "Careful",
  style: "Only clean tokens, tight exits: the risk check and the holders weigh most, the light must be green.",
  weights: { risk: 0.3, holders: 0.3, dev: 0.2, market: 0.15, site: 0.05 },
  buyScore: 0.35,
  vetoConfidence: 70,
  greenOnly: true,
  tradeUsd: 100,
  stopLossPercent: -10,
  takeProfitPercent: 25,
  maxHoldHours: 7 * 24,
};

export const MANDATES: Record<string, Mandate> = { careful: CAREFUL };

/** Hard limits, enforced in code for every desk (spec section 2, step 3). Selling is never refused. */
export const LIMITS = {
  startingCashUsd: 1_000,
  maxPositionUsd: 200,
  /** Of the pool's liquidity, as DexScreener counts it. */
  maxPoolPercent: 1,
  maxPortfolioPercent: 20,
  maxOpenPositions: 10,
  /** Of the portfolio, kept in USDG after any buy. */
  minCashPercent: 20,
  /** Down this much on the UTC day: no new buys until the next day. */
  dailyLossPercent: -10,
  /** A buy smaller than this, once cut down to the limits, isn't worth its quote. */
  minTradeUsd: 20,
};

/** Which tokens can be bought at all (spec section 4). */
export const FLOORS = { liquidityUsd: 10_000, holders: 100, ageHours: 6 };

const AUTONOMO = "0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96";

/**
 * Tokens no desk ever trades: $AUTONOMO, since a house desk trading the house token, even in simulation, is a
 * conflict of interest, plus any listed in DESK_EXCLUDE (comma-separated addresses), such as partners' tokens.
 */
export function excludedTokens(): string[] {
  const listed = (process.env.DESK_EXCLUDE ?? "").split(",").map((a) => a.trim().toLowerCase());
  return [...new Set([AUTONOMO, ...listed.filter((a) => /^0x[0-9a-f]{40}$/.test(a))])];
}

/** How often a held token gets a fresh Token Report, so the "creator sells" and "risk worsens" exits work. */
export const RECHECK_HOURS = 6;
/** A token that was reported and not bought isn't reported again for this long. */
export const REPORT_AGAIN_HOURS = 24;
