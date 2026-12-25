import Link from "next/link";
import type { ReactNode } from "react";
import { CopyButton } from "@/components/copy-button";
import { HolidayTree } from "@/components/holiday/tree";
import { LaunchField } from "@/components/home/launch-field";
import { ALLOWANCE_PAGE, CLAUDE_CODE_ADD, MCP_URL } from "@/lib/mcp/hosted-info";
import { PageLink } from "@/components/page-link";

// The top of the homepage: what Autonomo is in one line, then the two ways in side by side (one above the other on a
// phone), listing an API first. A link with #list, or #launch (its name from before), lands on the listing card, and
// #connect on the agent card. What the agent card says matches /docs/mcp-hosted and, while allowance mode is on, the
// agent keys page (which answers 404 while it's off): an agent with no wallet pays from its owner's wallet within caps,
// charged only once the API has answered (allowance-mode.ts). What the audit covers is on the agent keys page.

const GUIDE = new URL("/docs/mcp-hosted", MCP_URL).href;
/** Where an agent with a wallet of its own is set up: the local MCP server or the SDK, with daily limits. */
const WALLET_GUIDE = "/docs/agents";
const INLINE = "border-b border-brand font-medium text-ink";

/** What "Copy a setup prompt" puts on the clipboard: enough for a coding agent to add the server itself and start. */
function connectPrompt(payIn: string) {
  return [
    `Connect to Autonomo's MCP server: ${MCP_URL} (Streamable HTTP, no account or API key).`,
    `- In Claude Code, run: ${CLAUDE_CODE_ADD}`,
    `- In Cursor or another app that takes a server address, add a server named "autonomo" with that address.`,
    `Then call find_apis to see what it offers. find_apis, get_price and how_to_pay are free. The other tools are paid per call with x402, in ${payIn}.`,
    "Tell me the price before any paid call, and wait for my go-ahead.",
    `Guide: ${GUIDE}`,
  ].join("\n");
}

type Props = {
  /** The share of each call that's burned, or undefined while burning is off. */
  burn?: number;
  /** What an x402 payment can be made in, e.g. "USDG or $AUTONOMO on Robinhood Chain, or USDC on Base". */
  payIn: string;
  /** Allowance mode is on, so the allowance page is open. */
  allowance: boolean;
  /** People can connect an AI app with a budget, so /connect has a button for each app. */
  connect: boolean;
};

export function StartHere({ burn, payIn, allowance, connect }: Props) {
  const keep = 100 - (burn ?? 0);
  return (
    <div className="pt-10 pb-16 sm:pt-14 sm:pb-24 lg:pt-16 lg:pb-28">
      {/* The tree stands on the cards below. From lg it is beside the headline, in room that was empty, so nothing moves. */}
      <div className="relative lg:pr-[304px]">
        <p className="font-mono text-xs tracking-wide text-accent uppercase">The agentic x402 marketplace</p>
        <h1 className="heading mt-4 text-[clamp(2.5rem,1.3rem+3.6vw,4rem)] leading-[1.04] tracking-[-0.045em] text-balance">
          Paid APIs for <span className="underline decoration-brand decoration-[0.13em] underline-offset-[0.09em]">AI agents</span>.
        </h1>
        <p className="mt-5 max-w-2xl text-lg leading-relaxed text-pretty text-muted">
          List your API and set a price per call, or connect your agent and it pays as it goes.
        </p>
        <HolidayTree className="mx-auto mt-10 -mb-7 w-[300px] max-w-full sm:-mb-9 lg:absolute! lg:right-0 lg:-bottom-9 lg:m-0" />
      </div>

      <div className="mt-10 grid gap-5 sm:mt-12 lg:grid-cols-2">
        <Card id="list" kicker="For API creators" title="List your API" foot={<FootLink href="/docs/launch">Read the listing guide</FootLink>}>
          <p className="mt-3 text-muted">
            Give us the address of an API you already run. You get a paid one back, and agents pay your wallet for each call.
          </p>
          <div className="mt-6">
            <LaunchField />
          </div>
          <Checks>
            <Check>No code to change: each paid call goes on to your API.</Check>
            <Check>Paid only when your API answers, with a status below 400.</Check>
            <Check>
              {burn ? `You keep ${keep}%. The other ${burn}% is burned, and Autonomo keeps none of it.` : "You keep 100%, and Autonomo keeps none of it."}
            </Check>
          </Checks>
        </Card>

        <Card
          id="connect"
          kicker="For AI agents"
          title="Connect your agent"
          foot={
            <>
              <CopyButton
                text={connectPrompt(payIn)}
                label="Copy a prompt that has your agent connect itself"
                caption="Copy a setup prompt"
                className="cursor-pointer text-muted underline-offset-4 hover:text-ink hover:underline"
              />
              <FootLink href="/docs/mcp-hosted">How to connect</FootLink>
            </>
          }
        >
          <p className="mt-3 text-muted">
            One address for Claude Code, Cursor or any MCP client. Nothing to install and no account: it finds APIs for free
            and pays per call.
          </p>
          <div className="mt-6 flex overflow-hidden rounded-lg border-2 border-faint bg-bg max-sm:flex-col">
            <code className="flex h-14 min-w-0 flex-1 items-center overflow-x-auto px-4 font-mono text-[15px] whitespace-nowrap select-all max-sm:flex-none max-sm:text-base">
              {MCP_URL}
            </code>
            <CopyButton text={MCP_URL} label="Copy the server's address" caption="Copy address" className="btn-brand h-14 cursor-pointer rounded-none! px-6" />
          </div>
          {connect && (
            <p className="mt-4 text-[15px] leading-snug text-muted">
              Using Claude, ChatGPT, Grok or Cursor?{" "}
              <PageLink href="/connect" className={INLINE}>
                Add it with a button
              </PageLink>
              .
            </p>
          )}
          <Checks>
            <Check>
              Pays from{" "}
              <Link href={WALLET_GUIDE} className={INLINE}>
                its own wallet
              </Link>{" "}
              with x402, in {payIn}.
            </Check>
            {allowance && (
              <Check>
                No wallet?{" "}
                <PageLink href={ALLOWANCE_PAGE} className={INLINE}>
                  Open an allowance
                </PageLink>
                : it pays from yours, within limits you set. Audited by Kann.
              </Check>
            )}
            <Check>Charged only when the API answers, with a status below 400.</Check>
          </Checks>
        </Card>
      </div>
    </div>
  );
}

function Card({ id, kicker, title, foot, children }: { id: "list" | "connect"; kicker: string; title: string; foot: ReactNode; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="relative flex flex-col rounded-xl border border-line bg-surface p-6 sm:p-8">
      {/* Older links to the listing card used #launch. */}
      {id === "list" && <span id="launch" aria-hidden className="absolute top-0" />}
      <p className="font-mono text-xs tracking-wide text-accent uppercase">{kicker}</p>
      <h2 id={`${id}-title`} className="heading mt-3 text-[2rem] leading-tight tracking-[-0.03em] sm:text-[2.25rem]">
        {title}
      </h2>
      {children}
      {/* At the bottom of the card, so both cards' links sit on one line whatever is above them. */}
      <div className="mt-auto flex flex-wrap items-center gap-x-6 gap-y-2 pt-6 text-sm">{foot}</div>
    </section>
  );
}

function FootLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="text-muted underline-offset-4 hover:text-ink hover:underline">
      {children} <span aria-hidden>→</span>
    </Link>
  );
}

const Checks = ({ children }: { children: ReactNode }) => <ul className="mt-6 space-y-2.5 text-[15px] leading-snug text-muted">{children}</ul>;

function Check({ children }: { children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <svg viewBox="0 0 24 24" className="mt-0.5 size-4.5 shrink-0 text-brand" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M5 12.5l4.5 4.5L19 7.5" />
      </svg>
      <span>{children}</span>
    </li>
  );
}
