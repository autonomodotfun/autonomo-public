import type { Metadata } from "next";
import { Barlow, Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import { bondEnabled } from "@/lib/trust/bond";
import { burnFactory } from "@/lib/payments/burn";
import { rewardsEnabled } from "@/lib/rewards/rewards";
import { JOBS } from "@/lib/directory/api-jobs";
import { TOKEN } from "@/lib/constants";
import { Logo } from "@/components/logo";
import { SiteFooter } from "@/components/site-footer";
import { MobileMenu, type NavGroup, type NavItem, SiteNav } from "@/components/site-nav";
import { GITHUB } from "@/components/socials";
import { TokenChip } from "@/components/token-chip";
import "./globals.css";

// Geist for the whole site, Geist Mono for code and labels. Barlow Bold is only the logo's wordmark.
const geist = Geist({ subsets: ["latin"], variable: "--font-geist" });
const geistMono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono" });
const barlow = Barlow({ subsets: ["latin"], weight: ["700"], variable: "--font-barlow" });

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"),
  title: { default: "Autonomo: the agentic x402 launchpad and directory", template: "%s · Autonomo" },
  description:
    "Launch your API with x402 and let AI agents pay for it per call. Discover thousands of paid endpoints, facilitators and SDKs, with live pricing and usage from facilitator discovery data.",
  twitter: { site: "@useautonomo", creator: "@useautonomo" },
};

/** The header's menus. Burn, Bond and Rewards show only while they are switched on, as in the footer. */
function menus(): NavGroup[] {
  return [
    {
      label: "APIs",
      items: [
        { href: "/projects", label: "Explore", about: "The whole x402 directory" },
        { href: "/playground", label: "Playground", about: "Ask an agent that pays for its answers" },
        { href: "/numbers", label: "Numbers", about: "Paid calls, payers and speed" },
        { href: "/scorecard", label: "Scorecard", about: "What prices did after each light" },
        { href: "/arena", label: "Agent Arena", about: "Dec 7 to 13: holders' desks compete" },
      ],
      side: { title: "On Autonomo, by job", items: JOBS.map((j) => ({ href: `/#job-${j.id}`, label: j.title, plain: true })) },
    },
    {
      label: "Build",
      items: [
        { href: "/docs/launch", label: "Launch guide", about: "From your API to a paid address" },
        { href: "/docs/agents", label: "Connect your agent", about: "Claude, Codex, Cursor or the SDK" },
        { href: "/docs", label: "Docs", about: "Guides, and an agent that answers from them" },
        { href: "/api-docs", label: "API reference", about: "Free JSON API for finding x402 APIs" },
        { href: "/roadmap", label: "Roadmap", about: "What shipped and what's next" },
        { href: GITHUB.href, label: "Code on GitHub", about: GITHUB.handle },
      ],
    },
    {
      label: "Token",
      token: true,
      items: [
        ...(burnFactory() ? [{ href: "/burn", label: "Burn", about: `Every ${TOKEN.symbol} burn from paid calls` }] : []),
        ...(bondEnabled() ? [{ href: "/bond", label: "Bond", about: `${TOKEN.symbol} that API creators lock as a bond` }] : []),
        ...(rewardsEnabled() ? [{ href: "/rewards", label: "Rewards", about: `${TOKEN.symbol} handed out for real usage` }] : []),
      ],
    },
  ];
}

const LINKS: NavItem[] = [{ href: "/partners", label: "Partners" }];

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const groups = menus();
  return (
    <html lang="en" className={`dark ${geist.variable} ${geistMono.variable} ${barlow.variable}`}>
      <body className="min-h-dvh font-sans">
        {/* 4.5rem tall from sm, 4rem on a phone: what sticks to the top of a page starts below it (top-24), and so do
            links to a section (globals.css). */}
        <header className="sticky top-0 z-40 border-b border-line bg-bg">
          <div className="mx-auto flex h-16 max-w-6xl items-center gap-2 px-4 sm:h-18 sm:px-6">
            <Link href="/" className="mr-2 flex shrink-0 items-center" aria-label="Autonomo home">
              <Logo className="h-6 w-auto lg:h-7" />
            </Link>
            <SiteNav groups={groups} links={LINKS} />
            <Link href="/projects" aria-label="Search the directory" title="Search the directory" className="ml-auto hidden h-10 w-10 place-items-center rounded-md text-muted hover:bg-ink/5 hover:text-ink md:grid">
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                <path d="M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM15.5 15.5 20 20" />
              </svg>
            </Link>
            <TokenChip className="hidden h-9 xl:flex" />
            <a
              href={GITHUB.href}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Autonomo on GitHub (${GITHUB.handle})`}
              title={`GitHub: ${GITHUB.handle}`}
              className="flex h-10 items-center gap-2 rounded-md px-2.5 text-sm font-medium hover:bg-ink/5 max-md:ml-auto max-[22rem]:hidden"
            >
              <svg viewBox="0 0 24 24" className="h-[19px] w-[19px]" fill="currentColor" aria-hidden="true">
                <path d={GITHUB.path} />
              </svg>
              <span className="hidden lg:inline">GitHub</span>
            </a>
            <Link href="/dashboard" className="btn-brand flex h-9 items-center px-3 text-sm whitespace-nowrap max-[22rem]:ml-auto lg:px-4">
              <span className="lg:hidden">Launch</span>
              <span className="hidden lg:inline">Launch your API</span>
            </Link>
            <MobileMenu groups={groups} links={LINKS} />
          </div>
        </header>
        <main>{children}</main>
        <SiteFooter />
      </body>
    </html>
  );
}
