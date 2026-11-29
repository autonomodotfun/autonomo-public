import { sql } from "drizzle-orm";
import { getAddress, isAddress, type Address } from "viem";
import type { DB } from "@/db";

// Whose splitters the burn looks at. Not every wallet an API names: anyone can launch an API and send its splitter a
// few cents, and the keeper would pay to deploy and flush each one, while the daily run got longer with every one.
// A payee counts when one of its APIs had a paid call that settled.

/**
 * How far back a paid call counts for the daily flush. Longer than the day between runs on purpose: if runs fail for
 * a few days (the keeper out of gas, the chain unreachable), the payees from those days are still picked up when it
 * works again.
 */
export const FLUSH_LOOKBACK_DAYS = 7;

/**
 * Wallets of APIs with a settled paid call, in the last `days` days or, with null, ever:
 * - the wallet each such API pays now;
 * - both wallets of a wallet switch (made in that time) on an API that has ever had a settled paid call. The wallet
 *   switched away from keeps its splitter, which can still hold payments from before the switch.
 */
async function paidWallets(db: DB, days: number | null): Promise<Address[]> {
  const recentCall = days === null ? sql`` : sql`and c.created_at > now() - ${days} * interval '1 day'`;
  const recentSwitch = days === null ? sql`` : sql`and s.created_at > now() - ${days} * interval '1 day'`;
  const result = await db.execute<{ payee: string }>(sql`
    select lower(coalesce(g.pay_to, g.owner)) as payee
    from gateways g
    where exists (select 1 from gateway_calls c where c.gateway_id = g.id and c.settled ${recentCall})
    union
    select lower(w.wallet) as payee
    from wallet_switches s, unnest(array[s.from_owner, s.to_owner]) as w(wallet)
    where exists (
      select 1 from gateways g join gateway_calls c on c.gateway_id = g.id
      where g.slug = any(s.slugs) and c.settled) ${recentSwitch}`);
  const rows = "rows" in result ? result.rows : (result as unknown as { payee: string }[]);
  return rows.map((r) => r.payee).filter((p) => isAddress(p)).map((p) => getAddress(p));
}

/** The wallets the daily run checks for a flush: paid lately. */
export const flushTargets = (db: DB, days: number = FLUSH_LOOKBACK_DAYS) => paidWallets(db, days);

/** Every wallet that was ever paid through a gateway: the splitters whose burn receipts are read from the chain. */
export const everPaid = (db: DB) => paidWallets(db, null);
