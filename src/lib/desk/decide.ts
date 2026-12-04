import type { Market, Signals, TokenReport } from "@/lib/desk/analysts";
import { boundsOf, LIMITS, type AnalystName, type Mandate } from "@/lib/desk/mandate";

// The risk manager and the portfolio manager (spec section 2, steps 3 and 4), as pure functions. The risk manager's
// limits are hard: no signal, score or mandate gets past them. Selling is never refused.

export type Position = {
  token: string;
  symbol: string | null;
  /** Tokens held, as a decimal number of whole tokens. */
  tokens: number;
  costUsd: number;
  entryPriceUsd: number;
  openedAt: Date;
  /** What the report said at the buy, to tell when risk worsens. */
  entry: { light: string; riskLevel: string | null };
};

export type Book = { cashUsd: number; positions: Position[] };

/** A token the desk could look at: its free market numbers, its pool's age and the last trading cost measured on it. */
export type PoolToken = {
  token: string;
  symbol: string | null;
  market: Market;
  ageHours: number | null;
  /** When it first met the desk-wide floors. */
  eligibleSince: Date | null;
  /** What buying `usd` of it and selling straight back lost, in percent. */
  cost: { percent: number; usd: number; at: Date } | null;
};

/** How a stop-loss exit's reason starts: what the pause after a stop loss looks for. */
export const STOP_LOSS = "Stop loss";

const SIGN = { bullish: 1, neutral: 0, bearish: -1 } as const;
const LIGHT_RANK: Record<string, number> = { green: 0, orange: 1, red: 2 };
const RISK_RANK: Record<string, number> = { low: 0, medium: 1, high: 2 };

/** The weighted sum of the signals, from -1 (all bearish, sure) to 1 (all bullish, sure). */
export function score(signals: Signals, mandate: Mandate) {
  let total = 0;
  for (const [name, s] of Object.entries(signals) as [AnalystName, Signals[AnalystName]][]) {
    total += mandate.weights[name] * SIGN[s.signal] * (s.confidence / 100);
  }
  return Math.round(total * 1000) / 1000;
}

/**
 * What a position could really be sold for, estimated for free: its tokens at the pool price, less what selling
 * them into the pool's other side would cost (constant product: out = E·V / (E + V)). An illiquid position is worth
 * what it could be sold for, not its price times its size.
 */
export function markValue(tokens: number, priceUsd: number | null, exitUsd: number | null) {
  if (priceUsd === null || !(tokens > 0)) return 0;
  const v = tokens * priceUsd;
  return exitUsd && exitUsd > 0 ? (exitUsd * v) / (exitUsd + v) : v;
}

export function bookValue(book: Book, markets: Map<string, Market>) {
  let held = 0;
  for (const p of book.positions) {
    const m = markets.get(p.token);
    held += m ? markValue(p.tokens, m.priceUsd, m.exitUsd) : p.costUsd;
  }
  return book.cashUsd + held;
}

export type Limits = {
  valueUsd: number;
  cashUsd: number;
  openPositions: number;
  dayStartValueUsd: number | null;
  /** The most this buy may be, and which limit set it. */
  maxUsd: number;
  boundBy: string;
};

/**
 * The risk manager: how big a buy may be right now, or why there may be none. Without a market, only the limits that
 * hold whatever the token (open positions, the day's loss, cash over the reserve): free to check before paying for a
 * report, so no report is bought just to be refused.
 */
export function buyLimits(mandate: Mandate, book: Book, valueUsd: number, market: Market | null, dayStartValueUsd: number | null) {
  const caps: [string, number][] = [
    ["trade size", mandate.tradeUsd],
    ["position limit", LIMITS.maxPositionUsd],
    ...(market ? [["1% of the pool", ((market.liquidityUsd ?? 0) * LIMITS.maxPoolPercent) / 100] as [string, number]] : []),
    ["20% of the portfolio", (valueUsd * LIMITS.maxPortfolioPercent) / 100],
    ["cash reserve", book.cashUsd - (valueUsd * LIMITS.minCashPercent) / 100],
  ];
  const [boundBy, maxUsd] = caps.reduce((a, b) => (b[1] < a[1] ? b : a));
  const limits: Limits = {
    valueUsd: round(valueUsd),
    cashUsd: round(book.cashUsd),
    openPositions: book.positions.length,
    dayStartValueUsd: dayStartValueUsd === null ? null : round(dayStartValueUsd),
    maxUsd: round(Math.max(0, maxUsd)),
    boundBy,
  };
  const { maxOpenPositions, dailyLossPercent } = boundsOf(mandate);
  if (book.positions.length >= maxOpenPositions) return { limits, refused: `Already ${maxOpenPositions} open positions` };
  if (dayStartValueUsd && (valueUsd / dayStartValueUsd - 1) * 100 <= dailyLossPercent) {
    return { limits, refused: `Down ${round((1 - valueUsd / dayStartValueUsd) * 100)}% today: no new buys until tomorrow (UTC)` };
  }
  if (maxUsd < LIMITS.minTradeUsd) return { limits, refused: `The limits leave $${round(Math.max(0, maxUsd))} (${boundBy}), under the $${LIMITS.minTradeUsd} minimum` };
  return { limits, refused: null };
}

/**
 * The free filters on a token's market numbers, before any paid report: null when it passes, or why it doesn't. They
 * keep the desk out of pools nobody trades, pools in a frenzy, and tokens that just spiked or crashed.
 */
export function screen(mandate: Mandate, m: Market) {
  const s = mandate.screen;
  if (!s) return null;
  const turnover = m.liquidityUsd ? (m.volume24hUsd ?? 0) / m.liquidityUsd : 0;
  if (turnover < s.turnover[0]) return `A day's volume is ${times(turnover)} the pool, under ${s.turnover[0]}x`;
  if (turnover > s.turnover[1]) return `A day's volume is ${times(turnover)} the pool, over ${s.turnover[1]}x`;
  const h1 = m.change1h ?? 0;
  const h24 = m.change24h ?? 0;
  if (h1 > s.maxUp1hPercent) return `Up ${round(h1)}% in the last hour, over ${s.maxUp1hPercent}%`;
  if (h24 > s.maxUp24hPercent) return `Up ${round(h24)}% in 24 hours, over ${s.maxUp24hPercent}%`;
  if (h24 < -s.maxDown24hPercent) return `Down ${round(-h24)}% in 24 hours, over ${s.maxDown24hPercent}%`;
  return null;
}

/**
 * The order tokens get their report in. "hottest": newly eligible first, then the most traded for their size.
 * "deepest": the tokens whose measured cost is within the limit, cheapest first, then those never measured, deepest
 * pool first, then those that measured too expensive (they are measured again when their turn comes).
 */
export function rank(mandate: Mandate, pool: PoolToken[], now: Date) {
  const depth = (t: PoolToken) => t.market.liquidityUsd ?? 0;
  if (mandate.order === "hottest") {
    const fresh = (t: PoolToken) => (t.eligibleSince && now.getTime() - t.eligibleSince.getTime() <= 24 * 3_600_000 ? 1 : 0);
    const turnover = (t: PoolToken) => (depth(t) > 0 && t.market.volume24hUsd !== null ? t.market.volume24hUsd / depth(t) : -1);
    return [...pool].sort((a, b) => fresh(b) - fresh(a) || turnover(b) - turnover(a));
  }
  const limit = mandate.maxRoundTripPercent ?? Infinity;
  const group = (t: PoolToken) => (t.cost === null ? 1 : t.cost.percent > limit ? 2 : 0);
  return [...pool].sort((a, b) => group(a) - group(b) || (a.cost && b.cost ? a.cost.percent - b.cost.percent : 0) || depth(b) - depth(a));
}

/** The pause after a stop loss: why there is no new buy right now, or null. */
export function coolOff(mandate: Mandate, lastStopAt: Date | null, now: Date) {
  if (!(mandate.coolOffHours > 0) || !lastStopAt) return null;
  const hours = (now.getTime() - lastStopAt.getTime()) / 3_600_000;
  if (hours >= mandate.coolOffHours) return null;
  const ago = hours < 1 ? `${Math.round(hours * 60)} minutes` : `${round(hours)} hours`;
  return `A stop loss ${ago} ago: no new buys for ${mandate.coolOffHours} hours after one`;
}

export type BuyDecision =
  | { action: "buy"; sizeUsd: number; score: number; reasons: string[]; limits: Limits }
  | { action: "refuse"; score: number; reasons: string[]; limits: Limits | null };

/** The portfolio manager on a token the desk doesn't hold: buy, and how much, or why not. */
export function decideBuy(input: {
  mandate: Mandate;
  report: TokenReport;
  signals: Signals;
  market: Market;
  book: Book;
  valueUsd: number;
  dayStartValueUsd: number | null;
}): BuyDecision {
  const { mandate, report, signals, market, book, valueUsd, dayStartValueUsd } = input;
  const s = score(signals, mandate);
  const refuse = (...reasons: string[]): BuyDecision => ({ action: "refuse", score: s, reasons, limits: null });

  const holders = report.holders?.count ?? 0;
  const { floors } = boundsOf(mandate);
  if ((market.liquidityUsd ?? 0) < floors.liquidityUsd) return refuse(`Pool liquidity under $${floors.liquidityUsd.toLocaleString("en-US")}`);
  if (holders < floors.holders) return refuse(`${holders} holders, under the ${floors.holders} floor`);
  if ((report.token.ageHours ?? 0) < floors.ageHours) return refuse(`Less than ${span(floors.ageHours)} old`);
  const screened = screen(mandate, market);
  if (screened) return refuse(screened);
  if (mandate.greenOnly && report.verdict.light !== "green") return refuse(`The report's light is ${report.verdict.light}; ${mandate.name} buys green only`);
  // One caution keeps a report's light green, so a green light alone doesn't mean nothing was found.
  const flagged = report.verdict.flags ?? [];
  if (mandate.cleanOnly && flagged.length) return refuse(`The report flags it; ${mandate.name} buys with no flag at all`, ...flagged.map((f) => f.message));
  const vetoes = Object.entries(signals).filter(([, v]) => v.signal === "bearish" && v.confidence >= mandate.vetoConfidence);
  if (vetoes.length) return refuse(...vetoes.map(([name, v]) => `${cap(name)} analyst: ${v.reasons[0]}`));
  if (s < mandate.buyScore) return refuse(`Score ${s} is under the ${mandate.buyScore} a buy needs`);

  const { limits, refused } = buyLimits(mandate, book, valueUsd, market, dayStartValueUsd);
  if (refused) return { action: "refuse", score: s, reasons: [refused], limits };
  const strongest = Object.entries(signals)
    .filter(([, v]) => v.signal === "bullish")
    .sort((a, b) => mandate.weights[b[0] as AnalystName] * b[1].confidence - mandate.weights[a[0] as AnalystName] * a[1].confidence)
    .map(([name, v]) => `${cap(name)} analyst: ${v.reasons[0]}`);
  return { action: "buy", sizeUsd: limits.maxUsd, score: s, reasons: [`Score ${s}`, ...strongest.slice(0, 3)], limits };
}

/** Exits that need no paid call: stop loss, take profit and the time limit. Null: keep holding. */
export function priceExit(mandate: Mandate, p: Position, market: Market | null, now: Date) {
  const price = market?.priceUsd ?? null;
  if (price !== null && p.entryPriceUsd > 0) {
    const change = (price / p.entryPriceUsd - 1) * 100;
    if (change <= mandate.stopLossPercent) return `${STOP_LOSS}: ${round(change)}% since the buy`;
    if (change >= mandate.takeProfitPercent) return `Take profit: +${round(change)}% since the buy`;
  }
  const hours = (now.getTime() - p.openedAt.getTime()) / 3_600_000;
  if (hours >= mandate.maxHoldHours) return `Time limit: held ${Math.floor(hours / 24)} days`;
  return null;
}

/** Exits from a fresh report on a held token: the creator sells, risk worsens, or the score turns negative. */
export function reportExit(mandate: Mandate, p: Position, report: TokenReport, signals: Signals) {
  const out = report.dev?.movesSince?.outPercent ?? 0;
  if (out >= 1) return `Creator sells: ${round(out)}% of the supply moved out since the last report`;
  if ((LIGHT_RANK[report.verdict.light] ?? 0) > (LIGHT_RANK[p.entry.light] ?? 0)) return `Risk worsened: the light went from ${p.entry.light} to ${report.verdict.light}`;
  const was = RISK_RANK[p.entry.riskLevel ?? ""];
  const now = RISK_RANK[report.risk?.level ?? ""];
  if (was !== undefined && now !== undefined && now > was) return `Risk worsened: from ${p.entry.riskLevel} to ${report.risk?.level} risk`;
  const s = score(signals, mandate);
  if (s < 0) return `Score turned negative: ${s}`;
  return null;
}

const round = (v: number) => Math.round(v * 100) / 100;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const times = (v: number) => `${v >= 10 ? Math.round(v) : v.toFixed(v >= 1 ? 1 : 2)}x`;
const span = (hours: number) => (hours >= 48 && hours % 24 === 0 ? `${hours / 24} days` : `${hours} hours`);
