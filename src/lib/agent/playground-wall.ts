import { exampleQuestion } from "@/lib/agent/playground";

// The wall on the Playground: one tile for each API the agent can pay. A tile shows a short name, turns into a short
// question when it's pointed at, and asks the API's example question (EXAMPLE_QUESTIONS in playground.ts) when it's
// clicked. An API without a line here shows its own name and its example question.

type TileText = { label?: string; question: string };

export const TILES: Record<string, TileText> = {
  "new-launches": { question: "What launched just now?" },
  "token-lookup": { question: "What's the price of $AUTONOMO?" },
  "token-risk": { question: "Is $AUTONOMO safe?" },
  "holders-bundles": { question: "Who holds $AUTONOMO?" },
  "buyers-sellers": { question: "Who is buying $AUTONOMO?" },
  "token-report": { question: "A full report on $AUTONOMO?" },
  "insider-check": { question: "Who controls the launch?" },
  "safe-swap": { question: "Is this swap a good idea?" },
  "pool-depth": { question: "What would a $100 buy lose?" },
  "sell-check": { question: "Can this wallet sell now?" },
  "trade-check": { question: "Check a buy before I sign?" },
  "token-compare": { question: "Which costs less to trade?" },
  "token-chart": { question: "Show the $AUTONOMO chart" },
  "stock-token-gap": { question: "Is AAPL's token fairly priced?" },
  "stock-company": { question: "What did Apple file lately?" },
  "address-profile": { question: "What is this address?" },
  "wallet-check": { question: "Is this wallet sanctioned?" },
  "key-exposure": { question: "Is its public key visible?" },
  "wallet-portfolio": { question: "What does this wallet hold?" },
  "trader-profile": { question: "Did this trader make money?" },
  "dev-wallet": { question: "What did the creator do?" },
  "tx-preview": { question: "What would this transfer do?" },
  "tx-explainer": { question: "What did this transaction do?" },
  "payment-check": { question: "Did this payment settle?" },
  "gas-now": { question: "What is gas now?" },
  "endpoint-health": { question: "Is this API up?" },
  "website-check": { question: "Is autonomo.fun safe?" },
  "page-reader": { question: "What does this page say?" },
  "tokyo-futuro-job-finder": { label: "Tokyo Futuro Jobs", question: "Any jobs counting payouts?" },
  "stoa-safety": { label: "Stoa Safety", question: "Can $AUTONOMO be sold?" },
  "stoa-quote": { label: "Stoa Quote", question: "What would 10 USDG buy?" },
  paparazzi: { question: "What's in the news?" },
  "latens-size": { label: "Latens GPU Sizer", question: "Which GPU does Llama need?" },
  kestrel: { question: "Does a known exploit work?" },
};

export function tileFor(slug: string, name: string) {
  const ask = exampleQuestion(slug, name);
  return { label: TILES[slug]?.label ?? name, question: TILES[slug]?.question ?? ask, ask };
}
