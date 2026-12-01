import "server-only";
import { and, count, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { createPublicClient, defineChain, erc20Abi, http, type Hex } from "viem";
import { getDb, schema } from "@/db";
import { TOKEN } from "@/lib/constants";
import type { Market, TokenReport } from "@/lib/desk/analysts";
import { deskPay, deskWallet, type PaidCall } from "@/lib/desk/desk-pay";
import type { DeskIO, Paid, Quote, StoredPosition } from "@/lib/desk/desk-run";
import { FLOORS, LIMITS, REPORT_AGAIN_HOURS } from "@/lib/desk/mandate";
import { readMarkets, type MarketRow } from "@/lib/desk/market";
import { scanGraduations } from "@/lib/desk/universe";

// The desk's DeskIO on the real database, chain and gateways. The cycle itself is in desk-run.ts.

const { deskTokens, deskPositions, deskDecisions, deskReports, deskState } = schema;

const client = createPublicClient({
  chain: defineChain({
    id: TOKEN.chainId,
    name: TOKEN.chainName,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [TOKEN.rpcUrl] } },
  }),
  transport: http(process.env.ROBINHOOD_RPC_URL || undefined, { timeout: 20_000, retryCount: 1 }),
});

const site = () => (process.env.NEXT_PUBLIC_SITE_URL || "https://autonomo.fun").replace(/\/$/, "");
const HOUR = 3_600_000;
/** Tokens with a pool this deep are priced every 20 minutes; the rest of the universe once a day. */
const ACTIVE_LIQUIDITY = 5_000;

function paid<T>(r: PaidCall, valid: (d: any) => boolean): Paid<T> {
  if (!r.ok) return { ok: false, status: r.status, error: r.error, budget: r.budget };
  if (!valid(r.data)) return { ok: false, status: 200, error: "The answer wasn't in the expected shape." };
  return { ok: true, data: r.data as T, receipt: r.receipt };
}

const decimalsCache = new Map<string, number>();

export function deskIO(): DeskIO {
  const wallet = deskWallet();
  return {
    now: () => new Date(),
    canPay: wallet !== null,

    async getState(name) {
      const db = await getDb();
      const [row] = await db.select({ value: deskState.value }).from(deskState).where(eq(deskState.name, name));
      return row?.value ?? null;
    },
    async setState(name, value) {
      const db = await getDb();
      await db.insert(deskState).values({ name, value }).onConflictDoUpdate({ target: deskState.name, set: { value, updatedAt: new Date() } });
    },
    async lock(until, now) {
      // One statement, so two runs can't both take it: the row is written only if it's free or its time ran out.
      const db = await getDb();
      const rows = await db
        .insert(deskState)
        .values({ name: "lock", value: String(until.getTime()) })
        .onConflictDoUpdate({ target: deskState.name, set: { value: String(until.getTime()), updatedAt: now }, setWhere: sql`${deskState.value}::bigint < ${now.getTime()}` })
        .returning({ name: deskState.name });
      return rows.length > 0;
    },
    async unlock() {
      const db = await getDb();
      await db.update(deskState).set({ value: "0" }).where(eq(deskState.name, "lock"));
    },

    latestBlock: () => client.getBlockNumber(),
    scan: (from, to) => scanGraduations(client as never, from, to),
    async addTokens(found) {
      if (!found.length) return;
      const db = await getDb();
      for (let i = 0; i < found.length; i += 500) {
        const rows = found.slice(i, i + 500).map((g) => ({ token: g.token, poolId: g.poolId, graduatedBlock: g.block }));
        await db.insert(deskTokens).values(rows).onConflictDoNothing();
      }
    },
    async dueForMarket(limit, now) {
      if (limit <= 0) return [];
      const db = await getDb();
      const active = new Date(now.getTime() - 20 * 60_000);
      const day = new Date(now.getTime() - 24 * HOUR);
      const rows = await db
        .select({ token: deskTokens.token })
        .from(deskTokens)
        .where(
          and(
            isNull(deskTokens.blocked),
            sql`(${deskTokens.marketAt} is null or (${deskTokens.liquidityUsd} >= ${ACTIVE_LIQUIDITY} and ${deskTokens.marketAt} < ${active}) or ${deskTokens.marketAt} < ${day})`,
          ),
        )
        // Live pools first, then tokens never read, then the daily look at the rest.
        .orderBy(sql`case when ${deskTokens.liquidityUsd} >= ${ACTIVE_LIQUIDITY} then 0 when ${deskTokens.marketAt} is null then 1 else 2 end`, sql`${deskTokens.marketAt} asc nulls first`)
        .limit(limit);
      return rows.map((r) => r.token);
    },
    readMarkets: (tokens) => readMarkets(tokens),
    async saveMarkets(rows, read, now) {
      if (!read.size) return;
      const db = await getDb();
      const ageFloor = new Date(now.getTime() - FLOORS.ageHours * HOUR);
      const list = [...read];
      for (let i = 0; i < list.length; i += 200) {
        const values = list.slice(i, i + 200).map((t) => {
          const m: Partial<MarketRow> = rows.get(t) ?? {};
          return sql`(${t}, ${m.symbol ?? null}::text, ${m.priceUsd ?? null}::double precision, ${m.liquidityUsd ?? null}::double precision, ${m.exitUsd ?? null}::double precision, ${m.volume24hUsd ?? null}::double precision, ${m.change1h ?? null}::double precision, ${m.change24h ?? null}::double precision, ${m.pairCreatedAt ?? null}::timestamptz)`;
        });
        await db.execute(sql`
          update desk_tokens set
            symbol = coalesce(v.symbol, desk_tokens.symbol),
            price_usd = v.price, liquidity_usd = v.liquidity, exit_usd = v.exit, volume_24h_usd = v.volume,
            change_1h = v.h1, change_24h = v.h24, pair_created_at = coalesce(v.created, desk_tokens.pair_created_at),
            market_at = ${now},
            eligible_since = case
              when desk_tokens.eligible_since is null and v.liquidity >= ${FLOORS.liquidityUsd} and coalesce(v.created, desk_tokens.pair_created_at) <= ${ageFloor}
              then ${now}::timestamptz else desk_tokens.eligible_since end
          from (values ${sql.join(values, sql`, `)}) as v(token, symbol, price, liquidity, exit, volume, h1, h24, created)
          where desk_tokens.token = v.token`);
      }
    },
    async storedMarkets(tokens) {
      const out = new Map<string, Market>();
      if (!tokens.length) return out;
      const db = await getDb();
      const rows = await db.select().from(deskTokens).where(inArray(deskTokens.token, tokens));
      for (const r of rows) {
        out.set(r.token, { priceUsd: r.priceUsd, liquidityUsd: r.liquidityUsd, exitUsd: r.exitUsd, volume24hUsd: r.volume24hUsd, change1h: r.change1h, change24h: r.change24h });
      }
      return out;
    },
    async candidates(now, exclude, limit) {
      if (limit <= 0) return [];
      const db = await getDb();
      const rows = await db
        .select({ token: deskTokens.token, symbol: deskTokens.symbol })
        .from(deskTokens)
        .where(
          and(
            isNull(deskTokens.blocked),
            gte(deskTokens.liquidityUsd, FLOORS.liquidityUsd),
            sql`${deskTokens.pairCreatedAt} <= ${new Date(now.getTime() - FLOORS.ageHours * HOUR)}`,
            gte(deskTokens.marketAt, new Date(now.getTime() - 2 * HOUR)),
            sql`(${deskTokens.reportedAt} is null or ${deskTokens.reportedAt} < ${new Date(now.getTime() - REPORT_AGAIN_HOURS * HOUR)})`,
            exclude.length ? sql`${deskTokens.token} not in (${sql.join(exclude.map((t) => sql`${t}`), sql`, `)})` : undefined,
          ),
        )
        // Newly eligible first, then the pools trading the most for their size.
        .orderBy(
          sql`(${deskTokens.eligibleSince} >= ${new Date(now.getTime() - 24 * HOUR)}) desc nulls last`,
          sql`${deskTokens.volume24hUsd} / nullif(${deskTokens.liquidityUsd}, 0) desc nulls last`,
        )
        .limit(limit);
      return rows;
    },
    async reportsToday(now) {
      const db = await getDb();
      const day = new Date(now);
      day.setUTCHours(0, 0, 0, 0);
      const [row] = await db.select({ n: count() }).from(deskReports).where(gte(deskReports.at, day));
      return Number(row?.n ?? 0);
    },
    async block(token, why) {
      const db = await getDb();
      await db.update(deskTokens).set({ blocked: why.slice(0, 300) }).where(and(eq(deskTokens.token, token), isNull(deskTokens.blocked)));
    },

    async report(token, since) {
      const query = since ? `?since=${Math.floor(since.getTime() / 1000)}` : "";
      return paid<TokenReport>(await deskPay(`${site()}/x/token-report/report/${token}${query}`), (d) => typeof d?.verdict?.light === "string" && typeof d?.token?.address === "string");
    },
    async saveReport(token, report, at) {
      const db = await getDb();
      await db.insert(deskReports).values({ token, report, at });
      await db.update(deskTokens).set({ reportedAt: at }).where(eq(deskTokens.token, token));
    },
    async quote(tokenIn, tokenOut, amountIn, purpose) {
      const q = new URLSearchParams({ token_in: tokenIn, token_out: tokenOut, amount_in: amountIn.toString(), taker: wallet ?? "", slippage_bps: "100" });
      return paid<Quote>(await deskPay(`${site()}/x/safe-swap/swap/quote?${q}`, purpose), (d) => typeof d?.verdict === "string" && typeof d?.expected_out === "string");
    },
    async decimals(token) {
      const hit = decimalsCache.get(token);
      if (hit !== undefined) return hit;
      const d = Number(await client.readContract({ address: token as Hex, abi: erc20Abi, functionName: "decimals" }));
      decimalsCache.set(token, d);
      return d;
    },

    book: (desk) => readBook(desk),
    async open(desk, p) {
      const db = await getDb();
      const [row] = await db.insert(deskPositions).values({ desk, ...p }).returning({ id: deskPositions.id });
      return row.id;
    },
    async close(id, proceedsUsd, reason, at) {
      const db = await getDb();
      await db.update(deskPositions).set({ closedAt: at, proceedsUsd, exitReason: reason }).where(eq(deskPositions.id, id));
    },
    async touch(id, lastReportAt) {
      const db = await getDb();
      await db.update(deskPositions).set({ lastReportAt }).where(eq(deskPositions.id, id));
    },
    async journal(d) {
      const db = await getDb();
      await db.insert(deskDecisions).values({ ...d, signals: d.signals ?? null, limits: d.limits ?? null, fill: d.fill ?? null });
    },
  };
}

/** A desk's cash and open positions. Cash is what it started with, less every buy, plus every sale. */
export async function readBook(desk: string): Promise<{ cashUsd: number; positions: StoredPosition[] }> {
  const db = await getDb();
  const all = await db.select().from(deskPositions).where(eq(deskPositions.desk, desk));
  const cashUsd = all.reduce((c, p) => c - p.costUsd + (p.closedAt ? (p.proceedsUsd ?? 0) : 0), LIMITS.startingCashUsd);
  const positions = all
    .filter((p) => !p.closedAt)
    .map((p) => ({ id: p.id, token: p.token, symbol: p.symbol, amountRaw: p.amountRaw, decimals: p.decimals, tokens: p.tokens, costUsd: p.costUsd, entryPriceUsd: p.entryPriceUsd, openedAt: p.openedAt, lastReportAt: p.lastReportAt, entry: p.entry }));
  return { cashUsd, positions };
}

/** What the admin page shows: the book, the newest decisions and the closed positions. */
export async function deskOverview(desk: string, decisions = 60) {
  const db = await getDb();
  const [book, journal, closed, universe] = await Promise.all([
    readBook(desk),
    db.select().from(deskDecisions).where(eq(deskDecisions.desk, desk)).orderBy(desc(deskDecisions.at), desc(deskDecisions.id)).limit(decisions),
    db.select().from(deskPositions).where(and(eq(deskPositions.desk, desk), sql`${deskPositions.closedAt} is not null`)).orderBy(desc(deskPositions.closedAt)).limit(50),
    db
      .select({
        tokens: count(),
        priced: sql<number>`count(${deskTokens.marketAt})::int`,
        eligible: sql<number>`count(*) filter (where ${deskTokens.liquidityUsd} >= ${FLOORS.liquidityUsd} and ${deskTokens.blocked} is null)::int`,
        blocked: sql<number>`count(${deskTokens.blocked})::int`,
      })
      .from(deskTokens),
  ]);
  const markets = new Map<string, Market>();
  if (book.positions.length) {
    const rows = await db.select().from(deskTokens).where(inArray(deskTokens.token, book.positions.map((p) => p.token)));
    for (const r of rows) markets.set(r.token, { priceUsd: r.priceUsd, liquidityUsd: r.liquidityUsd, exitUsd: r.exitUsd, volume24hUsd: r.volume24hUsd, change1h: r.change1h, change24h: r.change24h });
  }
  return { book, journal, closed, universe: universe[0], markets };
}
