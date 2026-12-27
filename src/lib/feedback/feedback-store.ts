import { and, asc, desc, eq, gte, isNotNull, isNull, sql } from "drizzle-orm";
import { schema, type DB } from "@/db";
import { FEEDBACK_TTL_MS, newCode, summaryOf, SUMMARY_DAYS, type FeedbackSummary, type RateResult, type Vote } from "@/lib/feedback/feedback-rules";

// Feedback rows (call_feedback). The rules are in feedback-rules.ts. Functions take the database, so tests run them on
// an in-memory Postgres.

/** Lets a paid call be rated. `keyId`: the agent key that paid. A payment that already has its row keeps it. */
export async function openFeedback(db: DB, call: { code?: string; gatewayId: number; payer: string; tx: string; keyId?: string }): Promise<void> {
  await db
    .insert(schema.callFeedback)
    .values({ code: call.code ?? newCode(), gatewayId: call.gatewayId, payer: call.payer.toLowerCase(), tx: call.tx.toLowerCase(), keyId: call.keyId?.toLowerCase() ?? null })
    .onConflictDoNothing({ target: schema.callFeedback.tx });
}

/** Rates the call a code belongs to. The first word stands. */
export async function rateCode(db: DB, code: string, vote: Vote, now = new Date()): Promise<RateResult> {
  const { callFeedback } = schema;
  const saved = await db
    .update(callFeedback)
    .set({ ok: vote.ok, why: vote.why, ratedAt: now })
    .where(and(eq(callFeedback.code, code), isNull(callFeedback.ok), gte(callFeedback.createdAt, new Date(now.getTime() - FEEDBACK_TTL_MS))))
    .returning({ code: callFeedback.code });
  if (saved.length > 0) return "saved";
  const [row] = await db.select({ ok: callFeedback.ok }).from(callFeedback).where(eq(callFeedback.code, code)).limit(1);
  return !row ? "unknown" : row.ok === null ? "expired" : "already";
}

/** Rates the last answer an agent key paid for, or its last one from the API `api`. Says which API that was. */
export async function rateLast(db: DB, keyId: string, vote: Vote, api?: string, now = new Date()): Promise<{ result: RateResult; api: string | null }> {
  const { callFeedback, gateways } = schema;
  const [last] = await db
    .select({ code: callFeedback.code, api: gateways.slug })
    .from(callFeedback)
    .innerJoin(gateways, eq(gateways.id, callFeedback.gatewayId))
    .where(and(eq(callFeedback.keyId, keyId.toLowerCase()), api ? eq(gateways.slug, api) : undefined))
    .orderBy(desc(callFeedback.createdAt))
    .limit(1);
  return last ? { result: await rateCode(db, last.code, vote, now), api: last.api } : { result: "unknown", api: null };
}

/**
 * The public line of every API in the directory, by slug: one vote per payer, its latest, over the last `days`. All of
 * them come from two reads, so the route can keep one result whichever API it is asked about. An API that isn't in the
 * directory has no line, so its name isn't given away. Not counted: the API's own owner and payee (nobody rates their
 * own API) and the wallets in `team` (Autonomo's tests aren't opinions).
 */
export async function feedbackCounts(db: DB, opts: { team?: Iterable<string>; days?: number; nowMs?: number } = {}): Promise<Map<string, FeedbackSummary>> {
  const { callFeedback, gateways, projects } = schema;
  const days = opts.days ?? SUMMARY_DAYS;
  const since = new Date((opts.nowMs ?? Date.now()) - days * 86_400_000);
  const team = new Set([...(opts.team ?? [])].map((a) => a.toLowerCase()));
  const [apis, votes] = await Promise.all([
    db
      .select({ id: gateways.id, slug: gateways.slug, owner: gateways.owner, payTo: gateways.payTo })
      .from(gateways)
      .innerJoin(projects, eq(gateways.projectId, projects.id))
      .where(and(eq(gateways.listing, "listed"), eq(gateways.status, "active"), eq(projects.status, "approved"))),
    db
      .selectDistinctOn([callFeedback.gatewayId, callFeedback.payer], { gatewayId: callFeedback.gatewayId, payer: callFeedback.payer, ok: callFeedback.ok })
      .from(callFeedback)
      .where(and(isNotNull(callFeedback.ok), gte(callFeedback.ratedAt, since)))
      .orderBy(asc(callFeedback.gatewayId), asc(callFeedback.payer), desc(callFeedback.ratedAt)),
  ]);
  return new Map(
    apis.map((g) => {
      const own = new Set([g.owner.toLowerCase(), g.payTo?.toLowerCase()]);
      return [g.slug, summaryOf(votes.filter((v) => v.gatewayId === g.id && !own.has(v.payer) && !team.has(v.payer)), days)];
    }),
  );
}

/**
 * The latest ratings of an API with what the payers wrote and the request each is about, for its owner only. The words
 * are strangers': show them as text.
 */
export async function feedbackForOwner(db: DB, gatewayId: number, limit = 50) {
  const { callFeedback, gatewayCalls } = schema;
  return db
    .select({
      code: callFeedback.code,
      ok: callFeedback.ok,
      why: callFeedback.why,
      payer: callFeedback.payer,
      tx: callFeedback.tx,
      ratedAt: callFeedback.ratedAt,
      // The call itself, from the call log. Null when the log has no row for that payment.
      method: gatewayCalls.method,
      path: gatewayCalls.path,
      rail: gatewayCalls.rail,
    })
    .from(callFeedback)
    .leftJoin(gatewayCalls, and(eq(gatewayCalls.gatewayId, callFeedback.gatewayId), eq(gatewayCalls.settled, true), sql`lower(${gatewayCalls.tx}) = ${callFeedback.tx}`))
    .where(and(eq(callFeedback.gatewayId, gatewayId), isNotNull(callFeedback.ok)))
    .orderBy(desc(callFeedback.ratedAt))
    .limit(Math.min(Math.max(limit, 1), 200));
}
