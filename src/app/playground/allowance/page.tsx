import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHead } from "@/components/page-head";
import { TOKEN } from "@/lib/constants";
import { allowanceEnv } from "@/lib/mcp/allowance-rules";
import { OpenAllowance } from "./allowance";

// Where a developer opens an agent allowance for the hosted MCP server (src/lib/mcp/allowance-rules.ts). It answers
// 404 until allowance mode is on (HOSTED_MCP_ALLOWANCE=on, with the contract's address and the operator key set).
// The caps named below are the contract's maxTotalCap as set at deploy (Dec 13, 2026); the guide (docs/mcp-hosted)
// names them too. If the owner changes them (MaxTotalCapSet), change MAX_TOTAL here and the guide's text. Opening an
// allowance still reads the live cap from the contract, so a stale number here only misleads the hint, never the check.
const MAX_TOTAL = { usdg: "50", autonomo: "360000" } as const;
const MCP_URL = "https://autonomo.fun/mcp";
const CONTRACT_SOURCE = "https://github.com/autonomodotfun/autonomo-public/blob/main/contracts/robinhood/src/AgentAllowance.sol";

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
    <div className="mx-auto max-w-6xl px-4 pb-20 sm:px-6">
      <PageHead
        label="Hosted MCP · Allowance"
        title="Let your agent pay, within limits you set"
        link={{ href: "/docs/mcp-hosted#allowance", label: "How to give the key to your agent" }}
      >
        For agents with no wallet: they pay from yours, call by call, within caps and an end date you choose.
      </PageHead>

      <div className="grid gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-3">
        <Fact label="Your money" value="Stays in your wallet" note="Each call moves only its price, to the API's payee" />
        <Fact label="Your limits" value="Per call, per day, in all" note="Plus an end date. The contract refuses anything above them" />
        <Fact label="Your exit" value="Close it any time" note="The key stops working at once; nothing is left to withdraw" />
      </div>

      <OpenAllowance
        contract={env.contract}
        startBlock={process.env.AGENT_ALLOWANCE_START_BLOCK?.trim() || "0"}
        mcpUrl={MCP_URL}
        maxTotal={MAX_TOTAL}
        auditNote={
          <>
            <strong className="font-semibold text-ink">Not audited yet.</strong> The{" "}
            <a href={CONTRACT_SOURCE} className="underline decoration-faint underline-offset-2 hover:text-ink">
              AgentAllowance contract
            </a>{" "}
            is public and tested, but no outside firm has reviewed it; an audit is planned. Keep allowances small: one can
            never take more than its total cap, held for now to {MAX_TOTAL.usdg} USDG or{" "}
            {Number(MAX_TOTAL.autonomo).toLocaleString("en-US")} {TOKEN.symbol} per allowance. A wallet can open several,
            and what they can take adds up.
          </>
        }
      />

      <h2 className="heading mt-16 text-2xl">How it works</h2>
      <ol className="mt-4 max-w-3xl list-decimal space-y-2.5 pl-5 text-muted">
        <li>
          Your browser makes a random secret. Only its hash goes on chain, so the agent key exists nowhere but this page until
          you copy it. We never see it.
        </li>
        <li>
          Your wallet approves the contract for the token, then opens the allowance: two transactions on Robinhood Chain. One
          approval covers all your open allowances in that token, so it&apos;s skipped when it already does.
        </li>
        <li>
          Your agent sends the key with each request to <code className="font-mono text-sm">{MCP_URL}</code>, as the MCP
          server&apos;s authorization. The{" "}
          <Link href="/docs/mcp-hosted#allowance" className="underline decoration-faint underline-offset-2 hover:text-ink">
            guide
          </Link>{" "}
          shows it for Claude, OpenAI and the Grok API.
        </li>
        <li>
          Each paid call is checked against your caps first. Only when the API has answered is its price charged, from your
          wallet to the API&apos;s payee: one public transaction per call. The agent gets the answer once that charge has
          landed. A call the API fails isn&apos;t charged.
        </li>
        <li>
          Calls paid from one wallet run one at a time, so two can&apos;t slip past a cap together. Calls cheaper than 0.01
          USDG can&apos;t be paid from an allowance: each charge is a transaction, and its gas costs about that much.
        </li>
        <li>When the end date passes or you close the allowance, the key stops working.</li>
      </ol>
    </div>
  );
}

function Fact({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="bg-bg p-4 sm:p-5">
      <p className="font-mono text-[11px] tracking-wide text-faint uppercase">{label}</p>
      <p className="heading mt-2 text-lg">{value}</p>
      <p className="mt-1 text-sm leading-snug text-muted">{note}</p>
    </div>
  );
}
