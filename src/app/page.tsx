import Link from "next/link";
import { AUDIT_REPORT, TOKEN } from "@/lib/constants";
import { GATEWAY_USAGE } from "@/lib/agent/playground";
import { apiInfo, byJob, exampleOf, MORE_ICON } from "@/lib/directory/api-jobs";
import { getStats, getTopServices, getTrackRecords, listAutonomoGateways } from "@/lib/directory/queries";
import { thanksBannerOn } from "@/lib/directory/thanks";
import { OFFICIAL_OWNER, TRACK_RECORD_DAYS } from "@/lib/directory/track-record";
import { baseCoverage } from "@/lib/gateway/gateway";
import { burnPercent } from "@/lib/payments/burn";
import { formatUsd } from "@/lib/payments/networks";
import { retrySoon } from "@/lib/prerender";
import type { AutonomoApi } from "@/components/api-card";
import { ApiShop, type ShopJob } from "@/components/home/api-shop";
import { Commands } from "@/components/home/commands";
import { HomeHero } from "@/components/home/home-hero";
import { LaunchField, LaunchHero } from "@/components/home/launch-field";
import { McpHero } from "@/components/home/mcp-hero";
import { PartnersGrid } from "@/components/partners";
import { compact } from "@/components/project-row";
import { GITHUB } from "@/components/socials";

const AUTONOMO_APIS = "/projects?view=autonomo";
const SERVICES_SHOWN = 7;
/** How long an API is marked New. */
const NEW_DAYS = 14;

// What it says matches /docs/launch and /dashboard: a launched API starts hidden and is listed on request.
const CREATOR_STEPS = [
  { title: "Paste its address", body: "Any public https API. If it needs a key, add it once: agents never see it." },
  { title: "Set a price and try a call", body: "You choose the dollars. One free test call checks that your API answers." },
  { title: "Agents pay per call", body: "Share your paid address, or ask to be listed in the directory." },
];

// What it says matches /docs/agents: a dedicated wallet, the MCP server or the SDK, and daily limits.
const AGENT_STEPS = [
  { title: "Give it its own wallet", body: `A new one, with a little USDG or ${TOKEN.symbol} on ${TOKEN.chainName}, or USDC on Base.` },
  { title: "Connect it", body: "It finds APIs, reads live prices and pays within the daily limits you set. No API keys or accounts." },
];

const COMMANDS = [
  { name: "Claude Code", command: "claude mcp add autonomo -e AUTONOMO_WALLET_KEY=0xYOUR_AGENT_WALLET_KEY -- npx -y autonomo-mcp" },
  { name: "Codex", command: "codex mcp add autonomo --env AUTONOMO_WALLET_KEY=0xYOUR_AGENT_WALLET_KEY -- npx -y autonomo-mcp" },
  { name: "Skill", command: "npx skills add autonomodotfun/autonomo-public" },
  { name: "SDK", command: "npm install autonomo-sdk" },
];

type Records = Awaited<ReturnType<typeof getTrackRecords>>;

export default async function Home() {
  const [stats, services, apis, records] = await Promise.all([
    getStats(),
    getTopServices(SERVICES_SHOWN),
    // A failed read only hides what it feeds, so the rest of the homepage still renders.
    listAutonomoGateways().catch(failed("gateways", [] as AutonomoApi[])),
    getTrackRecords().catch(failed("track records", null as Records | null)),
  ]);
  const site = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://autonomo.fun").replace(/^https?:\/\//, "").replace(/\/$/, "");
  const burn = burnPercent();
  const base = baseCoverage();
  const payIn = `USDG or ${TOKEN.symbol} on ${TOKEN.chainName}${base === "all" ? ", or USDC on Base" : ""}`;
  const jobs = shop(apis, records);
  const count = jobs.reduce((n, j) => n + j.apis.length, 0);
  const proof = proofItems(records, burn);

  return (
    <>
      <section className="mx-auto max-w-6xl px-4 sm:px-6">
        {thanksBannerOn() && (
          <Link href="/thanks" className="mt-8 inline-flex flex-wrap items-center gap-x-2 gap-y-1 rounded-full border border-accent px-3 py-1 text-sm no-underline hover:bg-surface">
            <span className="font-mono text-xs tracking-wide text-accent uppercase">Thanksgiving</span>
            <span className="text-ink">Thank you to everyone who paid for a call</span>
            <span aria-hidden className="text-accent">→</span>
          </Link>
        )}
        <HomeHero
          api={
            <LaunchHero burn={burn} host={site} paidIn={`Agents pay in ${payIn}.`}>
              <p className="font-mono text-xs tracking-wide text-accent uppercase">The agentic x402 launchpad and directory</p>
              <h1 className="heading page-title mt-4">
                Paste your API. Let <span className="underline decoration-brand decoration-[0.13em] underline-offset-[0.09em]">agents</span> pay.
              </h1>
              <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted">
                Give us the address of an API you already run. You get a paid one back, and AI agents pay your wallet for each
                call. No keys, accounts or invoices.
              </p>
            </LaunchHero>
          }
          agent={<McpHero payIn={payIn} />}
        />
      </section>

      <section aria-label="Proof" className="border-t-4 border-brand bg-surface">
        <ul className="reveal-each mx-auto grid max-w-6xl grid-cols-2 px-4 max-lg:gap-x-6 max-lg:py-5 sm:px-6 md:grid-cols-3 lg:auto-cols-fr lg:grid-flow-col lg:grid-cols-none">
          {proof.map((p) => (
            <li key={p.title} className="flex flex-col py-5 max-md:last:odd:col-span-2 lg:border-l lg:border-line lg:px-6 lg:py-10 lg:first:border-l-0 lg:first:pl-0 lg:last:pr-0">
              <h2 className="heading text-[1.375rem] leading-tight xl:text-2xl">{p.title}</h2>
              <p className="mt-3 text-sm leading-snug text-muted">{p.body}</p>
              {/* At the bottom of the item, so the links in a row sit on one line whatever the text above them. */}
              <p className="mt-auto pt-3">
                <ProofLink href={p.href}>{p.link}</ProofLink>
              </p>
            </li>
          ))}
        </ul>
      </section>

      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <section className="pt-20 sm:pt-28">
          <div className="reveal mb-8 flex items-baseline justify-between gap-4">
            <h2 className="heading text-3xl">Partners</h2>
            <More href="/partners">All partners</More>
          </div>
          <div className="reveal">
            <PartnersGrid />
          </div>
        </section>

        {count > 0 && (
          <section className="pt-20 sm:pt-28">
            <Head title="What does your agent need to know?" more={<More href={AUTONOMO_APIS}>{`All ${count} in the directory`}</More>}>
              {count} APIs ready to pay for, sorted by the job. Pick one to see what comes back.
            </Head>
            <div className="reveal">
              <ApiShop jobs={jobs} host={site} />
            </div>
          </section>
        )}

        <section id="agents" className="scroll-mt-6 pt-20 sm:pt-28">
          <Head title="Two ways in" />
          <div className="reveal-each grid gap-6 lg:grid-cols-2">
            <Way who="You have an API" title="Get paid for it" steps={CREATOR_STEPS}>
              <p className="px-5 text-sm text-muted sm:px-6">
                {burn ? `You keep ${100 - burn}% of every payment. The other ${burn}% is burned, and Autonomo keeps none of it.` : "Payments go straight to your wallet. Autonomo takes no cut."}
              </p>
              <div className="mt-auto flex flex-wrap items-center gap-4 p-5 sm:p-6">
                <Link href="/dashboard" className="btn-brand flex h-10 items-center px-4 text-sm">
                  Launch your API
                </Link>
                <More href="/docs/launch">Read the launch guide</More>
              </div>
            </Way>
            <Way who="You have an agent" title="Let it pay" steps={AGENT_STEPS}>
              <div className="px-5 sm:px-6">
                <Commands commands={COMMANDS} />
              </div>
              <div className="mt-auto flex flex-wrap items-center gap-4 p-5 sm:p-6">
                <Link href="/docs/agents" className="flex h-10 items-center rounded-md border border-line px-4 text-sm hover:border-faint">
                  Agent guide
                </Link>
                <More href="/playground">Try it in the Playground first</More>
              </div>
            </Way>
          </div>
        </section>

        <section id="directory" className="grid gap-10 pt-20 sm:pt-28 lg:grid-cols-[minmax(0,25rem)_minmax(0,1fr)] lg:gap-16">
          <div className="reveal">
            <h2 className="heading section-title">Every x402 API we can find</h2>
            <p className="mt-3 text-muted">Live prices and real usage, far beyond our own APIs.</p>
            <form action="/projects" role="search" className="mt-5 flex">
              <input name="q" type="search" placeholder="Weather, images, Solana data…" aria-label="Search the directory" className="field h-12 flex-1 rounded-r-none border-r-0 text-base" />
              <button className="btn-brand h-12 rounded-l-none px-5 text-sm">Search</button>
            </form>
            <ul className="mt-3 flex flex-wrap gap-2 text-[13px]">
              {["Weather", "Images", "Web search", "Prices"].map((q) => (
                <li key={q}>
                  <Link href={`/projects?q=${encodeURIComponent(q.toLowerCase())}`} prefetch={false} className="block rounded-md border border-line px-2.5 py-1 text-muted hover:border-faint hover:text-ink">
                    {q}
                  </Link>
                </li>
              ))}
            </ul>
            <dl className="mt-8 grid grid-cols-3 gap-4">
              <Stat value={compact(stats.projects)} label="projects" />
              <Stat value={compact(stats.endpoints)} label="paid endpoints" />
              <Stat value={compact(stats.calls30d)} label="paid calls in 30 days" />
            </dl>
          </div>
          <div className="reveal min-w-0">
            <div className="flex flex-wrap justify-between gap-x-4 border-t-2 border-b border-t-ink border-b-line py-2.5 text-[13px] text-muted">
              <span>Services, by how many wallets paid them</span>
              <span>Last 30 days</span>
            </div>
            <ol>
              {services.map((p, i) => (
                <li key={p.slug} className="border-b border-line">
                  <Link href={`/projects/${p.slug}`} className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto_4.5rem] items-center gap-x-3 py-3.5 hover:bg-surface sm:grid-cols-[2rem_minmax(0,1fr)_6rem_6rem]">
                    <span className="heading text-xl text-faint">{i + 1}</span>
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{p.name}</span>
                      {p.description && <span className="block truncate text-[13px] text-muted max-sm:hidden">{p.description}</span>}
                    </span>
                    <span className="text-right font-mono text-sm">
                      {p.minPriceUsd ? formatUsd(p.minPriceUsd) : "—"}
                      <span className="block font-sans text-xs text-faint">from</span>
                    </span>
                    <span className="text-right font-mono text-sm">
                      {p.payers30d.toLocaleString("en")}
                      <span className="block font-sans text-xs text-faint">payers</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ol>
            <div className="mt-4 flex flex-wrap gap-x-6 gap-y-1">
              <More href="/projects">Explore all APIs</More>
              <More href="/projects?sort=new">See the newest</More>
            </div>
          </div>
        </section>
      </div>

      <section className="mt-24 -mb-24 border-t-4 border-brand bg-surface sm:mt-32">
        <div className="reveal-each mx-auto grid max-w-6xl items-center gap-x-16 gap-y-8 px-4 py-16 sm:px-6 sm:py-24 lg:grid-cols-2">
          <div>
            <h2 className="heading section-title">Already have an API? It can earn by the call.</h2>
            <p className="mt-4 text-[17px] text-muted">Paste the address. The rest is three short steps.</p>
          </div>
          <div>
            <LaunchField />
            <p className="mt-4 text-[15px] text-muted">
              Already taking x402 payments?{" "}
              <Link href="/submit" className="border-b-2 border-brand font-medium text-ink">
                Add your project to the directory
              </Link>
            </p>
          </div>
        </div>
      </section>
    </>
  );
}

/** Logs a failed read and has the page rebuilt in a minute, instead of keeping the gap as long as the read is cached. */
function failed<T>(what: string, fallback: T) {
  return async (e: unknown) => {
    console.error(`homepage: ${what} failed`, e);
    await retrySoon();
    return fallback;
  };
}

/** The APIs by job, as the shop window shows them. */
function shop(apis: AutonomoApi[], records: Records | null): ShopJob[] {
  const newSince = Date.now() - NEW_DAYS * 24 * 3600 * 1000;
  return byJob(apis).map(({ job, apis }) => ({
    id: job.id,
    title: job.title,
    about: job.about,
    apis: apis.map((g) => {
      const info = apiInfo(g.slug);
      const example = exampleOf(g.slug);
      const usd = g.acceptUsdg && g.priceUsd ? formatUsd(g.priceUsd) : null;
      const tokens = g.autonomoAmount ? `${Number(g.autonomoAmount).toLocaleString("en")} ${TOKEN.symbol}` : null;
      const liveSince = records?.[g.slug]?.liveSince;
      return {
        slug: g.slug,
        name: g.name.replace(/ \([^)]*\)$/, ""),
        line: info?.line ?? g.description,
        icon: info?.icon ?? MORE_ICON,
        price: usd ?? tokens ?? "—",
        tokens: usd ? tokens : null,
        usage: (GATEWAY_USAGE[g.slug] ?? "").split(" (")[0].split(" or /")[0],
        page: `/projects/${g.projectSlug}`,
        example: example ? JSON.stringify(example, null, 2) : null,
        isNew: liveSince ? Date.parse(liveSince) > newSince : false,
        official: g.owner.toLowerCase() === OFFICIAL_OWNER,
      };
    }),
  }));
}

type Proof = { title: string; body: string; href: string; link: string };

/** What can be checked, each with where to check it. The numbers are live; one that can't be read is left out. */
function proofItems(records: Records | null, burn: number | undefined): Proof[] {
  const official = Object.values(records ?? {}).filter((r) => r.owner.toLowerCase() === OFFICIAL_OWNER);
  const paid = official.reduce((n, r) => n + r.settledCalls, 0);
  const speeds = official.flatMap((r) => (r.medianMs === null ? [] : [r.medianMs])).sort((a, b) => a - b);
  // The middle API's own median, so no single slow or fast API sets it.
  const typical = speeds.length ? (speeds[(speeds.length - 1) >> 1] + speeds[speeds.length >> 1]) / 2 : 0;
  return [
    { title: "Audited", body: "Kann Audits found 5 contract issues: 2 low, 3 informational. 3 are fixed, 2 acknowledged.", href: AUDIT_REPORT, link: "Read the report" },
    ...(paid > 0
      ? [{ title: `${paid.toLocaleString("en")} paid calls`, body: `On Autonomo's own APIs in the last ${TRACK_RECORD_DAYS} days.`, href: "/proof", link: "See the proof" }]
      : []),
    ...(speeds.length >= 3
      ? [{ title: `${(typical / 1000).toFixed(1)} s answers`, body: `The typical time across the ${speeds.length} of our APIs with enough paid calls to measure.`, href: "/proof", link: "Compare them" }]
      : []),
    ...(burn ? [{ title: `${burn}% burned`, body: "Of every paid call. The rate is fixed in the contract.", href: "/burn", link: "Check the receipts" }] : []),
    { title: "Code in public", body: "The site, the contracts and the SDK are on GitHub.", href: GITHUB.href, link: "autonomo-public" },
  ];
}

function ProofLink({ href, children }: { href: string; children: React.ReactNode }) {
  const look = "inline-block border-b border-brand text-sm font-medium";
  return href.startsWith("/") ? (
    <Link href={href} className={look}>
      {children}
    </Link>
  ) : (
    <a href={href} target="_blank" rel="noopener noreferrer" className={look}>
      {children}
    </a>
  );
}

function Head({ title, more, children }: { title: string; more?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="reveal mb-8 flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
      <div>
        <h2 className="heading section-title">{title}</h2>
        {children && <p className="mt-3 max-w-2xl text-muted">{children}</p>}
      </div>
      {more}
    </div>
  );
}

function More({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} prefetch={false} className="shrink-0 text-sm text-muted hover:text-ink">
      {children} →
    </Link>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div>
      <dt className="heading text-3xl leading-none">{value}</dt>
      <dd className="mt-1 text-[13px] text-muted">{label}</dd>
    </div>
  );
}

type WayProps = { who: string; title: string; steps: { title: string; body: string }[]; children: React.ReactNode };

function Way({ who, title, steps, children }: WayProps) {
  return (
    <div className="flex min-w-0 flex-col rounded-lg border border-line bg-surface">
      <div className="px-5 pt-5 sm:px-6 sm:pt-6">
        <p className="font-mono text-xs tracking-wide text-accent uppercase">{who}</p>
        <h3 className="heading mt-2.5 text-3xl leading-none">{title}</h3>
      </div>
      <ol className="px-5 py-4 sm:px-6">
        {steps.map((s, i) => (
          <li key={s.title} className="grid grid-cols-[2rem_minmax(0,1fr)] border-b border-line py-4 last:border-b-0">
            <span className="heading text-2xl leading-none text-accent">{i + 1}</span>
            <span>
              <span className="block text-[17px] leading-tight font-semibold">{s.title}</span>
              <span className="mt-1 block text-[15px] text-muted">{s.body}</span>
            </span>
          </li>
        ))}
      </ol>
      {children}
    </div>
  );
}
