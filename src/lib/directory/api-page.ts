// What an official API's page shows beyond its numbers: its example answer in plain words, and how to call it from
// Claude Code, the SDK or plain HTTP. Kept free of server-only imports so it can be tested on its own.

import examples from "@/lib/gateway/bazaar-examples.json";
import { TOKEN } from "@/lib/constants";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const at = (v: Json | undefined, path: string): Json | undefined =>
  path.split(".").reduce<Json | undefined>((o, k) => (o && typeof o === "object" && !Array.isArray(o) ? o[k] : undefined), v);
const num = (v: Json | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const pct = (v: number) => `${Number(v.toFixed(1))}%`;
const usd = (v: number) => `$${new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(v).toLowerCase()}`;

export type PlainLine = [label: string, value: string];

/**
 * An API's example answer (the real one in bazaar-examples.json) said in plain words, a line per fact. Empty for an
 * API that has none written yet, or when the example lacks a field a line needs.
 */
export function plainWords(slug: string): PlainLine[] {
  const answer = (examples as unknown as Record<string, Json>)[slug];
  if (!answer) return [];
  const lines: (PlainLine | null)[] = [];
  if (slug === "token-report") {
    const light = at(answer, "verdict.light");
    const holders = num(at(answer, "holders.count"));
    const top10 = num(at(answer, "holders.top10WalletsPercent"));
    const exit = num(at(answer, "price.exitLiquidityUsd"));
    const holds = num(at(answer, "dev.holdsPercent"));
    const sold = num(at(answer, "dev.soldPercent"));
    lines.push(
      typeof light === "string" ? ["Light", light[0].toUpperCase() + light.slice(1)] : null,
      holders !== null ? ["Holders", `${holders.toLocaleString("en")} wallets hold it`] : null,
      top10 !== null ? ["Top 10 wallets", `hold ${pct(top10)} of the supply`] : null,
      exit !== null ? ["Selling", `a seller can get about ${usd(exit)} out of the pool`] : null,
      holds !== null && sold !== null ? ["The creator", `holds ${pct(holds)} and has sold ${pct(sold)}`] : null,
    );
  }
  return lines.filter((l): l is PlainLine => l !== null);
}

// A second token for the examples that need two: PONS.
const OTHER_TOKEN = "0x39dbed3a2bd333467115de45665cc57f813c4571";

/** A question to ask Claude Code once the Autonomo tools are added, per API. */
const ASK: Record<string, string> = {
  "token-report": `Get a Token Report on ${TOKEN.address}`,
  "token-risk": `Is ${TOKEN.address} safe to buy?`,
  "holders-bundles": `Who holds ${TOKEN.address}? Any bundles or snipers?`,
  "buyers-sellers": `Who is buying and who is selling ${TOKEN.address} today?`,
  "dev-wallet": `What has the creator of ${TOKEN.address} bought and sold?`,
  "insider-check": `Who really controls the launch of ${TOKEN.address}? Run an insider check`,
  "token-lookup": `What's the price of ${TOKEN.address}?`,
  "token-chart": `Show me 1-hour candles for ${TOKEN.address}`,
  "pool-depth": `How much of ${TOKEN.address} can I sell before the price moves 5%?`,
  "sell-check": `Can wallet 0xWALLET_ADDRESS sell all its ${TOKEN.address} now, and what would arrive?`,
  "trade-check": `Check a $50 buy of ${TOKEN.address} for my wallet 0xWALLET_ADDRESS and give me the transactions to sign`,
  "token-compare": `Compare ${TOKEN.address} and ${OTHER_TOKEN} for a $100 buy`,
  "new-launches": `What launched on ${TOKEN.chainName} in the last hour?`,
  "gas-now": `What does gas cost on ${TOKEN.chainName} right now?`,
  "website-check": "Is example.com a real, safe site?",
  "page-reader": "Read https://example.com and sum it up",
  "trader-profile": "What has wallet 0xWALLET_ADDRESS traded on Robinhood Chain, and did it make money?",
  "wallet-check": "Is 0x098b716b8aaf21512996dc57eb0615e2383e2f96 on a sanctions list? Check it on Base",
  "key-exposure": "Is the public key of 0x92a99FBD386F87277b6009BFF4C56728Ec5f7354 already visible on chain?",
  "stock-company": "What has the company behind the AAPL Stock Token filed lately, and are insiders selling?",
  "macro-brief": "What are US inflation and the yield curve doing right now?",
  "public-data": "Get the Treasury yield curve for the last 5 days",
};

/** The SDK's shortcut for an API (see SHORTCUTS in sdk/typescript/src/cli.ts), with an example argument. */
const SHORTCUT: Record<string, string> = {
  "token-lookup": `price ${TOKEN.address}`,
  "new-launches": "launches 5",
  "token-risk": `risk ${TOKEN.address}`,
  "holders-bundles": `holders ${TOKEN.address}`,
  "dev-wallet": `dev ${TOKEN.address}`,
  "tx-explainer": "tx 0xTRANSACTION_HASH",
  "payment-check": "payment 0xTRANSACTION_HASH",
  "wallet-portfolio": "portfolio 0xWALLET_ADDRESS",
  "gas-now": "gas",
  "page-reader": "read https://example.com",
  "website-check": "site example.com",
  "endpoint-health": "health https://example.com/paid",
  "tokyo-futuro-job-finder": 'jobs "write a summary"',
};

/** Example values for the placeholders in an API's usage path, so a command can be pasted as it is. */
const FILL: Record<string, string> = {
  "token contract address": TOKEN.address,
  "contract address": TOKEN.address,
  "Stock Token address": "0xSTOCK_TOKEN_ADDRESS",
  "any address": "0xANY_ADDRESS",
  "wallet address": "0xWALLET_ADDRESS",
  "transaction hash": "0xTRANSACTION_HASH",
  "url-encoded https:// link": "https%3A%2F%2Fexample.com",
  "website link or domain": "example.com",
  ticker: "AAPL",
  dollars: "50",
  "2 to 10 token contract addresses, separated by commas": `${TOKEN.address},${OTHER_TOKEN}`,
  "what you need done": "summarize+a+document",
  "the work you're after": "write+a+summary",
};

/** An API's usage path with every placeholder filled: the first form only, without the optional parts. */
export function examplePath(usage: string): string {
  const path = usage.split(" (")[0].split(" or /")[0];
  return path.replace(/<([^>]+)>/g, (_, name: string) => FILL[name] ?? name.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, ""));
}

const MCP_ADD = "claude mcp add autonomo -e AUTONOMO_WALLET_KEY=0xYOUR_AGENT_WALLET_KEY -- npx -y autonomo-mcp";

export type CallWay = { id: string; label: string; code: string };

/** How to call an API three ways. Lines starting with # are comments. */
export function callWays({ slug, name, usage, site }: { slug: string; name: string; usage: string; site: string }): CallWay[] {
  const path = examplePath(usage);
  const sdk = SHORTCUT[slug] ?? `call --slug ${slug} --path "${path}"`;
  const ask = ASK[slug] ?? `Use the ${name} API on Autonomo for …`;
  return [
    { id: "claude", label: "Claude Code", code: `# Once: give Claude Code a wallet and the Autonomo tools\n${MCP_ADD}\n\n# Then just ask\n"${ask}"` },
    {
      id: "sdk",
      label: "SDK",
      code: `# See the price without paying\nnpx autonomo-sdk ${sdk} --dry-run\n\n# Pay and print the answer, within your spending limits\nnpx autonomo-sdk ${sdk}`,
    },
    {
      id: "http",
      label: "Plain HTTP",
      code: `# Ask without paying: the answer is a 402 with the price\ncurl -i "https://${site}/x/${slug}${path}"\n\n# Pay it with any x402 client and ask again`,
    },
  ];
}
