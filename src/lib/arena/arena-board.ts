import "server-only";
import { and, gte, inArray, lt } from "drizzle-orm";
import { unstable_cache } from "next/cache";
import { getDb, schema } from "@/db";
import { ARENA, deskIdOf, exposurePercent, rankStandings, STYLES, type Kind, type Settings, type Standing, type StyleId } from "@/lib/arena/arena";
import { HOUSE_DESKS } from "@/lib/arena/arena-engine";
import { ARENA_TAG } from "@/lib/arena/arena-store";
import { markValue } from "@/lib/desk/decide";
import { deskWallet } from "@/lib/desk/desk-pay";
import { internalWallets } from "@/lib/directory/track-record";
import { untilLocalDbIsFree } from "@/lib/prerender";

// The Arena's leaderboard: every desk's value now (cash plus open positions at their free market value), its trades
// and tokens during the week, its average exposure so far and whether it can take a prize. Positions themselves are
// never shown here: a desk's trades show on its own line only 24 hours after they happen.

export type BoardRow = Standing & {
  blocks: string[];
  prizeRank: number | null;
  style: StyleId | null;
  changePercent: number;
};

/** A trade shown once it is ARENA.delayHours old: who, which side, which token, how much. */
export type DelayedTrade = { wallet: string; side: "buy" | "sell"; token: string; symbol: string | null; usd: number; at: string };

export type Board = { at: string; rows: BoardRow[]; house: BoardRow[]; delayed: DelayedTrade[] };

const DELAYED_SHOWN = 40;

/** Team wallets run, but are never ranked: ARENA_TEAM_WALLETS, the track record's own wallets and the desk wallet. */
export function teamWallets() {
  const listed = (process.env.ARENA_TEAM_WALLETS ?? "").split(",").map((a) => a.trim().toLowerCase());
  const desk = deskWallet();
  return new Set([...listed.filter((a) => /^0x[0-9a-f]{40}$/.test(a)), ...internalWallets(), ...(desk ? [desk] : [])]);
}

const round = (v: number) => Math.round(v * 100) / 100;

/** The board as it stands at `now`. Read it through getBoard(), which caches it. */
export async function buildBoard(now: Date): Promise<Board> {
  const db = await getDb();
  const { arenaEntries, arenaReadings, deskPositions, deskTokens } = schema;
  const entries = await db.select().from(arenaEntries);
  const players = [
    ...entries.map((e) => ({ wallet: e.wallet, kind: e.kind as Kind, settings: e.settings as Settings | null, lowest: e.lowestBalance, out: e.outAt !== null, house: false })),
    ...HOUSE_DESKS.map((h) => ({ wallet: h.wallet, kind: "desk" as Kind, settings: { style: h.style } as Settings, lowest: null, out: false, house: true })),
  ];
  if (!players.length) return { at: now.toISOString(), rows: [], house: [], delayed: [] };

  const ids = players.map((p) => deskIdOf(p.wallet));
  const positions = await db
    .select()
    .from(deskPositions)
    .where(and(inArray(deskPositions.desk, ids), gte(deskPositions.openedAt, ARENA.startsAt), lt(deskPositions.openedAt, ARENA.endsAt)));
  const open = [...new Set(positions.filter((p) => !p.closedAt).map((p) => p.token))];
  const markets = new Map(
    open.length ? (await db.select().from(deskTokens).where(inArray(deskTokens.token, open))).map((t) => [t.token, t] as const) : [],
  );
  const readings = await db.select().from(arenaReadings).where(gte(arenaReadings.hour, ARENA.startsAt));
  const team = teamWallets();

  const rows: BoardRow[] = players.map((pl) => {
    const mine = positions.filter((p) => p.desk === deskIdOf(pl.wallet));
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
    const value = round(cash + held);
    const standing: Standing = {
      wallet: pl.wallet,
      kind: pl.kind,
      valueUsd: value,
      trades: mine.length + mine.filter((p) => p.closedAt).length,
      tokens: new Set(mine.map((p) => p.token)).size,
      exposurePercent: exposurePercent(readings.filter((r) => r.wallet === pl.wallet).map((r) => ({ hour: r.hour, valueUsd: r.valueUsd, positionsUsd: r.positionsUsd }))),
      lowestTokens: pl.lowest === null ? ARENA.holdingTokens : Number(BigInt(pl.lowest) / 10n ** 18n),
      out: pl.out,
      team: pl.house || team.has(pl.wallet),
    };
    return { ...standing, blocks: [], prizeRank: null, style: (pl.settings?.style as StyleId) ?? null, changePercent: round((value / ARENA.startingCashUsd - 1) * 100) };
  });

  const ranked = rankStandings(rows.filter((r) => !r.wallet.startsWith("house-"))).map((r) => ({ ...rows.find((x) => x.wallet === r.wallet)!, blocks: r.blocks, prizeRank: r.prizeRank }));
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
  return { at: now.toISOString(), rows: ranked, house, delayed };
}

const boardCached = unstable_cache(async () => buildBoard(new Date()), ["arena-board"], { revalidate: 120, tags: [ARENA_TAG] });

export async function getBoard() {
  await untilLocalDbIsFree();
  const b = await boardCached();
  return b;
}

export const styleName = (s: StyleId | null) => (s ? STYLES[s].name : "Own agent");
