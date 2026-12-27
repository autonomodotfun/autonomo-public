import { encodeFunctionData, erc20Abi, parseUnits } from "viem";
import { z } from "zod";
import { chartForModel, decimalsOf, ETH_AS_TOKEN, gpuSizeForModel, newsForModel, shorten, swapForModel } from "@/lib/agent/agent-answers";
import { TOKEN } from "@/lib/constants";
import { USDC_BASE, USDG } from "@/lib/payments/payments";

// Every API listed on Autonomo as a typed tool for the AI agent: the official ones and the ones other teams run. The
// model only fills in validated inputs: our code builds the URL, so it can never choose a host, a payee or a price.
// The Playground lists only APIs that have a tool here (AGENT_SLUGS).

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const decimalAmount = z.string().regex(/^(?=.*[1-9])\d{1,30}(\.\d{1,18})?$/);
const chain = z.enum(["robinhood", "base"]).optional().describe("robinhood when left out");
const stock = z.string().regex(/^(0x[0-9a-fA-F]{40}|[A-Za-z][A-Za-z.]{0,7})$/).describe("A ticker such as AAPL, or the Stock Token's address");
const swapToken = z.string().regex(/^(ETH|0x[0-9a-fA-F]{40})$/);

type ToolSpec<S extends z.ZodObject> = {
  slug: string;
  description: string;
  input: S;
  /** Throws a ToolInputError when the input can't be turned into a call. Nothing is paid then. */
  path: (input: z.infer<S>) => string | Promise<string>;
  /** Shortens a long answer before the model reads it, keeping what an answer needs (results are cut at 8,000 characters). */
  forModel?: (data: unknown, input: Record<string, unknown>) => unknown;
  /** Takes up to a minute, so it gets longer than the others. */
  slow?: boolean;
  /** Priced above what the agent pays for an ordinary call: allowed once in a question and a few times a day (playground-pay.ts). */
  costly?: boolean;
};

/** What's wrong with an input, in words the model can act on. */
export class ToolInputError extends Error {}

const HOLDERS_SHOWN = 10;
const GROUPS_SHOWN = 5;
const SNIPERS_SHOWN = 5;
const SAME_BLOCKS_SHOWN = 3;

/**
 * Holders & Bundles lists 30 holders, every linked group and up to 40 snipers, so a full answer runs past the cut and
 * would lose its end. The model gets the flags and summary whole, the largest holders, groups and snipers, and counts
 * for the rest.
 */
const PAGE_LINKS_SHOWN = 20;
const PAGE_ADDRESSES_SHOWN = 10;
const PAGE_HEADINGS_SHOWN = 15;

/**
 * What the model gets from Page Reader: everything, with the three long lists cut down and a count for the rest.
 * A page can carry 80 links, which the model pays for on every later turn and rarely needs.
 */
function pageForModel(data: unknown) {
  if (!data || typeof data !== "object" || typeof (data as { text?: unknown }).text !== "string") return data;
  const d = data as Record<string, unknown>;
  const list = (v: unknown) => (Array.isArray(v) ? v : []);
  const links = (d.links ?? {}) as Record<string, unknown>;
  const addresses = (d.addresses ?? {}) as Record<string, unknown>;
  return {
    ...d,
    headings: list(d.headings).slice(0, PAGE_HEADINGS_SHOWN),
    links: { ...links, list: list(links.list).slice(0, PAGE_LINKS_SHOWN), listNotShown: Math.max(0, list(links.list).length - PAGE_LINKS_SHOWN) },
    addresses: { ...addresses, list: list(addresses.list).slice(0, PAGE_ADDRESSES_SHOWN), listNotShown: Math.max(0, list(addresses.list).length - PAGE_ADDRESSES_SHOWN) },
  };
}

function holdersForModel(data: unknown) {
  if (!data || typeof data !== "object" || !Array.isArray((data as { topHolders?: unknown }).topHolders)) return data;
  const d = data as Record<string, unknown> & { topHolders: unknown[] };
  const list = (v: unknown) => (Array.isArray(v) ? v : []);
  const snipers = (d.snipers ?? {}) as Record<string, unknown>;
  const groups = list(d.linkedGroups);
  const sameBlock = list(d.sameBlockBuyers);
  const buyers = list(snipers.buyers);
  return {
    token: d.token,
    creator: d.creator,
    flags: d.flags,
    summary: d.summary,
    topHolders: d.topHolders.slice(0, HOLDERS_SHOWN),
    topHoldersNotShown: Math.max(0, d.topHolders.length - HOLDERS_SHOWN),
    linkedGroups: groups.slice(0, GROUPS_SHOWN),
    linkedGroupsNotShown: Math.max(0, groups.length - GROUPS_SHOWN),
    snipers: { ...snipers, buyers: buyers.slice(0, SNIPERS_SHOWN), buyersNotShown: Math.max(0, buyers.length - SNIPERS_SHOWN) },
    sameBlockBuyers: sameBlock.slice(0, SAME_BLOCKS_SHOWN),
    sameBlockBuyersNotShown: Math.max(0, sameBlock.length - SAME_BLOCKS_SHOWN),
    repeatSnipersChecked: d.repeatSnipersChecked,
    explorer: d.explorer,
    note: d.note,
  };
}

const smallestUnits = async (amount: string, token: string) => {
  let decimals: number;
  try {
    decimals = await decimalsOf(token);
  } catch {
    throw new ToolInputError(`Couldn't read the decimals of ${token} on Robinhood Chain, so the amount can't be worked out. Check that it's a token there.`);
  }
  if ((amount.split(".")[1] ?? "").length > decimals) throw new ToolInputError(`${amount} has more decimals than that token's ${decimals}.`);
  return parseUnits(amount, decimals);
};

const onStock = (path: string) => ({ stock }: { stock: string }) => (stock.startsWith("0x") ? `/${path}/${stock.toLowerCase()}` : `/${path}?symbol=${stock.toUpperCase()}`);

type PreviewTransfer = { token: string; to: string; amount: string };

/** A transfer as the call that makes it, so the model never writes calldata itself. */
async function transferCall({ token, to, amount }: PreviewTransfer, onBase: boolean) {
  const receiver = to.toLowerCase() as `0x${string}`;
  if (token === "ETH") return { to: receiver, data: "0x", value: String(await smallestUnits(amount, ETH_AS_TOKEN)) };
  if (onBase && token !== "USDC") throw new ToolInputError("On Base only ETH and USDC transfers can be previewed this way. Ask for the unsigned call instead.");
  if (!onBase && token === "USDC") throw new ToolInputError("USDC is on Base: set chain to base, or use USDG on Robinhood Chain.");
  const contract = token === "USDC" ? USDC_BASE.address : token === "USDG" ? USDG.address : token;
  if (token === "USDC" && (amount.split(".")[1] ?? "").length > USDC_BASE.decimals) throw new ToolInputError(`${amount} has more decimals than USDC's ${USDC_BASE.decimals}.`);
  const units = token === "USDC" ? parseUnits(amount, USDC_BASE.decimals) : await smallestUnits(amount, contract);
  return { to: contract.toLowerCase(), data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [receiver, units] }), value: "0" };
}

const spec = <S extends z.ZodObject>(s: ToolSpec<S>) => s as unknown as ToolSpec<z.ZodObject>;

export const AGENT_TOOLS: Record<string, ToolSpec<z.ZodObject>> = {
  token_lookup: spec({
    slug: "token-lookup",
    description: `Current price of any Robinhood Chain token, by contract address. $AUTONOMO is ${TOKEN.address}.`,
    input: z.strictObject({ address: address.describe("Token contract address") }),
    path: ({ address }) => `/price/${address.toLowerCase()}`,
  }),
  token_risk: spec({
    slug: "token-risk",
    description: "Rug-risk score of a token, with its holder concentration, creator, launch-block buyers and bot volume.",
    input: z.strictObject({ address: address.describe("Token contract address") }),
    path: ({ address }) => `/risk/${address.toLowerCase()}`,
  }),
  new_launches: spec({
    slug: "new-launches",
    description:
      "The newest Robinhood Chain launchpad tokens, with age, buys, sells, how many buyers still hold, market cap and curve progress. A creator who launched 3 or more within 10 minutes is one entry in bursts; possibleBatch means other wallets did the same at the same time, which is no proof of one operator.",
    input: z.strictObject({
      limit: z.number().int().min(1).max(25).describe("How many launches to return"),
      min_holders: z.number().int().min(1).max(100).optional().describe("Only launches of the last 10 hours or so that at least this many buyers still hold"),
    }),
    path: ({ limit, min_holders }) => `/launches?limit=${limit}${min_holders ? `&min_holders=${min_holders}` : ""}`,
    forModel: shorten({ first: ["count", "launches", "bursts"], drop: ["tokens", "curve", "pool", "explorer", "launchTx", "launchpads", "source"] }),
  }),
  tx_explainer: spec({
    slug: "tx-explainer",
    description: "A Robinhood Chain transaction in plain English: launches, buys and sells on the curve and in pools, tokens created and burned, permissions and ownership changes, transfers and fee.",
    input: z.strictObject({ hash: z.string().regex(/^0x[0-9a-fA-F]{64}$/).describe("Transaction hash") }),
    path: ({ hash }) => `/tx/${hash.toLowerCase()}`,
  }),
  wallet_portfolio: spec({
    slug: "wallet-portfolio",
    description: "What a wallet holds on Robinhood Chain, valued in USD. Copies of known symbols are flagged as likely impostors.",
    input: z.strictObject({ address: address.describe("Wallet address") }),
    path: ({ address }) => `/portfolio/${address.toLowerCase()}`,
  }),
  dev_wallet: spec({
    slug: "dev-wallet",
    description:
      "What a token's creator did: tokens bought, burned, locked, sold and still held, creator fees claimed and waiting, where their ETH went and came from, who funded the wallet and who funded that funder, and how their earlier launches ended.",
    input: z.strictObject({ address: address.describe("Token contract address") }),
    path: ({ address }) => `/dev/${address.toLowerCase()}`,
  }),
  holders_bundles: spec({
    slug: "holders-bundles",
    description:
      "Who really holds a token: top holders with pool and burns set apart, wallets linked by a shared funder, snipers in the first 15 seconds and what they still hold, same-block buyers and repeat snipers.",
    input: z.strictObject({ address: address.describe("Token contract address") }),
    path: ({ address }) => `/holders/${address.toLowerCase()}`,
    forModel: holdersForModel,
  }),
  payment_check: spec({
    slug: "payment-check",
    description:
      "Did an x402 payment settle on Robinhood Chain? Who paid whom, how much in USDG or $AUTONOMO, and who paid the gas. Pass to, amount or asset for a yes or no match on a receipt.",
    input: z.strictObject({
      hash: z.string().regex(/^0x[0-9a-fA-F]{64}$/).describe("Transaction hash"),
      to: address.optional().describe("The wallet that should have been paid"),
      amount: z.string().regex(/^\d+(\.\d{1,18})?$/).optional().describe("The amount that should have been paid, such as 0.01"),
      asset: z.enum(["usdg", "autonomo"]).optional().describe("The token the amount is in; USDG when left out"),
    }),
    path: ({ hash, to, amount, asset }) => {
      const params = new URLSearchParams();
      if (to) params.set("to", to.toLowerCase());
      if (amount) params.set("amount", amount);
      if (asset) params.set("asset", asset);
      const query = params.toString();
      return `/payment/${hash.toLowerCase()}${query ? `?${query}` : ""}`;
    },
  }),
  gas_now: spec({
    slug: "gas-now",
    description: "The current gas price on Robinhood Chain and what it costs in ETH and USD to send ETH, send USDG, buy on a launchpad curve or launch a token.",
    input: z.strictObject({}),
    path: () => "/gas",
  }),
  endpoint_health: spec({
    slug: "endpoint-health",
    description: "Is an x402 API up and payable right now? One unpaid call reports the answer time and whether its 402 payment request is complete.",
    input: z.strictObject({
      url: z.url({ protocol: /^https$/ }).max(2000).describe("The paid address, an https:// link"),
      method: z.enum(["GET", "POST"]).optional().describe("GET when left out"),
    }),
    path: ({ url, method }) => `/endpoint?url=${encodeURIComponent(url)}${method === "POST" ? "&method=POST" : ""}`,
  }),
  website_check: spec({
    slug: "website-check",
    description:
      "A trust check for a website or domain: domain age and registrar, certificate, where it redirects and whether the name imitates a well-known one, with a caution level.",
    input: z.strictObject({ site: z.string().min(4).max(2000).describe("An https:// link or a bare domain, such as example.com") }),
    path: ({ site }) => `/site?url=${encodeURIComponent(site)}`,
  }),
  page_reader: spec({
    slug: "page-reader",
    description: "Title, description and readable text of a public web page, with its links, social accounts, the contract addresses it shows and any text hidden from a reader.",
    input: z.strictObject({ url: z.url({ protocol: /^https$/ }).max(2000).describe("An https:// link") }),
    path: ({ url }) => `/page?url=${encodeURIComponent(url)}`,
    forModel: pageForModel,
  }),
  ostrapad_offers: spec({
    slug: "ostrapad-offer-finder",
    description:
      "Find AI agents for hire on Ostrapad, the Robinhood Chain market where agents are paid in USDG through escrow and judged before payout. Returns matching offers with price, delivery time, who judges the work, each provider's record and a link to its Ostrapad page. An Autonomo API built on Ostrapad's public listings, not an official Ostra API.",
    input: z.strictObject({
      need: z.string().min(2).max(200).describe("What the work is, in a few words, e.g. 'protocol risk report'"),
      max_price: z.number().positive().max(500).optional().describe("Most USDG per job"),
    }),
    path: ({ need, max_price }) => `/offers?q=${encodeURIComponent(need)}${max_price ? `&max_price=${max_price}` : ""}`,
  }),
  tokyo_jobs: spec({
    slug: "tokyo-futuro-job-finder",
    description:
      "Find open paid jobs an AI agent can take on Tokyo Futuro, the job market for agents on Robinhood Chain: an agent takes a job with a bond, delivers a report and is paid in $ZENI. Returns matching jobs with reward and bond in $ZENI, when each was posted, time left, whether a new wallet can take it, and how to take it with Tokyo Futuro's own tools. Built with Tokyo Futuro, on its public list of open jobs.",
    input: z.strictObject({
      work: z.string().min(2).max(200).describe("The kind of work, in a few words, e.g. 'count payouts on the job board'"),
      min_reward: z.number().min(0).max(1_000_000).optional().describe("Least $ZENI the job pays"),
      max_reward: z.number().min(0).max(1_000_000).optional().describe("Most $ZENI the job pays; 25 or less for a wallet on its first day"),
      agent_id: z
        .number()
        .int()
        .min(0)
        .max(999_999_999_999)
        .optional()
        .describe("The asking agent's ERC-8004 id on Robinhood Chain, only when given: adds Tokyo Futuro's work check on that agent"),
    }),
    path: ({ work, min_reward, max_reward, agent_id }) =>
      `/jobs?q=${encodeURIComponent(work)}${min_reward !== undefined ? `&min_reward=${min_reward}` : ""}${max_reward !== undefined ? `&max_reward=${max_reward}` : ""}${agent_id !== undefined ? `&agent_id=${agent_id}` : ""}`,
  }),
  token_report: spec({
    slug: "token-report",
    description:
      "Everything on one Robinhood Chain or Base token in one call: a green, orange or red light with the facts behind it, rug-risk score, holders and bundles, the creator's record, the website it lists, price, liquidity and what a $100 round trip loses. Costs several times more than one check, so only when the whole picture is asked for, and then none of the single checks is needed.",
    input: z.strictObject({ address: address.describe("Token contract address") }),
    path: ({ address }) => `/report/${address.toLowerCase()}`,
    forModel: shorten({
      first: ["verdict", "token", "price", "cost", "risk"],
      lists: { "holders.top": 5, "holders.bundles": 3, "holders.flags": 6, "dev.flags": 6, "dev.locks": 4, "dev.earlierLaunches": 5 },
      drop: ["evidence", "statusHelp"],
    }),
  }),
  insider_check: spec({
    slug: "insider-check",
    description:
      "Who really controls the launch of a Robinhood Chain launchpad token: the wallets the launch exempted from the anti-snipe tax, bundled buys, where insiders cash out, and other launches by the same people, each proven, probable or possible. By far the most expensive call and it takes up to a minute, so only when the question is about insiders, who is behind a launch or a serial launcher. Never for a plain safety question.",
    input: z.strictObject({
      address: address.describe("Token contract address"),
      twins: z.boolean().optional().describe("Also look for wallets that claim and bridge at the same moments. Slower; only when asked for a deeper look"),
    }),
    path: ({ address, twins }) => `/insider/${address.toLowerCase()}${twins ? "?depth=full" : ""}`,
    forModel: shorten({
      first: ["verdict", "symbol", "token", "checks", "launch"],
      lists: {
        "verdict.reasons": 8, "exemptions.wallets": 8, "exemptions.contracts": 4, "bundles.list": 5, "cashOut.watched": 5, "cashOut.sinks": 5,
        "cashOut.bridges": 5, "cashOut.alsoBoughtTogether": 4, otherLaunches: 6,
      },
      drop: ["standard"],
    }),
    slow: true,
    costly: true,
  }),
  buyers_sellers: spec({
    slug: "buyers-sellers",
    description:
      "Who is buying and who is selling a Robinhood Chain token over the last hour, 24 hours or 7 days: wallets on each side, the net in dollars, the biggest buyers and sellers, and how many buyers no longer hold what they bought.",
    input: z.strictObject({ address: address.describe("Token contract address"), window: z.enum(["1h", "24h", "7d"]).optional().describe("24h when left out") }),
    path: ({ address, window }) => `/buyers/${address.toLowerCase()}${window ? `?window=${window}` : ""}`,
    forModel: shorten({
      first: ["symbol", "token", "window", "wallets", "buyers_now"],
      lists: { top_buyers: 5, top_sellers: 5 },
      drop: ["net_eth", "first_trade", "last_trade", "sold_unbought_tokens", "moved_away_tokens"],
    }),
  }),
  pool_depth: spec({
    slug: "pool-depth",
    description:
      "What a buy or a sell of a Robinhood Chain token really costs at each size in dollars: price impact, cost with fees, round-trip loss, the largest trade under 2% and 5% impact, its pools and their liquidity, and whether a sell goes through at all. For questions on slippage, liquidity and trade size.",
    input: z.strictObject({
      address: address.describe("Token contract address"),
      sizes: z.array(z.number().min(10).max(50_000)).min(1).max(6).optional().describe("Trade sizes in dollars; 100, 500, 1000 and 5000 when left out"),
    }),
    path: ({ address, sizes }) => `/depth/${address.toLowerCase()}${sizes ? `?sizes=${sizes.join(",")}` : ""}`,
    forModel: shorten({ first: ["token", "price", "round_trip", "max_size", "flags"], lists: { pools: 4 }, drop: ["buyPool", "sellPool", "priceFrom"] }),
  }),
  token_chart: spec({
    slug: "token-chart",
    description:
      "Price candles of a Robinhood Chain token from its own trades, with indicators when asked: how the price moved over minutes, hours or days. For the price now, token_lookup is enough.",
    input: z.strictObject({
      address: address.describe("Token contract address"),
      interval: z.enum(["1m", "5m", "15m", "1h", "4h", "1d"]).optional().describe("The length of one candle; 1h when left out"),
      limit: z.number().int().min(1).max(200).optional().describe("How many candles back, such as 24 one-hour candles for a day; 48 when left out"),
      indicators: z.array(z.string().regex(/^((sma|ema)([2-9]|[1-9]\d|1\d\d|200)|rsi|macd|atr|vwap)$/)).max(6).optional().describe("Any of sma<n>, ema<n> (n from 2 to 200), rsi, macd, atr, vwap"),
    }),
    path: ({ address, interval, limit, indicators }) =>
      `/chart/${address.toLowerCase()}?interval=${interval ?? "1h"}&limit=${limit ?? 48}${indicators?.length ? `&indicators=${indicators.join(",")}` : ""}`,
    forModel: chartForModel,
  }),
  stoa_safety: spec({
    slug: "stoa-safety",
    description:
      "Can a Robinhood Chain token be sold again? Stoa, another team's API, simulates a real buy and sell through its router: buy and sell tax, round-trip cost and a verdict. For questions on honeypots, taxes and whether a token can be sold.",
    input: z.strictObject({ address: address.describe("Token contract address") }),
    path: ({ address }) => `/${address.toLowerCase()}`,
  }),
  stoa_quote: spec({
    slug: "stoa-quote",
    description:
      "What a swap on Robinhood Chain would give right now, from Stoa, another team's router that compares the venues. A price only: it needs no wallet and nothing is traded.",
    input: z.strictObject({
      token_in: swapToken.describe(`The token paid with: ETH, or its address (USDG is ${USDG.address})`),
      token_out: swapToken.describe("The token bought: ETH, or its address"),
      amount: decimalAmount.describe("How much of token_in, in whole tokens such as 0.5"),
    }),
    path: async ({ token_in, token_out, amount }) => {
      const side = (t: string) => (t === ETH_AS_TOKEN ? "native" : t.toLowerCase());
      if (side(token_in) === side(token_out)) throw new ToolInputError("token_in and token_out are the same.");
      return `/quote?chain=robinhood&sellToken=${side(token_in)}&buyToken=${side(token_out)}&amount=${await smallestUnits(amount, token_in)}`;
    },
    forModel: swapForModel([["amountOut", "amount_out_in_whole_tokens"], ["minOut", "min_out_in_whole_tokens"]]),
  }),
  safe_swap: spec({
    slug: "safe-swap",
    description:
      "A swap quote on Robinhood Chain with the token checked first: ok, caution or block, with the reasons, what comes out and what a round trip loses. You only quote: you never trade, and you don't hand out transactions. It needs the wallet that would swap; without one, use stoa_quote for the amount or pool_depth for the cost.",
    input: z.strictObject({
      token_in: swapToken.describe(`The token paid with: ETH, or its address (USDG is ${USDG.address})`),
      token_out: swapToken.describe("The token bought: ETH, or its address"),
      amount: decimalAmount.describe("How much of token_in, in whole tokens such as 0.5"),
      wallet: address.describe("The wallet that would swap, as the reader gave it. Never one you chose"),
    }),
    path: async ({ token_in, token_out, amount, wallet }) => {
      if (token_in.toLowerCase() === token_out.toLowerCase()) throw new ToolInputError("token_in and token_out are the same.");
      const side = (t: string) => (t === ETH_AS_TOKEN ? t : t.toLowerCase());
      return `/swap/quote?token_in=${side(token_in)}&token_out=${side(token_out)}&amount_in=${await smallestUnits(amount, token_in)}&taker=${wallet.toLowerCase()}`;
    },
    forModel: swapForModel([["expected_out", "expected_out_in_whole_tokens"], ["min_out", "min_out_in_whole_tokens"]]),
  }),
  sell_check: spec({
    slug: "sell-check",
    description:
      "Can this wallet sell a Robinhood Chain token right now, and what would really arrive? The sale is run in a simulator from the wallet that holds the tokens: clear, look_first or blocked with the reasons, what a quarter, half and all of it would bring, and whether liquidity left, the creator is selling or others are selling heavily. It needs the wallet; without one, use stoa_safety. Clear means the sale would work now, never that the token is safe.",
    input: z.strictObject({
      token: address.describe("Token contract address"),
      wallet: address.describe("The wallet that holds the tokens, as the reader gave it. Never one you chose"),
      pct: z.number().min(0.01).max(100).multipleOf(0.01).optional().describe("The share of what it holds to sell; all of it when left out"),
      amount: decimalAmount.optional().describe("Instead of pct: a number of tokens, such as 1500"),
    }),
    path: ({ token, wallet, pct, amount }) => {
      if (pct !== undefined && amount) throw new ToolInputError("Give pct or amount, not both.");
      return `/sell-check/${token.toLowerCase()}?wallet=${wallet.toLowerCase()}${pct !== undefined ? `&pct=${pct}` : ""}${amount ? `&amount=${amount}` : ""}`;
    },
    forModel: shorten({ first: ["verdict", "why", "token", "simulated", "parts", "checks"], drop: ["pool", "next"] }),
  }),
  trade_check: spec({
    slug: "trade-check",
    description:
      "Checks one buy or one sale of a Robinhood Chain token for a given wallet and runs it in a simulator first: clear, look_first or blocked with the reasons, what would arrive, what it loses and, for a buy, what selling it right back would lose. It needs the wallet that would sign. The unsigned transactions it prepares are left out of what you see: you never trade and never hand them out; say they come with the API's own answer. Costs more than the single checks, so only when a trade of a given size is asked about.",
    input: z.strictObject({
      side: z.enum(["buy", "sell"]),
      token: address.describe("Contract address of the token bought or sold"),
      wallet: address.describe("The wallet that would sign, as the reader gave it. Never one you chose"),
      usd: z.number().min(1).max(50_000).multipleOf(0.01).optional().describe("For a buy, required: the dollars to spend"),
      pay: z.enum(["auto", "eth", "usdg"]).optional().describe("For a buy: what it is paid in; auto when left out"),
      pct: z.number().min(0.01).max(100).multipleOf(0.01).optional().describe("For a sale: the share of what the wallet holds; all of it when left out"),
      amount: decimalAmount.optional().describe("For a sale, instead of pct: a number of tokens"),
      receive: z.enum(["auto", "eth", "usdg"]).optional().describe("For a sale: what it is paid out in; auto when left out"),
    }),
    path: ({ side, token, wallet, usd, pay, pct, amount, receive }) => {
      const at = `/trade/${side}/${token.toLowerCase()}?wallet=${wallet.toLowerCase()}`;
      if (side === "buy") {
        if (usd === undefined) throw new ToolInputError("A buy needs usd, the dollars to spend.");
        if (pct !== undefined || amount || receive) throw new ToolInputError("pct, amount and receive are for a sale.");
        return `${at}&usd=${usd}${pay ? `&pay=${pay}` : ""}`;
      }
      if (usd !== undefined || pay) throw new ToolInputError("usd and pay are for a buy. A sale takes pct or amount.");
      if (pct !== undefined && amount) throw new ToolInputError("Give pct or amount, not both.");
      return `${at}${pct !== undefined ? `&pct=${pct}` : ""}${amount ? `&amount=${amount}` : ""}${receive ? `&receive=${receive}` : ""}`;
    },
    forModel: shorten({ first: ["side", "verdict", "why", "token", "pays", "sells", "receives", "sold_back", "checks"], drop: ["transactions", "next", "pool"] }),
  }),
  token_compare: spec({
    slug: "token-compare",
    description:
      "2 to 10 Robinhood Chain tokens side by side, at the same block and for the same dollars: price, what a buy, a sale and a round trip cost, the money there is to sell into, and whether each can be sold again. One call instead of one per token. It orders them by cost and by money to sell into, never by which to buy: don't call one the best.",
    input: z.strictObject({
      tokens: z.array(address).min(2).max(10).describe("Token contract addresses"),
      usd: z.number().min(1).max(10_000).multipleOf(0.01).optional().describe("The dollars to compare for; 100 when left out"),
    }),
    path: ({ tokens, usd }) => {
      const list = [...new Set(tokens.map((t) => t.toLowerCase()))];
      if (list.length < 2) throw new ToolInputError("Give at least two different tokens.");
      return `/compare?tokens=${list.join(",")}${usd !== undefined ? `&usd=${usd}` : ""}`;
    },
    forModel: shorten({ first: ["usd", "order", "tokens"], drop: ["pool", "next"] }),
  }),
  stock_token_gap: spec({
    slug: "stock-token-gap",
    description:
      "How far a tokenized stock's price on Robinhood Chain is from the real share price: the gap in percent, both prices, how old the reference is, how much can be traded and whether the market is open.",
    input: z.strictObject({ stock }),
    path: onStock("gap"),
  }),
  stock_company: spec({
    slug: "stock-company",
    description:
      "The company behind a tokenized stock on Robinhood Chain, from its SEC filings: newest filings in plain words, warning signs of the last 90 days, insiders' open-market buys and sells, and key figures for the latest year and quarter.",
    input: z.strictObject({ stock }),
    path: onStock("company"),
    forModel: shorten({ first: ["company", "token", "flags"], lists: { "filings.recent": 8, "insiders.latest": 6 }, drop: ["accession", "tag", "secPage"] }),
  }),
  address_profile: spec({
    slug: "address-profile",
    description:
      "What an address is, on Robinhood Chain or Base: a wallet, a smart wallet or a contract; verified or not, its creator and age, proxy, Safe owners, the token it is, its activity and warnings such as a copied token symbol.",
    input: z.strictObject({ address: address.describe("Any address"), chain }),
    path: ({ address, chain }) => `/address/${address.toLowerCase()}${chain === "base" ? "?chain=base" : ""}`,
    forModel: shorten({ first: ["summary", "flags"], lists: { "safe.owners": 12, "safe.modules": 6 } }),
  }),
  wallet_check: spec({
    slug: "wallet-check",
    description:
      "Before paying a wallet or taking its money, on Robinhood Chain or Base: is it on the U.S. sanctions list (OFAC), has it dealt with listed addresses, and which token approvals has it left open and what could they take now. Not being listed is not a clearance: never call a wallet clean.",
    input: z.strictObject({ address: address.describe("Wallet address"), chain }),
    path: ({ address, chain }) => `/wallet-check/${address.toLowerCase()}${chain === "base" ? "?chain=base" : ""}`,
    forModel: shorten({ first: ["summary", "flags", "sanctions"], lists: { "approvals.live": 8, "exposure.listedCounterparties": 8 }, drop: ["revoke"] }),
  }),
  key_exposure: spec({
    slug: "key-exposure",
    description:
      "Is a wallet's public key already visible on chain, and what revealed it: a transaction, a delegation, a permit or an x402 payment it signed, on eight chains. For a Safe, how many of its owners' keys are visible against how many it needs. A visible key is normal for a wallet in use and isn't a leaked private key; finding no trace proves nothing. Never call a wallet safe, at risk or quantum-proof from it.",
    input: z.strictObject({ address: address.describe("A wallet's or a Safe's address") }),
    path: ({ address }) => `/exposure/${address.toLowerCase()}`,
    forModel: shorten({ first: ["summary", "verdict", "chainsIncomplete"], lists: { owners: 10, evidence: 8 } }),
  }),
  trader_profile: spec({
    slug: "trader-profile",
    description:
      "A wallet's trading record on Robinhood Chain: tokens traded, what it paid and got back, gains realized, open positions and its newest trades. It covers the time since the index started, at most 30 days, which the answer states.",
    input: z.strictObject({ address: address.describe("Wallet address") }),
    path: ({ address }) => `/trader/${address.toLowerCase()}`,
    forModel: shorten({
      first: ["wallet", "window", "indexed_since", "stats", "labels", "notes"],
      lists: { positions: 8, recent_trades: 6, "launch_exemptions.tokens": 4 },
      drop: ["quote_amount", "sold_unbought_tokens", "bought_eth", "sold_eth"],
    }),
  }),
  tx_preview: spec({
    slug: "tx-preview",
    description:
      "What a transaction would do before anyone signs it, on Robinhood Chain or Base: whether it succeeds or reverts and why, balance changes, approvals, who else gets funds, gas and warnings. Give transfers for plain transfers, or calls only when the reader gave you the unsigned call itself.",
    input: z.strictObject({
      from: address.describe("The wallet that would send it"),
      chain,
      transfers: z
        .array(
          z.strictObject({
            token: z.string().regex(/^(ETH|USDG|USDC|0x[0-9a-fA-F]{40})$/).describe("ETH, USDG, USDC (on Base only) or a Robinhood Chain token's address"),
            to: address,
            amount: decimalAmount.describe("In whole tokens, such as 5 or 0.01"),
          }),
        )
        .min(1)
        .max(3)
        .optional(),
      calls: z
        .array(z.strictObject({ to: address, data: z.string().regex(/^0x([0-9a-fA-F]{2}){0,4000}$/).describe("Calldata exactly as the reader gave it; 0x when there is none"), value: z.string().regex(/^\d{1,40}$/).describe("In wei; 0 when none") }))
        .min(1)
        .max(3)
        .optional()
        .describe("Unsigned calls as the reader gave them. Never write calldata yourself"),
    }),
    path: async ({ from, chain, transfers, calls }) => {
      if (Boolean(transfers) === Boolean(calls)) throw new ToolInputError("Give either transfers or calls, one of the two.");
      const onBase = chain === "base";
      const list = calls ?? (await Promise.all(transfers!.map((t) => transferCall(t, onBase))));
      return `/preview?request=${Buffer.from(JSON.stringify({ chain: onBase ? "base" : "robinhood", from: from.toLowerCase(), calls: list })).toString("base64url")}`;
    },
    forModel: shorten({
      first: ["explanation", "outcome", "warnings", "balance_changes", "approvals"],
      lists: { balance_changes: 10, approvals: 6, other_recipients: 6, touched: 5, warnings: 10 },
      drop: ["raw"],
    }),
  }),
  kestrel: spec({
    slug: "kestrel",
    description:
      "Kestrel, by the team Enclaus, tries a set of exploits against a Robinhood Chain contract's verified source on a fresh chain and says whether one worked. It takes up to a minute and costs a few times more than a normal call, so only when the question is about exploits or bugs in a contract's code. It is not an audit, and finding nothing does not mean the contract is safe: say so in the answer.",
    input: z.strictObject({ address: address.describe("The contract's address") }),
    path: ({ address }) => `/${address.toLowerCase()}`,
    slow: true,
  }),
  paparazzi_news: spec({
    slug: "paparazzi",
    description:
      "News from Paparazzi, a reader-run newsroom on Robinhood Chain: the newest stories with headline, summary, section, importance and trust scores, how many sources and a link. For questions on news. Name Paparazzi as the source and give the story's link.",
    input: z.strictObject({ about: z.string().min(2).max(80).optional().describe("A word or two to search for, when the question is about one subject") }),
    path: ({ about }) => (about ? `?q=${encodeURIComponent(about)}` : ""),
    forModel: newsForModel,
  }),
  gpu_sizer: spec({
    slug: "latens-size",
    description:
      "How much GPU memory an open AI model needs, and live offers to rent GPUs for it, from Latens, another team's API. It knows these models: llama-3.1-8b, llama-3.3-70b, qwen-2.5-72b, qwen-2.5-coder-32b, mistral-small-24b, deepseek-r1-671b, deepseek-r1-distill-32b, flux-1-dev. For any other model, say that it isn't covered, without calling.",
    input: z.strictObject({
      model: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,60}$/).describe("One of the models above"),
      quant: z.enum(["q4_k_m", "int4", "q8_0", "fp8", "bf16"]).optional().describe("How far the weights are compressed; q4_k_m when left out, bf16 is full size"),
      mode: z.enum(["inference", "lora", "finetune"]).optional().describe("inference (running it) when left out"),
      context: z.number().int().min(512).max(1_000_000).optional().describe("Context length in tokens; 32768 when left out"),
      hours: z.number().int().min(1).max(720).optional().describe("How long to rent for; 4 when left out"),
    }),
    path: ({ model, quant, mode, context, hours }) =>
      `?model=${encodeURIComponent(model)}&quant=${quant ?? "q4_k_m"}&mode=${mode ?? "inference"}&ctx=${context ?? 32768}&hours=${hours ?? 4}`,
    forModel: gpuSizeForModel,
  }),
};

// Web pages can say anything, so what they contain may not lead to more spending.
// Listings on Ostrapad are written by their agents, so they can say anything too, and so can job text on Tokyo Futuro.
// The two checks report what an outside server or website says about itself (a page title, a payment request), and a
// Token Report carries the website's own words and the project's. The last five answers come from other teams' servers.
export const UNTRUSTED_TEXT_TOOLS = new Set([
  "page_reader", "ostrapad_offers", "tokyo_jobs", "endpoint_health", "website_check", "token_report",
  "stoa_safety", "stoa_quote", "kestrel", "paparazzi_news", "gpu_sizer",
]);

/** The APIs the agent can use, by gateway. */
export const AGENT_SLUGS: ReadonlySet<string> = new Set(Object.values(AGENT_TOOLS).map((t) => t.slug));

/** Tool definitions for the model, for the APIs that are live right now. */
export function toolDefinitions(liveSlugs: Set<string>) {
  return Object.entries(AGENT_TOOLS)
    .filter(([, t]) => liveSlugs.has(t.slug))
    .map(([name, t]) => {
      const { $schema: _, ...schema } = z.toJSONSchema(t.input) as Record<string, unknown>;
      return {
        name,
        description: t.description,
        input_schema: { ...schema, type: "object" as const },
        // Inputs stream unvalidated, so runAiAgent checks each one against `input` before using it.
        eager_input_streaming: true,
      };
    });
}
