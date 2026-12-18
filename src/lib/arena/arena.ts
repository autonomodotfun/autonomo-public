import { TOKEN_WALLETS } from "@/data/token-facts";
import { CAREFUL, LIMITS, type Mandate } from "@/lib/desk/mandate";

// The Agent Arena (AGENT_ARENA_SPEC.md v2, Dec 4, 2026, with the founder's Dec 5 changes): one week in which every
// wallet holding 1,000,000 Autonomo-tokens can run a simulated trading desk, and the three best desks share 1% of
// the supply. A desk is the Agent Desk's engine (src/lib/desk) with the player's own settings, or a developer's own
// agent that trades through the API. Nothing here trades real funds.
//
// Pure rules only: dates, prizes, who qualifies and how desks rank. The database side is in arena-store.ts.

const HOUR = 3_600_000;

export const ARENA = {
  /** Monday Dec 7, 2026, 23:00 UTC: the week starts and registration closes. */
  startsAt: new Date("2026-12-07T23:00:00Z"),
  /** Sunday Dec 13, 2026, 23:00 UTC: trading stops at this instant. */
  endsAt: new Date("2026-12-13T23:00:00Z"),
  /** Tuesday Dec 15, 2026, 23:00 UTC: the review is done and the prizes are paid by then. */
  payoutBy: new Date("2026-12-15T23:00:00Z"),
  /** Whole tokens a wallet must hold at every reading, from entry to payout. */
  holdingTokens: 1_000_000,
  startingCashUsd: LIMITS.startingCashUsd,
  minTrades: 5,
  minTokens: 3,
  /** A desk's positions, averaged over the week's hourly readings, must be at least this share of its value. */
  minExposurePercent: 50,
  /** Of the starting capital: the most any one token can add to a desk's result. */
  tokenGainCapPercent: 20,
  /** The final value of an open position is its median over the last hours of the week. */
  closingHours: 12,
  /** Positions and trades show on the leaderboard this long after they happen. */
  delayHours: 24,
  pack: { trades: 100, usd: 2.5 },
  /** A developer agent's /arena/trade call: half a Safe Swap quote. */
  tradeCallUsd: 0.005,
  prizes: [
    { rank: 1, tokens: 5_000_000, sharePercent: 0.5 },
    { rank: 2, tokens: 3_000_000, sharePercent: 0.3 },
    { rank: 3, tokens: 2_000_000, sharePercent: 0.2 },
  ],
} as const;

/**
 * The Agent Arena prize wallet: where the 10,000,000 prize tokens wait until the payout, an address that does nothing
 * else. Named on /arena and /token (TOKEN_WALLETS in src/data/token-facts.ts).
 */
export const PRIZE_WALLET: string = TOKEN_WALLETS.arenaPrizes;

/**
 * The Arena's two paid calls, each an official gateway answered in-process (src/lib/arena/arena-paid.ts), by slug and
 * the one path it answers on. Their prices already are the holder price, so they are never halved again.
 */
export const ARENA_GATEWAYS: Readonly<Record<string, string>> = { "arena-pack": "/pack", "arena-trade": "/trade" };

export const isArenaGateway = (slug: string) => Object.hasOwn(ARENA_GATEWAYS, slug);

/** USDG on Robinhood Chain, lowercased: what a holder pays for packs with from the browser. */
export const USDG_ADDRESS = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";

/** The holding in base units (the token has 18 decimals). */
export const HOLDING_RAW = BigInt(ARENA.holdingTokens) * 10n ** 18n;

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A date the way the Arena shows it, always in UTC: "Sun Dec 13". */
export const arenaDay = (d: Date) => `${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;

/** A date and time the way the Arena shows it: "Sun Dec 13, 23:00 UTC". */
export const arenaTime = (d: Date) => `${arenaDay(d)}, ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} UTC`;

export type Phase = "registration" | "running" | "review" | "over";

export function phaseAt(now: Date): Phase {
  if (now < ARENA.startsAt) return "registration";
  if (now < ARENA.endsAt) return "running";
  if (now < ARENA.payoutBy) return "review";
  return "over";
}

/** The hour a reading belongs to: readings are taken once an hour, on the hour (UTC). */
export function hourOf(now: Date) {
  return new Date(Math.floor(now.getTime() / HOUR) * HOUR);
}

// ----------------------------------------------------------------------------------------------------------- payout

/** A prize paid: its one transfer from the prize wallet to the winning wallet (lowercase), and when it landed. */
export type Payout = { rank: number; wallet: string; tx: `0x${string}`; at: Date };

/**
 * The prizes paid, each added here once its transfer has landed on chain (`at`: its block's time). The holding counts
 * until the payout and no further: a paid wallet isn't read again, and no reading after its payout counts against it.
 */
export const PAYOUTS: readonly Payout[] = [
  // 1st: 5,000,000 tokens on December 14, 2026, block 137856147 on Robinhood Chain.
  {
    rank: 1,
    wallet: "0xefb7940e041c194b929467b5489eff547c151d00",
    tx: "0x7c785b3a6459a9d9f7e51f057be1d483d6baa3dfeb83c1824558a36154d88556",
    at: new Date("2026-12-14T12:40:04Z"),
  },
];

/** The tokens a prize rank is worth. */
export const prizeTokens = (rank: number) => ARENA.prizes.find((p) => p.rank === rank)?.tokens ?? 0;

/** A wallet's payout, or null while its prize isn't paid. */
export const payoutOf = (wallet: string, payouts: readonly Payout[] = PAYOUTS) => payouts.find((p) => p.wallet === wallet.toLowerCase()) ?? null;

/** When a wallet's holding stops counting: its payout once its prize is paid, else the payout deadline. */
export function holdingEndsAt(wallet: string, payouts: readonly Payout[] = PAYOUTS): Date {
  const paid = payoutOf(wallet, payouts);
  return paid && paid.at < ARENA.payoutBy ? paid.at : ARENA.payoutBy;
}

/** What an entry keeps of its holding as the readings come in (arena_entries), balances in base units. */
export type HoldingKept = { balanceAtEntry: string; lowestBalance: string; outAt: Date | null; lastReadAt: Date | null };

/**
 * A wallet's holding as the rules judge it: its lowest balance from entry until `end` (holdingEndsAt), and whether a
 * reading found it under the holding by then. That is what the entry keeps, unless a reading was taken after the end
 * (between a prize's transfer and the deploy that adds it to PAYOUTS): then both are worked out again from the balance
 * at entry and the wallet's readings before the end, so that reading never counts.
 */
export function judgeHolding(kept: HoldingKept, readings: { balance: string | null; at: Date }[], end: Date) {
  if (kept.lastReadAt === null || kept.lastReadAt < end) return { lowest: BigInt(kept.lowestBalance), out: kept.outAt !== null };
  let lowest = BigInt(kept.balanceAtEntry);
  for (const r of readings) if (r.balance !== null && r.at < end && BigInt(r.balance) < lowest) lowest = BigInt(r.balance);
  return { lowest, out: lowest < HOLDING_RAW };
}

// ---------------------------------------------------------------------------------------------------- desk styles

export type StyleId = "careful" | "steady" | "bold";
export type Kind = "desk" | "agent";

/** What a holder picks for a no-code desk: a style, then three numbers within the bounds below. */
export type Settings = { style: StyleId; tradeUsd: number; stopLossPercent: number; takeProfitPercent: number };

export const BOUNDS = {
  tradeUsd: [50, LIMITS.maxPositionUsd],
  stopLossPercent: [-30, -5],
  takeProfitPercent: [10, 100],
} as const;

/**
 * The three starting points. Each can reach the 50% exposure the prizes need: enough positions, big enough, within
 * the hard limits (20% of the portfolio per position, 20% kept in cash).
 */
export const STYLES: Record<StyleId, { name: string; about: string; base: Omit<Mandate, "id" | "name" | "style"> }> = {
  careful: {
    name: "Careful",
    about: "Deep, older pools that are cheap to trade. Green lights with no flag at all. Fewer buys, each one checked hard.",
    base: {
      ...CAREFUL,
      cleanOnly: true,
      tradeUsd: 150,
      stopLossPercent: -10,
      takeProfitPercent: 25,
      floors: { liquidityUsd: 20_000, ageHours: 7 * 24, holders: 300 },
      maxOpenPositions: 6,
      dailyLossPercent: -8,
      screen: { turnover: [0.05, 2], maxUp1hPercent: 15, maxUp24hPercent: 40, maxDown24hPercent: 30 },
      maxRoundTripPercent: 6,
      order: "deepest",
      coolOffHours: 3,
      againHours: 24,
    },
  },
  steady: {
    name: "Steady",
    about: "The house desk's first settings: green lights, the risk check and the holders weigh most, tight exits.",
    base: { ...CAREFUL, tradeUsd: 100, maxRoundTripPercent: 10, order: "deepest" },
  },
  bold: {
    name: "Bold",
    about: "Takes orange lights too and the most traded pools first. More buys, wider exits, more risk.",
    base: {
      ...CAREFUL,
      weights: { risk: 0.25, holders: 0.2, dev: 0.15, market: 0.35, site: 0.05 },
      buyScore: 0.25,
      greenOnly: false,
      tradeUsd: 150,
      stopLossPercent: -15,
      takeProfitPercent: 40,
      maxHoldHours: 4 * 24,
      maxOpenPositions: 8,
      maxRoundTripPercent: 12,
      order: "hottest",
      againHours: 12,
    },
  },
};

export const DEFAULT_SETTINGS: Settings = { style: "steady", tradeUsd: 100, stopLossPercent: -10, takeProfitPercent: 25 };

const clamp = (v: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, v));

/** A player's settings from untrusted input: an unknown style is refused, numbers are kept within bounds. */
export function cleanSettings(input: unknown): Settings | null {
  if (!input || typeof input !== "object") return null;
  const o = input as Record<string, unknown>;
  const style = typeof o.style === "string" && Object.hasOwn(STYLES, o.style) ? (o.style as StyleId) : null;
  if (!style) return null;
  const base = STYLES[style].base;
  const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
  return {
    style,
    tradeUsd: Math.round(clamp(num(o.tradeUsd, base.tradeUsd), BOUNDS.tradeUsd)),
    stopLossPercent: Math.round(clamp(num(o.stopLossPercent, base.stopLossPercent), BOUNDS.stopLossPercent)),
    takeProfitPercent: Math.round(clamp(num(o.takeProfitPercent, base.takeProfitPercent), BOUNDS.takeProfitPercent)),
  };
}

/** A desk's id in the desk tables: one book per wallet, apart from the house desks. */
export const deskIdOf = (wallet: string) => `arena:${wallet.toLowerCase()}`;

/** The mandate a holder's desk runs: its style's settings with the player's three numbers. */
export function mandateFor(wallet: string, s: Settings): Mandate {
  const style = STYLES[s.style];
  return {
    ...style.base,
    id: deskIdOf(wallet),
    name: `Arena desk ${short(wallet)}`,
    style: style.about,
    tradeUsd: s.tradeUsd,
    stopLossPercent: s.stopLossPercent,
    takeProfitPercent: s.takeProfitPercent,
  };
}

export const short = (wallet: string) => `${wallet.slice(0, 6)}…${wallet.slice(-4)}`;

// ---------------------------------------------------------------------------------------------- scoring and prizes

/** A held token's market at one hourly reading, kept so open positions can be valued over the week's last hours. */
export type Mark = { hour: Date; priceUsd: number; exitUsd: number | null };

/** Where an hour's mark for a token is kept (desk_state). */
export const markKey = (hour: Date, token: string) => `arena_mark:${hour.toISOString()}:${token.toLowerCase()}`;

/** The first hour whose marks value open positions at the end: ARENA.closingHours before the week ends. */
export const closingFrom = () => new Date(ARENA.endsAt.getTime() - ARENA.closingHours * HOUR);

const median = (values: number[]) => {
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
};

/**
 * An open position's value at the end of the week: the middle of its value at each hourly mark of the week's last
 * ARENA.closingHours, counting only marks read after it was opened, so a pump in the last minutes can't carry it.
 * Each mark values the position as the leaderboard does (price, less what selling that much would cost against the
 * pool's exit side). Null when no mark falls in that window: finalResult() then counts it at its cost.
 */
export function closingValue(tokens: number, openedAt: Date, marks: Mark[], value: (tokens: number, priceUsd: number, exitUsd: number | null) => number) {
  const from = Math.max(closingFrom().getTime(), openedAt.getTime());
  const values = marks.filter((m) => m.hour.getTime() >= from && m.hour < ARENA.endsAt).map((m) => value(tokens, m.priceUsd, m.exitUsd));
  return values.length ? median(values) : null;
}

/** A mark kept in desk_state, from its name and value. Null for anything else. */
export function parseMark(name: string, value: string): { token: string; mark: Mark } | null {
  if (!name.startsWith("arena_mark:")) return null;
  const rest = name.slice("arena_mark:".length);
  const cut = rest.lastIndexOf(":");
  const hour = new Date(rest.slice(0, cut));
  try {
    const v = JSON.parse(value) as { priceUsd?: unknown; exitUsd?: unknown };
    if (cut < 0 || Number.isNaN(hour.getTime()) || typeof v.priceUsd !== "number" || !(v.priceUsd > 0)) return null;
    return { token: rest.slice(cut + 1), mark: { hour, priceUsd: v.priceUsd, exitUsd: typeof v.exitUsd === "number" ? v.exitUsd : null } };
  } catch {
    return null;
  }
}

/** The most any one token adds to a desk's final result, in dollars. Losses aren't capped. */
export const TOKEN_GAIN_CAP_USD = (ARENA.startingCashUsd * ARENA.tokenGainCapPercent) / 100;

/** A position as the final scoring reads it (desk_positions). */
export type ScoredPosition = { token: string; symbol: string | null; tokens: number; costUsd: number; proceedsUsd: number | null; openedAt: Date; closedAt: Date | null };

/**
 * What one token did for a desk over the week: its gain or loss over all the desk's positions in it, and what of that
 * counts after the fair-play rules. `rule` says which rule cut a gain: the cap per token, or the desk's own token.
 */
export type TokenLine = { token: string; symbol: string | null; pnlUsd: number; countedUsd: number; openAtEnd: boolean; rule: "cap" | "own" | null };

type ValueAt = (tokens: number, priceUsd: number, exitUsd: number | null) => number;

/**
 * A desk's final value: its starting cash plus what each token counts for. A position closed before the end counts what
 * its sale brought in. One still open at the end counts its closingValue(), or its cost when no mark was read after it
 * opened (bought in the last hour), so it neither gains nor loses. Then, per token, a gain counts for at most
 * TOKEN_GAIN_CAP_USD, and none at all on a token in `own` (losses on it still count).
 */
export function finalResult(positions: ScoredPosition[], marksOf: (token: string) => Mark[], value: ValueAt, own: ReadonlySet<string> = new Set()) {
  const byToken = new Map<string, Omit<TokenLine, "countedUsd" | "rule">>();
  for (const p of positions) {
    const closed = p.closedAt !== null && p.closedAt < ARENA.endsAt;
    const worth = closed ? (p.proceedsUsd ?? 0) : (closingValue(p.tokens, p.openedAt, marksOf(p.token), value) ?? p.costUsd);
    const token = p.token.toLowerCase();
    const line = byToken.get(token) ?? { token, symbol: p.symbol, pnlUsd: 0, openAtEnd: false };
    byToken.set(token, { ...line, symbol: line.symbol ?? p.symbol, pnlUsd: line.pnlUsd + worth - p.costUsd, openAtEnd: line.openAtEnd || !closed });
  }
  let total = ARENA.startingCashUsd;
  const lines: TokenLine[] = [...byToken.values()].map((l) => {
    const mine = own.has(l.token);
    const counted = mine ? Math.min(l.pnlUsd, 0) : Math.min(l.pnlUsd, TOKEN_GAIN_CAP_USD);
    total += counted;
    const rule = l.pnlUsd > counted ? (mine ? "own" : "cap") : null;
    return { ...l, pnlUsd: cents(l.pnlUsd), countedUsd: cents(counted), rule };
  });
  return { valueUsd: cents(total), lines: lines.sort((a, b) => b.pnlUsd - a.pnlUsd || a.token.localeCompare(b.token)) };
}

const cents = (v: number) => Math.round(v * 100) / 100;

/**
 * The review of the top desks, before the payout (ARENA.payoutBy). What it decides is set here, so the page and
 * /api/arena/final show every decision with its reason. Wallets and tokens are lowercase.
 */
export type Review = {
  /** True once the review is done: the ranking is final and the prizes are paid from it. */
  done: boolean;
  /** Per wallet: tokens it, or a wallet linked to it by funding, created, provides liquidity to or is a top-20 holder of. */
  ownTokens: Record<string, string[]>;
  /** Wallets linked by funding. Each group takes one prize at most, with its best desk. */
  clusters: string[][];
  /** Desks that take no prize, with the reason published. */
  disqualified: Record<string, string>;
};

/**
 * Done Dec 14, 2026: of the three entries, only 0xefb7…1d00 met the prize conditions. No team link, funding cluster
 * or own token was found, so nothing is excluded.
 */
export const REVIEW: Review = { done: true, ownTokens: {}, clusters: [], disqualified: {} };

/** A wallet's own tokens, from the review. */
export const ownTokensOf = (wallet: string, review: Review = REVIEW) => new Set((review.ownTokens[wallet.toLowerCase()] ?? []).map((t) => t.toLowerCase()));

export type Reading = { hour: Date; valueUsd: number | null; positionsUsd: number | null };

/**
 * The average share of a desk's value held in positions over its hourly readings during the week, in percent. Hours
 * without a value don't count. Null before the first reading.
 */
export function exposurePercent(readings: Reading[]) {
  const shares = readings
    .filter((r) => r.hour >= ARENA.startsAt && r.hour < ARENA.endsAt && r.valueUsd !== null && r.valueUsd > 0 && r.positionsUsd !== null)
    .map((r) => Math.min(1, Math.max(0, r.positionsUsd! / r.valueUsd!)));
  if (!shares.length) return null;
  return Math.round((shares.reduce((a, b) => a + b, 0) / shares.length) * 1000) / 10;
}

export type Standing = {
  wallet: string;
  kind: Kind;
  valueUsd: number;
  trades: number;
  tokens: number;
  exposurePercent: number | null;
  /** Lowest token balance at any reading, in whole tokens. */
  lowestTokens: number;
  out: boolean;
  team: boolean;
};

/** Why a desk can't take a prize, in plain words, or none. */
export function prizeBlocks(s: Standing): string[] {
  const why: string[] = [];
  if (s.team) why.push("A team wallet: it runs, but is never ranked for a prize.");
  if (s.out || s.lowestTokens < ARENA.holdingTokens) why.push(`Held under ${ARENA.holdingTokens.toLocaleString("en")} tokens at a reading.`);
  if (s.trades < ARENA.minTrades) why.push(`${s.trades} of the ${ARENA.minTrades} trades needed.`);
  if (s.tokens < ARENA.minTokens) why.push(`${s.tokens} of the ${ARENA.minTokens} different tokens needed.`);
  if (s.exposurePercent === null || s.exposurePercent < ARENA.minExposurePercent) {
    why.push(`${s.exposurePercent ?? 0}% average exposure, under the ${ARENA.minExposurePercent}% needed.`);
  }
  return why;
}

export const CLUSTER_BLOCK = "One prize per funding cluster: a desk linked to it by funding ranks higher.";

/**
 * The ranking: highest value first, whatever the starting capital (there is no profit floor). Ties go to the desk
 * with fewer trades. Desks that can't take a prize are listed after those that can, in the same order. With the
 * review's decisions, a disqualified desk says why first, and in each funding cluster only the best desk that can
 * take a prize keeps its place: the others move down with CLUSTER_BLOCK.
 */
export function rankStandings<S extends Standing>(rows: S[], review: Pick<Review, "clusters" | "disqualified"> = { clusters: [], disqualified: {} }) {
  const order = (a: Standing, b: Standing) => b.valueUsd - a.valueUsd || a.trades - b.trades || a.wallet.localeCompare(b.wallet);
  const reasons = new Map(Object.entries(review.disqualified).map(([w, why]) => [w.toLowerCase(), why] as const));
  const clusterOf = new Map(review.clusters.flatMap((group, i) => group.map((w) => [w.toLowerCase(), i] as const)));
  const withBlocks = rows.map((s) => {
    const why = reasons.get(s.wallet.toLowerCase());
    return { ...s, blocks: [...(why ? [`Disqualified: ${why}`] : []), ...prizeBlocks(s)] };
  });
  const can: typeof withBlocks = [];
  const cannot = withBlocks.filter((s) => s.blocks.length);
  const taken = new Set<number>();
  for (const s of withBlocks.filter((s) => !s.blocks.length).sort(order)) {
    const cluster = clusterOf.get(s.wallet.toLowerCase());
    if (cluster !== undefined && taken.has(cluster)) cannot.push({ ...s, blocks: [CLUSTER_BLOCK] });
    else can.push(s);
    if (cluster !== undefined) taken.add(cluster);
  }
  cannot.sort(order);
  return [...can.map((s, i) => ({ ...s, prizeRank: i < ARENA.prizes.length ? i + 1 : null })), ...cannot.map((s) => ({ ...s, prizeRank: null }))];
}
