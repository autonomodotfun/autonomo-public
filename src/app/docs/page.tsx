import type { Metadata } from "next";
import Link from "next/link";
import { compact } from "@/components/project-row";
import { TOKEN } from "@/lib/constants";
import { getStats } from "@/lib/directory/queries";
import { group, type NavItem } from "./nav";
import { Code } from "./ui";

export const metadata: Metadata = {
  title: "Docs",
  description:
    "Autonomo's docs: make a first paid call, build an agent that finds and pays for APIs, launch an API that agents pay for per call, and how $AUTONOMO, the burn and Verified work.",
};

const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "https://autonomo.fun";
const TRY = "npx autonomo-sdk risk 0x86b57bcb9d249cf096cf8e21426c9dc9cafdec49 --dry-run";
const CHECK = `curl -i ${SITE}/x/your-api/`;

// The docs have two kinds of reader, so the home is two doors: one for someone building an agent, one for someone
// with an API. The side menu follows the same split (nav.ts), and the reference both use is one line below.
export default async function DocsPage() {
  const stats = await getStats();
  // The Overview is the agents' door's second link, so its chips start at the tools.
  const tools = [...group("Build an agent").filter((i) => i.href !== "/docs/agents"), ...group("Frameworks")];

  return (
    <article data-wide className="min-w-0">
      <p className="font-mono text-xs tracking-wide text-accent uppercase">Docs</p>
      <h1 className="heading mt-2 text-4xl sm:text-5xl">Two ways in. Pick yours.</h1>
      <div className="docs-body mt-6 space-y-6">
        <div className="max-w-3xl space-y-3">
          <p>
            Autonomo is the agentic x402 launchpad for APIs. Agents find an API here and pay for each call from their
            own wallet, in USDG or {TOKEN.symbol} on {TOKEN.chainName} or USDC on Base, with no API keys, accounts or
            invoices. Creators put a price on an API and get paid per call.
          </p>
          {/* data-live: numbers that change all the time stay out of the docs agent's copy (src/lib/docs/docs-text.ts). */}
          <p data-live className="text-sm text-muted">
            The directory tracks {compact(stats.projects)} x402 projects and {compact(stats.endpoints)} paid endpoints,
            which handled {compact(stats.calls30d)} paid calls in the last 30 days.
          </p>
          {/* A plain form, so it works before the page's scripts load. The search page searches the words; asking the
              agent stays the visitor's choice there. */}
          <form action="/docs/search" role="search" className="flex gap-2 rounded-lg border border-line bg-surface p-1.5">
            <input
              name="q"
              maxLength={500}
              placeholder="Search the docs, or ask a question"
              className="min-h-11 min-w-0 flex-1 bg-transparent px-3 text-base outline-none placeholder:text-muted"
              aria-label="Search the docs"
            />
            <button className="btn-brand min-h-11 px-5">Search</button>
          </form>
        </div>

        <div className="grid gap-5 md:grid-cols-2">
          <Door
            main
            eyebrow="For agent builders"
            title="My agent pays for APIs"
            steps={["Try a call for free, with no wallet", "Give your agent a small wallet of its own", "Pay for a call, inside your own limits"]}
            cta={{ href: "/docs/quickstart", label: "Open the quickstart" }}
            alt={{ href: "/docs/agents", label: "or see every way to build" }}
            chips={tools}
          >
            <Code code={TRY} lang="Step 1: see what a risk check would cost" />
          </Door>
          <Door
            eyebrow="For API creators"
            title="Agents pay for my API"
            steps={["Put a gateway in front of your API, with no code", "Set a price for each call", "Get paid per call, to your wallet or a Safe"]}
            cta={{ href: "/docs/launch", label: "Launch from the dashboard" }}
            alt={{ href: "/docs/self-hosted", label: "or run x402 yourself" }}
            chips={group("Launch an API")}
          >
            <Code code={CHECK} lang="Once it's live, it answers 402 with your price" />
          </Door>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-xl border border-line px-5 py-4">
          <p className="text-muted">
            Just curious? Ask the Agent Playground a question and watch an agent pay for the answer. No wallet needed.
          </p>
          <Link href="/playground" className="font-medium whitespace-nowrap">
            Open the Playground →
          </Link>
        </div>

        <nav aria-label="Reference" className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <span className="text-muted">Reference:</span>
          {group("Reference").map((i) => (
            <Link key={i.href} href={i.href}>
              {i.label}
            </Link>
          ))}
          <Link href="/roadmap">Roadmap</Link>
        </nav>
      </div>
    </article>
  );
}

type To = { href: string; label: string };

/** One of the home's two doors: who it is for, the three steps, a line to try, where to start and that side's guides. */
function Door({
  main = false,
  eyebrow,
  title,
  steps,
  cta,
  alt,
  chips,
  children,
}: {
  main?: boolean;
  eyebrow: string;
  title: string;
  steps: string[];
  cta: To;
  alt: To;
  chips: NavItem[];
  children: React.ReactNode;
}) {
  return (
    <section className={`flex min-w-0 flex-col gap-4 rounded-xl border p-5 sm:p-6 ${main ? "border-accent" : "border-line"}`}>
      <p className="font-mono text-xs tracking-wide text-accent uppercase">{eyebrow}</p>
      <h2 className="heading text-3xl leading-none">{title}</h2>
      <ol className="space-y-2 text-[15px] text-muted">
        {steps.map((step, i) => (
          <li key={step} className="flex gap-3">
            <span className="pt-0.5 font-mono text-xs text-accent">{String(i + 1).padStart(2, "0")}</span>
            <span>{step}</span>
          </li>
        ))}
      </ol>
      {children}
      <div className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-2 pt-1">
        <Link
          href={cta.href}
          className={`no-underline px-4 py-3 text-sm ${main ? "btn-brand" : "rounded-md border border-ink font-semibold tracking-wide text-ink uppercase hover:bg-surface"}`}
        >
          {cta.label}
        </Link>
        <Link href={alt.href} className="text-sm text-muted">
          {alt.label}
        </Link>
      </div>
      <ul className="flex flex-wrap gap-2 text-[13px]">
        {chips.map((chip) => (
          <li key={chip.href}>
            <Link href={chip.href} title={chip.about} className="no-underline block rounded-full border border-line px-3 py-1.5 text-muted hover:border-ink hover:text-ink">
              {chip.label}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
