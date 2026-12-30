import "server-only";
import { and, asc, desc, eq, gte, ilike, inArray, notInArray, or, sql, type SQL } from "drizzle-orm";
import { revalidateTag, unstable_cache } from "next/cache";
import { cache } from "react";
import { getDb, schema } from "@/db";
import { CATEGORIES, type Category } from "@/db/schema";
import { TOKEN } from "@/lib/constants";
import { minuteBudget, nameCheck, TooBusy } from "@/lib/flood/flood-limits";
import { limitedAtBuild, retrySoon, untilLocalDbIsFree } from "@/lib/prerender";
import { RETIRED_SLUGS } from "@/lib/gateway/retired";
import { shortWait } from "@/lib/trust/badge-wait";
import { bondEnabled, readWalletBonds, type WalletBond } from "@/lib/trust/bond";
import { carriedSlashesOf, type CarriedSlashes } from "@/lib/trust/bond-carry";
import { holdsMinimum } from "@/lib/trust/verified";
import { GLOAM_VAULT } from "@/lib/payments/gloam-check";
import { fundersOnFile } from "@/lib/directory/payer-funding";
import { payerHistory, pastPayees } from "@/lib/directory/customers";
import { internalWallets, OFFICIAL_OWNER, summarize, TRACK_RECORD_DAYS, type PayerFacts, type TrackRecord } from "@/lib/directory/track-record";
import { RANK_CHECK_FROM, TEST_TEXT, TEST_URL } from "@/lib/directory/lead-line";
import { summarizeThanks } from "@/lib/directory/thanks";
import { PRICE_BANDS, priceBand, topic, TOPICS, topicTsQuery, type PriceBand, type Topic } from "@/lib/directory/topics";

const { projects, endpoints } = schema;

export const SORTS = ["popular", "payers", "relevance", "new", "name", "price"] as const;
export type Sort = (typeof SORTS)[number];

export type ProjectQuery = {
  q?: string;
  category?: Category;
  network?: string;
  /** Only projects with a paid call in the last 30 days. */
  active?: boolean;
  /** A topic id from src/lib/directory/topics.ts. */
  topic?: string;
  /** A price band id from src/lib/directory/topics.ts. */
  price?: string;
  /** Everything that isn't a paid service: facilitators, SDKs, extensions, tools and explorers. */
  ecosystem?: boolean;
  sort?: Sort;
  page?: number;
  limit?: number;
};

export const listColumns = {
  id: projects.id,
  slug: projects.slug,
  name: projects.name,
  description: projects.description,
  category: projects.category,
  website: projects.website,
  logoUrl: projects.logoUrl,
  host: projects.host,
  tags: projects.tags,
  networks: projects.networks,
  featured: projects.featured,
  endpointCount: projects.endpointCount,
  calls30d: projects.calls30d,
  payers30d: projects.payers30d,
  minPriceUsd: projects.minPriceUsd,
  createdAt: projects.createdAt,
};
export type ProjectListItem = {
  [K in keyof typeof listColumns]: (typeof listColumns)[K]["_"]["data"];
} & {
  /** Set by searchProjects: the project has a live, listed Autonomo gateway (the ones on the Autonomo tab). */
  autonomo?: boolean;
  /** Set by searchCards: the paid address most wallets pay for, tests and fees left out (lead-line.ts). */
  lead?: { text: string; priceUsd: string | null; payers: number };
  /** Set by searchCards: wallets paid this service for nothing but tests or fees. */
  testsOnly?: boolean;
};

/**
 * What the directory page's ranking corrects: for a service whose most paid address is a test or a fee, the wallets
 * that paid for its best real one, by project id; and the projects that are a copy of a better paid one by the same
 * maker (same payout wallet and path, and the same name or text), which go last.
 */
export type DirectoryRanks = { paid: [id: number, wallets: number][]; copies: number[] };

// Same rule as listAutonomoGateways, so the rows tagged "Autonomo" are exactly the APIs on the Autonomo tab.
// The project's id is written with its table: in a select from projects alone, drizzle prints ${projects.id} as a bare
// "id", which inside this subquery is the gateway's own id, so no row was ever tagged.
export const hasAutonomoGateway = sql<boolean>`exists (
  select 1 from ${schema.gateways} g
  where g.project_id = ${projects}.id and g.listing = 'listed' and g.status = 'active' and g.autonomo_amount is not null
)`;

export function parseProjectQuery(params: Record<string, string | string[] | undefined>): ProjectQuery {
  const one = (k: string) => {
    const v = params[k];
    return (Array.isArray(v) ? v[0] : v)?.trim() || undefined;
  };
  const category = one("category");
  const sort = one("sort");
  const page = Number(one("page") ?? 1);
  const limit = Number(one("limit") ?? 30);
  return {
    q: one("q")?.slice(0, 100),
    category: CATEGORIES.includes(category as Category) ? (category as Category) : undefined,
    network: one("network")?.toLowerCase().slice(0, 40),
    active: one("active") === "1" || undefined,
    topic: topic(one("topic"))?.id,
    price: priceBand(one("price"))?.id,
    sort: SORTS.includes(sort as Sort) ? (sort as Sort) : undefined,
    page: Number.isInteger(page) && page > 0 ? Math.min(page, 1000) : 1,
    limit: Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 30,
  };
}

/** A project is in a topic when its name or description has one of the topic's words, or it carries one of its tags. */
const inTopic = (t: Topic) =>
  sql`(${projects.search} @@ to_tsquery('english', ${topicTsQuery(t)}) or ${projects.tags} && ${sql.raw(textArray(t.tags))})`;

/** The cheapest endpoint's price falls in the band. Projects with no known price are in none. */
const inPriceBand = (b: PriceBand) =>
  and(b.over === null ? undefined : sql`${projects.minPriceUsd} > ${b.over}`, b.upTo === null ? undefined : sql`${projects.minPriceUsd} <= ${b.upTo}`)!;

const hasRecentCalls = sql`${projects.calls30d} > 0`;

/** A Postgres text[] literal of fixed, code-defined words (topic tags), which hold only letters, digits and hyphens. */
function textArray(words: string[]): string {
  return `array[${words.filter((w) => /^[a-z0-9-]+$/.test(w)).map((w) => `'${w}'`).join(",")}]::text[]`;
}

/** Searches one server instance starts in a minute for words, networks and pages anyone can make up. Those in the cache,
 * and the plain lists the site itself links to, aren't counted. Real use is a few a minute at most. */
const MADE_UP_SEARCHES = 120;
/** Cards on one page of the directory: full rows, whether two, three or four fit. The ecosystem fits on one page. */
export const CARDS = { apis: 36, ecosystem: 48 };
const PLAIN_LIMITS = [30, CARDS.apis, CARDS.ecosystem];
const madeUpSearches = minuteBudget(MADE_UP_SEARCHES);

/** A paid address that only tests a payment or charges a fee: isTestLine in lead-line.ts, as Postgres reads it. */
const testLine = (e: SQL) => sql`(${e}.url ~* ${TEST_URL} or ${e}.description ~* ${TEST_TEXT})`;

const rowsOf = <T>(r: unknown): T[] => (r && typeof r === "object" && "rows" in r ? (r as { rows: T[] }).rows : (r as T[]));

async function directoryRanksFresh(): Promise<DirectoryRanks> {
  const db = await getDb();
  const e = sql`e`;
  const listed = sql`p.status = 'approved' and p.category = 'service' and p.payers_30d >= ${RANK_CHECK_FROM} and e.payers_30d > 0`;
  const real = sql`coalesce(max(e.payers_30d) filter (where not ${testLine(e)}), 0)`;
  const [paid, copies] = await Promise.all([
    db.execute(sql`
      select p.id, ${real}::int as wallets
      from ${endpoints} e join ${projects} p on p.id = e.project_id
      where ${listed} group by p.id having ${real} < p.payers_30d order by p.id`),
    db.execute(sql`
      with lead as (
        select distinct on (p.id) p.id, p.name, p.payers_30d as wallets, lower(e.pay_to) as pay_to, e.description,
          regexp_replace(e.url, '^https?://[^/]+', '') as path
        from ${endpoints} e join ${projects} p on p.id = e.project_id
        where ${listed} and e.pay_to is not null
        order by p.id, e.payers_30d desc, e.calls_30d desc, e.id)
      select a.id from lead a where a.path not in ('', '/') and exists (
        select 1 from lead b where b.pay_to = a.pay_to and b.path = a.path and (b.name = a.name or b.description = a.description)
          and (b.wallets, b.id) > (a.wallets, a.id)) order by a.id`),
  ]);
  return {
    paid: rowsOf<{ id: number; wallets: number }>(paid).map((r) => [Number(r.id), Number(r.wallets)]),
    copies: rowsOf<{ id: number }>(copies).map((r) => Number(r.id)),
  };
}

/** How many wallets a project is ranked by on the directory page. */
const rankedWallets = (ranks: DirectoryRanks): SQL =>
  ranks.paid.length
    ? sql`case ${projects.id} ${sql.join(ranks.paid.map(([id, wallets]) => sql`when ${id}::int then ${wallets}::int`), sql` `)} else ${projects.payers30d} end`
    : sql`${projects.payers30d}`;

/** Copies of a better paid project go last, whatever the order. */
const copiesLast = (ranks: DirectoryRanks): SQL[] => (ranks.copies.length ? [sql`(${inArray(projects.id, ranks.copies)}) asc`] : []);

/**
 * For each project, the paid address most wallets pay for that isn't a test or a fee. Some projects have thousands of
 * addresses, so each one's are put in order first (`offset 0` keeps Postgres from checking them before that), and the
 * slow text check stops at the first that passes.
 */
async function leadLines(ids: number[]) {
  if (!ids.length) return new Map<number, NonNullable<ProjectListItem["lead"]>>();
  const db = await getDb();
  const found = await db.execute(sql`
    select p.id, line.* from ${projects} p cross join lateral (
      select left(e.description, 400) as text, e.price_usd as "priceUsd", e.payers_30d as payers from (
        select url, description, price_usd, payers_30d from ${endpoints} where project_id = p.id
        order by payers_30d desc, calls_30d desc, id offset 0) e
      where not ${testLine(sql`e`)} limit 1) line
    where ${inArray(sql`p.id`, ids)}`);
  return new Map(rowsOf<{ id: number } & NonNullable<ProjectListItem["lead"]>>(found).map(({ id, ...lead }) => [id, lead]));
}

/** The services of each topic that most wallets paid, by host, for the logos on its tile. */
async function topicLeadersFresh(ranks: DirectoryRanks): Promise<Record<string, string[]>> {
  const db = await getDb();
  const lists = await Promise.all(
    TOPICS.map((t) =>
      db
        .select({ host: projects.host })
        .from(projects)
        .where(and(eq(projects.status, "approved"), eq(projects.category, "service"), hasRecentCalls, sql`${projects.host} is not null`, inTopic(t)))
        .orderBy(...copiesLast(ranks), desc(rankedWallets(ranks)), desc(projects.calls30d))
        .limit(40),
    ),
  );
  return Object.fromEntries(TOPICS.map((t, i) => [t.id, lists[i].map((r) => r.host!)]));
}

async function searchProjectsFresh(query: ProjectQuery, ranks?: DirectoryRanks) {
  const { q, category, network, page = 1, limit = 30 } = query;
  if ((q || network || page > 1 || !PLAIN_LIMITS.includes(limit)) && !madeUpSearches.take()) throw new TooBusy("new searches");
  const db = await getDb();
  const sort: Sort = query.sort ?? (q ? "relevance" : "popular");

  const where: SQL[] = [eq(projects.status, "approved")];
  let rank: SQL<number> | undefined;
  if (q) {
    const tsq = sql`websearch_to_tsquery('english', ${q})`;
    rank = sql<number>`ts_rank(${projects.search}, ${tsq})`;
    where.push(
      or(
        sql`${projects.search} @@ ${tsq}`,
        ilike(projects.name, `%${escapeLike(q)}%`),
        ilike(projects.host, `%${escapeLike(q)}%`),
        sql`${q.toLowerCase()} = any(${projects.tags})`,
      )!,
    );
  }
  if (category) where.push(eq(projects.category, category));
  if (query.ecosystem) where.push(sql`${projects.category} <> 'service'`);
  if (network) where.push(sql`${network} = any(${projects.networks})`);
  if (query.active) where.push(hasRecentCalls);
  const inTopicOf = topic(query.topic);
  if (inTopicOf) where.push(inTopic(inTopicOf));
  const band = priceBand(query.price);
  if (band) where.push(inPriceBand(band));

  const order: SQL[] = {
    relevance: rank
      ? [desc(projects.featured), sql`${rank} desc`, desc(projects.calls30d)]
      : [desc(projects.featured), desc(projects.calls30d)],
    // Featured tools (facilitators, SDKs) have no calls of their own, so they only lead their own category's list.
    popular: category
      ? [desc(projects.featured), desc(projects.calls30d), desc(projects.endpointCount)]
      : [desc(projects.calls30d), desc(projects.endpointCount)],
    // Different wallets that paid, so one wallet calling a million times can't come first.
    payers: [desc(ranks ? rankedWallets(ranks) : projects.payers30d), desc(projects.calls30d)],
    new: [desc(projects.createdAt), desc(projects.id)],
    name: [asc(sql`lower(${projects.name})`)],
    price: [sql`${projects.minPriceUsd} asc nulls last`, desc(projects.calls30d)],
  }[sort];
  if (ranks) order.unshift(...copiesLast(ranks));

  const [rows, [{ count }]] = await Promise.all([
    db
      .select({ ...listColumns, autonomo: hasAutonomoGateway })
      .from(projects)
      .where(and(...where))
      .orderBy(...order)
      .limit(limit)
      .offset((page - 1) * limit),
    db.select({ count: sql<number>`count(*)::int` }).from(projects).where(and(...where)),
  ]);
  const found = rows as ProjectListItem[];
  if (ranks) {
    const paid = new Map(ranks.paid);
    const leads = await leadLines(found.map((p) => p.id));
    for (const p of found) {
      p.lead = leads.get(p.id);
      p.testsOnly = paid.get(p.id) === 0;
    }
  }
  return { rows: found, total: count, page, limit, sort };
}

// The homepage's list: paid services by how many different wallets paid them, since calls alone can come from one.
async function topServicesFresh(limit: number) {
  const db = await getDb();
  return (await db
    .select(listColumns)
    .from(projects)
    .where(and(eq(projects.status, "approved"), eq(projects.category, "service")))
    .orderBy(desc(projects.payers30d), desc(projects.calls30d))
    .limit(limit)) as ProjectListItem[];
}

// Playground: listed, active Autonomo gateways that accept $AUTONOMO, best match first. Retired ones are skipped.
async function findAutonomoGatewaysFresh(keywords: string[], limit = 3) {
  const db = await getDb();
  if (!keywords.length) return [];
  const { gateways } = schema;
  const tsq = sql`websearch_to_tsquery('english', ${keywords.join(" or ")})`;
  const text = sql`to_tsvector('english', ${gateways.name} || ' ' || ${gateways.description})`;
  return db
    .select({
      slug: gateways.slug,
      name: gateways.name,
      description: gateways.description,
      autonomoAmount: gateways.autonomoAmount,
      projectSlug: projects.slug,
    })
    .from(gateways)
    .innerJoin(projects, eq(gateways.projectId, projects.id))
    .where(
      and(
        eq(gateways.listing, "listed"),
        eq(gateways.status, "active"),
        eq(projects.status, "approved"),
        sql`${gateways.autonomoAmount} is not null`,
        notInArray(gateways.slug, [...RETIRED_SLUGS]),
        or(sql`${projects.search} @@ ${tsq}`, sql`${text} @@ ${tsq}`),
      ),
    )
    .orderBy(sql`greatest(ts_rank(${projects.search}, ${tsq}), ts_rank(${text}, ${tsq})) desc`, desc(projects.calls30d))
    .limit(limit);
}

// Playground: every listed, active Autonomo gateway the agent can pay in $AUTONOMO right now.
async function listAutonomoGatewaysFresh() {
  const db = await getDb();
  const { gateways } = schema;
  return db
    .select({
      slug: gateways.slug,
      name: gateways.name,
      description: gateways.description,
      autonomoAmount: gateways.autonomoAmount,
      priceUsd: gateways.priceUsd,
      acceptUsdg: gateways.acceptUsdg,
      // With owner, whether the API takes USDC on Base (offersBase in src/lib/gateway/gateway.ts).
      acceptBase: gateways.acceptBase,
      owner: gateways.owner,
      projectSlug: projects.slug,
      logoUrl: projects.logoUrl,
    })
    .from(gateways)
    .innerJoin(projects, eq(gateways.projectId, projects.id))
    .where(
      and(
        eq(gateways.listing, "listed"),
        eq(gateways.status, "active"),
        eq(projects.status, "approved"),
        sql`${gateways.autonomoAmount} is not null`,
      ),
    )
    .orderBy(asc(gateways.createdAt));
}

// Agent keys page: the wallets the listed official APIs are paid to (one, as of Dec 2026), so the page can call that
// payee by name where it lists what a key pays.
async function officialPayeesFresh() {
  const db = await getDb();
  const { gateways } = schema;
  const rows = await db
    .selectDistinct({ payee: sql<string>`coalesce(${gateways.payTo}, ${gateways.owner})` })
    .from(gateways)
    .where(and(eq(gateways.owner, OFFICIAL_OWNER), eq(gateways.listing, "listed"), eq(gateways.status, "active")));
  return rows.map((r) => r.payee);
}

// Every listed, active gateway with the wallet it pays, which is the wallet Verified and the bond are read on.
async function listedHolders() {
  const db = await getDb();
  const { gateways } = schema;
  return db
    .select({ slug: gateways.slug, holder: sql<string>`coalesce(${gateways.payTo}, ${gateways.owner})`, projectSlug: projects.slug })
    .from(gateways)
    .innerJoin(projects, eq(gateways.projectId, projects.id))
    .where(and(eq(gateways.listing, "listed"), eq(gateways.status, "active"), eq(projects.status, "approved")));
}

// Listed, active gateways whose paid wallet holds the Verified amount. A failed read throws, so it isn't cached.
async function verifiedGatewaysFresh() {
  const rows = await listedHolders();
  const holders = [...new Set(rows.map((r) => r.holder))];
  const holds = new Map(await Promise.all(holders.map(async (h) => [h, await holdsMinimum(h)] as const)));
  const verified = rows.filter((r) => holds.get(r.holder));
  return { slugs: verified.map((r) => r.slug), projectSlugs: verified.map((r) => r.projectSlug) };
}

export type GatewayBonds = {
  slugs: string[];
  projectSlugs: string[];
  byProject: Record<string, WalletBond>;
  /**
   * Projects whose API carries a slash from a wallet it was paid at before (src/lib/trust/bond-carry.ts): those
   * wallets, and when its badge comes back. A project that carries none is left out.
   */
  carried: Record<string, CarriedSlashes>;
};

const NO_BONDS: GatewayBonds = { slugs: [], projectSlugs: [], byProject: {}, carried: {} };

// Listed, active gateways that show as Bonded, and the bond of every wallet that has one, by project. An API shows as
// Bonded when its paid wallet does and no slash it carries from an earlier wallet ran in the last 30 days. A failed
// read throws, so it isn't cached.
async function gatewayBondsFresh(): Promise<GatewayBonds> {
  if (!bondEnabled()) return NO_BONDS;
  const rows = await listedHolders();
  const [bonds, carriedBySlug] = await Promise.all([readWalletBonds(rows.map((r) => r.holder)), carriedSlashesOf(rows, Math.floor(Date.now() / 1000))]);
  const of = (holder: string) => bonds[holder.toLowerCase()];
  const bonded = rows.filter((r) => of(r.holder)?.bonded && !carriedBySlug[r.slug]?.hiddenUntil);
  const byProject: Record<string, WalletBond> = {};
  const carried: Record<string, CarriedSlashes> = {};
  for (const r of rows) {
    const c = carriedBySlug[r.slug];
    if (c) {
      const seen = carried[r.projectSlug];
      carried[r.projectSlug] = seen
        ? { earlier: [...seen.earlier, ...c.earlier.filter((e) => !seen.earlier.some((s) => s.wallet === e.wallet))], hiddenUntil: Math.max(seen.hiddenUntil ?? 0, c.hiddenUntil ?? 0) || null }
        : c;
    }
    // A project with a carried slash is given its current wallet's bond too, so its page can show the history.
    if (of(r.holder) && (of(r.holder).known || c)) byProject[r.projectSlug] = of(r.holder);
  }
  return { slugs: bonded.map((r) => r.slug), projectSlugs: bonded.map((r) => r.projectSlug), byProject, carried };
}

function escapeLike(s: string) {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

// A flood of made-up names in /projects/<name> stops at the list of real ones, which every change to the directory renews.
const ALL_SLUGS = 10_000;
const projectNames = nameCheck(async () => {
  const all = await getAllSlugs();
  if (all.length >= ALL_SLUGS) throw new Error("the directory has more names than the list holds");
  return all.map((p) => p.slug);
});

async function getProjectFresh(slug: string) {
  const db = await getDb();
  const [project] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.slug, slug), eq(projects.status, "approved")))
    .limit(1);
  if (!project) {
    projectNames.missed();
    return null;
  }
  const eps = await db
    .select({
      id: endpoints.id,
      url: endpoints.url,
      method: endpoints.method,
      description: endpoints.description,
      network: endpoints.network,
      priceUsd: endpoints.priceUsd,
      amount: endpoints.amount,
      asset: endpoints.asset,
      scheme: endpoints.scheme,
      facilitator: endpoints.facilitator,
      x402Version: endpoints.x402Version,
      calls30d: endpoints.calls30d,
      payers30d: endpoints.payers30d,
      lastCalledAt: endpoints.lastCalledAt,
    })
    .from(endpoints)
    .where(eq(endpoints.projectId, project.id))
    .orderBy(desc(endpoints.calls30d), asc(endpoints.url))
    .limit(500);
  return { project, endpoints: eps };
}

async function getStatsFresh() {
  const db = await getDb();
  const [[totals], categories, networks] = await Promise.all([
    db
      .select({
        projects: sql<number>`count(*)::int`,
        endpoints: sql<number>`coalesce(sum(${projects.endpointCount}), 0)::int`,
        calls30d: sql<number>`coalesce(sum(${projects.calls30d}), 0)::bigint`,
      })
      .from(projects)
      .where(eq(projects.status, "approved")),
    db
      .select({ category: projects.category, count: sql<number>`count(*)::int` })
      .from(projects)
      .where(eq(projects.status, "approved"))
      .groupBy(projects.category),
    db.execute<{ network: string; count: number }>(sql`
      select n as network, count(*)::int as count
      from ${projects}, unnest(${projects.networks}) as n
      where ${projects.status} = 'approved'
      group by n order by count desc`),
  ]);
  const networkRows = "rows" in networks ? networks.rows : (networks as unknown as { network: string; count: number }[]);
  // The 12 most common, plus Autonomo's own chain wherever it ranks.
  const topNetworks = networkRows.filter((n, i) => i < 12 || n.network === TOKEN.network);
  return {
    projects: totals.projects,
    endpoints: totals.endpoints,
    calls30d: Number(totals.calls30d),
    categories: Object.fromEntries(categories.map((c) => [c.category, c.count])) as Partial<Record<Category, number>>,
    networks: topNetworks,
  };
}

export type DirectoryFacets = {
  /** Paid services counted: all of them, or only those with a paid call in the last 30 days. */
  total: number;
  topics: Record<string, number>;
  prices: Record<string, number>;
  /** The chains with the most services, most first. */
  networks: { network: string; count: number }[];
};

// How many paid services each Explore filter would show. One API can be in several topics and on several chains.
async function directoryFacetsFresh(active: boolean): Promise<DirectoryFacets> {
  const db = await getDb();
  const services = and(eq(projects.status, "approved"), eq(projects.category, "service"), active ? hasRecentCalls : undefined)!;
  const counts: Record<string, SQL<number>> = { total: sql<number>`count(*)::int` };
  for (const t of TOPICS) counts[`topic_${t.id}`] = sql<number>`(count(*) filter (where ${inTopic(t)}))::int`;
  for (const b of PRICE_BANDS) counts[`price_${b.id}`] = sql<number>`(count(*) filter (where ${inPriceBand(b)}))::int`;
  const [[row], networks] = await Promise.all([
    db.select(counts).from(projects).where(services),
    db.execute<{ network: string; count: number }>(sql`
      select n as network, count(*)::int as count
      from ${projects}, unnest(${projects.networks}) as n
      where ${services}
      group by n order by count desc`),
  ]);
  const networkRows = "rows" in networks ? networks.rows : (networks as unknown as { network: string; count: number }[]);
  return {
    total: row.total,
    topics: Object.fromEntries(TOPICS.map((t) => [t.id, row[`topic_${t.id}`]])),
    prices: Object.fromEntries(PRICE_BANDS.map((b) => [b.id, row[`price_${b.id}`]])),
    // The 12 most common, plus Autonomo's own chain wherever it ranks, as in getStats.
    networks: networkRows.filter((n, i) => i < 12 || n.network === TOKEN.network).map((n) => ({ network: n.network, count: Number(n.count) })),
  };
}

async function getFeaturedFresh(category?: Category, limit = 8) {
  const db = await getDb();
  const where = [eq(projects.status, "approved")];
  if (category) where.push(eq(projects.category, category));
  return (await db
    .select(listColumns)
    .from(projects)
    .where(and(...where))
    .orderBy(desc(projects.featured), desc(projects.calls30d), asc(projects.name))
    .limit(limit)) as ProjectListItem[];
}

async function getAllSlugsFresh() {
  const db = await getDb();
  return db
    .select({ slug: projects.slug, updatedAt: projects.updatedAt })
    .from(projects)
    .where(eq(projects.status, "approved"))
    .orderBy(desc(projects.calls30d))
    .limit(ALL_SLUGS);
}

// The track record of every listed, active gateway, from its paid calls in the last TRACK_RECORD_DAYS days. Who counts
// as a verified customer is decided in summarize() (track-record.ts), from what is read here: each payer's calls to
// each gateway, what is known about each payer across Autonomo, and the wallets each API was paid at before.
async function trackRecordsFresh() {
  const db = await getDb();
  const { gateways, gatewayCalls } = schema;
  const since = sql`now() - make_interval(days => ${TRACK_RECORD_DAYS})`;
  const live = and(eq(gateways.listing, "listed"), eq(gateways.status, "active"), eq(projects.status, "approved"));
  const [rows, totals, payers, history, funders, past] = await Promise.all([
    db
      .select({
        id: gateways.id,
        slug: gateways.slug,
        name: gateways.name,
        owner: gateways.owner,
        payTo: gateways.payTo,
        createdAt: gateways.createdAt,
        projectSlug: projects.slug,
      })
      .from(gateways)
      .innerJoin(projects, eq(gateways.projectId, projects.id))
      .where(live),
    db
      .select({
        gatewayId: gatewayCalls.gatewayId,
        medianMs: sql<number | null>`percentile_cont(0.5) within group (order by ${gatewayCalls.latencyMs}) filter (where ${gatewayCalls.createdAt} >= ${since} and ${gatewayCalls.settled})`,
        settled: sql<number>`count(*) filter (where ${gatewayCalls.createdAt} >= ${since} and ${gatewayCalls.settled})::int`,
        refused: sql<number>`count(*) filter (where ${gatewayCalls.createdAt} >= ${since} and ${gatewayCalls.status} = 402)::int`,
        failed: sql<number>`count(*) filter (where ${gatewayCalls.createdAt} >= ${since} and ${gatewayCalls.status} >= 500)::int`,
        settledAllTime: sql<number>`count(*) filter (where ${gatewayCalls.settled})::int`,
      })
      .from(gatewayCalls)
      .groupBy(gatewayCalls.gatewayId),
    // Each payer's calls that carried a valid payment (not refused, 402), settled or not: a payer whose calls all failed
    // still has attempts, which count against the API once the payer is verified.
    db
      .select({
        gatewayId: gatewayCalls.gatewayId,
        payer: gatewayCalls.payer,
        days: sql<number>`count(distinct date_trunc('day', ${gatewayCalls.createdAt} at time zone 'UTC')) filter (where ${gatewayCalls.settled})::int`,
        calls: sql<number>`count(*) filter (where ${gatewayCalls.settled})::int`,
        attempts: sql<number>`count(*)::int`,
        answered: sql<number>`count(*) filter (where ${gatewayCalls.status} < 500)::int`,
        onBase: sql<boolean>`coalesce(bool_or(${gatewayCalls.rail} = 'usdc_base'), false)`,
        onRobinhood: sql<boolean>`coalesce(bool_or(${gatewayCalls.rail} is distinct from 'usdc_base'), false)`,
      })
      .from(gatewayCalls)
      .where(and(gte(gatewayCalls.createdAt, since), sql`${gatewayCalls.payer} is not null`, sql`${gatewayCalls.status} <> 402`))
      .groupBy(gatewayCalls.gatewayId, gatewayCalls.payer),
    payerHistory(),
    // Without the table (a deploy ahead of its migration) nobody new can be verified; payers kept from before still are.
    fundersOnFile().catch((e) => (console.error("payer funding read failed", e), new Map() as Awaited<ReturnType<typeof fundersOnFile>>)),
    pastPayees(),
  ]);

  const payerFacts = new Map<string, PayerFacts>();
  for (const [payer, h] of history) payerFacts.set(payer, { ...h, funders: funders.get(payer) ?? {} });
  // A payer whose calls never settled has no row above, but may have been looked up.
  for (const [payer, known] of funders) if (!payerFacts.has(payer)) payerFacts.set(payer, { firstPaidAt: null, officialUsd: 0, funders: known });
  const internal = internalWallets();
  const now = Math.floor(Date.now() / 1000);

  const out: Record<string, TrackRecord & { gatewaySlug: string; name: string; owner: string; projectSlug: string }> = {};
  for (const g of rows) {
    const t = totals.find((x) => x.gatewayId === g.id);
    const record = summarize(
      g,
      {
        medianMs: t?.medianMs == null ? null : Number(t.medianMs),
        settled: t?.settled ?? 0,
        refused: t?.refused ?? 0,
        failed: t?.failed ?? 0,
        settledAllTime: t?.settledAllTime ?? 0,
      },
      payers
        .filter((p) => p.gatewayId === g.id)
        .map((p) => ({
          payer: p.payer!,
          days: p.days,
          calls: p.calls,
          attempts: p.attempts,
          answered: p.answered,
          chains: [...(p.onRobinhood ? (["robinhood"] as const) : []), ...(p.onBase ? (["base"] as const) : [])],
        })),
      { internal, pastPayees: past.get(g.slug) ?? [], facts: payerFacts, now },
    );
    out[g.slug] = { ...record, gatewaySlug: g.slug, name: g.name, owner: g.owner, projectSlug: g.projectSlug };
  }
  return out;
}

// Everyone who paid since launch, for /thanks: each wallet's settled payments by gateway and UTC day, and each
// gateway's settled calls. The counting is summarizeThanks() in thanks.ts.
async function thanksFresh() {
  const db = await getDb();
  const { gateways, gatewayCalls } = schema;
  const day = sql<string>`to_char(date_trunc('day', ${gatewayCalls.createdAt} at time zone 'UTC'), 'YYYY-MM-DD')`;
  const [rows, payerDays, settled] = await Promise.all([
    db
      .select({ id: gateways.id, owner: gateways.owner, payTo: gateways.payTo })
      .from(gateways)
      .innerJoin(projects, eq(gateways.projectId, projects.id))
      .where(and(eq(gateways.listing, "listed"), eq(gateways.status, "active"), eq(projects.status, "approved"))),
    db
      .select({ gatewayId: gatewayCalls.gatewayId, payer: gatewayCalls.payer, day, calls: sql<number>`count(*)::int` })
      .from(gatewayCalls)
      .where(and(eq(gatewayCalls.settled, true), sql`${gatewayCalls.payer} is not null`))
      .groupBy(gatewayCalls.gatewayId, gatewayCalls.payer, day),
    db
      .select({ gatewayId: gatewayCalls.gatewayId, settled: sql<number>`count(*)::int`, first: sql<string | null>`min(${gatewayCalls.createdAt})` })
      .from(gatewayCalls)
      .where(eq(gatewayCalls.settled, true))
      .groupBy(gatewayCalls.gatewayId),
  ]);
  return summarizeThanks(
    rows,
    payerDays.map((p) => ({ gatewayId: p.gatewayId, payer: p.payer!, day: p.day, calls: p.calls })),
    settled,
  );
}

/** One settled paid call, as its receipt shows it. What was asked and who paid aren't kept here. */
export type PaidCall = { tx: string; rail: string | null; amount: string | null; latencyMs: number; at: string; private: boolean };

// An API's latest settled paid calls, newest first, for the receipts on its page. Like its track record, calls paid
// from the API's own wallets (now or before) or Autonomo's test wallets are left out.
async function latestPaidCallsFresh(slug: string, limit: number): Promise<PaidCall[]> {
  const db = await getDb();
  const { gateways, gatewayCalls } = schema;
  const [g] = await db.select({ id: gateways.id, owner: gateways.owner, payTo: gateways.payTo }).from(gateways).where(eq(gateways.slug, slug)).limit(1);
  if (!g) return [];
  const own = new Set([...internalWallets(), g.owner, g.payTo ?? "", ...((await pastPayees(slug)).get(slug) ?? [])].map((w) => w.toLowerCase()));
  const rows = await db
    .select({ tx: gatewayCalls.tx, rail: gatewayCalls.rail, amount: gatewayCalls.amount, latencyMs: gatewayCalls.latencyMs, at: gatewayCalls.createdAt, payer: gatewayCalls.payer })
    .from(gatewayCalls)
    .where(and(eq(gatewayCalls.gatewayId, g.id), eq(gatewayCalls.settled, true), sql`${gatewayCalls.tx} is not null`))
    .orderBy(desc(gatewayCalls.createdAt))
    .limit(limit * 10);
  return rows
    .filter((r) => !r.payer || !own.has(r.payer.toLowerCase()))
    .slice(0, limit)
    .map((r) => ({ tx: r.tx!, rail: r.rail, amount: r.amount, latencyMs: r.latencyMs, at: r.at.toISOString(), private: r.payer?.toLowerCase() === GLOAM_VAULT.toLowerCase() }));
}

// The last few settled paid calls to listed APIs, newest first, for the robot that tells visitors about them
// (/api/gifts). Only the API and the time: never who paid. Calls from Autonomo's own test wallets are left out. The newest
// rows are read by their id, so this stays quick however many calls there are.
async function newestPaidCallsFresh(): Promise<{ slug: string; name: string; owner: string; at: string }[]> {
  const db = await getDb();
  const { gateways, gatewayCalls } = schema;
  const own = internalWallets();
  const rows = await db
    .select({ slug: gateways.slug, name: gateways.name, owner: gateways.owner, listing: gateways.listing, status: gateways.status, at: gatewayCalls.createdAt, payer: gatewayCalls.payer, settled: gatewayCalls.settled })
    .from(gatewayCalls)
    .innerJoin(gateways, eq(gatewayCalls.gatewayId, gateways.id))
    .orderBy(desc(gatewayCalls.id))
    .limit(30);
  return rows.filter((r) => r.settled && r.listing === "listed" && r.status === "active" && !(r.payer && own.has(r.payer.toLowerCase()))).map((r) => ({ slug: r.slug, name: r.name, owner: r.owner, at: r.at.toISOString() }));
}

// ---------- cached reads ----------
// Every page view and API call used to query the database, which kept it awake around the clock. These reads are
// cached (shared across server instances), so most requests never reach it. Admin changes, the directory refresh
// (every 3 days) and the daily repricing clear the tags (see revalidateCatalog), so directory reads can live a day; gateway lists refresh sooner.
//
// A page that only uses these reads is cached whole as well: it takes on their tags and the shortest of their cache
// times, so clearing a tag rebuilds the pages that showed that data (see prerender.ts).

const DAY = 24 * 3600;

export const CATALOG_TAGS = { directory: "directory", gateways: "gateways" } as const;

function cachedRead<A extends unknown[], R>(fn: (...args: A) => Promise<R>, key: string, seconds: number, tag: string) {
  const read = unstable_cache(fn, [key], { revalidate: seconds, tags: [tag] });
  return async (...args: A) => {
    await untilLocalDbIsFree();
    return read(...args);
  };
}

export const searchProjects = cachedRead((query: ProjectQuery) => searchProjectsFresh(query), "search-projects", DAY, CATALOG_TAGS.directory);
const directoryRanks = cachedRead(directoryRanksFresh, "directory-ranks", DAY, CATALOG_TAGS.directory);
const cardsRead = cachedRead((query: ProjectQuery, ranks: DirectoryRanks) => searchProjectsFresh(query, ranks), "search-cards", DAY, CATALOG_TAGS.directory);
const topicLeadersRead = cachedRead(topicLeadersFresh, "topic-leaders", DAY, CATALOG_TAGS.directory);
/** The directory page's list: searchProjects with each service's most paid address, and the ranking of lead-line.ts. */
export const searchCards = async (query: ProjectQuery) => cardsRead(query, await directoryRanks());
export const getTopicLeaders = async () => topicLeadersRead(await directoryRanks());
export const getTopServices = cachedRead(topServicesFresh, "top-services", DAY, CATALOG_TAGS.directory);
export const getStats = cachedRead(getStatsFresh, "stats", DAY, CATALOG_TAGS.directory);
export const getDirectoryFacets = cachedRead(directoryFacetsFresh, "directory-facets", DAY, CATALOG_TAGS.directory);
export const getFeatured = cachedRead(getFeaturedFresh, "featured", DAY, CATALOG_TAGS.directory);
export const getAllSlugs = cachedRead(getAllSlugsFresh, "all-slugs", DAY, CATALOG_TAGS.directory);
const projectRead = cachedRead(getProjectFresh, "project", DAY, CATALOG_TAGS.directory);
export const getProject = cache(async (slug: string) => {
  if (await projectNames.mayExist(slug)) return projectRead(slug);
  // The page that says so is kept for a minute only: no read ties it to the directory, so a listing that gets this name
  // later couldn't clear it.
  await retrySoon();
  return null;
});
export const listAutonomoGateways = cachedRead(listAutonomoGatewaysFresh, "autonomo-gateways", 300, CATALOG_TAGS.gateways);
export const getOfficialPayees = cachedRead(officialPayeesFresh, "official-payees", 300, CATALOG_TAGS.gateways);
/** Every listed gateway with the wallet it pays: what a budget has to be able to pay (src/lib/mcp/payable.ts). */
export const getGatewayPayees = cachedRead(listedHolders, "gateway-payees", 300, CATALOG_TAGS.gateways);
/** Track records keyed by gateway slug, refreshed hourly so page views don't keep the database awake. */
export const getTrackRecords = cachedRead(trackRecordsFresh, "track-records", 3600, CATALOG_TAGS.gateways);
export const getThanks = cachedRead(thanksFresh, "thanks", 3600, CATALOG_TAGS.gateways);
/** An API's latest paid calls for the receipts on its page, refreshed every 5 minutes. */
export const getLatestPaidCalls = cachedRead(latestPaidCallsFresh, "latest-paid-calls", 300, CATALOG_TAGS.gateways);
export const getNewestPaidCalls = cachedRead(newestPaidCallsFresh, "newest-paid-calls", 120, CATALOG_TAGS.gateways);
const verifiedGatewaysCached = cachedRead(shortWait(verifiedGatewaysFresh), "verified-gateways", 300, CATALOG_TAGS.gateways);

/** Slugs of Verified gateways and their projects; empty while balances can't be read, so a badge never blocks a page. */
export const getVerifiedGateways = cache(async () => {
  try {
    return await limitedAtBuild(verifiedGatewaysCached);
  } catch (e) {
    console.error("verified gateways failed", e);
    await retrySoon();
    return { slugs: [] as string[], projectSlugs: [] as string[] };
  }
});
const gatewayBondsCached = cachedRead(shortWait(gatewayBondsFresh), "gateway-bonds", 300, CATALOG_TAGS.gateways);

/** Bonded gateways and each project's bond; empty while the chain can't be read, so a badge never blocks a page. */
export const getGatewayBonds = cache(async (): Promise<GatewayBonds> => {
  try {
    return await limitedAtBuild(gatewayBondsCached);
  } catch (e) {
    console.error("gateway bonds failed", e);
    await retrySoon();
    return NO_BONDS;
  }
});
export const findAutonomoGateways = cachedRead(findAutonomoGatewaysFresh, "find-autonomo-gateways", 300, CATALOG_TAGS.gateways);

/** Drop cached catalog reads now, after an admin's or a creator's change, so they see it at once. The next visitor of
 * each page waits while it is made again, so background jobs use the two below. */
export function revalidateCatalog() {
  revalidateTag(CATALOG_TAGS.directory, { expire: 0 });
  revalidateTag(CATALOG_TAGS.gateways, { expire: 0 });
}

/** After the directory's import: each page is made again behind its next visitor, who gets the stored one at once. */
export const refreshDirectory = () => revalidateTag(CATALOG_TAGS.directory, "max");

/** After the daily repricing: only the gateways changed, and they are dropped at once, never served old. The Playground's
 * agent takes the most it will pay from these reads, so yesterday's lower $AUTONOMO amount would refuse today's price. */
export const dropGatewayReads = () => revalidateTag(CATALOG_TAGS.gateways, { expire: 0 });
