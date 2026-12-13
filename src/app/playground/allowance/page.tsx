import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { TOKEN } from "@/lib/constants";
import { allowanceEnv } from "@/lib/mcp/allowance-rules";
import { OpenAllowance } from "./allowance";

// Where a developer opens an agent allowance for the hosted MCP server (src/lib/mcp/allowance-rules.ts). It answers
// 404 until allowance mode is on (HOSTED_MCP_ALLOWANCE=on, with the contract's address and the operator key set).
// The caps named below are the contract's maxTotalCap as set at deploy (Dec 13, 2026); the guide (docs/mcp-hosted)
// names them too. If the owner changes them (MaxTotalCapSet), change both texts.

// The title is only given while allowance mode is on, so the not-found page shown before that names nothing.
export function generateMetadata(): Metadata {
  if (!allowanceEnv().on) return { robots: { index: false } };
  return {
    title: "Open an agent allowance",
    description: "Let an agent with no wallet pay for Autonomo APIs from your wallet, within caps you set, until a date you choose.",
    robots: { index: false },
  };
}

export const dynamic = "force-dynamic";

export default function AllowancePage() {
  const env = allowanceEnv();
  if (!env.on || !env.contract) notFound();
  return (
    <main className="mx-auto max-w-2xl space-y-6 px-4 py-10">
      <h1 className="heading page-title">Open an agent allowance</h1>
      <p className="text-muted">
        For an agent that calls Autonomo&apos;s MCP server from an AI provider&apos;s servers (the Grok API, OpenAI, Claude)
        and has no wallet to pay with. You set the caps and the end date; the money stays in your wallet, and each call
        is charged from it to the API&apos;s payee, one public transaction per call. You can close the allowance at any
        time, or set your wallet&apos;s approval to zero. How to give the key to Claude, OpenAI or the Grok API:{" "}
        <Link href="/docs/mcp-hosted#allowance" className="underline">
          the hosted MCP guide
        </Link>
        .
      </p>
      <p className="rounded-lg border border-line p-4 text-sm">
        <strong>Not audited yet; an outside audit is planned.</strong> The{" "}
        <a href="https://github.com/autonomodotfun/autonomo-public/blob/main/contracts/robinhood/src/AgentAllowance.sol" className="underline">
          AgentAllowance contract
        </a>{" "}
        is public and tested, but no outside firm has reviewed it yet. Until then, keep allowances small: what an allowance
        can ever take is its total cap. The contract caps that total at 50 USDG or 360,000 {TOKEN.symbol} for now, per
        allowance, not per wallet: a wallet can open several allowances, and what they can take adds up.
      </p>
      <OpenAllowance contract={env.contract} startBlock={process.env.AGENT_ALLOWANCE_START_BLOCK?.trim() || "0"} mcpUrl="https://autonomo.fun/mcp" />
    </main>
  );
}
