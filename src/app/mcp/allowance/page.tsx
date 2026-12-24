import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageHead } from "@/components/page-head";
import { ALLOWANCE_AUDIT_REPORT, TOKEN } from "@/lib/constants";
import { connectOn } from "@/lib/connect/http";
import { getOfficialPayees, listAutonomoGateways } from "@/lib/directory/queries";
import { allowanceEnv, hasPayeeRule } from "@/lib/mcp/allowance-rules";
import { MCP_URL } from "@/lib/mcp/hosted-info";
import { AgentKeys, type Prices } from "./allowance";

// Agent keys for the hosted MCP server: each is an agent allowance (src/lib/mcp/allowance-rules.ts). An agent with no
// wallet calls https://autonomo.fun/mcp with its key, and each paid call is charged from the developer's wallet. The
// page lists the wallet's open keys and makes new ones. It answers 404 until allowance mode is on
// (HOSTED_MCP_ALLOWANCE=on, with the contract's address, the operator key and the call-id secret set). Until Dec 17,
// 2026 it was /playground/allowance, which now redirects here (next.config.ts).
//
// The contract is the one AGENT_ALLOWANCE_ADDRESS names: AgentKeys, or the first version before it. On AgentKeys a key
// pays the payees that were payable when it was made, so the page says which those are and lets a key's owner include
// the ones listed since (allowance.tsx).
//
// The caps named below are the contract's maxTotalCap as set at deploy, the same on both versions; the guide
// (docs/mcp-hosted) names them too. If the owner changes them (MaxTotalCapSet), change MAX_TOTAL here and the guide's
// text. Opening an allowance still reads the live cap from the contract, so a stale number here only misleads the hint,
// never the check.
const MAX_TOTAL = { usdg: "50", autonomo: "360000" } as const;
const GUIDE = "/docs/mcp-hosted#allowance";

// The title is only given while allowance mode is on, so the not-found page shown before that names nothing.
export function generateMetadata(): Metadata {
  if (!allowanceEnv().on) return { robots: { index: false } };
  return {
    title: "Agent keys",
    description: "Keys for agents with no wallet: they pay for Autonomo APIs from your wallet, within caps you set, until a date you choose.",
    robots: { index: false },
  };
}

export const dynamic = "force-dynamic";

/**
 * Today's price of a Token Report in each token, from the listed gateways (cached for five minutes): the hint by the
 * cap per call, and the sizes in $AUTONOMO, which pay for the same calls as the USDG ones. If it can't be read, USDG
 * falls back to the price of Dec 2026 and $AUTONOMO offers only your own limits.
 */
async function todaysPrices(): Promise<Prices> {
  const fallback: Prices = { usdg: { report: "0.2" }, autonomo: null };
  try {
    const report = (await listAutonomoGateways()).find((g) => g.slug === "token-report");
    const usd = Number(report?.priceUsd);
    const aut = Number(report?.autonomoAmount);
    if (!(usd > 0)) return fallback;
    return { usdg: { report: String(usd) }, autonomo: aut > 0 ? { report: String(aut), perDollar: aut / usd } : null };
  } catch {
    return fallback;
  }
}

/**
 * What the page calls the payees it knows, by lowercased address: the wallets the listed official APIs are paid to
 * (cached for five minutes). Any other payee listed on the contract is shown by its address, with a link to the
 * explorer, and so is every payee if this can't be read.
 */
async function payeeNames(): Promise<Record<string, string>> {
  try {
    return Object.fromEntries((await getOfficialPayees()).map((payee) => [payee.toLowerCase(), "Autonomo's official APIs"]));
  } catch {
    return {};
  }
}

export default async function AllowancePage() {
  const env = allowanceEnv();
  if (!env.on || !env.contract) notFound();
  // On the first version a key pays any payable payee, so the page lists none and needs no names.
  const payeeRule = hasPayeeRule(env.contract);
  const [prices, names] = await Promise.all([todaysPrices(), payeeRule ? payeeNames() : {}]);
  return (
    <div className="mx-auto max-w-6xl px-4 pb-24 sm:px-6">
      <PageHead label="Hosted MCP · Allowance" title="Agent keys" link={{ href: GUIDE, label: "How agents use the key" }}>
        Keys with a spending limit, for agents on <span className="font-mono text-[0.95em] text-ink">autonomo.fun/mcp</span> with
        no wallet. Their calls are paid from yours.
      </PageHead>

      <AgentKeys
        contract={env.contract}
        payeeRule={payeeRule}
        payeeNames={names}
        startBlock={process.env.AGENT_ALLOWANCE_START_BLOCK?.trim() || "0"}
        mcpUrl={MCP_URL}
        guide={GUIDE}
        maxTotal={MAX_TOTAL}
        apps={connectOn() !== null}
        prices={prices}
        auditNote={
          <>
            <strong className="font-semibold text-ink">Audited by Kann Audits.</strong>{" "}
            {/* The public report is on the first version, so the note says where the word on this one comes from. */}
            {payeeRule && <>The report covers the contract&apos;s first version, and Kann has confirmed this one, the second. </>}
            Keep keys small: one can spend at most {MAX_TOTAL.usdg} USDG or{" "}
            {Number(MAX_TOTAL.autonomo).toLocaleString("en-US")} {TOKEN.symbol} for now.{" "}
            <a href={ALLOWANCE_AUDIT_REPORT} className="whitespace-nowrap underline decoration-faint underline-offset-2 hover:text-ink">
              Read the audit
            </a>{" "}
            ·{" "}
            <a
              href={`${TOKEN.explorer}/address/${env.contract}`}
              className="whitespace-nowrap underline decoration-faint underline-offset-2 hover:text-ink"
            >
              View the contract
            </a>
          </>
        }
      />
    </div>
  );
}
