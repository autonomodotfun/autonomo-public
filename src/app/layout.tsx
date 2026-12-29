import type { Metadata } from "next";
import { Barlow, Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import { HolidayRobot } from "@/components/holiday/robot";
import { Logo } from "@/components/logo";
import { PageLink } from "@/components/page-link";
import { RevealFallback } from "@/components/reveal-fallback";
import { SiteFooter } from "@/components/site-footer";
import { type NavItem, SiteNav } from "@/components/site-nav";
import { Snowfall } from "@/components/snowfall";
import { GITHUB } from "@/components/socials";
import "./globals.css";

// Geist for the whole site, Geist Mono for code and labels. Barlow Bold is only the logo's wordmark.
const geist = Geist({ subsets: ["latin"], variable: "--font-geist" });
const geistMono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono" });
const barlow = Barlow({ subsets: ["latin"], weight: ["700"], variable: "--font-barlow" });

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"),
  title: { default: "Autonomo: the agentic x402 marketplace and directory", template: "%s · Autonomo" },
  description:
    "List your API with x402 and let AI agents pay for it per call. Discover thousands of paid endpoints, facilitators and SDKs, with live pricing and usage from facilitator discovery data.",
  twitter: { site: "@useautonomo", creator: "@useautonomo" },
};

/**
 * The header holds only the most important pages, as plain links: no menu opens from it, on any screen. Every other
 * page is listed in the footer (site-footer.tsx), and so is the token's contract address, with a copy button.
 */
const NAV: NavItem[] = [
  { href: "/projects", label: "Explore" },
  { href: "/playground", label: "Playground" },
  { href: "/docs", label: "Docs" },
  { href: "/partners", label: "Partners" },
  { href: "/roadmap", label: "Roadmap" },
  { href: "/token", label: "Token" },
  { href: "/arena", label: "Arena" },
];

/** Pages the robot stays away from, besides its own list. */
const ROBOT_AWAY: string[] = [];

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`dark ${geist.variable} ${geistMono.variable} ${barlow.variable}`}>
      <body className="min-h-dvh font-sans">
        {/* 4.5rem tall from sm, 4rem on a phone: what sticks to the top of a page starts below it (top-24), and so do
            links to a section (globals.css). Below lg the links sit under it (two rows on a phone) and scroll away with
            the page, so the part that sticks stays this height. */}
        <header className="sticky top-0 z-40 border-b border-line bg-bg/90 backdrop-blur-md">
          <div className="mx-auto flex h-16 max-w-6xl items-center gap-2 px-4 sm:h-18 sm:px-6">
            <Link href="/" className="mr-2 flex shrink-0 items-center lg:mr-5" aria-label="Autonomo home">
              <Logo className="h-6 w-auto lg:h-7" />
            </Link>
            <SiteNav links={NAV} className="hidden items-center text-[15px] lg:flex" itemClassName="h-10 px-2.5" />
            <div className="ml-auto flex items-center gap-2">
              <a
                href={GITHUB.href}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Autonomo on GitHub (${GITHUB.handle})`}
                title={`GitHub: ${GITHUB.handle}`}
                className="grid h-9 w-9 place-items-center rounded-md text-muted hover:bg-ink/5 hover:text-ink"
              >
                <svg viewBox="0 0 24 24" className="h-[19px] w-[19px]" fill="currentColor" aria-hidden="true">
                  <path d={GITHUB.path} />
                </svg>
              </a>
              <PageLink href="/dashboard" className="btn-brand flex h-9 items-center px-3 text-sm whitespace-nowrap sm:px-4">
                <span className="sm:hidden">List API</span>
                <span className="hidden sm:inline">List your API</span>
              </PageLink>
            </div>
          </div>
        </header>
        <SiteNav
          links={NAV}
          className="mx-auto flex max-w-6xl flex-wrap justify-center border-b border-line px-2 py-1 text-[13px] sm:flex-nowrap sm:justify-start sm:gap-1 sm:px-4 sm:py-0 sm:text-sm lg:hidden"
          itemClassName="h-10 w-1/4 justify-center px-1 sm:h-11 sm:w-auto sm:shrink-0 sm:px-3"
        />
        <main>{children}</main>
        <SiteFooter />
        <RevealFallback />
        <Snowfall />
        <HolidayRobot away={ROBOT_AWAY} />
      </body>
    </html>
  );
}
