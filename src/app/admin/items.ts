import "server-only";
import { and, asc, desc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import type { Gateway } from "@/db/schema";
import type { Category } from "@/lib/constants";
import { API_STEPS, LISTED_STEP, OFFICIAL_STEP, PAYOUT_STEPS, SUBMISSION_STEPS, type Step } from "@/lib/admin/review";
import { examplePath } from "@/lib/admin/review-checks";
import { editRequestSlug } from "@/lib/directory/submission-check";
import { isOfficial, payeeOf } from "@/lib/gateway/gateway";

// What's waiting for a decision, as the review inbox gets it. Only the database is read here; everything that takes
// longer is a check (review-checks.ts). No secrets: whether a key is saved, never the key.

type Waiting = { id: number; key: string; version: string; steps: Step[]; name: string; /** When it was sent. For an API, when it last changed: asking for a listing has no date of its own. */ waitingSince: string };
export type ApiItem = Waiting & {
  kind: "api";
  slug: string;
  description: string;
  upstreamUrl: string;
  keyed: boolean;
  prices: string[];
  owner: string;
  payee: string;
  official: boolean;
  ownerApis: number;
  ownerListed: number;
  calls: number;
  settled: number;
  /** A path known to answer, for the first test call. */
  path: string;
};
export type SubmissionItem = Waiting & {
  kind: "submission";
  description: string;
  category: Category;
  website: string;
  github: string | null;
  twitter: string | null;
  endpointUrl: string | null;
  contact: string | null;
  reviewNote: string | null;
  /** The listing an edit request asks to change. */
  editSlug: string | null;
};
export type PayoutItem = Waiting & { kind: "payout"; owner: string; payTo: string; apis: string[]; nowPays: string[] };
export type ReviewItem = ApiItem | SubmissionItem | PayoutItem;

const LIMIT = 100;

export const apiSteps = (g: Gateway): Step[] => [...API_STEPS, ...(isOfficial(g) ? [OFFICIAL_STEP] : []), ...(g.listing === "listed" ? [LISTED_STEP] : [])];

export const pricesOf = (g: Pick<Gateway, "acceptUsdg" | "acceptBase" | "priceUsd" | "autonomoAmount">) =>
  [g.acceptUsdg ? `$${Number(g.priceUsd)} USDG` : "", g.autonomoAmount ? `${g.autonomoAmount} $AUTONOMO` : "", g.acceptBase ? `$${Number(g.priceUsd)} USDC on Base` : ""].filter(Boolean);

/** What was sent in for the directory, the longest waiting first. Anyone can send one, so a flood of them may be
 * waiting: then the newest ones come along too, and `hidden` is how many are left out between the two. */
async function waitingSubmissions() {
  const db = await getDb();
  const { submissions } = schema;
  const waiting = eq(submissions.status, "pending");
  const oldest = await db.select().from(submissions).where(waiting).orderBy(asc(submissions.createdAt), asc(submissions.id)).limit(LIMIT);
  if (oldest.length < LIMIT) return { subs: oldest, hidden: 0 };
  const rest = and(waiting, notInArray(submissions.id, oldest.map((s) => s.id)));
  const [newest, [{ n }]] = await Promise.all([
    db.select().from(submissions).where(rest).orderBy(desc(submissions.createdAt), desc(submissions.id)).limit(LIMIT),
    db.select({ n: sql<number>`count(*)::int` }).from(submissions).where(rest),
  ]);
  return { subs: [...oldest, ...newest.reverse()], hidden: Math.max(0, n - newest.length) };
}

/** Everything waiting, the longest first: what was asked first is decided first. `hidden` is how many more
 * submissions are waiting than are given here. */
export async function waitingItems(): Promise<{ items: ReviewItem[]; hidden: number }> {
  const db = await getDb();
  const { gateways, gatewayCalls, payToRequests } = schema;
  const [apis, { subs, hidden }, payouts] = await Promise.all([
    db.select().from(gateways).where(eq(gateways.listing, "pending")).orderBy(asc(gateways.updatedAt)).limit(LIMIT),
    waitingSubmissions(),
    db.select().from(payToRequests).where(eq(payToRequests.status, "pending")).orderBy(asc(payToRequests.createdAt)).limit(LIMIT),
  ]);

  const apiOwners = [...new Set(apis.map((g) => g.owner))];
  const payoutOwners = [...new Set(payouts.map((r) => r.owner))];
  const ids = apis.map((g) => g.id);
  const [ownerRows, callRows, paidApis] = await Promise.all([
    apiOwners.length
      ? db
          .select({ owner: gateways.owner, apis: sql<number>`count(*)::int`, listed: sql<number>`count(*) filter (where ${gateways.listing} = 'listed')::int` })
          .from(gateways)
          .where(inArray(gateways.owner, apiOwners))
          .groupBy(gateways.owner)
      : [],
    ids.length
      ? db
          .select({ id: gatewayCalls.gatewayId, calls: sql<number>`count(*)::int`, settled: sql<number>`count(*) filter (where ${gatewayCalls.settled})::int` })
          .from(gatewayCalls)
          .where(inArray(gatewayCalls.gatewayId, ids))
          .groupBy(gatewayCalls.gatewayId)
      : [],
    payoutOwners.length
      ? db.select({ slug: gateways.slug, owner: gateways.owner, payTo: gateways.payTo }).from(gateways).where(inArray(gateways.owner, payoutOwners))
      : [],
  ]);
  const byOwner = new Map(ownerRows.map((r) => [r.owner, r]));
  const byApi = new Map(callRows.map((r) => [r.id, r]));

  const apiItems = await Promise.all(
    apis.map(async (g): Promise<ApiItem> => {
      const calls = byApi.get(g.id);
      return {
        kind: "api",
        id: g.id,
        key: `api-${g.id}`,
        version: g.updatedAt.toISOString(),
        steps: apiSteps(g),
        name: g.name,
        waitingSince: g.updatedAt.toISOString(),
        slug: g.slug,
        description: g.description,
        upstreamUrl: g.upstreamUrl,
        keyed: Boolean(g.upstreamAuthHeader),
        prices: pricesOf(g),
        owner: g.owner,
        payee: payeeOf(g),
        official: isOfficial(g),
        ownerApis: byOwner.get(g.owner)?.apis ?? 1,
        ownerListed: byOwner.get(g.owner)?.listed ?? 0,
        calls: calls?.calls ?? 0,
        settled: calls?.settled ?? 0,
        path: isOfficial(g) || calls?.settled ? await examplePath(g) : "",
      };
    }),
  );
  const subItems = subs.map(
    (s): SubmissionItem => ({
      kind: "submission",
      id: s.id,
      key: `sub-${s.id}`,
      version: s.createdAt.toISOString(),
      steps: SUBMISSION_STEPS,
      name: s.name,
      waitingSince: s.createdAt.toISOString(),
      description: s.description,
      category: s.category,
      website: s.website,
      github: s.github,
      twitter: s.twitter,
      endpointUrl: s.endpointUrl,
      contact: s.contact,
      reviewNote: s.reviewNote,
      editSlug: editRequestSlug(s.reviewNote),
    }),
  );
  const payoutItems = payouts.map((r): PayoutItem => {
    const own = paidApis.filter((g) => g.owner === r.owner);
    return {
      kind: "payout",
      id: r.id,
      key: `pay-${r.id}`,
      version: r.createdAt.toISOString(),
      steps: PAYOUT_STEPS,
      name: own.length === 1 ? `/x/${own[0].slug}` : `${own.length} APIs`,
      waitingSince: r.createdAt.toISOString(),
      owner: r.owner,
      payTo: r.payTo,
      apis: own.map((g) => g.slug),
      nowPays: [...new Set(own.map(payeeOf))],
    };
  });
  return { items: [...apiItems, ...subItems, ...payoutItems].sort((a, b) => a.waitingSince.localeCompare(b.waitingSince)), hidden };
}
