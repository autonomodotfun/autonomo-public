import { sql, type SQL } from "drizzle-orm";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import type { DB } from "@/db";
import { QUOTA_BIG_CALL_DAYS, QUOTA_MAX_AGENTS, type QuotaRefusal } from "@/lib/quota/quota-rules";

// The holder quota's rows. quota_calls: one per call served from a quota, with the number of the day's calls it counts
// for (its weight). A call takes its row before it goes upstream and gives it back when the API fails. agent_links: the
// agent wallets each holder linked. The rules are in quota-rules.ts. Functions take the database, so tests can run them
// on an in-memory Postgres.

const rowsOf = <T>(result: unknown) => ("rows" in (result as object) ? (result as { rows: T[] }).rows : (result as T[]));

/** How long a count waits for its turn. One takes some milliseconds. */
const COUNT_WAIT = "5s";

/**
 * Runs a holder's count while no other count of this holder runs, on any server. Two statements that run in the same
 * instant don't see each other's rows, so without this both could take the last call. The database holds the lock, for
 * the length of one transaction: the count starts once the one before it is written, and nothing is left behind by one
 * that fails. Throws when its turn doesn't come in COUNT_WAIT: then the call isn't served from the quota.
 */
async function countAlone(db: DB, holder: string, count: SQL): Promise<unknown> {
  const wait = sql`select set_config('lock_timeout', ${COUNT_WAIT}, true)`;
  const lock = sql`select pg_advisory_xact_lock(hashtextextended(${`quota_count:${holder}`}, 0))`;
  // Neon takes a transaction as one request with all its statements; the local database has no batch.
  if (typeof db.batch === "function") return (await db.batch([db.execute(wait), db.execute(lock), db.execute(count)]))[2];
  return (db as unknown as PgliteDatabase).transaction(async (tx) => {
    await tx.execute(wait);
    await tx.execute(lock);
    return tx.execute(count);
  });
}

export type QuotaTake =
  | { ok: true; id: number; used: number }
  /** unlinked: the agent's link was removed since its pass was given; the pass no longer counts. */
  | { ok: false; reason: Exclude<QuotaRefusal, "not-covered"> | "unlinked"; used: number };

/**
 * Takes a call from a holder's quota for `day`, if the holder has as many calls left as it counts for (`weight`), the
 * day's pool has room for its price and, when `floatAtomic` is given, so does the float that pays for quota calls once
 * what it already owes is taken off. A `caller` other than the holder must still be one of its linked agents. A holder's
 * calls are counted one after the other (countAlone), so a burst can't go past its calls; the pool and the float, which
 * all holders share, can be passed by the few calls of different holders that run in the very same instant. `used` is
 * the calls the holder used that day, this one's weight included when it was taken.
 *
 * With `weekly`, a call that counts for more than `calls`, and so could never fit in a day, is served once in
 * QUOTA_BIG_CALL_DAYS days instead, and isn't counted in `used`. The pool and the float limit it like any other.
 */
export async function takeQuotaCall(
  db: DB,
  c: {
    gatewayId: number;
    holder: string;
    caller: string;
    day: string;
    priceAtomic: bigint;
    weight: number;
    calls: number;
    weekly?: boolean;
    poolAtomic: bigint;
    floatAtomic?: bigint | null;
  },
): Promise<QuotaTake> {
  if (!Number.isInteger(c.weight) || c.weight < 1) throw new Error("a call counts for one call or more");
  const holder = c.holder.toLowerCase();
  const caller = c.caller.toLowerCase();
  const price = c.priceAtomic.toString();
  const float = c.floatAtomic == null ? null : c.floatAtomic.toString();
  const big = c.weekly === true && c.calls > 0 && c.weight > c.calls;
  const rows = rowsOf<{ id: number | null; used: number; bigs: number; linked: boolean; spent: string }>(
    await countAlone(db, holder, sql`
      with counts as (
        select
          (select coalesce(sum(weight), 0)::int from quota_calls where day = ${c.day}::date and holder = ${holder} and weight <= ${c.calls}) as used,
          (select count(*)::int from quota_calls
            where holder = ${holder} and weight > ${c.calls} and day > ${c.day}::date - ${QUOTA_BIG_CALL_DAYS}::int and day <= ${c.day}::date) as bigs,
          (select coalesce(sum(price_atomic), 0)::numeric from quota_calls where day = ${c.day}::date) as spent,
          (${caller}::text = ${holder}::text or exists (
            select 1 from agent_links where holder = ${holder} and agent = ${caller} and unlinked_at is null
          )) as linked,
          case when ${float}::numeric is null then 0::numeric else (
            select coalesce(sum(q.price_atomic), 0)::numeric from quota_calls q
            where q.day >= ${c.day}::date - 14
              and not exists (
                select 1 from quota_settlements s where s.day = q.day and s.gateway_id = q.gateway_id and s.status = 'paid'
              )
          ) end as owed
      ), taken as (
        insert into quota_calls (gateway_id, holder, caller, day, price_atomic, weight)
        select ${c.gatewayId}, ${holder}, ${caller}, ${c.day}::date, ${price}::bigint, ${c.weight}
        from counts
        where counts.linked
          and case when ${big}::boolean then counts.bigs = 0 else counts.used + ${c.weight} <= ${c.calls} end
          and counts.spent + ${price}::numeric <= ${c.poolAtomic.toString()}::numeric
          and (${float}::numeric is null or counts.owed + ${price}::numeric <= ${float}::numeric)
        returning id
      )
      select (select id from taken) as id, used, bigs, linked, spent::text as spent from counts
    `),
  );
  const row = rows[0];
  const used = Number(row?.used ?? 0);
  if (row?.id != null) return { ok: true, id: Number(row.id), used: big ? used : used + c.weight };
  if (row && !row.linked) return { ok: false, reason: "unlinked", used };
  if (big) return { ok: false, reason: Number(row?.bigs ?? 0) > 0 ? "weekly-used" : "daily-limit", used };
  return { ok: false, reason: used >= c.calls ? "used" : used + c.weight > c.calls ? "too-few-left" : "daily-limit", used };
}

/** Gives a call back: the API failed, so it didn't count. */
export async function returnQuotaCall(db: DB, id: number) {
  await db.execute(sql`delete from quota_calls where id = ${id}`);
}

/**
 * The calls a holder used on `day`, each counted at its weight, its agents' calls included. `calls` is what it has that
 * day: one that counts for more than that is its one in 7 days, and isn't counted (takeQuotaCall). Left out, every call is.
 */
export async function quotaUsed(db: DB, holder: string, day: string, calls = 1_000) {
  const rows = rowsOf<{ used: number }>(
    await db.execute(
      sql`select coalesce(sum(weight), 0)::int as used from quota_calls where day = ${day}::date and holder = ${holder.toLowerCase()} and weight <= ${calls}`,
    ),
  );
  return Number(rows[0]?.used ?? 0);
}

// ---------- linked agents ----------

export type LinkResult =
  /** linked: done. already: it was linked. too-many: the holder has QUOTA_MAX_AGENTS others. stale: unlinked by a newer signature. */
  "linked" | "already" | "too-many" | "stale";

/** Links an agent wallet to a holder, as of the time the holder signed (`issuedAt`). One statement. */
export async function linkAgent(db: DB, holder: string, agent: string, issuedAt: Date): Promise<LinkResult> {
  const h = holder.toLowerCase();
  const a = agent.toLowerCase();
  const rows = rowsOf<{ id: number | null; others: number; current: boolean; unlinked: boolean }>(
    await db.execute(sql`
      with others as (
        select count(*)::int as n from agent_links where holder = ${h} and agent <> ${a} and unlinked_at is null
      ), cur as (
        select unlinked_at from agent_links where holder = ${h} and agent = ${a}
      ), up as (
        insert into agent_links (holder, agent, linked_at)
        select ${h}, ${a}, ${issuedAt.toISOString()}::timestamptz from others where others.n < ${QUOTA_MAX_AGENTS}
        on conflict (holder, agent) do update set linked_at = excluded.linked_at, unlinked_at = null
          where agent_links.unlinked_at is not null and excluded.linked_at > agent_links.unlinked_at
        returning id
      )
      select (select id from up) as id, (select n from others) as others,
        exists (select 1 from cur) as current, exists (select 1 from cur where unlinked_at is not null) as unlinked
    `),
  );
  const row = rows[0];
  if (row?.id != null) return "linked";
  if (row?.current && !row.unlinked) return "already";
  if (Number(row?.others ?? 0) >= QUOTA_MAX_AGENTS) return "too-many";
  return "stale";
}

/** Unlinks an agent wallet, as of the time the holder signed. False when it wasn't linked (or was linked again since). */
export async function unlinkAgent(db: DB, holder: string, agent: string, issuedAt: Date) {
  const rows = rowsOf<{ id: number }>(
    await db.execute(sql`
      update agent_links set unlinked_at = ${issuedAt.toISOString()}::timestamptz
      where holder = ${holder.toLowerCase()} and agent = ${agent.toLowerCase()} and unlinked_at is null
        and linked_at < ${issuedAt.toISOString()}::timestamptz
      returning id
    `),
  );
  return rows.length > 0;
}

/** The agent wallets a holder has linked now, oldest link first. */
export async function agentsOf(db: DB, holder: string) {
  const rows = rowsOf<{ agent: string; linked_at: string | Date }>(
    await db.execute(
      sql`select agent, linked_at from agent_links where holder = ${holder.toLowerCase()} and unlinked_at is null order by linked_at, id`,
    ),
  );
  return rows.map((r) => ({ agent: r.agent, linkedAt: new Date(r.linked_at).toISOString() }));
}

/** The holders that have linked this wallet as an agent now. */
export async function holdersOf(db: DB, agent: string) {
  const rows = rowsOf<{ holder: string }>(
    await db.execute(
      sql`select holder from agent_links where agent = ${agent.toLowerCase()} and unlinked_at is null order by linked_at, id`,
    ),
  );
  return rows.map((r) => r.holder);
}

// ---------- for the dashboard ----------

export type QuotaSummary = {
  todayCalls: number;
  calls30: number;
  holders30: number;
  /** What the last 30 days' quota calls are worth at the holder price, and what the quota wallet has paid for them. */
  value30: bigint;
  paid30: bigint;
  /** API-days not paid yet: waiting, sent, or needing a person. */
  open: number;
};

/** The quota calls of today and the 30 days up to it, for the official APIs' owner. Kept apart from paid calls. */
export async function quotaSummary(db: DB, today: string): Promise<QuotaSummary> {
  const [r] = rowsOf<{ today_calls: number; calls30: number; holders30: number; value30: string; paid30: string; open: number }>(
    await db.execute(sql`
      select
        (select count(*)::int from quota_calls where day = ${today}::date) as today_calls,
        (select count(*)::int from quota_calls where day > ${today}::date - 30) as calls30,
        (select count(distinct holder)::int from quota_calls where day > ${today}::date - 30) as holders30,
        (select coalesce(sum(price_atomic), 0)::text from quota_calls where day > ${today}::date - 30) as value30,
        (select coalesce(sum(amount_atomic), 0)::text from quota_settlements where status = 'paid' and day > ${today}::date - 30) as paid30,
        (select count(*)::int from quota_settlements where status <> 'paid') as open
    `),
  );
  return {
    todayCalls: Number(r?.today_calls ?? 0),
    calls30: Number(r?.calls30 ?? 0),
    holders30: Number(r?.holders30 ?? 0),
    value30: BigInt(r?.value30 ?? "0"),
    paid30: BigInt(r?.paid30 ?? "0"),
    open: Number(r?.open ?? 0),
  };
}
