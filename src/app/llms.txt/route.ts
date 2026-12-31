import type { Metadata } from "next";
import { shelve } from "@/lib/directory/api-shelves";
import { bondEnabled } from "@/lib/trust/bond";
import { BURN_BPS, burnFactory } from "@/lib/payments/burn";
import { FEEDBACK_HEADER, feedbackEnabled, WHY_WORDS } from "@/lib/feedback/feedback-rules";
import { baseCoverage } from "@/lib/gateway/gateway";
import { holderMinUsd, holderPriceEnabled, partnerPasses } from "@/lib/payments/holder-rules";
import { TOKEN } from "@/lib/constants";
import { GATEWAY_USAGE } from "@/lib/agent/playground";
import { listAutonomoGateways } from "@/lib/directory/queries";
import { cachedRoute } from "@/lib/api";
import { retrySoon } from "@/lib/prerender";
import { metadata as agents } from "../docs/agents/page";
import { metadata as borro } from "../docs/borro/page";
import { metadata as cli } from "../docs/cli/page";
import { metadata as directory } from "../docs/directory/page";
import { metadata as eliza } from "../docs/eliza/page";
import { metadata as faq } from "../docs/faq/page";
import { metadata as gloam } from "../docs/gloam/page";
import { metadata as http } from "../docs/http/page";
import { metadata as langchain } from "../docs/langchain/page";
import { metadata as launch } from "../docs/launch/page";
import { metadata as router } from "../docs/router/page";
import { metadata as officialApis } from "../docs/official-apis/page";
import { metadata as quickstart } from "../docs/quickstart/page";
import { metadata as nomad } from "../docs/nomad/page";
import { metadata as orbio } from "../docs/orbio/page";
import { metadata as privateCalls } from "../docs/private/page";
import { metadata as qhooks } from "../docs/qhooks/page";
import { metadata as qwallet } from "../docs/qwallet/page";
import { metadata as docs } from "../docs/page";
import { metadata as safe } from "../docs/safe/page";
import { metadata as sdk } from "../docs/sdk/page";
import { metadata as selfHosted } from "../docs/self-hosted/page";
import { metadata as token } from "../docs/token/page";
import { metadata as tokyoFuturo } from "../docs/tokyo-futuro/page";
import { metadata as x402 } from "../docs/x402/page";
import { metadata as apiDocs } from "../api-docs/page";
import { metadata as bond } from "../bond/page";
import { metadata as burn } from "../burn/page";
import { metadata as numbers } from "../numbers/page";
import { metadata as scorecard } from "../scorecard/page";
import { metadata as arena } from "../arena/page";
import { metadata as tokenPage } from "../token/page";
import { metadata as rewards } from "../rewards/page";
import { rewardsEnabled } from "@/lib/rewards/rewards";
import { metadata as partners } from "../partners/page";
import { metadata as playground } from "../playground/page";
import { metadata as roadmap } from "../roadmap/page";
import { AUTONOMO_DISCOUNT_LABEL } from "@/lib/gateway/gateway-rules";

// /llms.txt (https://llmstxt.org): a plain-text map of Autonomo for AI agents and LLMs. Nothing here is written twice:
// page titles and descriptions come from each page's own metadata, the official APIs and their prices from the same
// gateway list the MCP server reads (/api/v1/gateways), and the token, chain and burn rate from the shared constants.
// A new docs page needs one line in DOCS below.

const SITE = (process.env.NEXT_PUBLIC_SITE_URL || "https://autonomo.fun").replace(/\/+$/, "");

type Page = { path: string; meta: Metadata };

const DOCS: Page[] = [
  { path: "/docs", meta: docs },
  { path: "/docs/quickstart", meta: quickstart },
  { path: "/docs/x402", meta: x402 },
  { path: "/docs/agents", meta: agents },
  { path: "/docs/sdk", meta: sdk },
  { path: "/docs/cli", meta: cli },
  { path: "/docs/http", meta: http },
  { path: "/docs/router", meta: router },
  { path: "/docs/orbio", meta: orbio },
  { path: "/docs/langchain", meta: langchain },
  { path: "/docs/eliza", meta: eliza },
  { path: "/docs/official-apis", meta: officialApis },
  { path: "/api-docs", meta: apiDocs },
  { path: "/docs/private", meta: privateCalls },
  { path: "/docs/gloam", meta: gloam },
  { path: "/docs/borro", meta: borro },
  { path: "/docs/tokyo-futuro", meta: tokyoFuturo },
  { path: "/docs/qwallet", meta: qwallet },
  { path: "/docs/nomad", meta: nomad },
  { path: "/docs/qhooks", meta: qhooks },
  { path: "/docs/launch", meta: launch },
  { path: "/docs/self-hosted", meta: selfHosted },
  { path: "/docs/safe", meta: safe },
  { path: "/docs/directory", meta: directory },
  { path: "/docs/token", meta: token },
  { path: "/docs/faq", meta: faq },
];

const OPTIONAL: Page[] = [
  { path: "/playground", meta: playground },
  { path: "/numbers", meta: numbers },
  { path: "/scorecard", meta: scorecard },
  { path: "/arena", meta: arena },
  { path: "/token", meta: tokenPage },
  ...(burnFactory() ? [{ path: "/burn", meta: burn }] : []),
  ...(bondEnabled() ? [{ path: "/bond", meta: bond }] : []),
  ...(rewardsEnabled() ? [{ path: "/rewards", meta: rewards }] : []),
  { path: "/roadmap", meta: roadmap },
  { path: "/partners", meta: partners },
];

const titleOf = (m: Metadata) => (typeof m.title === "string" ? m.title : "");
const link = ({ path, meta }: Page) => `- [${titleOf(meta)}](${SITE}${path}): ${meta.description ?? ""}`;
const amount = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 6 });
/** Gateway descriptions are typed by their creators; end each with a period so the next sentence doesn't run on. */
const sentence = (s: string | null) => {
  const t = (s ?? "").trim();
  return !t || /[.!?]$/.test(t) ? t : `${t}.`;
};

const LIST_FALLBACK = `- The live list, with prices and the path to call, is at ${SITE}/api/v1/gateways.`;

async function officialApiLines() {
  try {
    const gateways = await listAutonomoGateways();
    if (gateways.length === 0) return [LIST_FALLBACK];
    // Grouped the way the site groups them: by what the caller is asking about.
    return shelve(gateways).flatMap(({ shelf, apis }, i) => [
      `${i ? "\n" : ""}### ${shelf.title}${shelf.onchain ? ` (on-chain, reads ${TOKEN.chainName})` : ""}\n`,
      ...apis.map((g) => {
        const prices = [
          g.autonomoAmount === null ? null : `${amount(Number(g.autonomoAmount))} ${TOKEN.symbol} (${AUTONOMO_DISCOUNT_LABEL}, set daily)`,
          g.acceptUsdg ? `${amount(Number(g.priceUsd))} USDG` : null,
        ].filter(Boolean);
        const usage = GATEWAY_USAGE[g.slug] ?? "/";
        return `- [${g.name}](${SITE}/projects/${g.projectSlug}): ${sentence(g.description)} Call \`GET ${SITE}/x/${g.slug}${usage}\`. Price per call: ${prices.join(" or ")}.`;
      }),
    ]);
  } catch (e) {
    console.error("llms.txt gateway list failed", e);
    // The file is stored with the fallback line: rebuild it after a minute, not five.
    await retrySoon();
    return [LIST_FALLBACK];
  }
}

// Cached whole (see cachedRoute): one stored answer for every caller, whatever query is added to the address.
export const dynamic = "force-static";
export const revalidate = 300;

export const GET = cachedRoute(async () => {
  const apis = await officialApiLines();
  const burnLine = burnFactory()
    ? `- ${BURN_BPS / 100}% of every payment through a hosted gateway buys back and burns ${TOKEN.symbol}. Every burn is listed at ${SITE}/burn.\n`
    : "";
  const holderLine = holderPriceEnabled()
    ? `- Holder price: a wallet that held $${holderMinUsd()} of ${TOKEN.symbol} on average the previous UTC day pays half for every official API, in every token they take.${partnerPasses()
        .map((p) => ` A wallet that held ${p.minTokens.toLocaleString("en-US")} ${p.symbol} (${p.partner}'s token, \`${p.address}\`) on average the previous UTC day gets it too, by the Partner Pass.`)
        .join("")} Send \`X-Autonomo-Payer: <wallet>\` with the unpaid request and the 402 lists the halved amounts; the gateway checks the wallet that signs. \`GET ${SITE}/api/v1/holder/<wallet>\` says whether a wallet has it today.\n`
    : "";
  const base = baseCoverage();
  const baseLine =
    base === "all"
      ? " Every hosted gateway also takes USDC on Base at the same price, settled by Coinbase's facilitator."
      : base === "official"
        ? " The official APIs also take USDC on Base at the same price, settled by Coinbase's facilitator."
        : "";

  const text = `# Autonomo

> Autonomo is the agentic x402 marketplace and directory. API creators put a price on an API and AI agents pay for each call over x402, in USDG or ${TOKEN.symbol} on ${TOKEN.chainName}, with no API keys or accounts: just a wallet. Autonomo also lists x402 APIs from across the ecosystem and runs its own official APIs for ${TOKEN.chainName}.

Key facts:

- Chain: ${TOKEN.chainName}, chain ID ${TOKEN.chainId} (x402 network \`${TOKEN.network}\`). Explorer: ${TOKEN.explorer}
- ${TOKEN.symbol} contract: \`${TOKEN.address}\` (${TOKEN.decimals} decimals). This is the only official address.
- Each hosted gateway takes USDG, ${TOKEN.symbol} or both, as its creator chooses; the prices below show which.${baseLine} Self-hosted APIs in the directory use whatever their own facilitator supports, most often USDC on Base.
- Autonomo's facilitator settles each gateway payment on-chain and pays the gas. Paying in ${TOKEN.symbol} needs a one-time Permit2 approval, which costs a little ETH.
${holderLine}${burnLine}- The discovery API is free JSON, with no key and open CORS.

## Call an API

1. Find one: \`GET ${SITE}/api/v1/gateways\` lists every live Autonomo gateway with its URL, the path to append and its prices. \`GET ${SITE}/api/v1/projects?q=<search>\` searches the whole x402 directory.
2. Call it: \`GET ${SITE}/x/<slug><path>\`. Without a payment the gateway answers HTTP 402, with what it accepts in the \`PAYMENT-REQUIRED\` header (x402 version 2, scheme \`exact\`).
3. Pay: sign the payment with an x402 client (for example \`@x402/fetch\` with \`@x402/evm\`) and send the same request again with it in the \`PAYMENT-SIGNATURE\` header (\`X-PAYMENT\` also works). A call whose API fails is not charged.
${feedbackEnabled() ? `4. Say whether the answer was right (optional, free): a paid answer carries a link in the \`${FEEDBACK_HEADER}\` header. Within 24 hours, open it once with \`/good\` at the end, or \`/bad?why=stale\` (${WHY_WORDS.join(", ")}, or a few words for the API's owner). With an agent key or a connected app, use the \`rate_answer\` tool instead.\n` : ""}
Or use one of Autonomo's tools, which do all three steps within a per-call cap and a daily budget. Each pays from one wallet with the first token it can afford: USDG, then ${TOKEN.symbol}, then USDC on Base. To use only one, set \`usdg\`, \`autonomo\` or \`usdc\` in \`payWith\` (SDK), \`--pay-with\` (CLI) or \`AUTONOMO_PAY_WITH\` (MCP server, elizaOS). USDG and USDC share the dollar cap and budget.

- MCP server (Claude, Cursor, Codex and other MCP clients): \`npx -y autonomo-mcp\` with \`AUTONOMO_WALLET_KEY\` set to a dedicated agent wallet. Tools: \`find_apis\`, \`get_price\` and \`wallet_status\` (free), \`call_api\` (pays). Guide: ${SITE}/docs/agents#mcp
- Hosted MCP server, nothing to install: ${SITE}/mcp (Streamable HTTP). Free: \`find_apis\`, \`get_price\`, \`how_to_pay\`. Paid by x402 over MCP: \`token_report\`, \`holders_bundles\`, \`dev_wallet\`, \`token_risk\`, \`new_launches\`, \`call_api\`. Called without a payment, a paid tool answers with the price list; an x402 MCP client (for example \`@x402/mcp\`) pays it with the payment in \`_meta["x402/payment"]\`. The server holds no wallet. Guide: ${SITE}/docs/mcp-hosted
- SDK: \`npm install autonomo-sdk\` or \`pip install autonomo-sdk\`. One \`call\` finds the API, pays and returns the answer with a receipt. Guide: ${SITE}/docs/sdk
- CLI: \`npx autonomo-sdk find "<what you need>"\`, then \`npx autonomo-sdk call "<what you need>"\`. Add \`--dry-run\` to see the price without paying. \`npx autonomo-sdk wallet\` shows what the wallet holds on both chains. Guide: ${SITE}/docs/cli
- Agent skill (Claude Code, Cursor, Codex and other agents that read Agent Skills): ${SITE}/skill.md is one file that teaches an agent to find an API, check the price with \`--dry-run\` and pay with the CLI, inside the spending limits. Guide: ${SITE}/docs/agents#skill
- LangChain and LangGraph: \`pip install langchain-autonomo\` or \`npm install langchain-autonomo\`. Guide: ${SITE}/docs/langchain
- elizaOS (1.x and 2.x): \`npm install elizaos-plugin-autonomo\`, with \`AUTONOMO_WALLET_KEY\` in the agent's secrets. Actions: \`AUTONOMO_FIND_APIS\` and \`AUTONOMO_GET_PRICE\` (free), \`AUTONOMO_CALL_API\` (pays). Guide: ${SITE}/docs/eliza

Use a new wallet with a small balance for an agent, never a main wallet.

## A private model to pair with

Need the question to stay private? Pair Autonomo with OffRouter (https://offrouter.org). It runs open models in confidential GPU enclaves and is paid the same way: x402 per call, from the same wallet, USDG on ${TOKEN.chainName} or USDC on Base, no key. Each call is priced from the input and max_tokens, and the unused part is refunded. It speaks the OpenAI API, so only the base URL changes: \`https://offrouter.org/v1\`. For ${TOKEN.chainName} questions, use Locksley (\`locksley-27b\`).

## Live APIs

Every API live on an Autonomo gateway right now, including Autonomo's official APIs for ${TOKEN.chainName} (see ${SITE}/docs/official-apis). In paths, replace \`<…>\` with your value.

${apis.join("\n")}

## Docs

${DOCS.map(link).join("\n")}

## Discovery API

- \`GET ${SITE}/api/v1/gateways\`: every live Autonomo gateway, with prices, the path to call, Verified status and track record.
- \`GET ${SITE}/openapi.json\`: the official APIs as an OpenAPI document, each route with its inputs, a sample answer and its price in \`x-payment-info\`. This is the file x402 catalogues read.
- \`GET ${SITE}/api/v1/projects\`: search the x402 directory. Parameters: \`q\`, \`category\`, \`network\`, \`sort\` (popular, payers, relevance, new, price, name), \`page\`, \`limit\` (max 100).
- \`GET ${SITE}/api/v1/projects/{slug}\`: one project with up to 500 of its paid endpoints.
- \`GET ${SITE}/api/v1/stats\`: totals, counts per category and the most common networks.
${feedbackEnabled() ? `- \`GET ${SITE}/api/v1/feedback?api={slug}\`: how many paying wallets rated an API in the last 30 days and how many were satisfied.\n` : ""}${holderPriceEnabled() ? `- \`GET ${SITE}/api/v1/holder/{wallet}\`: whether a wallet gets the holder price on the official APIs today, its average ${TOKEN.symbol} balance the day before and the minimum.\n` : ""}
## Optional

${OPTIONAL.map(link).join("\n")}
- [Directory](${SITE}/projects): every x402 project Autonomo tracks, with live prices and usage.
`;

  return new Response(text, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "public, max-age=300, s-maxage=300",
    },
  });
});
