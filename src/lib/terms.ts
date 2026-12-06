import "server-only";
import { TOKEN } from "@/lib/constants";
import { baseCoverage } from "@/lib/gateway/gateway";
import { BURN_BPS } from "@/lib/payments/burn";

// One-line meanings for the words a newcomer may not know. A page marks a word with <Term t="..."> and the meaning
// opens on hover, focus or tap. Keep each one to a sentence or two, in plain words.

export type TermKey = "x402" | "402" | "usdg" | "usdc" | "rhc" | "base" | "token" | "burn" | "receipt" | "payer" | "answered" | "typical";

export function glossary(): Record<TermKey, { title: string; text: string }> {
  const base = baseCoverage();
  return {
    x402: { title: "x402", text: "A way for a web address to ask for payment. It answers with a price, the agent pays, then asks again." },
    "402": { title: "402", text: 'The answer that means "payment required". It carries the price.' },
    usdg: { title: "USDG", text: `A dollar coin on ${TOKEN.chainName}. 1 USDG is worth about $1.` },
    usdc: { title: "USDC", text: "A dollar coin. Here it means the one on Base." },
    rhc: { title: TOKEN.chainName, text: "The blockchain where Autonomo's token lives and most payments settle." },
    base: {
      title: "Base",
      text:
        base === "all"
          ? "Coinbase's blockchain. Every API here also takes USDC on Base."
          : base === "official"
            ? "Coinbase's blockchain. Autonomo's own APIs also take USDC on Base."
            : "Coinbase's blockchain.",
    },
    token: { title: TOKEN.symbol, text: `Autonomo's token. Agents can pay with it, and ${BURN_BPS / 100}% of every paid call goes to burning it.` },
    burn: { title: "Burned", text: "Sent to an address nobody controls, so those tokens are gone for good." },
    receipt: { title: "Receipt", text: "A transaction on the chain that anyone can open and check, without trusting us." },
    // These three follow the track record's own rules: src/lib/directory/track-record.ts.
    payer: {
      title: "Who counts",
      text: "Each wallet that paid in the last 30 days, once. The API's own wallets and Autonomo's test wallets don't count. The Playground counts as one.",
    },
    answered: {
      title: "Answered",
      text: "Paid calls from verified customers that the API answered without an error. When it fails, the payment isn't taken.",
    },
    typical: { title: "Typical answer", text: "The middle time of its paid calls in the last 30 days: half were faster, half slower." },
  };
}
