import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { DB } from "@/db";

// The credits spent (src/db/pass-schema.ts). A call holds its credits before the API is asked, then spends them, or
// gives them back when the API failed. Functions take the database, so tests can run them on an in-memory Postgres.

const rowsOf = <T>(result: unknown) => ("rows" in (result as object) ? (result as { rows: T[] }).rows : (result as T[]));

/** After this long, a hold belongs to a call that died. Well past the longest call (maxDuration in the route). */
export const HOLD_S = 300;

/**
 * Holds every one of these credits for one call, or none. One statement takes them all, and the primary key decides
 * between two calls that want the same credit in the same instant, on any server. `taken` lists the ones that were gone.
 */
export async function holdCredits(db: DB, nullifiers: string[]): Promise<{ ok: true; hold: string } | { ok: false; taken: string[] }> {
  if (!nullifiers.length || new Set(nullifiers).size !== nullifiers.length) throw new Error("credits must be different");
  const hold = randomUUID();
  // Always in the same order, so two calls that share credits can't each wait for the other.
  const wanted = [...nullifiers].sort();
  const values = sql.join(wanted.map((n) => sql`(${n}, ${hold}, now())`), sql`, `);
  const got = rowsOf<{ nullifier: string }>(
    await db.execute(sql`
      insert into pass_spends (nullifier, hold, held_at) values ${values}
      on conflict (nullifier) do update set hold = excluded.hold, held_at = excluded.held_at
        where pass_spends.hold is not null and pass_spends.held_at < now() - make_interval(secs => ${HOLD_S})
      returning nullifier
    `),
  ).map((r) => r.nullifier);
  if (got.length === wanted.length) return { ok: true, hold };
  if (got.length) await releaseCredits(db, hold);
  return { ok: false, taken: wanted.filter((n) => !got.includes(n)) };
}

/** Spends a call's held credits for good. */
export async function spendCredits(db: DB, hold: string) {
  await db.execute(sql`update pass_spends set hold = null, held_at = null where hold = ${hold}`);
}

/** Gives a call's held credits back: the API failed, so nothing was bought. */
export async function releaseCredits(db: DB, hold: string) {
  await db.execute(sql`delete from pass_spends where hold = ${hold}`);
}

/** Counts an answered call for its API and day, with nothing that tells it from the others. */
export async function countCall(db: DB, day: string, api: string, credits: number) {
  await db.execute(sql`
    insert into pass_usage (day, api, calls, credits) values (${day}::date, ${api}, 1, ${credits})
    on conflict (day, api) do update set calls = pass_usage.calls + 1, credits = pass_usage.credits + excluded.credits
  `);
}

/** The row a week's calls for all holders together are counted in, on its Monday. Not an API's name, nor "holder/…". */
const WEEK_ROW = "holders-week";

/** Takes `cost` calls off the week for all holders together, or none when fewer than that are left. In one statement, so
 * calls that come in together can't pass the limit. */
export async function holdWeek(db: DB, monday: string, cost: number, most: number) {
  const got = rowsOf(
    await db.execute(sql`
      insert into pass_usage (day, api, calls, credits) select ${monday}::date, ${WEEK_ROW}, 1, ${cost}::int where ${cost}::int <= ${most}::int
      on conflict (day, api) do update set calls = pass_usage.calls + 1, credits = pass_usage.credits + excluded.credits
        where pass_usage.credits + excluded.credits <= ${most}::int
      returning credits
    `),
  );
  return got.length === 1;
}

/** Gives them back: the call wasn't answered. */
export async function giveBackWeek(db: DB, monday: string, cost: number) {
  await db.execute(sql`update pass_usage set calls = calls - 1, credits = credits - ${cost}::int where day = ${monday}::date and api = ${WEEK_ROW}`);
}
