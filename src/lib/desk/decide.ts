import type { Market, Signals, TokenReport } from "@/lib/desk/analysts";
import { FLOORS, LIMITS, type AnalystName, type Mandate } from "@/lib/desk/mandate";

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
  if (book.positions.length >= LIMITS.maxOpenPositions) return { limits, refused: `Already ${LIMITS.maxOpenPositions} open positions` };
  if (dayStartValueUsd && (valueUsd / dayStartValueUsd - 1) * 100 <= LIMITS.dailyLossPercent) {
    return { limits, refused: `Down ${round((1 - valueUsd / dayStartValueUsd) * 100)}% today: no new buys until tomorrow (UTC)` };
  }
  if (maxUsd < LIMITS.minTradeUsd) return { limits, refused: `The limits leave $${round(Math.max(0, maxUsd))} (${boundBy}), under the $${LIMITS.minTradeUsd} minimum` };
  return { limits, refused: null };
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
  if ((market.liquidityUsd ?? 0) < FLOORS.liquidityUsd) return refuse(`Pool liquidity under $${FLOORS.liquidityUsd.toLocaleString("en-US")}`);
  if (holders < FLOORS.holders) return refuse(`${holders} holders, under the ${FLOORS.holders} floor`);
  if ((report.token.ageHours ?? 0) < FLOORS.ageHours) return refuse(`Less than ${FLOORS.ageHours} hours old`);
  if (mandate.greenOnly && report.verdict.light !== "green") return refuse(`The report's light is ${report.verdict.light}; ${mandate.name} buys green only`);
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
    if (change <= mandate.stopLossPercent) return `Stop loss: ${round(change)}% since the buy`;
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
