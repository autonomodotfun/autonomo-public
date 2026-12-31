import Link from "next/link";
import { connectOn } from "@/lib/connect/http";
import { bondEnabled } from "@/lib/trust/bond";
import { burnFactory } from "@/lib/payments/burn";
import { holderPriceEnabled } from "@/lib/payments/holder-rules";
import { rewardsEnabled } from "@/lib/rewards/rewards";
import { passHome } from "@/lib/private/pass-chain";
import { quotaEnabled } from "@/lib/quota/quota-rules";
import { allowanceEnv } from "@/lib/mcp/allowance-rules";
import { ALLOWANCE_PAGE } from "@/lib/mcp/hosted-info";
import { TOKEN } from "@/lib/constants";
import { CopyButton } from "@/components/copy-button";
import { Logo } from "@/components/logo";
import { PageLink } from "@/components/page-link";
import { GITHUB, SOCIALS, Socials } from "@/components/socials";

// The footer on every page: the brand with the social icons, then every page of the site in columns grouped by what
// people come for (the header only links the most important ones), and a bottom row with the token's contract address
// and where the directory's data comes from. Pages that can be switched off show only while they are on.

// `file` is a plain file of the site (llms.txt, openapi.json): an ordinary link, since there is no page to load.
type FooterLink = { label: string; href: string; external?: boolean; file?: boolean };

function columns(): { title: string; links: FooterLink[] }[] {
  return [
    {
      title: "APIs",
      links: [
        { label: "Explore", href: "/projects" },
        { label: "Playground", href: "/playground" },
        ...(passHome() ? [{ label: "Private calls", href: "/private" }] : []),
        { label: "Proof", href: "/proof" },
        { label: "Numbers", href: "/numbers" },
        { label: "Scorecard", href: "/scorecard" },
        { label: "Official APIs", href: "/docs/official-apis" },
        { label: "The directory", href: "/docs/directory" },
      ],
    },
    {
      title: "List your API",
      links: [
        { label: "Dashboard", href: "/dashboard" },
        { label: "Listing guide", href: "/docs/launch" },
        { label: "Get paid at a Safe", href: "/docs/safe" },
        { label: "Run x402 yourself", href: "/docs/self-hosted" },
        { label: "Add a project", href: "/submit" },
        { label: "API reference", href: "/api-docs" },
      ],
    },
    {
      title: "Build an agent",
      links: [
        { label: "Connect your agent", href: "/docs/agents" },
        ...(connectOn() ? [{ label: "Add to your AI app", href: "/connect" }] : []),
        { label: "Quickstart", href: "/docs/quickstart" },
        { label: "How x402 works", href: "/docs/x402" },
        { label: "SDK", href: "/docs/sdk" },
        { label: "CLI", href: "/docs/cli" },
        { label: "Plain HTTP", href: "/docs/http" },
        { label: "Router", href: "/docs/router" },
        { label: "Hosted MCP", href: "/docs/mcp-hosted" },
        ...(allowanceEnv().on ? [{ label: "Agent keys", href: ALLOWANCE_PAGE }] : []),
        { label: "llms.txt", href: "/llms.txt", file: true },
        { label: "openapi.json", href: "/openapi.json", file: true },
      ],
    },
    {
      title: "Integrations",
      links: [
        { label: "LangChain", href: "/docs/langchain" },
        { label: "elizaOS", href: "/docs/eliza" },
        { label: "Gloam", href: "/docs/gloam" },
        { label: "Borro", href: "/docs/borro" },
        { label: "QWallet", href: "/docs/qwallet" },
        { label: "Tokyo Futuro", href: "/docs/tokyo-futuro" },
        { label: "Nomad", href: "/docs/nomad" },
        { label: "QHooks", href: "/docs/qhooks" },
        { label: "Orbio", href: "/docs/orbio" },
      ],
    },
    {
      title: "Token",
      links: [
        { label: "Uses and buybacks", href: "/token" },
        { label: "How it works", href: "/docs/token" },
        ...(holderPriceEnabled() ? [{ label: "Holder price", href: "/docs/token#holder-price" }] : []),
        ...(quotaEnabled() ? [{ label: "Holder calls", href: "/quota" }] : []),
        ...(burnFactory() ? [{ label: "Burn", href: "/burn" }] : []),
        ...(bondEnabled() ? [{ label: "Bond", href: "/bond" }] : []),
        ...(rewardsEnabled() ? [{ label: "Rewards", href: "/rewards" }] : []),
        { label: "Agent Arena", href: "/arena" },
      ],
    },
    {
      title: "Autonomo",
      links: [
        { label: "Docs", href: "/docs" },
        { label: "Ask the docs", href: "/docs/search" },
        { label: "FAQ", href: "/docs/faq" },
        { label: "Partners", href: "/partners" },
        { label: "Roadmap", href: "/roadmap" },
        { label: "Thank you", href: "/thanks" },
        ...[GITHUB, ...SOCIALS].map((s) => ({ label: s.label, href: s.href, external: true })),
      ],
    },
  ];
}

export function SiteFooter() {
  return (
    <footer className="mt-24 border-t border-line text-sm">
      <div className="mx-auto max-w-6xl px-4 pt-10 pb-8 sm:px-6">
        <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
          <div>
            <Link href="/" aria-label="Autonomo home" className="inline-block">
              <Logo className="h-6 w-auto" />
            </Link>
            <p className="mt-3 max-w-sm text-muted">Paid APIs for AI agents. List your API, set a price per call, and agents pay as they go.</p>
          </div>
          <Socials className="-ml-1.5 sm:ml-0" />
        </div>
        <div className="mt-10 grid grid-cols-2 gap-x-6 gap-y-9 sm:grid-cols-3 lg:grid-cols-6">
          {columns().map((c) => (
            <nav key={c.title} aria-label={c.title}>
              <h2 className="font-mono text-xs tracking-wide text-faint uppercase">{c.title}</h2>
              <ul className="mt-3 space-y-2">
                {c.links.map((l) => (
                  <li key={l.href}>
                    {l.external ? (
                      <a href={l.href} target="_blank" rel="noopener noreferrer" className="text-muted hover:text-ink">
                        {l.label}
                      </a>
                    ) : l.file ? (
                      <a href={l.href} className="text-muted hover:text-ink">
                        {l.label}
                      </a>
                    ) : (
                      <PageLink href={l.href} className="text-muted hover:text-ink">
                        {l.label}
                      </PageLink>
                    )}
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
      </div>
      <div className="border-t border-line">
        <div className="mx-auto flex max-w-6xl flex-col gap-2 px-4 py-5 text-xs text-muted sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono">
            <span className="text-ink">{TOKEN.symbol} CA</span>
            <a href={`${TOKEN.explorer}/token/${TOKEN.address}`} className="break-all hover:text-ink">
              {TOKEN.address}
            </a>
            <CopyButton
              text={TOKEN.address}
              label={`Copy ${TOKEN.symbol} contract address`}
              className="rounded-sm border border-line px-1.5 py-0.5 uppercase hover:text-ink"
            />
          </p>
          <p>Directory data comes from the Coinbase CDP and PayAI discovery endpoints.</p>
        </div>
      </div>
    </footer>
  );
}
