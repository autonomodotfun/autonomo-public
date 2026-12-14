import Link from "next/link";
import { CopyButton } from "@/components/copy-button";
import { CLAUDE_CODE_ADD, HOSTED_TOOLS, MCP_JSON, MCP_URL } from "@/lib/mcp/hosted-info";
import { Commands } from "./commands";

// The homepage's second tab: the hosted MCP server's address to copy, a prompt for a coding agent, and what the server
// gives an agent. What it says matches /docs/mcp-hosted: from an app with no wallet, a paid tool answers with its price.

const GUIDE = new URL("/docs/mcp-hosted", MCP_URL).href;

const ADD = [
  { name: "Claude Code", command: CLAUDE_CODE_ADD },
  { name: "Cursor", command: MCP_JSON.replace(/\s+/g, " ") },
  { name: "Any MCP client", command: MCP_URL },
];

const PAID_CALL: [string, string][] = [
  ["Calls a paid tool", "MCP"],
  ["Gets its price list", "402"],
  ["Pays from its own wallet", "x402"],
  ["Gets the answer", "200"],
];

/** What "Copy prompt" puts on the clipboard: enough for a coding agent to add the server itself and start. */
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

/** `payIn`: what a paid call can be paid in, e.g. "USDG or $AUTONOMO on Robinhood Chain, or USDC on Base". */
export function McpHero({ payIn }: { payIn: string }) {
  const free = HOSTED_TOOLS.filter((t) => !t.paid);
  const paid = HOSTED_TOOLS.filter((t) => t.paid);
  return (
    <div className="grid gap-12 pt-10 pb-16 sm:pt-12 sm:pb-24 lg:grid-cols-[minmax(0,1fr)_26.5rem] lg:items-start lg:gap-16 lg:pt-14 lg:pb-28">
      <div className="min-w-0">
        <p className="font-mono text-xs tracking-wide text-accent uppercase">Hosted MCP server</p>
        <h2 className="heading page-title mt-4">
          Connect your <span className="underline decoration-brand decoration-[0.13em] underline-offset-[0.09em]">agent</span> to Robinhood Chain.
        </h2>
        <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted">
          One address for Claude Code, Cursor or any MCP client. Nothing to install, no account, no API key. Your agent
          finds APIs and reads prices for free, and pays per call with x402.
        </p>
        <div className="mt-10 flex overflow-hidden rounded-lg border-2 border-faint bg-surface max-sm:flex-col">
          <code className="flex h-14 min-w-0 flex-1 items-center overflow-x-auto px-4 font-mono text-[15px] whitespace-nowrap select-all max-sm:flex-none max-sm:text-base">
            {MCP_URL}
          </code>
          <CopyButton text={MCP_URL} label="Copy the server's address" caption="Copy address" className="btn-brand h-14 cursor-pointer rounded-none! px-6" />
        </div>
        <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-3 text-sm">
          <CopyButton
            text={connectPrompt(payIn)}
            label="Copy a prompt that has your agent connect itself"
            caption="Copy prompt"
            className="h-10 cursor-pointer rounded-md border border-line bg-surface px-4 font-medium hover:border-faint"
          />
          <Link href="/docs/mcp-hosted" className="text-muted underline-offset-4 hover:text-ink hover:underline">
            How to connect <span aria-hidden>→</span>
          </Link>
        </div>
        <p className="mt-9 text-[15px] text-muted">
          Want it to pay from its own wallet?{" "}
          <a href="#agents" className="border-b-2 border-brand font-medium text-ink">
            Set it up in one command
          </a>
        </p>
      </div>

      <figure aria-label="What the server gives your agent" className="w-full max-w-xl overflow-hidden rounded-xl border border-line bg-surface text-ink">
        <div className="flex items-end justify-between gap-3 bg-brand px-5 pt-5 pb-4 text-on-brand sm:px-6">
          <span className="heading text-[4.5rem] leading-[0.85] whitespace-nowrap">{HOSTED_TOOLS.length}</span>
          <span className="heading text-right text-xl leading-none">
            tools,
            <br />
            one address
          </span>
        </div>
        <div className="border-b border-line px-5 py-5 sm:px-6">
          <p className="font-mono text-[11px] tracking-wide text-muted uppercase">Add it</p>
          <div className="mt-2.5">
            <Commands commands={ADD} />
          </div>
        </div>
        <div className="border-b border-line px-5 py-5 sm:px-6">
          <Tools title="Free" tools={free} />
          <div className="mt-4">
            <Tools title="Paid per call" tools={paid} />
          </div>
        </div>
        <div className="px-5 py-5 sm:px-6">
          <p className="font-mono text-[11px] tracking-wide text-muted uppercase">A paid call</p>
          <ol className="mt-2 font-mono text-[13px]">
            {PAID_CALL.map(([text, code]) => (
              <li key={code} className="grid grid-cols-[0.5rem_1fr_auto] items-center gap-3 py-1.5">
                <span className="h-2 w-2 rounded-full bg-brand" />
                <span>{text}</span>
                <span className="text-muted">{code}</span>
              </li>
            ))}
          </ol>
          <p className="mt-2 text-[13px] text-muted">
            Paid in {payIn}. From an app with no wallet to pay with, a paid tool shows its price list instead.
          </p>
        </div>
      </figure>
    </div>
  );
}

function Tools({ title, tools }: { title: string; tools: typeof HOSTED_TOOLS }) {
  return (
    <>
      <p className="font-mono text-[11px] tracking-wide text-muted uppercase">{title}</p>
      <ul className="mt-2 flex flex-wrap gap-1.5 font-mono text-[13px]">
        {tools.map((t) => (
          <li key={t.name} title={t.about} className="rounded-md border border-line bg-bg px-2 py-0.5">
            {t.name}
          </li>
        ))}
      </ul>
    </>
  );
}
