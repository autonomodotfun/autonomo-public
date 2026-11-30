import "server-only";
import { sql } from "drizzle-orm";
import { getDb, schema } from "@/db";

// What the daily burn run carries from one day to the next (table burn_state): how far the chain has been read for
// burn receipts, and the Base payments of APIs that were deleted. Kept apart from burn.ts so it can be tested on a
// database alone, with no chain.

const { burnState } = schema;
const rowsOf = <T>(result: unknown) => ("rows" in (result as object) ? (result as { rows: T[] }).rows : (result as T[]));

export type BurnStateName = "receipts_scanned_to" | "base_paid_removed";

/**
 * One saved number, or null when it was never saved. Null too when the table can't be read (a deploy ahead of its
 * migration), so the run falls back to what it did before the table existed.
 */
export async function burnStateOf(name: BurnStateName): Promise<bigint | null> {
  try {
    const db = await getDb();
    const rows = rowsOf<{ value: string }>(await db.execute(sql`select value from burn_state where name = ${name}`));
    return rows[0] ? BigInt(rows[0].value.split(".")[0]) : null;
  } catch (e) {
    console.error(`burn state ${name} couldn't be read`, e);
    return null;
  }
}

/** Saves one number. */
export async function setBurnState(name: BurnStateName, value: bigint) {
  const db = await getDb();
  await db
    .insert(burnState)
    .values({ name, value: value.toString() })
    .onConflictDoUpdate({ target: burnState.name, set: { value: value.toString(), updatedAt: new Date() } });
}

/**
 * Every settled USDC payment on Base, in USDC's 6 decimals (which USDG shares): the calls on record, plus those of
 * APIs that were since deleted. Only official APIs take Base.
 *
 * The mirror burn states this total to its pot, whose own total can never go down. A total that dropped because an
 * API was deleted would read as "someone used the keeper key without the app" and stop the mirror for good.
 */
export async function paidOnBase(): Promise<bigint> {
  const db = await getDb();
  const [{ total }] = rowsOf<{ total: string }>(
    await db.execute(sql`select coalesce(sum(amount::numeric), 0)::text as total from gateway_calls where settled and rail = 'usdc_base'`),
  );
  return BigInt(total.split(".")[0]) + ((await burnStateOf("base_paid_removed")) ?? 0n);
}

/**
 * Deletes an API, which deletes its call rows with it, and first adds its settled Base payments to
 * base_paid_removed. One statement, so the total is carried and the rows are gone together or not at all.
 */
export async function deleteGatewayKeepingBaseTotal(gatewayId: number) {
  const db = await getDb();
  await db.execute(sql`
    with removed as (
      select coalesce(sum(amount::numeric), 0) as total from gateway_calls
      where gateway_id = ${gatewayId} and settled and rail = 'usdc_base'
    ), carried as (
      insert into burn_state (name, value)
      select 'base_paid_removed', trunc(total)::text from removed where total > 0
      on conflict (name) do update set value = (burn_state.value::numeric + excluded.value::numeric)::text, updated_at = now()
    )
    delete from gateways where id = ${gatewayId}`);
}

/** Whether an API has any settled payment on Base. */
export async function hasBasePayments(gatewayId: number): Promise<boolean> {
  const db = await getDb();
  const rows = rowsOf<{ n: number }>(
    await db.execute(sql`select count(*)::int as n from gateway_calls where gateway_id = ${gatewayId} and settled and rail = 'usdc_base'`),
  );
  return (rows[0]?.n ?? 0) > 0;
}
