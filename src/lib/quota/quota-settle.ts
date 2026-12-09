import { inArray, sql } from "drizzle-orm";
import { formatUnits, type Hex } from "viem";
import { schema, type DB } from "@/db";
import type { Gateway } from "@/db/schema";
import { dayName, dayOf } from "@/lib/payments/holder-rules";

// Paying for the holder quota's calls (quota-rules.ts). Quota calls are paid calls: once a day the quota wallet pays each
// official API, in USDG on Robinhood Chain, its holder price for every quota call it served the day before, to the
// address its paid calls go to. So the usual split applies to them: the burn, and the rest to the API's payee.
//
// One row per API and day in quota_settlements, made once the day has been over for a few minutes (a call that started
// before midnight may still give its row back). Each payment is signed and the signed transaction kept in the row before
// it is sent: a run that stops halfway sends that very transaction again next time, never a second payment, and a run
// sent twice finds the rows already there. The quota wallet only ever pays the address an official API is paid at now,
// read again just before signing. When it holds too little, the run stops and says so; the gateway also stops serving
// quota calls before the wallet can't pay for them (quotaFloat in quota-chain.ts), so nothing is served on credit.
//
// The chain is passed in (quota-chain.ts in production), so tests can run all of it on an in-memory Postgres.

/** How long after midnight UTC a day is settled: a call that began before midnight may still give its row back. */
export const SETTLE_AFTER_MS = 10 * 60_000;
/** How long a run waits for each payment to land before leaving it for the next run. */
const RECEIPT_WAIT_MS = 60_000;

export type QuotaChain = {
  /** The quota wallet's address. */
  wallet: string;
  /** Its USDG, in 6-decimal units. */
  usdg: () => Promise<bigint>;
  /** Its ETH, for gas, and the gas price now, both in wei. */
  gas: () => Promise<{ balance: bigint; price: bigint }>;
  /** Signs a USDG transfer of `amount` to `to`, at the wallet's next nonce. Nothing is sent. */
  sign: (to: string, amount: bigint) => Promise<{ raw: Hex; hash: Hex }>;
  /** Sends a signed transaction. Sending one the chain already has is not an error. */
  send: (raw: Hex) => Promise<void>;
  /** The transaction's outcome once it is in a block, waiting up to `waitMs`; null when it isn't in one by then. */
  receipt: (hash: Hex, waitMs: number) => Promise<"success" | "reverted" | null>;
};

export type SettleDeps = {
  db: DB;
  chain: QuotaChain;
  /** Whether a gateway is one of Autonomo's official APIs: only those are ever paid. */
  official: (g: Gateway) => boolean;
  /** The address a gateway's paid calls go to on Robinhood Chain now (its payee's burn splitter). */
  payToOf: (g: Gateway) => Promise<string>;
  /** Flushes a payee's splitter once it has been paid, so the burn follows. Optional. */
  flush?: (g: Gateway) => Promise<void>;
  /** What the quota wallet should keep: below this, the run asks for a top-up (6-decimal units). */
  lowFloat?: bigint;
  now?: number;
};

export type SettleRun = {
  /** API-days given a settlement row this run. */
  planned: number;
  paid: { day: string; slug: string; calls: number; amount: string; tx: string }[];
  /** Sent, not in a block yet: the next run looks again. */
  waiting: { day: string; slug: string; tx: string }[];
  failed: { day: string; slug: string; error: string }[];
  /** Owed, and left for the next run because the quota wallet held too little. */
  short: { day: string; slug: string; amount: string }[];
  errors: string[];
  /** What a person has to act on. */
  alerts: string[];
};

const usd = (atomic: bigint) => formatUnits(atomic, 6);
const said = (e: unknown) => (e instanceof Error ? e.message : String(e));
const rowsOf = <T>(result: unknown) => ("rows" in (result as object) ? (result as { rows: T[] }).rows : (result as T[]));

type Row = { id: number; day: string; gateway_id: number; calls: number; amount_atomic: string; pay_to: string; status: string; tx: Hex | null; raw_tx: Hex | null; updated_at: string | Date };

/** The last UTC day that can be settled at `now`: the day before the one that began SETTLE_AFTER_MS ago. */
export function lastSettleDay(now: number) {
  return dayName(dayOf((now - SETTLE_AFTER_MS) / 1000) - 1);
}

/** Runs the day's settlement. Never throws for one API's trouble: that goes in `errors` or `failed` and the run goes on. */
export async function settleQuota(deps: SettleDeps): Promise<SettleRun> {
  const { db, chain } = deps;
  const now = deps.now ?? Date.now();
  const run: SettleRun = { planned: 0, paid: [], waiting: [], failed: [], short: [], errors: [], alerts: [] };
  const upTo = lastSettleDay(now);

  // 1. A row for every API and day that had quota calls and has none yet.
  const owed = rowsOf<{ day: string; gateway_id: number; calls: number; amount: string }>(
    await db.execute(sql`
      select q.day::text as day, q.gateway_id, count(*)::int as calls, sum(q.price_atomic)::text as amount
      from quota_calls q
      where q.day <= ${upTo}::date
        and not exists (select 1 from quota_settlements s where s.day = q.day and s.gateway_id = q.gateway_id)
      group by q.day, q.gateway_id
      order by q.day, q.gateway_id
    `),
  );
  const ids = [...new Set(owed.map((o) => Number(o.gateway_id)))];
  const pending = await db.execute(sql`select gateway_id from quota_settlements where status in ('pending', 'sent')`);
  for (const r of rowsOf<{ gateway_id: number }>(pending)) ids.push(Number(r.gateway_id));
  const gateways = new Map<number, Gateway>();
  if (ids.length) {
    for (const g of await db.select().from(schema.gateways).where(inArray(schema.gateways.id, [...new Set(ids)]))) gateways.set(g.id, g);
  }
  const slug = (id: number) => gateways.get(id)?.slug ?? `#${id}`;

  for (const o of owed) {
    const g = gateways.get(Number(o.gateway_id));
    let payTo = "";
    let status = "pending";
    let error: string | null = null;
    if (!g || !deps.official(g)) {
      status = "failed";
      error = "not an official API: the quota wallet only pays official APIs";
    } else {
      try {
        payTo = (await deps.payToOf(g)).toLowerCase();
      } catch (e) {
        run.errors.push(`${o.day} ${slug(Number(o.gateway_id))}: pay-to not read, left for the next run: ${said(e)}`);
        continue;
      }
    }
    const made = rowsOf<{ id: number }>(
      await db.execute(sql`
        insert into quota_settlements (day, gateway_id, calls, amount_atomic, pay_to, status, error)
        values (${o.day}::date, ${o.gateway_id}, ${o.calls}, ${o.amount}::bigint, ${payTo}, ${status}, ${error})
        on conflict (day, gateway_id) do nothing
        returning id
      `),
    );
    if (made.length) run.planned++;
    if (made.length && status === "failed") {
      run.failed.push({ day: o.day, slug: slug(Number(o.gateway_id)), error: error! });
      run.alerts.push(`Quota calls on ${o.day} for ${slug(Number(o.gateway_id))} weren't paid: ${error}.`);
    }
  }

  // 2. Payments sent before and not seen in a block yet.
  const flushed = new Set<number>();
  const rows = async (status: string) =>
    rowsOf<Row>(
      await db.execute(sql`
        select id, day::text as day, gateway_id, calls, amount_atomic::text as amount_atomic, pay_to, status, tx, raw_tx, updated_at
        from quota_settlements where status = ${status} order by day, gateway_id
      `),
    );
  const mark = (id: number, status: string, error: string | null = null) =>
    db.execute(sql`update quota_settlements set status = ${status}, error = ${error}, updated_at = now() where id = ${id}`);
  const paid = async (r: Row) => {
    await mark(r.id, "paid");
    run.paid.push({ day: r.day, slug: slug(r.gateway_id), calls: r.calls, amount: usd(BigInt(r.amount_atomic)), tx: r.tx! });
    const g = gateways.get(r.gateway_id);
    if (g && deps.flush && !flushed.has(g.id)) {
      flushed.add(g.id);
      await deps.flush(g).catch((e) => run.errors.push(`flush after ${slug(g.id)}: ${said(e)}`));
    }
  };

  for (const r of await rows("sent")) {
    try {
      let outcome = await chain.receipt(r.tx!, 0);
      if (!outcome) {
        try {
          await chain.send(r.raw_tx!);
        } catch (e) {
          // Its nonce is used: by this very transaction (look again) or by another one (a person has to look).
          if (!/nonce too low|nonce has already been used|already known|known transaction/i.test(said(e))) throw e;
        }
        outcome = await chain.receipt(r.tx!, RECEIPT_WAIT_MS);
      }
      if (outcome === "success") await paid(r);
      else if (outcome === "reverted") {
        await mark(r.id, "failed", "the transfer reverted");
        run.failed.push({ day: r.day, slug: slug(r.gateway_id), error: "the transfer reverted" });
        run.alerts.push(`The quota payment for ${slug(r.gateway_id)} on ${r.day} reverted (${r.tx}). Nothing was paid; look before paying it by hand.`);
      } else {
        run.waiting.push({ day: r.day, slug: slug(r.gateway_id), tx: r.tx! });
        if (now - new Date(r.updated_at).getTime() > 86_400_000) {
          run.alerts.push(`The quota payment for ${slug(r.gateway_id)} on ${r.day} (${r.tx}) has been waiting over a day. Its nonce may have gone to another transaction.`);
        }
      }
    } catch (e) {
      run.errors.push(`${r.day} ${slug(r.gateway_id)}: ${said(e)}`);
    }
  }

  // 3. New payments, oldest day first, while the quota wallet can pay them.
  let float: bigint;
  try {
    float = await chain.usdg();
  } catch (e) {
    run.errors.push(`the quota wallet's USDG couldn't be read: ${said(e)}`);
    return run;
  }
  for (const r of await rows("pending")) {
    const amount = BigInt(r.amount_atomic);
    if (amount > float) {
      run.short.push({ day: r.day, slug: slug(r.gateway_id), amount: usd(amount) });
      continue;
    }
    try {
      const g = gateways.get(r.gateway_id);
      const current = g && deps.official(g) ? (await deps.payToOf(g)).toLowerCase() : null;
      if (!current || current !== r.pay_to) {
        const error = current ? `the API is paid at ${current} now, not ${r.pay_to}` : "not an official API any more";
        await mark(r.id, "failed", error);
        run.failed.push({ day: r.day, slug: slug(r.gateway_id), error });
        run.alerts.push(`Quota calls on ${r.day} for ${slug(r.gateway_id)} weren't paid: ${error}. Check, then pay or drop the row.`);
        continue;
      }
      if (amount === 0n) {
        await mark(r.id, "paid");
        continue;
      }
      const { raw, hash } = await chain.sign(r.pay_to, amount);
      // Kept before it is sent: from here on, only this transaction can pay this row.
      const kept = rowsOf<{ id: number }>(
        await db.execute(sql`
          update quota_settlements set status = 'sent', tx = ${hash}, raw_tx = ${raw}, updated_at = now()
          where id = ${r.id} and status = 'pending' returning id
        `),
      );
      if (!kept.length) continue;
      float -= amount;
      const sent = { ...r, tx: hash, raw_tx: raw };
      await chain.send(raw);
      const outcome = await chain.receipt(hash, RECEIPT_WAIT_MS);
      if (outcome === "success") await paid(sent);
      else if (outcome === "reverted") {
        await mark(r.id, "failed", "the transfer reverted");
        run.failed.push({ day: r.day, slug: slug(r.gateway_id), error: "the transfer reverted" });
        run.alerts.push(`The quota payment for ${slug(r.gateway_id)} on ${r.day} reverted (${hash}). Nothing was paid; look before paying it by hand.`);
      } else run.waiting.push({ day: r.day, slug: slug(r.gateway_id), tx: hash });
    } catch (e) {
      run.errors.push(`${r.day} ${slug(r.gateway_id)}: ${said(e)}`);
    }
  }

  if (run.short.length) {
    const total = run.short.reduce((t, s) => t + Number(s.amount), 0);
    run.alerts.push(`The quota wallet (${chain.wallet}) holds ${usd(float)} USDG, too little for ${run.short.length} quota payments (${total.toFixed(6)} USDG). Top it up; they go out on the next run.`);
  } else if (deps.lowFloat != null && float < deps.lowFloat) {
    run.alerts.push(`The quota wallet (${chain.wallet}) holds ${usd(float)} USDG, under ${usd(deps.lowFloat)}. Top it up: when it runs out, quota calls stop.`);
  }
  try {
    const gas = await chain.gas();
    // A transfer costs well under 150,000 gas; keep enough for a month of runs paying 25 APIs a day.
    const month = 30n * 25n * 150_000n * gas.price;
    if (gas.balance < month) {
      run.alerts.push(`The quota wallet (${chain.wallet}) holds ${formatUnits(gas.balance, 18)} ETH for gas, less than a month of runs (${formatUnits(month, 18)} ETH). Send it ETH.`);
    }
  } catch (e) {
    run.errors.push(`the quota wallet's gas couldn't be read: ${said(e)}`);
  }
  return run;
}
