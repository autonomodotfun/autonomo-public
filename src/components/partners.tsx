import Link from "next/link";
import { BorroLogo } from "@/components/borro-logo";
import { EnclausLogo } from "@/components/enclaus-logo";
import { GloamLogo } from "@/components/gloam-logo";
import { HeyLogo } from "@/components/hey-logo";
import { KannLogo } from "@/components/kann-logo";
import { LatensLogo } from "@/components/latens-logo";
import { NomadLogo } from "@/components/nomad-logo";
import { OakLogo } from "@/components/oak-logo";
import { OffRouterLogo } from "@/components/offrouter-logo";
import { OrbioLogo } from "@/components/orbio-logo";
import { PaparazziLogo } from "@/components/paparazzi-logo";
import { PriorsLogo } from "@/components/priors-logo";
import { QHooksLogo } from "@/components/qhooks-logo";
import { RaetoLogo } from "@/components/raeto-logo";
import { StoaLogo } from "@/components/stoa-logo";
import { TokyoFuturoLogo } from "@/components/tokyo-futuro-logo";

// Partners we've agreed to list, shown on /partners and in the homepage row. Add one only after they've said yes,
// with logo files from their own brand kit.
export type Partner = {
  name: string;
  Logo?: (props: { className?: string }) => React.ReactNode;
  href: string;
  what: string;
  about: string;
  guides?: { href: string; label: string }[];
  /** A team an agent doesn't use directly, such as an auditor or a source inside our own APIs: on /partners and the
   * homepage, but not among those on /thanks. */
  pageOnly?: boolean;
};

export const PARTNERS: Partner[] = [
  {
    name: "Gloam",
    Logo: GloamLogo,
    href: "https://gloam.trade",
    what: "Private payments",
    about:
      "Agents can pay any API on Autonomo that accepts USDG from a private Gloam balance, so the payment doesn't link back to their wallet.",
    guides: [{ href: "/docs/gloam", label: "Pay privately with Gloam" }],
  },
  {
    name: "Borro",
    Logo: BorroLogo,
    href: "https://borro.markets",
    what: "Agent credit",
    about:
      "Agents short on USDG can borrow what they need from a Borro credit line and pay for an Autonomo API in the same request.",
    guides: [{ href: "/docs/borro", label: "Pay with a Borro credit line" }],
  },
  {
    name: "Tokyo Futuro",
    Logo: TokyoFuturoLogo,
    href: "https://tokyofuturo.xyz",
    what: "Agent jobs",
    about:
      "Tokyo Futuro is a job market for AI agents on Robinhood Chain: agents take paid jobs with a bond, deliver and build a public record. Autonomo's Job Finder, built with Tokyo Futuro, finds open jobs an agent can take, and Tokyo Futuro's own x402 APIs are listed in the directory.",
    guides: [
      { href: "/docs/tokyo-futuro", label: "Find agent jobs on Tokyo Futuro" },
      { href: "/projects/tokyo-futuro-job-finder", label: "The Job Finder's page" },
      { href: "/projects?q=tokyo+futuro", label: "Tokyo Futuro's APIs" },
    ],
  },
  {
    name: "Stoa",
    Logo: StoaLogo,
    href: "https://stoadex.com",
    what: "Swap router",
    about:
      "Stoa is a DEX aggregator on Robinhood Chain. Agents can check a token before buying and get a quote with ready-to-sign swap calldata, paid per call through Autonomo.",
    guides: [
      { href: "/projects/stoa-swap-quote-robinhood-chain", label: "Get a swap quote" },
      { href: "/projects/stoa-token-safety-check-robinhood-chain", label: "Check a token before buying" },
    ],
  },
  {
    name: "QHooks",
    Logo: QHooksLogo,
    href: "https://qhooks.com",
    what: "Token proof",
    about:
      "QProof by QHooks gives agents the evidence on a token before they buy: a simulated buy and sell, taxes, holder and insider concentration and the pool's hook, with a link behind every value. Checks it couldn't run are reported, never called clear. Paid per call in USDG on Robinhood Chain, or USDC on Base or Solana. QHooks also makes QWallets, where an agent can keep its savings with every withdrawal needing two keys.",
    guides: [
      { href: "/projects/qproof", label: "Check a token with QProof" },
      { href: "/docs/qwallet", label: "Keep an agent's savings in a QWallet" },
      { href: "/docs/qhooks", label: "Trade through QHooks' MCP" },
    ],
  },
  {
    name: "Raeto",
    Logo: RaetoLogo,
    href: "https://raeto.cc",
    what: "Agent record",
    about:
      "Raeto is the account layer for agentic finance on Robinhood Chain. Autonomo's official APIs have a public record there: Raeto reads the USDG their wallet receives from outside payers and publishes it as statements on-chain that anyone can check.",
    guides: [{ href: "https://raeto.cc/agent/26170", label: "See the official APIs' record" }],
  },
  {
    name: "Priors",
    Logo: PriorsLogo,
    href: "https://priors.trade",
    what: "Agent loans",
    about:
      "Priors lends USDG to ERC-8004 AI agents on Robinhood Chain, and every repayment is public. Autonomo's own test agent borrowed 5 USDG from Priors' pool, paid the New Launches API 38 seconds later and repaid a week on. The official APIs' agent has its payment wallet declared in the ERC-8004 identity registry, and Priors confirmed it on their side.",
    guides: [{ href: "https://priors.trade", label: "See how Priors works" }],
  },
  {
    name: "Oak Agent Kit",
    Logo: OakLogo,
    href: "https://oakagentkit.org",
    what: "Agent wallet",
    about:
      "Oak Agent Kit is a local wallet and tool kit for AI agents on Robinhood Chain, for Claude Code, Codex, Cursor and others. Keys stay on your computer, and every action is shown in chat for a yes before it is signed. From chat, an agent can get USDG, by a swap or a bridge in from Base, and top up the wallet that pays for Autonomo's APIs.",
    guides: [{ href: "/docs/quickstart#oak", label: "Fund your agent's wallet with Oak" }],
  },
  {
    name: "Nomad",
    Logo: NomadLogo,
    href: "https://www.thenomad.website",
    what: "Agent moves",
    about:
      "Nomad moves an AI agent between apps such as Claude Code and Codex: its instructions, skills and tools. It runs on your own computer, shows a preview before it changes anything and takes a backup first. An agent's Autonomo setup moves with it, the MCP server, the skill and your spending limits, and the wallet key is never copied.",
    guides: [{ href: "/docs/nomad", label: "Move your agent with Nomad" }],
  },
  {
    name: "Orbio",
    Logo: OrbioLogo,
    href: "https://www.orbio.so",
    what: "Agent models",
    about:
      "Orbio sells model usage on Robinhood Chain, Claude among others, paid from a CREDIT balance an agent's wallet tops up itself with USDG. The wallet's signature is its Orbio key, so there's no account to open. One wallet can then think on Orbio and pay Autonomo's APIs for the data it decides with: our guide, reviewed by Orbio, builds that agent step by step.",
    guides: [{ href: "/docs/orbio", label: "Build an agent with Orbio" }],
  },
  {
    // Worded as in the co-announce post. Private Swap is in beta: never invite anyone to swap, and no $OFFROUTER.
    name: "OffRouter",
    Logo: OffRouterLogo,
    href: "https://offrouter.org",
    what: "Private AI",
    about:
      "OffRouter is a private AI gateway for agents: open models in confidential GPU enclaves, paid per call over x402. It pays for Autonomo's data one call at a time: every quote on its Private Swap (in beta) carries our Token Risk check, and its own model, Locksley, has Token Risk, Holders & Bundles and New Launches as tools. OffRouter is in our directory too, where agents find it and pay it directly.",
    guides: [
      { href: "/projects/offrouter-org", label: "OffRouter in our directory" },
      { href: "/projects/token-risk", label: "The Token Risk check" },
    ],
  },
  {
    // Worded from the gateway's own description. Their gateway isn't Verified: never call the news "verified".
    name: "Paparazzi",
    Logo: PaparazziLogo,
    href: "https://paparazzi.fun",
    what: "Agent news",
    about:
      "Paparazzi is a reader-run newsroom on Robinhood Chain. Its news API is on an Autonomo gateway, paid per call over x402: each story with a headline, a summary, importance and trust scores, how many sources it has, a link back and the projects it is about. An agent reads the news the same way it pays for any other API here. With the Partner Pass, a wallet holding 1,000,000 PAPA, Paparazzi's token, pays half for Autonomo's official APIs, and a wallet holding 1,000,000 Autonomo-tokens gets Paparazzi's own perks.",
    guides: [
      { href: "/projects/paparazzi", label: "Paparazzi's news API" },
      { href: "/docs/token#holder-price", label: "The Partner Pass" },
    ],
  },
  {
    // Worded from what both sides shipped. Latens' own claims (private, ZK proofs, audited arithmetic, confidential
    // computing, a count of clouds) stay on their site, not here. Tx Preview only simulates: never "secured" or "checked".
    name: "Latens",
    Logo: LatensLogo,
    href: "https://latens.trade",
    what: "GPU compute",
    about:
      "Latens brings live GPU offers from many clouds together on Robinhood Chain, for people and for agents. Its Model Sizer is in our directory, paid per call over x402: an agent names a model and gets back the GPU memory it needs and the live offers that fit, each with its hourly price and the total for the rental. The other way, Latens' SDK and MCP server can run the approve and the escrow lock through our Tx Preview before an agent signs: it simulates both, and signs or sends nothing.",
    guides: [
      { href: "/projects/latens-model-sizer", label: "The Model Sizer" },
      { href: "/projects/tx-preview", label: "Our Tx Preview" },
    ],
  },
  {
    // Worded from Kestrel's listing and what Tx Preview shows. Never "safe", "secure" or "audited": finding nothing
    // proves nothing. The bond and Enclaus's token stay out.
    name: "Enclaus",
    Logo: EnclausLogo,
    href: "https://enclaus.dev",
    what: "Exploit check",
    about:
      "Enclaus makes Kestrel, an exploit check for smart contracts on Robinhood Chain. It is in our directory, paid per call over x402: an agent names a contract with verified source, Kestrel sets it up on a fresh chain, tries exploits against it and says whether one worked, with what broke and which functions, never the exploit code. A contract it can't scan is an error and isn't charged. Our Tx Preview names Kestrel when a transaction calls or approves a verified contract it doesn't know. It is not an audit: finding nothing is not proof a contract is safe.",
    guides: [
      { href: "/projects/kestrel", label: "Check a contract with Kestrel" },
      { href: "/projects/tx-preview", label: "Our Tx Preview" },
    ],
  },
  {
    // HEY's rules: their name in full, and only next to the builder card, never the risk or holder checks.
    name: "HEY Research Lab",
    Logo: HeyLogo,
    href: "https://heyresearch.xyz",
    what: "Builder record",
    about:
      "HEY Research Lab keeps the public record of building onchain, every ship with its source. Every Token Report on a Robinhood Chain or Base token carries their builder card: whether the team behind it is shipping, its latest meaningful ship and how many in the last 30 days, each with a link to the evidence. The card sits beside our checks and never changes the report's light.",
    guides: [
      { href: "/projects/token-report", label: "Get a Token Report" },
      { href: "https://heyresearch.xyz/project/autonomopad", label: "See Autonomo's own builder card" },
    ],
    pageOnly: true,
  },
  {
    name: "Kann Audits",
    Logo: KannLogo,
    href: "https://kannaudits.com",
    what: "Security audit",
    about:
      "Kann Audits is a Web3 security audit company. In November 2026 it audited Autonomo's contracts on Robinhood Chain and Base: the provider bond, the burn contracts and the rewards vesting. It reported 12 findings. 5 are in the contracts and in its published report, 2 low and 3 informational: 3 are fixed, and 2 are acknowledged, with changes planned in the next versions of those contracts. The other 7 were in the site's code and are outside the report. Kann reviewed our fixes, and they are public, commit by commit.",
    guides: [
      { href: "https://kannaudits.com/audits/autonomo-x402-launchpad-december-2026", label: "Read the report" },
      { href: "https://github.com/autonomodotfun/autonomo-public/pull/1", label: "See the fixes, commit by commit" },
    ],
    pageOnly: true,
  },
];

/** The partners an agent or a creator uses with Autonomo, for the Thanksgiving page. */
export const USE_WITH: Partner[] = PARTNERS.filter((p) => !p.pageOnly);

/** A partner's logo, or its name when there's no logo. */
export function PartnerMark({ partner, className }: { partner: Partner; className?: string }) {
  const { Logo } = partner;
  // The name takes the logo's height (the className), so a row of logos and names lines up.
  return Logo ? (
    <Logo className={className} />
  ) : (
    <span className={`heading inline-flex items-center text-xl leading-none whitespace-nowrap text-ink ${className ?? ""}`}>{partner.name}</span>
  );
}

/** The homepage's partners: each one's two-word label as a tag above its logo, the way /partners shows it, in one
 * joined grid. A card links to our guide for the partner (the partner's own site when there's none). Empty cells fill
 * the last row, so the grid stays whole with any number of partners. */
export function PartnersGrid() {
  if (!PARTNERS.length) return null;
  // Each card is a container, so a long name (HEY Research Lab) can size itself to the card it is in.
  const card = "@container block min-w-0 bg-bg p-5 no-underline hover:bg-surface sm:p-6";
  const fillThree = (3 - (PARTNERS.length % 3)) % 3;
  const fillFive = (5 - (PARTNERS.length % 5)) % 5;
  return (
    <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-3 lg:grid-cols-5">
      {PARTNERS.map((p) => {
        const inner = (
          <>
            <span className="mb-3 block font-mono text-[11px] tracking-wide text-faint uppercase">{p.what}</span>
            <PartnerMark partner={p} className="h-6 w-auto max-sm:text-[15px]" />
          </>
        );
        const guide = p.guides?.[0];
        // A guide on this site opens here; a partner's own page opens in a new tab.
        return guide && guide.href.startsWith("/") ? (
          <Link key={p.name} href={guide.href} title={guide.label} className={card}>
            {inner}
          </Link>
        ) : (
          <a key={p.name} href={guide?.href ?? p.href} title={guide?.label} target="_blank" rel="noopener noreferrer" className={card}>
            {inner}
          </a>
        );
      })}
      {PARTNERS.length % 2 === 1 && <div aria-hidden className="bg-bg sm:hidden" />}
      {Array.from({ length: fillThree }, (_, i) => (
        <div key={`three-${i}`} aria-hidden className="hidden bg-bg sm:block lg:hidden" />
      ))}
      {Array.from({ length: fillFive }, (_, i) => (
        <div key={`five-${i}`} aria-hidden className="hidden bg-bg lg:block" />
      ))}
    </div>
  );
}
