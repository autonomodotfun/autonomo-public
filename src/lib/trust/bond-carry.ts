import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { getSlashes } from "@/lib/trust/bond";
import { carriedHiddenUntil, carriesSlash, earlierPayees, type EarlierPayee, type PayeeSwitch } from "@/lib/trust/bond-rules";

// A slash follows the API. The bond is read on the wallet an API pays, and that wallet can change (a first Safe applies
// at once). So an API also answers for the wallets it was paid at before: their slashes hide its badge and stay in its
// history. The rules are in bond-rules.ts; this file reads the payout changes and the slash list for them.

/** Every API's payout changes (table wallet_switches), oldest first, by slug. The table only ever grows, and slowly. */
async function payeeSwitches(): Promise<Map<string, PayeeSwitch[]>> {
  const db = await getDb();
  const result = await db.execute<{ slug: string; from_owner: string; to_owner: string; at: string | number }>(sql`
    select u.slug, s.from_owner, s.to_owner, extract(epoch from s.created_at)::bigint as at
    from wallet_switches s, unnest(s.slugs) as u(slug)
    order by s.created_at, s.id`);
  const rows = "rows" in result ? result.rows : (result as unknown as { slug: string; from_owner: string; to_owner: string; at: string | number }[]);
  const bySlug = new Map<string, PayeeSwitch[]>();
  for (const r of rows) {
    const list = bySlug.get(r.slug) ?? [];
    list.push({ from: r.from_owner, to: r.to_owner, at: Number(r.at) });
    bySlug.set(r.slug, list);
  }
  return bySlug;
}

export type ApiHolder = { slug: string; holder: string };

/** The wallets each API was paid at before its current one, by slug. APIs that never moved are left out. */
export async function earlierPayeesOf(apis: ApiHolder[]): Promise<Record<string, EarlierPayee[]>> {
  if (apis.length === 0) return {};
  const switches = await payeeSwitches();
  const out: Record<string, EarlierPayee[]> = {};
  for (const api of apis) {
    const earlier = earlierPayees(switches.get(api.slug) ?? [], api.holder);
    if (earlier.length > 0) out[api.slug] = earlier;
  }
  return out;
}

export type CarriedSlashes = {
  /** The earlier wallets that have a slash counting against this API. */
  earlier: EarlierPayee[];
  /** When the badge comes back, in unix seconds. Null when those slashes don't hide it (none ran in the last 30 days). */
  hiddenUntil: number | null;
};

/**
 * For each API that carries a slash from a wallet it was paid at before: those wallets, and the day its badge comes
 * back. By slug; an API that carries none is left out. The slash list is only read when some API has moved. Throws if
 * it can't be read, so a caller never shows a badge it couldn't check.
 */
export async function carriedSlashesOf(apis: ApiHolder[], now: number): Promise<Record<string, CarriedSlashes>> {
  const earlier = await earlierPayeesOf(apis);
  if (Object.keys(earlier).length === 0) return {};
  const slashes = await getSlashes();
  const out: Record<string, CarriedSlashes> = {};
  for (const [slug, wallets] of Object.entries(earlier)) {
    const carried = slashes.filter((s) => carriesSlash(wallets, s));
    if (carried.length === 0) continue;
    const slashed = new Set(carried.map((s) => s.provider));
    out[slug] = { earlier: wallets.filter((w) => slashed.has(w.wallet)), hiddenUntil: carriedHiddenUntil(carried, now) };
  }
  return out;
}
