import type { Metadata } from "next";
import { CATEGORIES, type Category } from "@/db/schema";
import { shelve } from "@/lib/directory/api-shelves";
import { CATEGORY_INFO } from "@/lib/directory/categories";
import { TOKEN } from "@/lib/constants";
import { networkLabel } from "@/lib/payments/networks";
import {
  getDirectoryFacets,
  getGatewayBonds,
  getStats,
  getTopicLeaders,
  getTrackRecords,
  getVerifiedGateways,
  listAutonomoGateways,
  parseProjectQuery,
  searchCards,
  type DirectoryFacets,
  type ProjectQuery,
  type Sort,
} from "@/lib/directory/queries";
import { PRICE_BANDS, priceBand, topic, TOPICS } from "@/lib/directory/topics";
import { mostPaid, type AutonomoApi } from "@/components/api-card";
import { ApiLogo, Drawing, hostLogo } from "@/components/api-logo";
import { AutonomoCard, ProjectCard, ServiceCard } from "@/components/directory-card";
import { FilterMenu } from "@/components/filter-menu";
import { PageLink } from "@/components/page-link";
import { compact } from "@/components/project-row";
import { baseCoverage } from "@/lib/gateway/gateway";

// The directory, drawn for one address. Two pages use it: /projects reads the address's search options and renders per
// visit, and /explore takes none, so it is cached whole and answers a plain /projects (see the rewrite in next.config.ts).
//
// The Explore page has three tabs. "All APIs" opens on the topics, as tiles with the logos of APIs inside them, over the
// paid services as cards, live ones first, with menus for the chain, the price and the order. "Autonomo" shows Autonomo's
// own APIs on their shelves. "Ecosystem" holds everything that isn't a paid service: facilitators, SDKs, extensions, tools
// and explorers.

export type Params = Record<string, string | string[] | undefined>;
type View = "apis" | "autonomo" | "ecosystem";

const AUTONOMO_VIEW = "/projects?view=autonomo";
/** The kinds of project on the Ecosystem tab. */
const ECOSYSTEM = CATEGORIES.filter((c) => c !== "service");

/** The logos on a topic's tile. */
const FACES = 4;

/** What the address asks for: the tab, and on "All APIs" whether services without recent calls are shown too. */
type State = {
  view: View;
  q?: string;
  /** Only on the Ecosystem tab: one kind of project. */
  category?: Category;
  network?: string;
  topic?: string;
  price?: string;
  /** Show every service, not only those with a paid call in the last 30 days. */
  all?: boolean;
  sort?: Sort;
  page?: number;
};

function readState(params: Params): State {
  const one = (k: string) => {
    const v = params[k];
    return Array.isArray(v) ? v[0] : v;
  };
  const query = parseProjectQuery(params);
  const base = { q: query.q, sort: query.sort, page: query.page };
  if (one("view") === "autonomo") return { view: "autonomo" };
  if (one("view") === "ecosystem" || (query.category && query.category !== "service")) {
    return { ...base, view: "ecosystem", category: query.category === "service" ? undefined : query.category };
  }
  return { ...base, view: "apis", network: query.network, topic: query.topic, price: query.price, all: one("all") === "1" };
}

/** The address of a state. Moving to another filter or sort starts again from the first page. */
function href(s: State): string {
  if (s.view === "autonomo") return AUTONOMO_VIEW;
  const p = new URLSearchParams();
  if (s.view === "ecosystem" && !s.category) p.set("view", "ecosystem");
  if (s.q) p.set("q", s.q);
  if (s.category) p.set("category", s.category);
  if (s.network) p.set("network", s.network);
  if (s.topic) p.set("topic", s.topic);
  if (s.price) p.set("price", s.price);
  if (s.all) p.set("all", "1");
  if (s.sort) p.set("sort", s.sort);
  if (s.page && s.page > 1) p.set("page", String(s.page));
  const query = p.toString();
  return query ? `/projects?${query}` : "/projects";
}

/** The search the list runs for a state. */
function searchFor(s: State): ProjectQuery {
  const shared = { q: s.q, sort: s.sort, page: s.page };
  return s.view === "ecosystem"
    ? { ...shared, category: s.category, ecosystem: true }
    : // Without a search, paid APIs are ranked by how many different wallets paid them.
      { ...shared, sort: s.sort ?? (s.q ? undefined : "payers"), category: "service", network: s.network, topic: s.topic, price: s.price, active: !s.all };
}

export function directoryMetadata(params: Params): Metadata {
  const s = readState(params);
  if (s.view === "autonomo") return { title: "Autonomo APIs", alternates: { canonical: AUTONOMO_VIEW } };
  if (s.view === "ecosystem") {
    return s.category
      ? { title: `x402 ${CATEGORY_INFO[s.category].plural}`, alternates: { canonical: `/projects?category=${s.category}` } }
      : { title: "x402 ecosystem", alternates: { canonical: "/projects?view=ecosystem" } };
  }
  const about = topic(s.topic);
  if (s.q) return { title: `“${s.q}”`, alternates: { canonical: "/projects" } };
  if (about) return { title: `${about.label}: x402 APIs`, alternates: { canonical: `/projects?topic=${about.id}` } };
  return { title: "Explore APIs", alternates: { canonical: "/projects" } };
}

const SORT_LABELS: Record<Sort, string> = {
  relevance: "Relevance",
  payers: "Wallets that paid",
  popular: "Most calls",
  new: "Newest",
  price: "Cheapest",
  name: "A–Z",
};

export async function Directory({ params }: { params: Params }) {
  const s = readState(params);
  const about = topic(s.topic);
  // The topic tiles lead the first page of the plain list. A topic, a search and the next pages start at the list itself.
  const front = s.view === "apis" && !s.q && !about && (s.page ?? 1) === 1;
  const [result, stats, liveFacets, allFacets, autonomoApis, leaders, records, verified, bonds] = await Promise.all([
    s.view === "autonomo" ? null : searchCards(searchFor(s)),
    getStats(),
    getDirectoryFacets(true),
    s.all ? getDirectoryFacets(false) : null,
    // A failed read only hides Autonomo's tile and tab, or a tile's logos, so the directory still renders.
    listAutonomoGateways().catch(() => [] as AutonomoApi[]),
    front ? getTopicLeaders().catch(() => ({}) as Record<string, string[]>) : {},
    front ? getTrackRecords().catch(() => null) : null,
    getVerifiedGateways(),
    getGatewayBonds(),
  ]);
  const facets = allFacets ?? liveFacets;
  const ecosystemCount = ECOSYSTEM.reduce((sum, c) => sum + (stats.categories[c] ?? 0), 0);
  const services = stats.categories.service ?? 0;
  const badges = (slug: string) => ({ verified: verified.projectSlugs.includes(slug), bonded: bonds.projectSlugs.includes(slug) });
  const gatewayOf = new Map(autonomoApis.map((g) => [g.projectSlug, g.slug]));

  const title =
    s.view === "autonomo"
      ? "Autonomo APIs"
      : s.view === "ecosystem"
        ? s.category
          ? CATEGORY_INFO[s.category].plural
          : "x402 ecosystem"
        : s.q
          ? "Search results"
          : about
            ? about.label
            : "Find an API your agent can pay";
  const lead =
    s.view === "autonomo" ? (
      <>
        Pay per call in USDG or {TOKEN.symbol} on {TOKEN.chainName}
        {baseCoverage() !== "none" ? ", or USDC on Base" : ""}. No account and no key.
      </>
    ) : s.view === "ecosystem" ? (
      <>Facilitators that settle x402 payments, SDKs that add x402 to an app, and tools around it.</>
    ) : about && !s.q ? (
      <>{about.example}. Pay per call, with no sign-up and no keys.</>
    ) : (
      <>{compact(services)} services that take payment per call. No sign-up and no keys.</>
    );

  return (
    <div className="mx-auto max-w-6xl px-4 sm:px-6">
      <header className="flex-wrap items-end justify-between gap-x-10 pt-8 sm:flex sm:pt-12">
        <div className="min-w-0">
          <p className="font-mono text-xs tracking-wide text-accent uppercase">x402 Directory</p>
          <h1 className="heading mt-3 text-[29px] leading-[1.15] tracking-[-0.03em] text-balance sm:text-[38px]">{title}</h1>
          <p className="mt-2 max-w-3xl text-muted sm:text-[17px]">{lead}</p>
        </div>
        {s.view === "apis" && (
          <p className="mt-2.5 text-muted sm:mt-0 sm:text-right">
            <span aria-hidden className="mr-2 inline-block size-2 -translate-y-px rounded-full bg-green-500" />
            <b className="font-semibold text-ink">{compact(stats.calls30d)}</b> paid calls <br className="max-sm:hidden" />
            in the last 30 days
          </p>
        )}
      </header>

      {s.view !== "autonomo" && <Search s={s} />}

      <nav aria-label="Directory" className="-mx-4 mt-5 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:mt-6 sm:px-0">
        <ul className="flex gap-[22px] border-b border-line whitespace-nowrap sm:gap-7">
          <Tab active={s.view === "apis"} href={href({ view: "apis", all: s.all })} label="All APIs" count={facets.total} />
          {autonomoApis.length > 0 && <Tab active={s.view === "autonomo"} href={AUTONOMO_VIEW} label="Autonomo" count={autonomoApis.length} />}
          {ecosystemCount > 0 && <Tab active={s.view === "ecosystem"} href={href({ view: "ecosystem" })} label="Ecosystem" count={ecosystemCount} />}
        </ul>
      </nav>

      {s.view === "autonomo" && <AutonomoShelves apis={autonomoApis} badges={badges} />}

      {s.view === "ecosystem" && result && (
        <>
          <ul className="mt-6 flex flex-wrap gap-2">
            <Chip active={!s.category} href={href({ view: "ecosystem", q: s.q })} label="All" count={ecosystemCount} />
            {ECOSYSTEM.filter((c) => stats.categories[c]).map((c) => (
              <Chip
                key={c}
                active={s.category === c}
                href={href({ view: "ecosystem", q: s.q, category: c })}
                label={CATEGORY_INFO[c].plural}
                count={stats.categories[c] ?? 0}
              />
            ))}
          </ul>
          <Bar
            title={s.q ? <>{plural(result.total, "project")} for “{s.q}”</> : plural(result.total, "project")}
            clear={s.q ? href({ view: "ecosystem", category: s.category }) : undefined}
            oneRow
          >
            <SortMenu s={s} sort={result.sort} sorts={s.q ? ["relevance", "popular", "new", "name"] : ["popular", "new", "name"]} />
          </Bar>
          <Cards empty={result.rows.length === 0} clear={href({ view: "ecosystem" })}>
            {result.rows.map((p) => (
              <ProjectCard key={p.id} p={p} {...badges(p.slug)} />
            ))}
          </Cards>
          <Pages s={s} result={result} />
        </>
      )}

      {s.view === "apis" && result && (
        <>
          {front && <TopicTiles s={s} facets={facets} apis={autonomoApis} best={mostPaid(autonomoApis, records, FACES)} leaders={leaders} />}
          <Bar
            title={s.q || about || s.network || s.price || s.all ? <Found s={s} total={result.total} /> : "All APIs"}
            clear={s.q || about || s.network || s.price || s.all ? "/projects" : undefined}
          >
            {!front && <TopicMenu s={s} facets={facets} />}
            <ChainMenu s={s} facets={facets} />
            <PriceMenu s={s} facets={facets} />
            <SortMenu s={s} sort={result.sort} sorts={s.q ? ["relevance", "payers", "popular", "new", "price", "name"] : ["payers", "popular", "new", "price", "name"]} />
          </Bar>
          <Cards empty={result.rows.length === 0} clear="/projects">
            {result.rows.map((p) => (
              <ServiceCard
                key={p.id}
                p={p}
                network={s.network}
                cheapest={!!s.price || result.sort === "price"}
                gateway={p.autonomo ? (gatewayOf.get(p.slug) ?? p.slug) : undefined}
                {...badges(p.slug)}
              />
            ))}
          </Cards>
          <Pages s={s} result={result} />
          <p className="mt-1 max-w-3xl pb-4 text-[15px] leading-relaxed text-muted">
            {result.sort === "payers" && "Ranked by how many different wallets paid in the last 30 days. Test calls and fees don\u2019t count. "}
            {s.all ? (
              <>
                This list has every service, also the ones nobody paid in the last 30 days.{" "}
                <TextLink href={href({ ...s, page: undefined, all: undefined })}>Show only the paid ones</TextLink>
              </>
            ) : (
              <>
                Services nobody paid in the last 30 days are left out. <TextLink href={href({ ...s, page: undefined, all: true })}>Show all {services.toLocaleString("en")}</TextLink>
                {s.q && ecosystemCount > 0 && (
                  <>
                    {" "}
                    or <TextLink href={href({ view: "ecosystem", q: s.q })}>search the ecosystem</TextLink>
                  </>
                )}
              </>
            )}
          </p>
        </>
      )}
    </div>
  );
}

const plural = (n: number, one: string) => `${n.toLocaleString("en")} ${one}${n === 1 ? "" : "s"}`;

/** What a filtered list holds: "214 APIs on Base, up to $0.01 a call". */
function Found({ s, total }: { s: State; total: number }) {
  const band = priceBand(s.price);
  return (
    <>
      {plural(total, "API")}
      {s.network && <> on {networkLabel(s.network)}</>}
      {band && <>, {band.label.toLowerCase()} a call</>}
      {s.q && <> for “{s.q}”</>}
    </>
  );
}

function Search({ s }: { s: State }) {
  return (
    <form action="/projects" role="search" className="mt-[18px] flex gap-2 sm:mt-6 sm:gap-2.5">
      {s.view === "ecosystem" && !s.category && <input type="hidden" name="view" value="ecosystem" />}
      {s.category && <input type="hidden" name="category" value={s.category} />}
      {s.network && <input type="hidden" name="network" value={s.network} />}
      {s.topic && <input type="hidden" name="topic" value={s.topic} />}
      {s.price && <input type="hidden" name="price" value={s.price} />}
      {s.all && <input type="hidden" name="all" value="1" />}
      <span className="relative min-w-0 flex-1">
        <Drawing d="M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 1 0 0-13M15.5 15.5 20 20" className="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-muted sm:left-[18px]" />
        <input
          name="q"
          type="search"
          defaultValue={s.q}
          placeholder={s.view === "ecosystem" ? "Facilitators, SDKs, tools" : "Weather, images, prices"}
          aria-label="Search the directory"
          className="h-[50px] w-full rounded-[6px] border border-faint/50 bg-surface pr-3 pl-[46px] text-base placeholder:text-muted sm:h-[54px] sm:pl-[52px] sm:text-[17px]"
        />
      </span>
      <button type="submit" className="btn-brand h-[50px] rounded-[6px] px-4 text-sm sm:h-[54px] sm:px-7 sm:text-[15px]">
        Search
      </button>
    </form>
  );
}

// ---------- the topics ----------

const TILE = "block h-full rounded-[12px] border border-line bg-surface p-3 pt-[13px] hover:border-faint sm:p-[18px] sm:pb-[17px]";
const FACE = "size-8 rounded-[8px] sm:size-[39px] sm:rounded-[9px]";
const AUTONOMO_ICON = "M12 5 20 19H4z";

/** Autonomo's own APIs and the topics as tiles, the biggest topic first, each with the logos of APIs in it and how many
 * it holds. Picking a topic keeps the other filters. */
function TopicTiles({ s, facets, apis, best, leaders }: { s: State; facets: DirectoryFacets; apis: AutonomoApi[]; best: AutonomoApi[]; leaders: Record<string, string[]> }) {
  const topics = [...TOPICS].sort((a, b) => (facets.topics[b.id] ?? 0) - (facets.topics[a.id] ?? 0));
  const faces = facesOf(topics.map((t) => leaders[t.id] ?? []));
  return (
    <section aria-label="Topics" className="mt-[18px] sm:mt-6">
      <ul className="grid grid-cols-2 gap-2.5 sm:gap-3.5 lg:grid-cols-4">
        {apis.length > 0 && (
          <Tile href={AUTONOMO_VIEW} label="From Autonomo" example="Token checks, wallets, trades" count={apis.length} icon={AUTONOMO_ICON} own>
            {best.map((g) => (
              <ApiLogo key={g.slug} name={g.name} src={g.logoUrl} autonomo={g.slug} className={FACE} />
            ))}
          </Tile>
        )}
        {topics.map((t, i) => (
          <Tile key={t.id} href={href({ ...s, topic: t.id, page: undefined })} label={t.label} example={t.example} count={facets.topics[t.id] ?? 0} icon={t.icon}>
            {faces[i].map((host) => (
              <ApiLogo key={host} name={host} host={host} className={FACE} />
            ))}
          </Tile>
        ))}
      </ul>
    </section>
  );
}

/** Each topic's best paid hosts that have a logo. A logo is on one tile only: a maker with several APIs, or an API in
 * several topics, isn't shown twice. */
function facesOf(topics: string[][]): string[][] {
  const used = new Set<string>();
  const picked = topics.map(() => [] as string[]);
  // One for each topic in turn, so the first topic doesn't take them all.
  for (let round = 0; round < FACES; round++) {
    topics.forEach((hosts, i) => {
      const host = hosts.find((h) => {
        const logo = hostLogo(h);
        return logo && !used.has(logo) && !used.has(maker(h));
      });
      if (!host) return;
      picked[i].push(host);
      used.add(hostLogo(host)!).add(maker(host));
    });
  }
  return picked;
}

/** api.example.com and x402.example.com are one maker's. */
const maker = (host: string) => host.split(".").slice(-2).join(".");

function Tile({ href, label, example, count, icon, own = false, children }: { href: string; label: string; example: string; count: number; icon: string; own?: boolean; children: React.ReactNode }) {
  return (
    <li className="min-w-0">
      <PageLink wait href={href} className={TILE}>
        <span className="flex items-center gap-3">
          <span className={`grid size-9 shrink-0 place-items-center rounded-[7px] max-sm:hidden ${own ? "bg-logo text-on-brand" : "bg-accent-soft text-accent"}`}>
            <Drawing d={icon} className="size-5" />
          </span>
          <b className="leading-tight font-semibold tracking-[-0.01em] sm:text-[17px]">{label}</b>
        </span>
        <span className="mt-2.5 flex items-center gap-[5px] sm:mt-3.5 sm:gap-[7px]">
          {children}
          <span className="ml-auto text-[15px] text-muted max-sm:sr-only">
            {count.toLocaleString("en")}
            <span className="sr-only"> APIs</span>
          </span>
        </span>
        <span className="mt-2 block text-[15px] leading-snug text-muted sm:mt-3">{example}</span>
      </PageLink>
    </li>
  );
}

// ---------- the menus ----------

/** Above the list: what it holds, and the menus. They go under the title on phones, unless there is one small one. */
function Bar({ title, clear, oneRow = false, children }: { title: React.ReactNode; clear?: string; oneRow?: boolean; children: React.ReactNode }) {
  return (
    <div className="mt-7 mb-3.5 flex flex-wrap items-center gap-2.5 sm:mt-[34px] sm:mb-4">
      <h2 className={`text-[21px] leading-[1.3] font-semibold tracking-[-0.015em] break-words lg:mr-auto lg:max-w-xl ${oneRow ? "min-w-0 flex-1" : "max-lg:w-full"}`}>
        {title}
        <span role="status" className="list-loading ml-3 items-center gap-2 align-middle text-base font-normal tracking-normal text-muted">
          <span aria-hidden className="size-4 animate-spin rounded-full border-2 border-faint/50 border-t-accent motion-reduce:animate-none" />
          Loading
        </span>
        {clear && (
          <>
            {" "}
            <TextLink href={clear} className="ml-1.5 text-base font-normal tracking-normal">
              Clear
            </TextLink>
          </>
        )}
      </h2>
      {children}
    </div>
  );
}

/** One choice in a menu. It stays where the visitor is on the page: only the list below changes. */
function Choice({ href, label, count, active }: { href: string; label: string; count?: number; active: boolean }) {
  return (
    <li>
      <PageLink wait href={href} scroll={false} aria-current={active ? "true" : undefined} className={`flex min-h-11 items-center gap-2.5 rounded-[7px] px-3 py-1.5 hover:bg-line/60 ${active ? "font-medium text-ink" : "text-ink/85"}`}>
        <span className="min-w-0 flex-1">{label}</span>
        {count !== undefined && <span className="text-[15px] font-normal text-muted">{count.toLocaleString("en")}</span>}
        <Drawing d="m5 12.5 4.5 4.5L19 7.5" className={`size-4 shrink-0 text-accent ${active ? "" : "invisible"}`} />
      </PageLink>
    </li>
  );
}

function TopicMenu({ s, facets }: { s: State; facets: DirectoryFacets }) {
  const to = (id?: string) => href({ ...s, page: undefined, topic: id });
  return (
    <FilterMenu label="Topic" value={topic(s.topic)?.label ?? "Any topic"} on={!!s.topic} align="left" className="max-sm:w-full">
      <ul>
        <Choice href={to()} label="Any topic" active={!s.topic} />
        {TOPICS.map((t) => (
          <Choice key={t.id} href={to(t.id)} label={t.label} count={facets.topics[t.id] ?? 0} active={s.topic === t.id} />
        ))}
      </ul>
    </FilterMenu>
  );
}

function ChainMenu({ s, facets }: { s: State; facets: DirectoryFacets }) {
  const to = (network?: string) => href({ ...s, page: undefined, network });
  return (
    <FilterMenu label="Chain" value={s.network ? networkLabel(s.network) : "Any chain"} on={!!s.network} align="left" className="max-sm:min-w-0 max-sm:flex-1">
      <ul>
        <Choice href={to()} label="Any chain" active={!s.network} />
        {facets.networks.map((n) => (
          <Choice key={n.network} href={to(n.network)} label={networkLabel(n.network)} count={n.count} active={s.network === n.network} />
        ))}
      </ul>
    </FilterMenu>
  );
}

function PriceMenu({ s, facets }: { s: State; facets: DirectoryFacets }) {
  const to = (price?: string) => href({ ...s, page: undefined, price });
  return (
    <FilterMenu label="Price per call" value={priceBand(s.price)?.label ?? "Any price"} on={!!s.price} className="max-sm:min-w-0 max-sm:flex-1">
      <ul>
        <Choice href={to()} label="Any price" active={!s.price} />
        {PRICE_BANDS.map((b) => (
          <Choice key={b.id} href={to(b.id)} label={b.label} count={facets.prices[b.id] ?? 0} active={s.price === b.id} />
        ))}
      </ul>
    </FilterMenu>
  );
}

function SortMenu({ s, sort, sorts }: { s: State; sort: Sort; sorts: Sort[] }) {
  // The ecosystem's projects have no calls of their own: there the same order puts the featured ones first.
  const label = (x: Sort) => (s.view === "ecosystem" && x === "popular" ? "Featured" : SORT_LABELS[x]);
  return (
    <FilterMenu label="Order" value={label(sort)} on={sort !== sorts[0]} sort>
      <ul>
        {sorts.map((x) => (
          // The usual order needs no word in the address, so there is one address for one list.
          <Choice key={x} href={href({ ...s, page: undefined, sort: x === sorts[0] ? undefined : x })} label={label(x)} active={sort === x} />
        ))}
      </ul>
    </FilterMenu>
  );
}

// ---------- the lists ----------

const GRID = "list-waits grid gap-2.5 sm:grid-cols-2 sm:gap-3.5 lg:grid-cols-3";

function Cards({ empty, clear, children }: { empty: boolean; clear: string; children: React.ReactNode }) {
  if (!empty) return <ul className={GRID}>{children}</ul>;
  return (
    <div className="rounded-[10px] border border-dashed border-faint/50 p-10 text-center text-muted">
      <p>Nothing matches these filters.</p>
      <p className="mt-2">
        <TextLink href={clear}>Clear them</TextLink> or{" "}
        <PageLink href="/dashboard" className="underline underline-offset-4 hover:text-ink">list your API</PageLink>.
      </p>
    </div>
  );
}

/** The Autonomo tab: every Autonomo API on its shelf. */
function AutonomoShelves({ apis, badges }: { apis: AutonomoApi[]; badges: (slug: string) => { verified: boolean; bonded: boolean } }) {
  if (!apis.length) {
    return <p className="mt-8 rounded-[10px] border border-dashed border-faint/50 p-10 text-center text-muted">No Autonomo APIs are live right now.</p>;
  }
  return (
    <>
      {shelve(apis).map(({ shelf, apis: onShelf }) => (
        <section key={shelf.id} className="mt-9 first-of-type:mt-7">
          <h2 className="text-[21px] leading-[1.3] font-semibold tracking-[-0.015em]">{shelf.title}</h2>
          <p className="mt-1 mb-4 text-muted">
            {shelf.about}.{shelf.onchain && " Read directly from the chain."}
          </p>
          <ul className={GRID}>
            {onShelf.map((g) => (
              <AutonomoCard key={g.slug} g={g} {...badges(g.projectSlug)} />
            ))}
          </ul>
        </section>
      ))}
      <p className="mt-8 border-t border-line py-6 text-muted">
        <TextLink href="/proof">See how they perform</TextLink>
      </p>
    </>
  );
}

/** Which page this is, and the way to the ones beside it. */
function Pages({ s, result }: { s: State; result: Awaited<ReturnType<typeof searchCards>> }) {
  const pages = Math.max(1, Math.ceil(result.total / result.limit));
  if (pages === 1) return <div className="mt-6" />;
  const step = "py-2 underline-offset-4 hover:text-ink hover:underline";
  return (
    <nav aria-label="Pages" className="mt-8 flex flex-wrap items-center justify-between gap-x-6 border-t border-line pt-4 pb-3 text-muted">
      <span>
        Page {result.page.toLocaleString("en")} of {pages.toLocaleString("en")}
      </span>
      <span className="flex gap-6">
        {result.page > 1 && (
          <PageLink wait href={href({ ...s, page: result.page - 1 })} className={step}>
            ← Previous
          </PageLink>
        )}
        {result.page < pages && (
          <PageLink wait href={href({ ...s, page: result.page + 1 })} className={step}>
            Next page →
          </PageLink>
        )}
      </span>
    </nav>
  );
}

const TextLink = ({ href, className = "", children }: { href: string; className?: string; children: React.ReactNode }) => (
  <PageLink wait href={href} className={`text-muted underline underline-offset-4 hover:text-ink ${className}`}>
    {children}
  </PageLink>
);

function Tab({ href, label, count, active }: { href: string; label: string; count: number; active: boolean }) {
  return (
    <li>
      <PageLink
        wait
        href={href}
        aria-current={active ? "page" : undefined}
        className={`-mb-px flex items-baseline gap-[7px] border-b-2 pt-2.5 pb-[11px] ${active ? "border-brand font-semibold text-ink" : "border-transparent text-muted hover:text-ink"}`}
      >
        {label}
        <span className="text-[15px] font-normal text-muted">{count.toLocaleString("en")}</span>
      </PageLink>
    </li>
  );
}

/** A kind of project on the Ecosystem tab. */
function Chip({ href, label, count, active }: { href: string; label: string; count: number; active: boolean }) {
  return (
    <li>
      <PageLink
        wait
        href={href}
        aria-current={active ? "true" : undefined}
        className={`flex h-11 items-center gap-2 rounded-[6px] border px-3.5 ${active ? "border-brand font-medium text-ink" : "border-line text-muted hover:border-faint hover:text-ink"}`}
      >
        {label}
        <span className="text-[15px] font-normal text-muted">{count}</span>
      </PageLink>
    </li>
  );
}
