import "server-only";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { unstable_cache } from "next/cache";
import { getDb, schema } from "@/db";
import { ARENA, HOLDING_RAW, holdingEndsAt, hourOf, judgeHolding, PAYOUTS, phaseAt, type Kind, type Payout, type Settings } from "@/lib/arena/arena";
import { tokenBalance, tokenBalances } from "@/lib/arena/arena-chain";
import { untilLocalDbIsFree } from "@/lib/prerender";

// The Arena's database side: entries, and what the Arena page shows about them.

export const ARENA_TAG = "arena";

export type Entry = typeof schema.arenaEntries.$inferSelect;

const tokensOf = (raw: bigint | string) => Number(BigInt(raw) / 10n ** 18n);

export type EnterResult =
  | { ok: true; entry: Entry; updated: boolean }
  | { ok: false; status: number; error: string; balanceTokens?: number };

/**
 * Enters a wallet, or changes its desk before the start. Refused once registration has closed, or when the wallet
 * holds under 1,000,000 tokens now, or after a reading found it under the holding.
 */
export async function enter(input: {
  wallet: string;
  kind: Kind;
  settings: Settings | null;
  now?: Date;
  /** The chain read, replaceable in tests. */
  readBalance?: (wallet: string) => Promise<bigint>;
}): Promise<EnterResult> {
  const now = input.now ?? new Date();
  if (phaseAt(now) !== "registration") return { ok: false, status: 409, error: "Registration closed when the week started." };
  const db = await getDb();
  const { arenaEntries } = schema;
  const [existing] = await db.select().from(arenaEntries).where(eq(arenaEntries.wallet, input.wallet)).limit(1);
  if (existing?.outAt) return { ok: false, status: 403, error: "A reading found this wallet under the holding, so it is out of this Arena." };

  let balance: bigint;
  try {
    balance = await (input.readBalance ?? tokenBalance)(input.wallet);
  } catch {
    return { ok: false, status: 503, error: "The wallet's balance couldn't be read just now. Try again in a minute." };
  }
  if (balance < HOLDING_RAW) {
    return {
      ok: false,
      status: 403,
      error: `This wallet holds ${tokensOf(balance).toLocaleString("en")} tokens; entering needs ${ARENA.holdingTokens.toLocaleString("en")}.`,
      balanceTokens: tokensOf(balance),
    };
  }

  const settings = input.kind === "desk" ? input.settings : null;
  if (existing) {
    const lowest = BigInt(existing.lowestBalance) < balance ? existing.lowestBalance : balance.toString();
    const [entry] = await db
      .update(arenaEntries)
      .set({ kind: input.kind, settings, lowestBalance: lowest, updatedAt: now })
      .where(eq(arenaEntries.wallet, input.wallet))
      .returning();
    return { ok: true, entry, updated: true };
  }
  const [entry] = await db
    .insert(arenaEntries)
    .values({ wallet: input.wallet, kind: input.kind, settings, enteredAt: now, updatedAt: now, balanceAtEntry: balance.toString(), lowestBalance: balance.toString(), lastReadAt: now })
    .returning();
  return { ok: true, entry, updated: false };
}

export async function entryOf(wallet: string) {
  const db = await getDb();
  const [row] = await db.select().from(schema.arenaEntries).where(eq(schema.arenaEntries.wallet, wallet.toLowerCase())).limit(1);
  return row ?? null;
}

/** What anyone may see about one entry: never more than the leaderboard will show. `holding`: from judgedHolding(). */
export function publicEntry(e: Entry, holding = { lowest: BigInt(e.lowestBalance), out: e.outAt !== null }) {
  return {
    wallet: e.wallet,
    kind: e.kind,
    settings: e.settings,
    enteredAt: e.enteredAt.toISOString(),
    holding: { lowestTokens: tokensOf(holding.lowest), out: holding.out, lastReadAt: e.lastReadAt?.toISOString() ?? null },
    trades: { left: e.credits, made: e.tradesMade },
  };
}

/** An entry's holding as the rules judge it (judgeHolding in arena.ts): its readings are needed only after its end. */
export async function judgedHolding(e: Entry, payouts: readonly Payout[] = PAYOUTS) {
  const end = holdingEndsAt(e.wallet, payouts);
  const { arenaReadings } = schema;
  const readings =
    e.lastReadAt && e.lastReadAt >= end
      ? await (await getDb()).select({ balance: arenaReadings.balance, at: arenaReadings.at }).from(arenaReadings).where(eq(arenaReadings.wallet, e.wallet))
      : [];
  return judgeHolding(e, readings, end);
}

export type ArenaCounts = { entries: number; desks: number; agents: number };

const countsCached = unstable_cache(
  async (): Promise<ArenaCounts> => {
    const db = await getDb();
    const { arenaEntries } = schema;
    const [row] = await db
      .select({
        entries: sql<number>`count(*) filter (where ${arenaEntries.outAt} is null)::int`,
        desks: sql<number>`count(*) filter (where ${arenaEntries.outAt} is null and ${arenaEntries.kind} = 'desk')::int`,
        agents: sql<number>`count(*) filter (where ${arenaEntries.outAt} is null and ${arenaEntries.kind} = 'agent')::int`,
      })
      .from(arenaEntries);
    return { entries: row?.entries ?? 0, desks: row?.desks ?? 0, agents: row?.agents ?? 0 };
  },
  ["arena-counts"],
  { revalidate: 60, tags: [ARENA_TAG] },
);

export async function getArenaCounts() {
  await untilLocalDbIsFree();
  return countsCached();
}

export type HoldingRun = { read: number; unread: number; out: string[] };

/**
 * The hourly holding reading: every entered wallet's token balance, once per hour, from entry to the payout. The
 * lowest balance is kept, and a wallet found under the holding is out from then on. A balance that can't be read is a
 * missed reading, never a zero. A wallet whose prize is paid isn't read again, and no wallet is read after the payout
 * deadline (holdingEndsAt in arena.ts).
 */
export async function readHoldings(
  now = new Date(),
  read: (wallets: string[]) => Promise<Map<string, bigint | null>> = tokenBalances,
  payouts: readonly Payout[] = PAYOUTS,
): Promise<HoldingRun> {
  const run: HoldingRun = { read: 0, unread: 0, out: [] };
  if (now >= ARENA.payoutBy) return run;
  const db = await getDb();
  const { arenaEntries, arenaReadings } = schema;
  const hour = hourOf(now);
  const entries = (await db.select().from(arenaEntries).where(isNull(arenaEntries.outAt))).filter((e) => now < holdingEndsAt(e.wallet, payouts));
  const done = new Set(
    (await db.select({ wallet: arenaReadings.wallet }).from(arenaReadings).where(and(eq(arenaReadings.hour, hour), isNotNull(arenaReadings.balance)))).map((r) => r.wallet),
  );
  const due = entries.filter((e) => !done.has(e.wallet));
  if (!due.length) return run;

  const balances = await read(due.map((e) => e.wallet));
  for (const e of due) {
    const b = balances.get(e.wallet) ?? null;
    await db
      .insert(arenaReadings)
      .values({ wallet: e.wallet, hour, balance: b === null ? null : b.toString(), at: now })
      .onConflictDoUpdate({ target: [arenaReadings.wallet, arenaReadings.hour], set: { balance: b === null ? null : b.toString(), at: now } });
    if (b === null) {
      run.unread++;
      continue;
    }
    run.read++;
    const lowest = b < BigInt(e.lowestBalance) ? b.toString() : e.lowestBalance;
    const out = b < HOLDING_RAW;
    if (out) run.out.push(e.wallet);
    await db
      .update(arenaEntries)
      .set({ lowestBalance: lowest, lastReadAt: now, ...(out ? { outAt: now } : {}) })
      .where(eq(arenaEntries.wallet, e.wallet));
  }
  return run;
}
