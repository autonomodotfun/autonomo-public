import "server-only";
import { sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { getDb } from "@/db";
import { TOKEN } from "@/lib/constants";
import { revalidateCatalog } from "@/lib/directory/queries";

// Where an owner's gateways get paid. A Safe is only ever set once the Safe itself has signed for it (its signers
// sign, and the Safe confirms them: src/lib/trust/safe-proof.ts), so nobody can name a Safe they don't control and
// borrow its Verified badge or its bond. The first Safe also takes a signature from the sign-in wallet, and applies
// at once: that wallet already gets the money. Every change after that also goes through /admin, since by then the
// Safe holds the earnings and the Verified tokens.

/**
 * Sets the wallet that all of an owner's gateways pay. Naming the owner itself clears it. One statement, so it all
 * applies or none. `kind` is logged in wallet_switches. Returns the slugs it moved, empty if the owner has none.
 */
export async function applyPayTo(owner: string, payTo: string, kind: "pay_to" | "pay_to_signed" | "pay_to_safe_signed" = "pay_to") {
  const db = await getDb();
  const result = await db.execute<{ slugs: string[] }>(sql`
    with moved as (
      update gateways set pay_to = nullif(${payTo}::text, owner), updated_at = now() where owner = ${owner} returning slug, project_id
    ), listed as (
      update endpoints set pay_to = ${payTo}
      where facilitator = 'autonomo' and project_id in (select project_id from moved)
        and lower(pay_to) in (select coalesce(pay_to, owner) from gateways where owner = ${owner})
    ), logged as (
      insert into wallet_switches (from_owner, to_owner, slugs, kind)
      select ${owner}::text, ${payTo}::text, array_agg(slug), ${kind}::text from moved having count(*) > 0
      returning slugs
    )
    select slugs from logged`);
  const rows = "rows" in result ? result.rows : (result as unknown as { slugs: string[] }[]);
  revalidatePath("/admin");
  revalidatePath("/dashboard");
  revalidateCatalog();
  return rows[0]?.slugs ?? [];
}

/** What the Safe's signers and the sign-in wallet sign to set a first Safe. Free, and not a transaction. */
export function firstSafeMessage(owner: string, safe: string, issuedAt: Date) {
  return [
    "Autonomo: pay my APIs to this Safe",
    "",
    `Sign-in wallet: ${owner}`,
    `Safe: ${safe}`,
    `Network: ${TOKEN.chainName} (${TOKEN.chainId})`,
    `Issued: ${issuedAt.toISOString()}`,
    "",
    "Signing is free and doesn't send a transaction. Once it's set, changing where your APIs get paid needs Autonomo to approve it.",
  ].join("\n");
}

/** What a new Safe's signers sign when an owner asks to move their APIs to it. Free, and not a transaction. */
export function safeChangeMessage(owner: string, from: string, safe: string, issuedAt: Date) {
  return [
    "Autonomo: move my APIs to this Safe",
    "",
    `Sign-in wallet: ${owner}`,
    `Paid now: ${from}`,
    `Safe: ${safe}`,
    `Network: ${TOKEN.chainName} (${TOKEN.chainId})`,
    `Issued: ${issuedAt.toISOString()}`,
    "",
    "Signing is free and doesn't send a transaction. The move applies once Autonomo has approved it.",
  ].join("\n");
}
