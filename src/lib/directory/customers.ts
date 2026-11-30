import "server-only";
import { inArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { AUTONOMO_DISCOUNT } from "@/lib/gateway/gateway-rules";
import { internalWallets, OFFICIAL_OWNER, verifiedPayers, type PayChain, type PayerFacts } from "@/lib/directory/track-record";

// What the track record's verified-customer rule (track-record.ts) needs from the database, read in one place so the
// public record and the Router decide from the same facts.

const rowsOf = <T>(result: unknown) => ("rows" in (result as object) ? (result as { rows: T[] }).rows : (result as T[]));

/**
 * Each payer's first settled call on Autonomo and what it spent on official APIs since launch, in dollars, by
 * lowercased payer. A payment in $AUTONOMO is counted at the API's dollar price less the token discount, which is what
 * it was sold for. Every payer when `only` is left out.
 */
export async function payerHistory(only?: string[]): Promise<Map<string, { firstPaidAt: number; officialUsd: number }>> {
  if (only && only.length === 0) return new Map();
  const db = await getDb();
  const who = only ? sql`and c.payer in (${sql.join(only.map((p) => sql`${p.toLowerCase()}`), sql`, `)})` : sql``;
  const rows = rowsOf<{ payer: string; first_paid: string | number; official_usd: number }>(
    await db.execute(sql`
      select c.payer, extract(epoch from min(c.created_at))::bigint as first_paid,
        coalesce(sum(case when g.owner <> ${OFFICIAL_OWNER} then 0
                          when c.rail in ('usdg', 'usdc_base') then c.amount::numeric / 1000000
                          when c.rail = 'autonomo' then g.price_usd * ${1 - AUTONOMO_DISCOUNT}
                          else 0 end), 0)::float8 as official_usd
      from gateway_calls c join gateways g on g.id = c.gateway_id
      where c.settled and c.payer is not null ${who}
      group by c.payer`),
  );
  return new Map(rows.map((r) => [r.payer, { firstPaidAt: Number(r.first_paid), officialUsd: Number(r.official_usd) }]));
}

/** The wallets each API was paid at or owned by before, from wallet_switches, by slug. One slug when given. */
export async function pastPayees(slug?: string): Promise<Map<string, string[]>> {
  const db = await getDb();
  const only = slug ? sql`where ${slug} = any(s.slugs)` : sql``;
  const rows = rowsOf<{ slug: string; from_owner: string; to_owner: string }>(
    await db.execute(sql`select u.slug, s.from_owner, s.to_owner from wallet_switches s, unnest(s.slugs) as u(slug) ${only}`),
  );
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(r.slug, [...(out.get(r.slug) ?? []), r.from_owner, r.to_owner]);
  return out;
}

async function fundersOf(wallets: string[]) {
  const out = new Map<string, Partial<Record<PayChain, string[]>>>();
  if (wallets.length === 0) return out;
  const db = await getDb();
  const { payerFunding } = schema;
  const rows = await db.select({ payer: payerFunding.payer, chain: payerFunding.chain, funders: payerFunding.funders }).from(payerFunding).where(inArray(payerFunding.payer, wallets));
  for (const r of rows) out.set(r.payer, { ...out.get(r.payer), [r.chain as PayChain]: r.funders });
  return out;
}

/**
 * Whether `payer` is a verified customer of this API right now, by the track record's rule. Used by the Router when a
 * routed call comes in, so only the chains the payer has been looked up on are known: a payer nobody has looked up yet
 * is not one. Its funders are followed one step further back, to catch a wallet funded through a second one.
 */
export async function isVerifiedCustomer(g: { slug: string; owner: string; payTo: string | null }, payer: string, now = Math.floor(Date.now() / 1000)): Promise<boolean> {
  const who = payer.toLowerCase();
  if (!who) return false;
  const [history, own, past] = await Promise.all([payerHistory([who]), fundersOf([who]), pastPayees(g.slug)]);
  const mine = own.get(who) ?? {};
  const funders = [...new Set(Object.values(mine).flat())];
  const behind = await fundersOf(funders);
  const facts = new Map<string, PayerFacts>();
  facts.set(who, { firstPaidAt: history.get(who)?.firstPaidAt ?? null, officialUsd: history.get(who)?.officialUsd ?? 0, funders: mine });
  for (const f of funders) if (f !== who) facts.set(f, { firstPaidAt: null, officialUsd: 0, funders: behind.get(f) ?? {} });
  const chains = Object.keys(mine) as PayChain[];
  const payers = [{ payer: who, chains }, ...funders.filter((f) => f !== who).map((f) => ({ payer: f, chains: Object.keys(behind.get(f) ?? {}) as PayChain[] }))];
  return verifiedPayers(g, payers, { internal: internalWallets(), pastPayees: past.get(g.slug) ?? [], facts, now }).has(who);
}
