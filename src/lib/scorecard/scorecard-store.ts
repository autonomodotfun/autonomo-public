import "server-only";
import { and, asc, desc, eq, isNull, lte, or } from "drizzle-orm";
import { unstable_cache } from "next/cache";
import { getDb, schema } from "@/db";
import { deskWallet } from "@/lib/desk/desk-pay";
import { internalWallets } from "@/lib/directory/track-record";
import { untilLocalDbIsFree } from "@/lib/prerender";
import { dueMarks, outcomeFromReport, pricesFrom, summarize, type MarkKey, type MarketPrice, type Scorecard } from "@/lib/scorecard/scorecard";

// The scorecard on the real database and DexScreener. The rules and the arithmetic are in scorecard.ts.

const { reportOutcomes } = schema;

/** The gateway whose sold answers leave a row. */
export const SCORED_SLUG = "token-report";
export const SCORECARD_TAG = "scorecard";

const DEX_BATCH = 30; // DexScreener answers up to 30 tokens per call
const DEX_TIMEOUT_MS = 8_000;
const HOUR = 3_600_000;
const ROWS_PER_RUN = 600;
const ROWS_ON_PAGE = 20_000;

/** Whether a payer is one of Autonomo's own wallets: the Agent Desk's, or a test wallet. */
function isHouse(payer: string | null) {
  if (!payer) return false;
  const p = payer.toLowerCase();
  return p === deskWallet() || internalWallets().has(p);
}

/**
 * Leaves the row for a Token Report that was just sold. `body` is the report as it was answered. A token's later
 * reports on the same UTC day change nothing, and neither does a report that doesn't count (scorecard.ts). The
 * payer is only used to mark the house's own calls; it isn't stored.
 */
export async function recordOutcome(body: unknown, payer: string | null, now = Date.now()) {
  const row = outcomeFromReport(body, now);
  if (!row) return false;
  const db = await getDb();
  const added = await db
    .insert(reportOutcomes)
    .values({ ...row, house: isHouse(payer) })
    .onConflictDoNothing({ target: [reportOutcomes.chain, reportOutcomes.token, reportOutcomes.day] })
    .returning({ id: reportOutcomes.id });
  return added.length > 0;
}

const COLUMNS = {
  "6h": { at: "read6hAt", price: "price6h", exit: "exit6h" },
  "24h": { at: "read24hAt", price: "price24h", exit: "exit24h" },
  "72h": { at: "read72hAt", price: "price72h", exit: "exit72h" },
} as const satisfies Record<MarkKey, { at: string; price: string; exit: string }>;

/** Prices for these tokens on one chain, and which tokens were really asked about (a failed call asks about none). */
async function readPrices(chain: string, pools: Map<string, string | null>, fetcher: typeof fetch) {
  const prices = new Map<string, MarketPrice>();
  const asked = new Set<string>();
  const tokens = [...pools.keys()];
  for (let i = 0; i < tokens.length; i += DEX_BATCH) {
    const batch = tokens.slice(i, i + DEX_BATCH);
    try {
      const res = await fetcher(`https://api.dexscreener.com/tokens/v1/${chain}/${batch.join(",")}`, {
        signal: AbortSignal.timeout(DEX_TIMEOUT_MS),
        headers: { accept: "application/json" },
      });
      if (!res.ok) continue;
      for (const [token, price] of pricesFrom(await res.json(), pools)) prices.set(token, price);
      for (const t of batch) asked.add(t);
    } catch {
      // The next run asks again; a mark that then comes too late is closed with no price.
    }
  }
  return { prices, asked };
}

/**
 * Reads the marks that have come due: the price 6, 24 and 72 hours after each report. A mark reached too late is
 * closed with no price. A token DexScreener lists no pool for is closed with no price too; one it couldn't be asked
 * about stays open for the next run.
 */
export async function readDueMarks(now = Date.now(), fetcher: typeof fetch = fetch) {
  const db = await getDb();
  const before = (hours: number) => new Date(now - hours * HOUR);
  const rows = await db
    .select()
    .from(reportOutcomes)
    .where(
      or(
        and(isNull(reportOutcomes.read6hAt), lte(reportOutcomes.at, before(6))),
        and(isNull(reportOutcomes.read24hAt), lte(reportOutcomes.at, before(24))),
        and(isNull(reportOutcomes.read72hAt), lte(reportOutcomes.at, before(72))),
      ),
    )
    .orderBy(asc(reportOutcomes.at))
    .limit(ROWS_PER_RUN);

  const due = rows.map((row) => ({ row, marks: dueMarks(row, now) })).filter((d) => d.marks.length > 0);
  // Only a fair reading needs a price.
  const byChain = new Map<string, Map<string, string | null>>();
  for (const { row, marks } of due) {
    if (!marks.some((m) => m.fair)) continue;
    if (!byChain.has(row.chain)) byChain.set(row.chain, new Map());
    byChain.get(row.chain)!.set(row.token, row.pool);
  }
  const markets = new Map<string, Awaited<ReturnType<typeof readPrices>>>();
  for (const [chain, pools] of byChain) markets.set(chain, await readPrices(chain, pools, fetcher));

  const run = { due: 0, priced: 0, noPool: 0, late: 0, waiting: 0 };
  const readAt = new Date(now);
  for (const { row, marks } of due) {
    const market = markets.get(row.chain);
    const set: Record<string, Date | number | null> = {};
    for (const m of marks) {
      run.due++;
      const c = COLUMNS[m.key];
      if (!m.fair) {
        set[c.at] = readAt;
        run.late++;
      } else if (market?.asked.has(row.token)) {
        const price = market.prices.get(row.token) ?? null;
        set[c.at] = readAt;
        set[c.price] = price?.priceUsd ?? null;
        set[c.exit] = price?.exitUsd ?? null;
        if (price?.priceUsd) run.priced++;
        else run.noPool++;
      } else run.waiting++;
    }
    if (Object.keys(set).length) await db.update(reportOutcomes).set(set).where(eq(reportOutcomes.id, row.id));
  }
  return run;
}

async function scorecardFresh(): Promise<Scorecard> {
  const db = await getDb();
  const rows = await db
    .select({
      token: reportOutcomes.token,
      light: reportOutcomes.light,
      house: reportOutcomes.house,
      priceUsd: reportOutcomes.priceUsd,
      at: reportOutcomes.at,
      read6hAt: reportOutcomes.read6hAt,
      price6h: reportOutcomes.price6h,
      read24hAt: reportOutcomes.read24hAt,
      price24h: reportOutcomes.price24h,
      read72hAt: reportOutcomes.read72hAt,
      price72h: reportOutcomes.price72h,
    })
    .from(reportOutcomes)
    .orderBy(desc(reportOutcomes.at))
    .limit(ROWS_ON_PAGE);
  return summarize(rows);
}

const scorecardCached = unstable_cache(scorecardFresh, ["scorecard"], { revalidate: 600, tags: [SCORECARD_TAG] });

/** The scorecard as /scorecard shows it, kept 10 minutes. */
export async function getScorecard(): Promise<Scorecard> {
  await untilLocalDbIsFree();
  return scorecardCached();
}
