import "server-only";
import { and, desc, eq, gt, gte, isNull, like, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { ARENA, deskIdOf, hourOf, mandateFor, markKey, phaseAt, STYLES, type Settings, type StyleId } from "@/lib/arena/arena";
import type { Market, TokenReport } from "@/lib/desk/analysts";
import { bookValue, markValue } from "@/lib/desk/decide";
import { deskWallet } from "@/lib/desk/desk-pay";
import { runDesk, type DeskIO, type Paid, type Quote, type Receipt, type RunOptions } from "@/lib/desk/desk-run";
import { deskIO, readBook } from "@/lib/desk/desk-store";
import { readMarkets } from "@/lib/desk/market";
import { forward, getGateway } from "@/lib/gateway/gateway";

// The Arena's engine: every holder's desk runs the Agent Desk's own cycle (src/lib/desk/desk-run.ts) with the
// player's mandate, under its own desk id. What differs from the house desk:
//   - Reports and quotes are served internally, from the official APIs' own upstream, without a second payment:
//     the player's pack is the payment. A Token Report is shared by every desk that asks about the same token while
//     it is fresh, so the cost follows the number of tokens, not of desks.
//   - The universe and its prices are the house desk's (desk_tokens), refreshed by /api/cron/desk; the held tokens'
//     prices are read once per run for all desks together.
//   - Every buy and every sale uses one trade from the desk's packs. A desk with none left doesn't run: it keeps
//     its positions as they are.
// The house desks run here too, one per style, as the benchmark to beat: unlimited trades, never ranked.

const { arenaEntries, arenaReadings, deskPositions, deskReports, deskState, deskTokens } = schema;
const HOUR = 3_600_000;

/** A new candidate's report is shared for this long; a held token's recheck, for this long. */
const CANDIDATE_FRESH_MS = 2 * HOUR;
const RECHECK_FRESH_MS = HOUR;

export const HOUSE_DESKS = (Object.keys(STYLES) as StyleId[]).map((style) => ({ wallet: `house-${style}`, style }));
export const isHouse = (wallet: string) => wallet.startsWith("house-");

export const ARENA_RUN: RunOptions = { fullEveryMinutes: 30, marketTokens: 0, reportsPerCycle: 2, reportsPerDay: 10_000, costChecksPerCycle: 4 };

export type Shared = {
  markets: Map<string, Market>;
  reports: Map<string, Promise<Paid<TokenReport>>>;
  /** Reports fetched fresh from upstream this run, and the most allowed: what keeps a run's cost and length bounded. */
  fetched: number;
  maxFetched: number;
};

export const newShared = (maxFetched = 25): Shared => ({ markets: new Map(), reports: new Map(), fetched: 0, maxFetched });

const site = () => (process.env.NEXT_PUBLIC_SITE_URL || "https://autonomo.fun").replace(/\/$/, "");
const served = (api: string): Receipt => ({ api, amount: "0", tx: null });

/** Calls an official API through its gateway's upstream, unpaid: for the Arena's own desks only. */
export async function internalCall(slug: string, pathAndQuery: string): Promise<{ status: number; data: any }> {
  const g = await getGateway(slug);
  if (!g) return { status: 503, data: { error: `The ${slug} gateway isn't set up.` } };
  const path = pathAndQuery.split("?")[0];
  const res = await forward(g, new Request(`${site()}/x/${slug}${pathAndQuery}`), path);
  const text = (await res.text()).slice(0, 400_000);
  try {
    return { status: res.status, data: JSON.parse(text) };
  } catch {
    return { status: res.status, data: text };
  }
}

export type Upstream = { call: typeof internalCall };

async function sharedReport(token: string, since: Date | null, shared: Shared, up: Upstream, now: Date): Promise<Paid<TokenReport>> {
  const hit = shared.reports.get(token);
  if (hit) return hit;
  const p = (async (): Promise<Paid<TokenReport>> => {
    const db = await getDb();
    const fresh = new Date(now.getTime() - (since ? RECHECK_FRESH_MS : CANDIDATE_FRESH_MS));
    const [row] = await db
      .select({ report: deskReports.report, at: deskReports.at })
      .from(deskReports)
      .where(and(eq(deskReports.token, token), gte(deskReports.at, fresh)))
      .orderBy(desc(deskReports.at))
      .limit(1);
    if (row && valid(row.report)) return { ok: true, data: row.report as TokenReport, receipt: served("token-report") };
    if (shared.fetched >= shared.maxFetched) return { ok: false, status: 0, budget: true, error: "The Arena's shared reports are busy this run." };
    shared.fetched++;
    const query = since ? `?since=${Math.floor(since.getTime() / 1000)}` : "";
    const r = await up.call("token-report", `/report/${token}${query}`);
    if (r.status !== 200) return { ok: false, status: r.status, error: `The report answered ${r.status}.` };
    if (!valid(r.data)) return { ok: false, status: 200, error: "The answer wasn't in the expected shape." };
    await db.insert(deskReports).values({ token, report: r.data, at: now });
    await db.update(deskTokens).set({ reportedAt: now }).where(eq(deskTokens.token, token));
    return { ok: true, data: r.data as TokenReport, receipt: served("token-report") };
  })();
  shared.reports.set(token, p);
  return p;
}

const valid = (d: any) => typeof d?.verdict?.light === "string" && typeof d?.token?.address === "string";

/** One trade from the wallet's packs, or an error when none is left. House desks trade without packs. */
export async function useTrade(wallet: string) {
  if (isHouse(wallet)) return;
  const db = await getDb();
  const rows = await db
    .update(arenaEntries)
    .set({ credits: sql`${arenaEntries.credits} - 1`, tradesMade: sql`${arenaEntries.tradesMade} + 1` })
    .where(and(eq(arenaEntries.wallet, wallet), gt(arenaEntries.credits, 0)))
    .returning({ left: arenaEntries.credits });
  if (!rows.length) throw new Error("No trades left: buy a pack to keep trading.");
}

/** An own agent's trade, paid by its own call: only counted. */
export async function countTrade(wallet: string) {
  const db = await getDb();
  await db.update(arenaEntries).set({ tradesMade: sql`${arenaEntries.tradesMade} + 1` }).where(eq(arenaEntries.wallet, wallet));
}

/** The desk cycle's IO for one Arena desk. `taker` is a real wallet for the quotes (Safe Swap checks no balance). */
export function arenaIO(wallet: string, shared: Shared, up: Upstream = { call: internalCall }, now = () => new Date()): DeskIO {
  const base = deskIO();
  const taker = isHouse(wallet) ? (deskWallet() ?? "") : wallet;
  return {
    ...base,
    now,
    canPay: true,
    lock: async () => true,
    unlock: async () => {},
    // The universe and the market are the house desk's: nothing is scanned or priced per desk.
    latestBlock: async () => 0n,
    scan: async () => ({ found: [], scannedTo: 0n }),
    addTokens: async () => {},
    dueForMarket: async () => [],
    readMarkets: async () => ({ rows: new Map(), read: new Set<string>() }),
    saveMarkets: async () => {},
    async storedMarkets(tokens) {
      const out = await base.storedMarkets(tokens.filter((t) => !shared.markets.has(t)));
      for (const t of tokens) {
        const m = shared.markets.get(t);
        if (m) out.set(t, m);
      }
      return out;
    },
    reportsToday: async () => 0,
    report: (token, since) => sharedReport(token, since, shared, up, now()),
    saveReport: async () => {},
    async quote(tokenIn, tokenOut, amountIn) {
      const q = new URLSearchParams({ token_in: tokenIn, token_out: tokenOut, amount_in: amountIn.toString(), taker, slippage_bps: "100" });
      const r = await up.call("safe-swap", `/swap/quote?${q}`);
      if (r.status !== 200) return { ok: false, status: r.status, error: `The quote answered ${r.status}.` };
      if (typeof r.data?.verdict !== "string" || typeof r.data?.expected_out !== "string") return { ok: false, status: 200, error: "The answer wasn't in the expected shape." };
      return { ok: true, data: r.data as Quote, receipt: served("safe-swap") };
    },
    async open(desk, p) {
      await useTrade(wallet);
      return base.open(desk, p);
    },
    async close(id, proceedsUsd, reason, at) {
      await useTrade(wallet);
      return base.close(id, proceedsUsd, reason, at);
    },
  };
}

export type ArenaDesk = { wallet: string; settings: Settings; rehearsal: boolean };

/** The desks to run now: entered holders with trades left during the week, and the house desks. */
export async function desksToRun(now: Date): Promise<ArenaDesk[]> {
  const phase = phaseAt(now);
  const rehearsal = phase === "registration" && process.env.ARENA_REHEARSAL?.trim() === "1";
  const house = HOUSE_DESKS.map(({ wallet, style }) => {
    const b = STYLES[style].base;
    return { wallet, settings: { style, tradeUsd: b.tradeUsd, stopLossPercent: b.stopLossPercent, takeProfitPercent: b.takeProfitPercent }, rehearsal };
  });
  if (rehearsal) return house;
  if (phase !== "running") return [];
  const db = await getDb();
  const rows = await db
    .select({ wallet: arenaEntries.wallet, settings: arenaEntries.settings })
    .from(arenaEntries)
    .where(and(eq(arenaEntries.kind, "desk"), isNull(arenaEntries.outAt), gt(arenaEntries.credits, 0)));
  return [...house, ...rows.filter((r) => r.settings).map((r) => ({ wallet: r.wallet, settings: r.settings as Settings, rehearsal: false }))];
}

/** A desk's id: its real one during the week, a separate one for the rehearsal, so the week starts from a clean book. */
export const runIdOf = (d: ArenaDesk) => (d.rehearsal ? `rehearsal:${d.wallet}` : deskIdOf(d.wallet));

export type EngineRun = { desks: number; ran: number; bought: number; sold: number; failed: number; fetched: number; notes: string[] };

/**
 * One engine run: the held tokens' prices once for every desk, then the desks that ran longest ago first, a few at a
 * time, until the time budget is spent. A desk not reached keeps its place at the front for the next run.
 */
export type EngineOptions = {
  budgetMs?: number;
  concurrency?: number;
  up?: Upstream;
  /** For tests: what replaces the chain and market reads (decimals, cost, held prices). */
  overrides?: Partial<DeskIO>;
  readHeld?: typeof readMarkets;
};

export async function runEngine(now = new Date(), opts: EngineOptions = {}): Promise<EngineRun> {
  const desks = await desksToRun(now);
  const run: EngineRun = { desks: desks.length, ran: 0, bought: 0, sold: 0, failed: 0, fetched: 0, notes: [] };
  if (!desks.length) return run;
  const db = await getDb();
  const ids = desks.map(runIdOf);

  // When each desk last ran, oldest first.
  const last = new Map(
    (await db.select().from(deskState).where(like(deskState.name, "arena_ran:%"))).map((r) => [r.name.slice("arena_ran:".length), Number(r.value)]),
  );
  const queue = [...desks].sort((a, b) => (last.get(runIdOf(a)) ?? 0) - (last.get(runIdOf(b)) ?? 0));

  // Held tokens' prices, read once for all desks.
  const shared = newShared();
  const held = await db
    .selectDistinct({ token: deskPositions.token })
    .from(deskPositions)
    .where(and(isNull(deskPositions.closedAt), sql`${deskPositions.desk} in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`));
  if (held.length) {
    try {
      const { rows } = await (opts.readHeld ?? readMarkets)(held.map((h) => h.token));
      for (const [t, m] of rows) shared.markets.set(t, m);
    } catch (e) {
      run.notes.push(`Held prices not read: ${clean(e)}`);
    }
  }

  const started = Date.now();
  const budget = opts.budgetMs ?? 200_000;
  const worker = async () => {
    for (let d = queue.shift(); d; d = queue.shift()) {
      if (Date.now() - started > budget) return;
      const id = runIdOf(d);
      try {
        const mandate = { ...mandateFor(d.wallet, d.settings), id };
        const r = await runDesk({ ...arenaIO(d.wallet, shared, opts.up, () => now), ...opts.overrides }, mandate, ARENA_RUN);
        run.ran++;
        run.bought += r.bought.length;
        run.sold += r.sold.length;
      } catch (e) {
        run.failed++;
        if (run.notes.length < 5) run.notes.push(`${id}: ${clean(e)}`);
      }
      await db
        .insert(deskState)
        .values({ name: `arena_ran:${id}`, value: String(Date.now()) })
        .onConflictDoUpdate({ target: deskState.name, set: { value: String(Date.now()), updatedAt: new Date() } });
    }
  };
  await Promise.all(Array.from({ length: opts.concurrency ?? 3 }, worker));
  run.fetched = shared.fetched;
  return run;
}

/**
 * The hourly value reading during the week, for every entered wallet and the house desks: the desk's value (cash plus
 * positions at their free market value) and how much of it is in positions. The exposure rule and the leaderboard
 * read these.
 */
export async function readValues(now = new Date()) {
  if (phaseAt(now) !== "running") return 0;
  const db = await getDb();
  const hour = hourOf(now);
  const entries = await db.select({ wallet: arenaEntries.wallet }).from(arenaEntries).where(isNull(arenaEntries.outAt));
  const wallets = [...entries.map((e) => e.wallet), ...HOUSE_DESKS.map((h) => h.wallet)];
  const done = new Set(
    (await db.select({ wallet: arenaReadings.wallet }).from(arenaReadings).where(and(eq(arenaReadings.hour, hour), sql`${arenaReadings.valueUsd} is not null`))).map((r) => r.wallet),
  );
  let n = 0;
  const marked = new Set<string>();
  for (const wallet of wallets.filter((w) => !done.has(w))) {
    const book = await readBook(deskIdOf(wallet));
    const markets = await deskIO().storedMarkets(book.positions.map((p) => p.token));
    // Each held token's market this hour, once, for the final valuation (closingValue in arena.ts). The first one
    // read in the hour stays.
    for (const [token, m] of markets) {
      if (marked.has(token) || m.priceUsd === null || !(m.priceUsd > 0)) continue;
      marked.add(token);
      await db
        .insert(deskState)
        .values({ name: markKey(hour, token), value: JSON.stringify({ priceUsd: m.priceUsd, exitUsd: m.exitUsd ?? null }) })
        .onConflictDoNothing({ target: deskState.name })
        .catch((e) => console.error("arena mark not kept", token, clean(e)));
    }
    const value = bookValue(book, markets);
    const positions = book.positions.reduce((s, p) => {
      const m = markets.get(p.token);
      return s + (m ? markValue(p.tokens, m.priceUsd, m.exitUsd) : p.costUsd);
    }, 0);
    await db
      .insert(arenaReadings)
      .values({ wallet, hour, valueUsd: round(value), positionsUsd: round(positions), at: now })
      .onConflictDoUpdate({ target: [arenaReadings.wallet, arenaReadings.hour], set: { valueUsd: round(value), positionsUsd: round(positions) } });
    n++;
  }
  return n;
}

const round = (v: number) => Math.round(v * 100) / 100;
/** An error for the logs, without any address in it: an RPC address can carry its key. */
const clean = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/https?:\/\/\S+/g, "<url>").slice(0, 120);

/** The engine's own lock, apart from the house desk's: one Arena run at a time, released or expired after `until`. */
export async function takeArenaLock(until: Date, now: Date) {
  const db = await getDb();
  const rows = await db
    .insert(deskState)
    .values({ name: "arena_lock", value: String(until.getTime()) })
    .onConflictDoUpdate({ target: deskState.name, set: { value: String(until.getTime()), updatedAt: now }, setWhere: sql`${deskState.value}::bigint < ${now.getTime()}` })
    .returning({ name: deskState.name });
  return rows.length > 0;
}

export async function releaseArenaLock() {
  const db = await getDb();
  await db.update(deskState).set({ value: "0" }).where(eq(deskState.name, "arena_lock"));
}
