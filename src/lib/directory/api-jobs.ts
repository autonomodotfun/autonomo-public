// The homepage's shop window: the APIs on Autonomo grouped by the job an agent has, where api-shelves.ts groups them by
// what they are about. Each has a line in plain words, an icon and a few fields of its own example answer (the one its
// Bazaar listing carries, bazaar-examples.json), so nothing shown here is made up. An API that isn't listed below, such
// as a creator's new one, goes under "More" with its own description.

import examples from "@/lib/gateway/bazaar-examples.json";
import { isRetired } from "@/lib/gateway/retired";

export type JobId = "token" | "sign" | "address" | "now" | "web" | "more";
export type Job = { id: JobId; title: string; about: string };

export const JOBS: Job[] = [
  { id: "token", title: "Check a token", about: "Before buying: who holds it, who made it and what it trades like." },
  { id: "sign", title: "Before you sign", about: "What a swap or a transaction would cost and do." },
  { id: "address", title: "Know an address", about: "Who you're paying, what they hold and what happened." },
  { id: "now", title: "What's happening", about: "New launches, gas, the US economy and open jobs." },
  { id: "web", title: "Check the web", about: "Websites, pages and other paid APIs." },
];
const MORE: Job = { id: "more", title: "More", about: "Other APIs listed on Autonomo." };

/** A 24 by 24 line drawing. */
export const MORE_ICON = "M5 5h5v5H5zM14 5h5v5h-5zM5 14h5v5H5zM14 14h5v5h-5z";

type Info = { job: JobId; line: string; icon: string; show?: readonly string[] };

// Within a job, the order shown. `show` names fields of the example answer as paths: a.b for a field inside another,
// a[].b for that field in each item of a list, a[2] to keep a list's first two items.
const INFO: Record<string, Info> = {
  "token-risk": {
    job: "token",
    line: "Is this launch safe? Holders, dev wallet and trading, as one score.",
    icon: "M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6zM9 12l2 2 4-4",
    show: ["risk.level", "risk.score", "holders.count", "holders.top10Percent", "market.graduated"],
  },
  "token-report": {
    job: "token",
    line: "Every check on one token in a single report, with a green, orange or red light.",
    icon: "M6 3h9l4 4v14H6zM15 3v4h4M9 12h7M9 16h5",
    show: ["verdict.light", "verdict.line", "holders.top10WalletsPercent", "price.exitLiquidityUsd"],
  },
  "holders-bundles": {
    job: "token",
    line: "Who really holds it: top wallets, snipers and linked groups.",
    icon: "M5 17a3 3 0 1 0 6 0 3 3 0 1 0-6 0M13 17a3 3 0 1 0 6 0 3 3 0 1 0-6 0M9 6a3 3 0 1 0 6 0 3 3 0 1 0-6 0M10.5 8.5 8.5 14M13.5 8.5l2 5.5",
    show: ["summary.largestWalletPercent", "summary.top10WalletsPercent", "summary.snipersBoughtPercent", "summary.snipersStillHoldPercent", "summary.linkedGroupsPercent"],
  },
  "buyers-sellers": {
    job: "token",
    line: "Who is buying it and who is selling, in the last hour, day or week.",
    icon: "M8 19V5M4.5 8.5 8 5l3.5 3.5M16 5v14M12.5 15.5 16 19l3.5-3.5",
    show: ["wallets.buying", "buyers_now.moved_away", "wallets.selling", "wallets.net_usd"],
  },
  "dev-wallet": {
    job: "token",
    line: "What the creator bought, sold, burned and claimed.",
    icon: "M4 7h16v12H4zM4 7l2-3h12l2 3M15 13h2",
    show: ["supply.holdsPercent", "supply.boughtPercent", "supply.soldPercent", "supply.burnedPercent", "fees.claimedEth"],
  },
  "insider-check": {
    job: "token",
    line: "Who controls a launch: wallets it exempted, bundles, and what else they launched.",
    icon: "M12 4a3 3 0 1 0 0 6 3 3 0 1 0 0-6M6 20c0-3.3 2.7-6 6-6s6 2.7 6 6M3 8l3 2M21 8l-3 2M3 15h3M21 15h-3",
    show: ["verdict.control", "verdict.serial", "launch.firstBuyEth", "bundles.blocksRead"],
  },
  "token-lookup": {
    job: "token",
    line: "Price, market cap and last trade for any token.",
    icon: "M10 4a6 6 0 1 0 0 12 6 6 0 1 0 0-12M15 15l5 5M8 10h4",
    show: ["symbol", "priceUsd", "marketCapUsd", "lastTrade.side", "venue"],
  },
  "token-chart": {
    job: "token",
    line: "Price candles from its own trades, with RSI, EMA and other indicators.",
    icon: "M6 3v18M4 7h4v9H4zM12 4v16M10 8h4v5h-4zM18 5v15M16 9h4v7h-4z",
    show: ["interval", "candles[2].close", "candles[2].volume_usd", "indicators.rsi"],
  },
  "tx-preview": {
    job: "sign",
    line: "What a transaction would do, before anyone signs it.",
    icon: "M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6zM9.5 12a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0",
    show: ["outcome.result", "gas.fee_usd", "balance_changes[].symbol", "balance_changes[].change", "approvals[].spender_name", "approvals[].unlimited"],
  },
  "safe-swap": {
    job: "sign",
    line: "A swap quote that checks the token first.",
    icon: "M4 8h13M14 4l4 4-4 4M20 16H7M10 12l-4 4 4 4",
    show: ["verdict", "price_impact_pct", "round_trip_loss_pct", "checks.risk.level"],
  },
  "sell-check": {
    job: "sign",
    line: "Can this wallet sell the token now, and what would really arrive?",
    icon: "M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M3 12h12M11 8l4 4-4 4",
    show: ["verdict", "simulated.receives_usd", "simulated.in", "parts[].pct", "parts[].lost_pct"],
  },
  "trade-check": {
    job: "sign",
    line: "One call that checks a buy or a sale, runs it first, and hands back the transactions to sign.",
    icon: "M4 6h10M4 12h7M4 18h5M14 16l3 3 5-6",
    show: ["verdict", "pays.usd", "receives.usd", "sold_back.lost_pct", "checks[].code", "checks[].status"],
  },
  "token-compare": {
    job: "token",
    line: "Up to 10 tokens side by side: price, what a trade costs, and whether they can be sold.",
    icon: "M6 20V10M12 20V4M18 20v-7M4 20h16",
    show: ["tokens[].symbol", "tokens[].round_trip_loss_pct", "tokens[].sell_test", "tokens[].money_to_sell_into_usd"],
  },
  "pool-depth": {
    job: "sign",
    line: "What a buy or a sell of any size would really cost.",
    icon: "M3 8c3-3 6 3 9 0s6-3 9 0M3 13c3-3 6 3 9 0s6-3 9 0M3 18c3-3 6 3 9 0s6-3 9 0",
    show: ["price", "buy[2].usd", "buy[2].impact_pct", "buy[2].cost_pct"],
  },
  "stock-token-gap": {
    job: "sign",
    line: "How far a Stock Token trades from the real share.",
    icon: "M4 19V5M4 19h16M7 14l4-4 3 2 5-6",
    show: ["token.symbol", "state", "gap_pct", "reference.source", "reference.priceUsd", "pool.priceUsd"],
  },
  "stock-company": {
    job: "token",
    line: "The company behind a Stock Token: SEC filings, figures and insider trades.",
    icon: "M4 21h16M6 21V5h8v16M14 9h4v12M9 8h2M9 12h2M9 16h2",
    show: ["token.symbol", "company.name", "flags", "filings.latestAnnual.form", "filings.latestAnnual.filed", "insiders.openMarket.sells.valueUsd"],
  },
  "stoa-quote": { job: "sign", line: "A swap quote from Stoa's router, across every venue it reads.", icon: "M4 20h16M6 20V9M10 20V9M14 20V9M18 20V9M3 9h18l-9-5z" },
  "stoa-safety": { job: "sign", line: "A buy and a sell-back simulated through Stoa's router before you buy.", icon: "M4 20h16M6 20V9M18 20V9M3 9h18l-9-5zM9.5 14l2 2 3.5-4" },
  "address-profile": {
    job: "address",
    line: "What an address is before you pay it, approve it or trust it.",
    icon: "M8 8a4 4 0 1 0 8 0 4 4 0 1 0-8 0M4 21c1-5 4-7 8-7s7 2 8 7",
    show: ["kind", "contract.name", "contract.verified", "safe.threshold", "safe.official", "labels[].name"],
  },
  "wallet-check": {
    job: "address",
    line: "Is a wallet on a sanctions list, and what approvals has it left open?",
    icon: "M3 7h16v13H3zM3 7l13-3v3M8 13.5l2 2 4-4",
    show: ["flags[].text", "sanctions.listed", "sanctions.entries[].name", "sanctions.list.publishedAt", "approvals.count"],
  },
  "key-exposure": {
    job: "address",
    line: "Is a wallet's public key already visible on chain, and what revealed it?",
    icon: "M4 14a4 4 0 1 0 8 0 4 4 0 1 0-8 0M11 11l8-8M16 6l3 3M13.5 8.5l2 2",
    show: ["kind", "verdict", "visibleOwners", "ownerCount", "threshold", "owners[].verdict"],
  },
  "wallet-portfolio": {
    job: "address",
    line: "Everything a wallet holds, in dollars.",
    icon: "M3 7h16v13H3zM3 7l13-3v3M15 13h4v3h-4z",
    show: ["totalUsd", "tokens[].symbol", "tokens[].valueUsd", "unpriced"],
  },
  "trader-profile": {
    job: "address",
    line: "A wallet's trading record: what it traded, what it made and how long it held.",
    icon: "M4 19h16M5 15l4-4 3 3 6-7M15 7h3v3",
    show: ["stats.trades", "stats.tokens", "stats.realized_usd", "positions[].symbol"],
  },
  "tx-explainer": {
    job: "address",
    line: "What a past transaction did, in one plain sentence.",
    icon: "M5 4h14v12H9l-4 4zM9 9h6M9 12h4",
    show: ["status", "summary", "method.name", "feeUsd"],
  },
  "payment-check": {
    job: "address",
    line: "Did an x402 payment settle, and who got it?",
    icon: "M4 6h16v12H4zM4 10h16M8 15l1.5 1.5L13 13",
    show: ["paid", "x402Settlement", "time", "payments[].asset", "payments[].amount"],
  },
  "new-launches": {
    job: "now",
    line: "The newest token launches, minute by minute.",
    icon: "M12 3c4 3 5 7 4 11H8c-1-4 0-8 4-11zM8 14l-3 4h14l-3-4M12 18v3",
    show: ["count", "launches[1].symbol", "launches[1].ageMinutes", "launches[1].marketCapUsd"],
  },
  "gas-now": {
    job: "now",
    line: "Gas right now, and what common actions cost.",
    icon: "M5 20V5h8v15M4 20h10M13 9h3l2 2v6a1.5 1.5 0 0 0 3 0V9l-3-3M7 9h4",
    show: ["gasPriceGwei", "costs[2].action", "costs[2].feeUsd"],
  },
  "macro-brief": {
    job: "now",
    line: "US inflation, jobs and the yield curve, as the agencies published them.",
    icon: "M5 19 19 5M5 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0M15 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
    show: ["inflation.cpiYoY.value", "inflation.cpiYoY.period", "labor.unemploymentRate.value", "rates.yields.2y", "rates.yields.10y", "rates.spreadsBps.10y-2y"],
  },
  "public-data": {
    job: "now",
    line: "US public records: SEC filings, the OFAC list, BLS series and Treasury yields.",
    icon: "M5 6c0-1.7 3.1-3 7-3s7 1.3 7 3-3.1 3-7 3-7-1.3-7-3zM5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3",
    show: ["source", "curves[2].date", "curves[2].2y", "curves[2].10y"],
  },
  "tokyo-futuro-job-finder": {
    job: "now",
    line: "Open paid jobs an agent can take on Tokyo Futuro.",
    icon: "M4 8h16v11H4zM9 8V5h6v3M4 13h16",
    show: ["query", "matches", "jobs[1].title", "jobs[1].rewardZeni"],
  },
  "website-check": {
    job: "web",
    line: "Who is behind a website, and how old it is.",
    icon: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18",
    show: ["host", "registration.registered", "registration.registrar", "certificate.valid", "certificate.issuer", "site.httpStatus"],
  },
  "page-reader": {
    job: "web",
    line: "A web page as clean text, with its links and addresses.",
    icon: "M5 4h14v16H5zM8 8h8M8 12h8M8 16h5",
    show: ["title", "text", "words", "truncated"],
  },
  "endpoint-health": {
    job: "web",
    line: "Is a paid API up, and does it really take payment?",
    icon: "M3 12h4l2-6 4 12 2-6h6",
    show: ["verdict", "payable", "httpStatus", "ms"],
  },
};

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const MAX_TEXT = 90;

/** A value as it's shown: long text cut short, long numbers rounded. */
function tidy(v: Json): Json {
  if (typeof v === "string") return v.length > MAX_TEXT ? `${v.slice(0, MAX_TEXT - 1).trimEnd()}…` : v;
  if (typeof v === "number" && !Number.isInteger(v)) return Number(v.toPrecision(Math.abs(v) >= 1 ? 6 : 4));
  return v;
}

/** Only the named fields of an answer, in the order named. A field the answer doesn't have throws. */
export function pickFields(answer: Json, paths: readonly string[]): Json {
  const fields = new Map<string, string[]>();
  for (const path of paths) {
    const [head, ...rest] = path.split(".");
    fields.set(head, [...(fields.get(head) ?? []), ...(rest.length ? [rest.join(".")] : [])]);
  }
  const out: { [key: string]: Json } = {};
  for (const [head, inner] of fields) {
    const list = head.match(/^(\w+)\[(\d*)\]$/);
    const key = list ? list[1] : head;
    const from = answer as { [key: string]: Json };
    if (answer === null || typeof answer !== "object" || Array.isArray(answer) || !(key in from)) throw new Error(`no field ${key}`);
    const value = from[key];
    if (list) {
      if (!Array.isArray(value) || !value.length) throw new Error(`${key} isn't a list`);
      out[key] = value.slice(0, list[2] ? Number(list[2]) : undefined).map((item) => (inner.length ? pickFields(item, inner) : tidy(item)));
    } else {
      out[key] = inner.length ? pickFields(value, inner) : tidy(value);
    }
  }
  return out;
}

/** An API's example answer, cut to the fields shown. Null when it has none. */
export function exampleOf(slug: string): Json {
  const answer = (examples as unknown as Record<string, Json>)[slug];
  const show = INFO[slug]?.show;
  return answer && show ? pickFields(answer, show) : null;
}

export type ReportExample = { address: string; symbol: string; light: "green" | "orange" | "red"; facts: string[]; updatedAt: string; disclaimer: string };

const field = (o: unknown, key: string): unknown => (o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, unknown>)[key] : undefined);

/** The homepage's example answer (src/components/home/mcp-hero.tsx): Token Report's saved one, the same as its Bazaar
 * listing carries, cut to its light and first three facts. Null when the answer lacks any of it, so the example is left
 * out rather than shown wrong; api-jobs.test.ts checks the saved answer has it all. */
export function reportExample(answer: unknown = (examples as unknown as Record<string, unknown>)["token-report"]): ReportExample | null {
  const token = field(answer, "token");
  const verdict = field(answer, "verdict");
  const [address, symbol, light, facts] = [field(token, "address"), field(token, "symbol"), field(verdict, "light"), field(verdict, "facts")];
  const [updatedAt, disclaimer] = [field(answer, "updatedAt"), field(answer, "disclaimer")];
  if (typeof address !== "string" || typeof symbol !== "string" || typeof updatedAt !== "string" || typeof disclaimer !== "string") return null;
  if (light !== "green" && light !== "orange" && light !== "red") return null;
  if (!Array.isArray(facts) || !facts.length || !facts.every((f) => typeof f === "string" && f.length > 0)) return null;
  return { address, symbol, light, facts: facts.slice(0, 3), updatedAt, disclaimer };
}

export const apiInfo = (slug: string): Info | null => INFO[slug] ?? null;
export const LISTED = Object.keys(INFO);

/** The APIs by job, in order, leaving out retired APIs and jobs with none. */
export function byJob<T extends { slug: string }>(apis: T[]): { job: Job; apis: T[] }[] {
  const rank = (slug: string) => (LISTED.includes(slug) ? LISTED.indexOf(slug) : LISTED.length);
  return [...JOBS, MORE]
    .map((job) => ({
      job,
      apis: apis.filter((a) => !isRetired(a.slug) && (INFO[a.slug]?.job ?? "more") === job.id).sort((a, b) => rank(a.slug) - rank(b.slug)),
    }))
    .filter((g) => g.apis.length > 0);
}
