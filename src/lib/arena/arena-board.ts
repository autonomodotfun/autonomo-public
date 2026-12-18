import "server-only";
import { and, gte, inArray, like, lt } from "drizzle-orm";
import { unstable_cache } from "next/cache";
import { getDb, schema } from "@/db";
import {
  ARENA,
  deskIdOf,
  exposurePercent,
  finalResult,
  holdingEndsAt,
  judgeHolding,
  ownTokensOf,
  parseMark,
  PAYOUTS,
  rankStandings,
  REVIEW,
  STYLES,
  type Kind,
  type Mark,
  type Payout,
  type Settings,
  type Standing,
  type StyleId,
  type TokenLine,
} from "@/lib/arena/arena";
import { HOUSE_DESKS } from "@/lib/arena/arena-engine";
import { ARENA_TAG } from "@/lib/arena/arena-store";
import { teamWallets } from "@/lib/arena/team-wallets";
import { markValue } from "@/lib/desk/decide";
import { untilLocalDbIsFree } from "@/lib/prerender";

// The Arena's leaderboard: every desk's value now (cash plus open positions at their free market value), its trades
// and tokens during the week, its average exposure so far and whether it can take a prize. Positions themselves are
// never shown here: a desk's trades show on its own line only 24 hours after they happen.
//
// Once the week is over the values are final (finalResult in arena.ts): open positions at their closing value, the cap
// per token and the review's decisions (REVIEW) applied, and each desk's result per token in `lines`.

export type BoardRow = Standing & {
  blocks: string[];
  prizeRank: number | null;
  style: StyleId | null;
  changePercent: number;
  /** After the end: what each token counted for, best first. Empty during the week. */
  lines: TokenLine[];
};

/** A trade shown once it is ARENA.delayHours old: who, which side, which token, how much. */
export type DelayedTrade = { wallet: string; side: "buy" | "sell"; token: string; symbol: string | null; usd: number; at: string };

/** `final`: the week is over and the values are final. `reviewed`: the review is done, so is the ranking. */
export type Board = { at: string; final: boolean; reviewed: boolean; rows: BoardRow[]; house: BoardRow[]; delayed: DelayedTrade[] };

const DELAYED_SHOWN = 40;

const round = (v: number) => Math.round(v * 100) / 100;

/** The board as it stands at `now`. Read it through getBoard(), which caches it. */
export async function buildBoard(now: Date, payouts: readonly Payout[] = PAYOUTS): Promise<Board> {
  const db = await getDb();
  const { arenaEntries, arenaReadings, deskPositions, deskState, deskTokens } = schema;
  const final = now >= ARENA.endsAt;
  const reviewed = final && REVIEW.done;
  const entries = await db.select().from(arenaEntries);
  // Every hourly reading: a balance counts from entry to the payout (judgeHolding), a value only during the week.
  const readings = await db.select().from(arenaReadings);
  const players = [
    ...entries.map((e) => {
      const holding = judgeHolding(e, readings.filter((r) => r.wallet === e.wallet), holdingEndsAt(e.wallet, payouts));
      return { wallet: e.wallet, kind: e.kind as Kind, settings: e.settings as Settings | null, lowest: holding.lowest, out: holding.out, house: false };
    }),
    ...HOUSE_DESKS.map((h) => ({ wallet: h.wallet, kind: "desk" as Kind, settings: { style: h.style } as Settings, lowest: null, out: false, house: true })),
  ];
  if (!players.length) return { at: now.toISOString(), final, reviewed, rows: [], house: [], delayed: [] };

  const ids = players.map((p) => deskIdOf(p.wallet));
  const positions = await db
    .select()
    .from(deskPositions)
    .where(and(inArray(deskPositions.desk, ids), gte(deskPositions.openedAt, ARENA.startsAt), lt(deskPositions.openedAt, ARENA.endsAt)));
  // During the week: the held tokens' latest prices.
  const open = final ? [] : [...new Set(positions.filter((p) => !p.closedAt).map((p) => p.token))];
  const markets = new Map(
    open.length ? (await db.select().from(deskTokens).where(inArray(deskTokens.token, open))).map((t) => [t.token, t] as const) : [],
  );
  const team = teamWallets();

  // After the end: every hourly mark of the held tokens, for their closing values.
  const marks = new Map<string, Mark[]>();
  if (final) {
    for (const r of await db.select().from(deskState).where(like(deskState.name, "arena_mark:%"))) {
      const m = parseMark(r.name, r.value);
      if (m) marks.set(m.token, [...(marks.get(m.token) ?? []), m.mark]);
    }
  }

  const rows: BoardRow[] = players.map((pl) => {
    const mine = positions.filter((p) => p.desk === deskIdOf(pl.wallet));
    let value: number;
    let lines: TokenLine[] = [];
    if (final) {
      ({ valueUsd: value, lines } = finalResult(mine, (t) => marks.get(t.toLowerCase()) ?? [], markValue, pl.house ? new Set() : ownTokensOf(pl.wallet)));
    } else {
      let cash = ARENA.startingCashUsd;
      let held = 0;
      for (const p of mine) {
        cash -= p.costUsd;
        if (p.closedAt) cash += p.proceedsUsd ?? 0;
        else {
          const m = markets.get(p.token);
          held += m ? markValue(p.tokens, m.priceUsd, m.exitUsd) : p.costUsd;
        }
      }
      value = round(cash + held);
    }
    const standing: Standing = {
      wallet: pl.wallet,
      kind: pl.kind,
      valueUsd: value,
      trades: mine.length + mine.filter((p) => p.closedAt).length,
      tokens: new Set(mine.map((p) => p.token)).size,
      exposurePercent: exposurePercent(readings.filter((r) => r.wallet === pl.wallet).map((r) => ({ hour: r.hour, valueUsd: r.valueUsd, positionsUsd: r.positionsUsd }))),
      lowestTokens: pl.lowest === null ? ARENA.holdingTokens : Number(pl.lowest / 10n ** 18n),
      out: pl.out,
      team: pl.house || team.has(pl.wallet),
    };
    return { ...standing, blocks: [], prizeRank: null, style: (pl.settings?.style as StyleId) ?? null, changePercent: round((value / ARENA.startingCashUsd - 1) * 100), lines };
  });

  const ranked = rankStandings(
    rows.filter((r) => !r.wallet.startsWith("house-")),
    final ? REVIEW : undefined,
  );
  const house = rows.filter((r) => r.wallet.startsWith("house-")).sort((a, b) => b.valueUsd - a.valueUsd);

  // Trades show only once they are old enough that nobody can copy them.
  const shownBefore = now.getTime() - ARENA.delayHours * 3_600_000;
  const walletOf = new Map(players.map((pl) => [deskIdOf(pl.wallet), pl.wallet] as const));
  const delayed: DelayedTrade[] = positions
    .flatMap((p) => {
      const wallet = walletOf.get(p.desk) ?? p.desk;
      const base = { wallet, token: p.token, symbol: p.symbol ?? null };
      const out: DelayedTrade[] = [];
      if (p.openedAt.getTime() <= shownBefore) out.push({ ...base, side: "buy", usd: round(p.costUsd), at: p.openedAt.toISOString() });
      if (p.closedAt && p.closedAt.getTime() <= shownBefore) out.push({ ...base, side: "sell", usd: round(p.proceedsUsd ?? 0), at: p.closedAt.toISOString() });
      return out;
    })
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, DELAYED_SHOWN);
  return { at: now.toISOString(), final, reviewed, rows: ranked, house, delayed };
}

const boardCached = unstable_cache(async () => buildBoard(new Date()), ["arena-board"], { revalidate: 120, tags: [ARENA_TAG] });

export async function getBoard() {
  await untilLocalDbIsFree();
  const b = await boardCached();
  return b;
}

export const styleName = (s: StyleId | null) => (s ? STYLES[s].name : "Own agent");
