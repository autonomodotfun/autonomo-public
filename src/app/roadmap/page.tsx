import type { Metadata } from "next";
import { ALLOWANCE_AUDIT_REPORT, AUDIT_REPORT } from "@/lib/constants";
import { bondEnabled } from "@/lib/trust/bond";
import { PageHead } from "@/components/page-head";

export const metadata: Metadata = {
  title: "Roadmap",
  description: "What Autonomo has shipped, what comes next, and what comes later for x402 APIs, agents and $AUTONOMO.",
};

// The roadmap. Move items between stages as they ship: "live" items are things anyone can use today.
// The provider bond moves itself: it is under "Coming next" until its contract is set (PROVIDER_BOND), then under Token.

const BOND: { title: string; note: string } = {
  title: "Provider bond",
  note: "Creators lock $AUTONOMO and show as Bonded. If their API takes payments and doesn't deliver, part of the bond refunds the agent and the rest is burned",
};

/** `links` are the proof behind an item, shown after its note. */
type Item = { title: string; note?: string; links?: { href: string; label: string }[] };
type Group = { name: string; items: Item[] };
type Stage = { name: string; status: "live" | "next" | "later"; groups?: Group[]; items?: Item[] };

const ROADMAP: Stage[] = [
  {
    name: "Shipped",
    status: "live",
    groups: [
      {
        name: "Marketplace",
        items: [
          { title: "x402 API directory", note: "9,000+ projects, with live prices, usage, logos and paid endpoints" },
          { title: "Free discovery API", note: "No key needed" },
          {
            title: "Listing flow for paid APIs",
            note: "Paste an address, and an AI fills in the listing and asks your API one real question. You can also list several at once",
          },
          {
            title: "31 official APIs",
            note: "Including Token Report, Risk Checker, Trade Check, Trader Profile, Wallet Check and Stock Company",
          },
          {
            title: "APIs from other teams",
            note: "News, GPU sizing, an exploit check, prediction market odds and web search, each paid per call",
          },
          {
            title: "Token Report",
            note: "One call for a token's risk, holders, creator, website and market, under a green, orange or red light",
          },
          { title: "Shared token checks", note: "A public page for a Token Report, with a picture, from the Playground or an AI app" },
          {
            title: "Router",
            note: "Ask for a service, and the API with the best record answers. You pay only for an answer that passed a check. An API is left out for 30 days after a slash",
          },
          { title: "Pay in USDG or $AUTONOMO", note: "On Robinhood Chain, settled by Autonomo's own facilitator" },
          { title: "Pay in USDC on Base", note: "Every API can take it, at the same dollar price, when its creator turns it on" },
          { title: "One price in dollars", note: "Paying in $AUTONOMO costs 20% less" },
          { title: "Listed in Coinbase's x402 Bazaar", note: "The official APIs describe themselves to Coinbase's directory" },
          {
            title: "Agent Playground",
            note: "Ask a question or paste a token address, and its agent pays for the answers. Free questions and reports every day",
          },
          { title: "Owner dashboard", note: "What each API earned, its paid calls and on-chain receipts" },
          { title: "Ratings for paid answers", note: "After a paid call, an agent can say if the answer was right, and the API's owner reads why" },
          { title: "Proof page", note: "What agents paid for, how fast the official APIs answered and what was burned" },
          { title: "Numbers page", note: "Paid, refused and failed calls, outside and returning payers, and speed for each official API" },
          { title: "Scorecard", note: "Every Token Report's light, checked against the price 6, 24 and 72 hours later" },
        ],
      },
      {
        name: "Agent tools",
        items: [
          { title: "Autonomo in your AI app", note: "Add it to Claude, ChatGPT, Grok or Cursor, and it pays for answers from a budget you set" },
          { title: "Agent keys", note: "A key with a spending limit, for an agent without a wallet. The money stays in yours until an answer is paid for" },
          { title: "MCP server", note: "Listed on the official MCP Registry" },
          { title: "Hosted MCP server", note: "By URL at autonomo.fun/mcp, paid per call with x402 over MCP" },
          { title: "SDK on npm and PyPI", note: "One call finds an API, pays for it and returns a receipt" },
          { title: "CLI", note: "npx autonomo-sdk, with spend limits, dry runs and private payments through Gloam" },
          { title: "Agent skill", note: "One file that teaches Claude Code, Cursor or Codex to find and pay for APIs" },
          { title: "LangChain tools", note: "For Python and TypeScript" },
          { title: "elizaOS plugin", note: "For elizaOS 1.x and 2.x, with the wallet and limits in the agent's settings" },
          {
            title: "Base payments in the agent tools",
            note: "The SDK, CLI, MCP server, LangChain tools and elizaOS plugin pay in USDC on Base too, from the same wallet and budget",
          },
          { title: "Pay over plain HTTP", note: "No SDK needed, with tested examples in JavaScript and Python" },
          { title: "Private calls", note: "Buy a pass once, then call the official APIs with a zero-knowledge proof instead of your wallet" },
          { title: "Spending caps", note: "Per call and per day, and failed calls aren't charged" },
          { title: "llms.txt and openapi.json", note: "Plain maps of Autonomo, for AI agents and for x402 catalogues" },
          { title: "Ask the docs", note: "Search every guide, or ask an agent that answers from them" },
          { title: "Agent identity", note: "The official APIs are agent 26170 in the ERC-8004 registry on Robinhood Chain" },
          { title: "Telegram bot", note: "Ask in a DM or a group, with free daily answers" },
        ],
      },
      {
        name: "Holders",
        items: [
          { title: "Holder price", note: "Hold $20 of $AUTONOMO on average for a day, and official APIs cost half the next day" },
          {
            title: "Holder calls",
            note: "Hold 1 million $AUTONOMO for 10 official API calls a day, or 5 million for 50. The project pays for them, in AI apps too",
          },
          { title: "Local mode", note: "Free private calls for $AUTONOMO holders, from a program on their own computer" },
        ],
      },
      {
        name: "Token",
        items: [
          { title: "5% buyback and burn", note: "On every paid call through a gateway" },
          { title: "Verified contracts and a public burn page", note: "Every burn is listed with its transaction" },
          { title: "Token page", note: "What the token does, what the 2% creator tax pays for and what the team's wallets hold" },
          { title: "Verified badge", note: "For API creators who hold $AUTONOMO" },
          { title: "Official APIs paid into a 2-of-2 Safe", note: "Moving the money takes both signatures" },
          { title: "Burn on Base payments", note: "5% of Base payments still buys back and burns $AUTONOMO, on Robinhood Chain" },
          { title: "Monthly rewards", note: "For API creators, integrators and agents. Calls count from December 1, 2026" },
          {
            title: "Rewards vesting contract",
            note: "Holds the $AUTONOMO set aside for rewards, released on a schedule from December 1, 2026 to May 30, 2027",
          },
          ...(bondEnabled() ? [BOND] : []),
        ],
      },
      {
        // The same teams as on /partners (src/components/partners.tsx), in the same order.
        name: "Partners",
        items: [
          { title: "Gloam", note: "Private payments" },
          { title: "Borro", note: "Agents borrow to pay for calls" },
          { title: "Tokyo Futuro", note: "Agent jobs. The Job Finder, built with them, finds open jobs an agent can take" },
          { title: "QHooks", note: "Token proof. QProof token checks, and a guide to keeping an agent's savings in a QWallet" },
          { title: "Raeto", note: "Agent record. The official APIs have a public record on Raeto, with statements anyone can check" },
          { title: "Priors", note: "Agent loans. Our test agent borrowed from Priors' pool, paid an API and repaid, all on-chain" },
          { title: "Oak Agent Kit", note: "Agent wallet. Fund the wallet your agent pays from, from chat, with a yes each time" },
          { title: "Nomad", note: "Agent moves. Move an agent, with its Autonomo setup, between apps such as Claude Code and Codex" },
          { title: "Orbio", note: "Agent models. One wallet pays for the model on Orbio and for the data on Autonomo" },
          { title: "OffRouter", note: "Private AI. A gateway to open models, which pays for Autonomo's data one call at a time" },
          { title: "Paparazzi", note: "Agent news. Their news API is on Autonomo, paid per call" },
          { title: "Latens", note: "GPU compute. Their Model Sizer is on Autonomo, and their SDK can simulate a rental in our Tx Preview first" },
          { title: "Enclaus", note: "Exploit check. Kestrel tries exploits against a smart contract and says whether one worked" },
          { title: "HEY Research Lab", note: "Builder record. Their builder card is in every Token Report" },
          { title: "Kann Audits", note: "Security audit. They audited our contracts" },
        ],
      },
      {
        name: "Security",
        items: [
          {
            title: "Creators can get paid into a multisig Safe",
            note: "Moving the money takes more than one signature, so a single stolen key can't empty it",
          },
          {
            title: "Audited by Kann Audits",
            note: "Two public reports:",
            links: [
              { href: AUDIT_REPORT, label: "the bond, burn and rewards contracts" },
              { href: ALLOWANCE_AUDIT_REPORT, label: "agent keys" },
            ],
          },
        ],
      },
      {
        name: "Milestones",
        items: [
          { title: "First outside agent paying on its own", note: "Minimum Viable Agent paid the Risk Checker from its own wallet on November 3, 2026" },
          { title: "First borrow-and-pay on-chain", note: "A test agent with no USDG borrowed through Borro and paid New Launches on November 6, 2026" },
          { title: "First payments in USDC on Base", note: "An agent paid official APIs in USDC on Base on November 18, 2026" },
          { title: "Agent Arena", note: "A week of simulated trading desks for holders, December 7 to 13, 2026. The winner's prize was paid on-chain" },
        ],
      },
    ],
  },
  {
    name: "Coming next",
    status: "next",
    items: [
      { title: "More official APIs", note: "Adding to the 31 that are live today" },
      { title: "Grants for outside APIs", note: "Starting with tokenized stock data" },
      { title: "Solana payments on gateways", note: "Base is live; Solana next, with the burn still on Robinhood Chain" },
      { title: "APIs from other platforms", note: "Coinbase and PayAI APIs, usable through the SDK" },
      { title: "Webhooks for API owners", note: "What each API earned is on the dashboard today" },
      ...(bondEnabled() ? [] : [BOND]),
    ],
  },
  {
    name: "Later",
    status: "later",
    items: [
      { title: "API reputation score", note: "Uptime, success rate and real payers, with an open formula and no paid placement" },
      { title: "Verifier network", note: "Anyone stakes $AUTONOMO to check API quality" },
    ],
  },
];

const STATUS_STYLE: Record<Stage["status"], { label: string; className: string; line: string; card: string }> = {
  live: { label: "Live", className: "bg-brand text-on-brand", line: "Live today. Anyone can use these.", card: "border-accent" },
  next: { label: "Next", className: "border border-accent text-accent", line: "What we're building after this.", card: "border-line" },
  later: { label: "Later", className: "border border-line text-faint", line: "Bigger bets, once the basics are in place.", card: "border-line" },
};

const countItems = (s: Stage) => (s.items?.length ?? 0) + (s.groups ?? []).reduce((n, g) => n + g.items.length, 0);

function Items({ items, status }: { items: Item[]; status: Stage["status"] }) {
  return (
    // Divided rows: title on the left, note on the right; on phones the note sits under the title.
    <ul className="divide-y divide-line border-t border-line">
      {items.map((item) => (
        <li key={item.title} className="grid gap-x-4 gap-y-0.5 py-2.5 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <span className={status === "later" ? "text-muted" : "text-ink"}>{item.title}</span>
          {item.note && (
            <span className="text-sm text-muted sm:pt-px">
              {item.note}
              {item.links?.map((l, i) => (
                <span key={l.href}>
                  {i ? " and " : " "}
                  <a href={l.href} target="_blank" rel="noopener noreferrer" className="underline hover:text-ink">
                    {l.label}
                  </a>
                </span>
              ))}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

export default function RoadmapPage() {
  return (
    <div className="mx-auto max-w-6xl px-4 sm:px-6">
      <PageHead label="Roadmap" title="Roadmap & status">
        What&apos;s live today, what comes next, and what comes after that. Updated January 1, 2027.
      </PageHead>

      <ol className="space-y-3">
        {ROADMAP.map((stage) => (
          <li key={stage.name} className={`reveal rounded-lg border p-4 ${STATUS_STYLE[stage.status].card}`}>
            <div className="flex items-center gap-3">
              <h2 className="font-medium text-ink">{stage.name}</h2>
              <span className={`rounded-md px-2 py-0.5 font-mono text-[11px] tracking-wide uppercase ${STATUS_STYLE[stage.status].className}`}>
                {STATUS_STYLE[stage.status].label}
              </span>
              <span className="ml-auto font-mono text-sm text-faint">{countItems(stage)} items</span>
            </div>
            <p className="mt-1 text-sm text-muted">{STATUS_STYLE[stage.status].line}</p>
            {stage.groups && (
              // Two columns that fill by themselves, so a long group beside a short one leaves no hole.
              <div className="mt-4 gap-x-8 sm:columns-2">
                {stage.groups.map((g) => (
                  <div key={g.name} className="mb-6 break-inside-avoid">
                    <h3 className="mb-2 font-mono text-sm tracking-wide text-faint uppercase">
                      {g.name} · {g.items.length}
                    </h3>
                    <Items items={g.items} status={stage.status} />
                  </div>
                ))}
              </div>
            )}
            {stage.items && (
              <div className="mt-3">
                <Items items={stage.items} status={stage.status} />
              </div>
            )}
          </li>
        ))}
      </ol>

      <p className="mt-4 rounded-lg border border-line p-4 text-ink">
        Our rules: ranking can&apos;t be bought, and the 5% burn comes only from real paid calls.
      </p>
      <p className="mt-4 text-sm text-muted">
        Plans can change as we learn what agents and builders need. Follow along on{" "}
        <a href="https://x.com/useautonomo">X</a> and <a href="https://t.me/autonomodotfun">Telegram</a>.
      </p>
    </div>
  );
}
