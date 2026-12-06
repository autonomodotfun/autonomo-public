// Agent Desk (AGENT_DESK_SPEC.md, Nov 30, 2026): a trading desk that runs in simulation on Autonomo's own paid APIs.
// It never trades real funds; the only real money is what it pays for its reports and quotes.
//
// A mandate is a desk's settings: how much each analyst weighs, the score a buy needs, which tokens it looks at, the
// exits and the trade size. It never names tokens. One desk runs at a time, privately (DESK_MANDATE picks it). The
// hard limits below apply to every desk: a mandate can be stricter, and no analyst, model or mandate can loosen them.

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
  /** Any flag on the report's verdict refuses the buy, even under a green light (one caution keeps a light green). */
  cleanOnly: boolean;
  /** Dollars per buy, before the limits cut it down. */
  tradeUsd: number;
  stopLossPercent: number;
  takeProfitPercent: number;
  maxHoldHours: number;
  /** Which tokens it looks at. Never under FLOORS. The holder count only comes with the paid report. */
  floors: { liquidityUsd: number; ageHours: number; holders: number };
  /** Never over LIMITS.maxOpenPositions. */
  maxOpenPositions: number;
  /** Down this much on the UTC day: no new buys until the next day. Never looser than LIMITS.dailyLossPercent. */
  dailyLossPercent: number;
  /**
   * Free filters on the market numbers, before any paid report. `turnover` is a day's volume over the pool's
   * liquidity, from and to; the rest are percent moves it refuses. Null: no filter.
   */
  screen: { turnover: [number, number]; maxUp1hPercent: number; maxUp24hPercent: number; maxDown24hPercent: number } | null;
  /** The most that buying and selling straight back may lose, in percent. Null: no limit. */
  maxRoundTripPercent: number | null;
  /** Which tokens get a report first: the most traded for their size, or the deepest pools (the cheapest to trade once their cost is known). */
  order: "hottest" | "deepest";
  /** Hours without a new buy after a stop loss. 0: none. */
  coolOffHours: number;
  /** A token this desk refused or sold isn't looked at again for this long. */
  againHours: number;
};

export const CAREFUL: Mandate = {
  id: "careful",
  name: "Careful",
  style: "Only clean tokens, tight exits: the risk check and the holders weigh most, the light must be green.",
  weights: { risk: 0.3, holders: 0.3, dev: 0.2, market: 0.15, site: 0.05 },
  buyScore: 0.35,
  vetoConfidence: 70,
  greenOnly: true,
  cleanOnly: false,
  tradeUsd: 100,
  stopLossPercent: -10,
  takeProfitPercent: 25,
  maxHoldHours: 7 * 24,
  floors: { liquidityUsd: 10_000, ageHours: 6, holders: 100 },
  maxOpenPositions: 10,
  dailyLossPercent: -10,
  screen: null,
  maxRoundTripPercent: null,
  order: "hottest",
  coolOffHours: 0,
  againHours: 24,
};

/**
 * Careful after the first desk's run and its Dec 4, 2026 review: the same analysts, score and exits, on other tokens
 * and with less at stake. It looks at deep, older, calmly traded pools, the cheapest to trade first, refuses any flag
 * and any round trip over 4%, and trades half the size in fewer positions. A new id, so it starts from its own $1,000
 * and the first desk's record stays as it is.
 */
export const CAREFUL_V2: Mandate = {
  ...CAREFUL,
  id: "careful-v2",
  name: "Careful v2",
  style: "Only clean, deep, older pools that are cheap to trade: no flags at all, small trades, a pause after a stop loss.",
  cleanOnly: true,
  tradeUsd: 50,
  floors: { liquidityUsd: 30_000, ageHours: 14 * 24, holders: 500 },
  maxOpenPositions: 4,
  dailyLossPercent: -5,
  screen: { turnover: [0.1, 1.5], maxUp1hPercent: 10, maxUp24hPercent: 30, maxDown24hPercent: 30 },
  maxRoundTripPercent: 4,
  order: "deepest",
  coolOffHours: 6,
  againHours: 3 * 24,
};

export const MANDATES: Record<string, Mandate> = { [CAREFUL.id]: CAREFUL, [CAREFUL_V2.id]: CAREFUL_V2 };

/**
 * The desk the cron runs: DESK_MANDATE (a mandate's id), or the first Careful. Switching it starts or resumes that
 * desk's own book; the other desk's open positions then stay as they are, since nothing checks their exits.
 */
export function activeMandate(): Mandate {
  return MANDATES[(process.env.DESK_MANDATE ?? "").trim().toLowerCase()] ?? CAREFUL;
}

/** Hard limits, enforced in code for every desk (spec section 2, step 3). A mandate can only be stricter. Selling is never refused. */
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

/** Which tokens can be bought at all (spec section 4). A mandate's own floors can only be higher. */
export const FLOORS = { liquidityUsd: 10_000, holders: 100, ageHours: 6 };

/** A mandate's floors and limits as they apply: the stricter of its own and the desk-wide ones. */
export function boundsOf(m: Mandate) {
  return {
    floors: {
      liquidityUsd: Math.max(m.floors.liquidityUsd, FLOORS.liquidityUsd),
      ageHours: Math.max(m.floors.ageHours, FLOORS.ageHours),
      holders: Math.max(m.floors.holders, FLOORS.holders),
    },
    maxOpenPositions: Math.min(m.maxOpenPositions, LIMITS.maxOpenPositions),
    dailyLossPercent: Math.max(m.dailyLossPercent, LIMITS.dailyLossPercent),
  };
}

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
/** A measured trading cost is used again for this long before it's measured anew. */
export const COST_FRESH_HOURS = 6;
/**
 * A token whose Token Report failed with a server error waits this long before any desk asks for its report again. A
 * report that times out on a token tends to time out again, and without the wait the token stays first in line and
 * takes every report slot of every run.
 */
export const REPORT_RETRY_HOURS = 6;
