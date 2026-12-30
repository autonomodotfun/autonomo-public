import type { Metadata } from "next";
import { researchFreeDaily, webFreeDaily } from "@/lib/agent/agent-limits";
import { shelve } from "@/lib/directory/api-shelves";
import { orbioConnectEnabled } from "@/lib/agent/orbio-connect";
import { AGENT_SLUGS } from "@/lib/agent/agent-tools";
import { tileFor } from "@/lib/agent/playground-wall";
import { playgroundPaymentsEnabled } from "@/lib/agent/playground-pay";
import { freeCallsOn } from "@/lib/connect/free-chain";
import { connectOn } from "@/lib/connect/http";
import { listAutonomoGateways } from "@/lib/directory/queries";
import { researchSampleMode, SAMPLE_PRICE } from "@/lib/agent/research-sample";
import { Playground } from "./playground";
import type { ResearchPrice } from "./research";
import type { WallApi } from "./wall";

export const metadata: Metadata = {
  title: "Agent Playground",
  description:
    "Ask about tokens, wallets, contracts, transactions, tokenized stocks, news and gas on Robinhood Chain, check a website or an x402 endpoint, or paste a token for a full research report, and watch an AI agent pay for the x402 APIs it needs in $AUTONOMO.",
};

/** What one research report pays for, in order (see src/lib/agent/research.ts). */
const REPORT_CALLS: { step: ResearchPrice["step"]; slug: string }[] = [
  { step: "risk", slug: "token-risk" },
  { step: "dev", slug: "dev-wallet" },
  { step: "holders", slug: "holders-bundles" },
  { step: "launch", slug: "tx-explainer" },
  { step: "creator", slug: "wallet-portfolio" },
  { step: "holder", slug: "wallet-portfolio" },
];

// The page reads nothing from the request, so it can be cached and served to every visitor. The report view
// (?mode=research) and sample mode (?sample=1) are read from the address in the browser instead (see playground.tsx).
export default async function PlaygroundPage() {
  const gateways = await listAutonomoGateways();
  // Only what the agent can really use: an API listed since then needs a tool first (src/lib/agent/agent-tools.ts).
  // The shelves' order (api-shelves.ts) keeps APIs about the same thing next to each other.
  const apis: WallApi[] = shelve(gateways.filter((g) => AGENT_SLUGS.has(g.slug))).flatMap((shelf) =>
    shelf.apis.map((g) => ({ slug: g.slug, name: g.name, autonomo: Number(g.autonomoAmount).toLocaleString("en-US"), ...tileFor(g.slug, g.name) })),
  );

  const bySlug = new Map(gateways.filter((g) => g.autonomoAmount).map((g) => [g.slug, g]));
  const prices: ResearchPrice[] = REPORT_CALLS.flatMap(({ step, slug }) => {
    const g = bySlug.get(slug);
    return g ? [{ step, api: g.name, autonomo: Number(g.autonomoAmount).toLocaleString("en-US") }] : [];
  });
  // Local development only: sample answers and reports, so the page can be worked on without paying. Always on when the
  // Playground wallet isn't set up, and with ?sample=1 otherwise. In production neither is ever offered.
  const sampleAllowed = researchSampleMode(true);
  const samplePrices: ResearchPrice[] = REPORT_CALLS.map(({ step, slug }) => ({ step, api: bySlug.get(slug)?.name ?? slug, autonomo: SAMPLE_PRICE }));

  return (
    <Playground
      apis={apis}
      freeDaily={webFreeDaily()}
      paymentsOn={playgroundPaymentsEnabled()}
      orbioOn={orbioConnectEnabled() && playgroundPaymentsEnabled()}
      connect={connectOn() ? { free: freeCallsOn() } : null}
      research={{
        freeDaily: researchFreeDaily(),
        live: playgroundPaymentsEnabled() && bySlug.has("token-risk"),
        prices,
        sample: sampleAllowed ? { always: researchSampleMode(), prices: samplePrices } : null,
      }}
    />
  );
}
