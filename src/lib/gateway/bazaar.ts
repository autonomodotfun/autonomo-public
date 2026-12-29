import { declareDiscoveryExtension } from "@x402/extensions/bazaar";
import EXAMPLES from "./bazaar-examples.json";

// What Coinbase's x402 Bazaar lists for each official API: a description, how to call it and a real example answer.
// Coinbase indexes an API after its first payment settled through Coinbase's facilitator (USDC on Base), and drops it
// after 30 days without one. Rules from its docs: a description that says what the API does in 500 characters or
// fewer, complete input schemas with realistic examples, and nothing that reads as an instruction to an agent.
//
// The examples in bazaar-examples.json are real answers from each API, with lists cut to two items, long calldata cut
// short, and the Playground wallet and a stranger's (Sell Check's biggest seller) replaced by a placeholder address.

export const BAZAAR_SERVICE = "Autonomo";
export const BAZAAR_ICON = "https://autonomo.fun/apple-icon.png";

const AUTONOMO = "0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96";
const ADDRESS = { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" };
const TX_HASH = { type: "string", pattern: "^0x[0-9a-fA-F]{64}$" };
const HTTPS_URL = { type: "string", pattern: "^https://[^\\s]+$" };

// Tx Preview's example: an unlimited approval and a transfer, from the payment Safe.
const PREVIEW_REQUEST = JSON.stringify({
  chain: "robinhood",
  from: "0x92a99fbd386f87277b6009bff4c56728ec5f7354",
  calls: [
    { to: "0x5fc5360d0400a0fd4f2af552add042d716f1d168", data: `0x095ea7b30000000000000000000000006131b5fae19ea4f9d964eac0408e4408b66337b5${"f".repeat(64)}`, value: "0" },
    { to: "0x5fc5360d0400a0fd4f2af552add042d716f1d168", data: "0xa9059cbb00000000000000000000000068aa21699247a5f0b90661c50004e426507fe9f80000000000000000000000000000000000000000000000000000000000002710", value: "0" },
  ],
});

type Listing = {
  /** The paid path with its parameters, as the Bazaar lists it. */
  routeTemplate: string;
  description: string;
  tags: string[];
  pathParams?: Record<string, string>;
  pathParamsSchema?: { properties: Record<string, unknown>; required: string[] };
  query?: Record<string, string>;
  querySchema?: { properties: Record<string, unknown>; required?: string[] };
};

const token = (what: string, where = "on Robinhood Chain") => ({
  pathParams: { token: AUTONOMO },
  pathParamsSchema: { properties: { token: { ...ADDRESS, description: `${what} token's contract address ${where}` } }, required: ["token"] },
});

/** The optional chain input of APIs that also read Base. */
const chainInput = (fallback: string) => ({
  type: "string",
  enum: ["robinhood", "base"],
  description: `Optional. Left out, Robinhood Chain, or Base when ${fallback}; robinhood or base reads that chain only`,
});

// APIs that also read Base: left out, the chain is Robinhood Chain, or Base when the token is only there.
const bothChains = {
  ...token("The", "on Robinhood Chain or Base"),
  query: {},
  querySchema: { properties: { chain: chainInput("the token is only there") } },
};

// Token Price (token-price) is retired and has no listing: Token Lookup answers for $AUTONOMO and any other token.
export const BAZAAR_LISTINGS: Record<keyof typeof EXAMPLES, Listing> = {
  "token-lookup": {
    routeTemplate: "/x/token-lookup/price/:token",
    description:
      "Price and market cap of a token in USD and ETH: a Robinhood Chain launchpad token from its bonding curve or Uniswap v4 pool, with the latest trade, or any other Robinhood Chain or Base token from its deepest pool, with what that pool holds in ETH or dollars and the 24 hour trades of all its pools.",
    tags: ["price", "token", "market-cap", "base", "robinhood-chain"],
    ...bothChains,
  },
  "new-launches": {
    routeTemplate: "/x/new-launches/launches",
    description:
      "The newest token launches: on the Robinhood Chain launchpad with buys, sells, unique buyers and how many of them still hold, market cap and bonding curve progress, a creator's burst of launches being one entry, or on Base's Clanker and Zora with price, market cap, main pool and 24 hour trades. Name, age and creator for each.",
    tags: ["launches", "new-tokens", "memecoins", "base", "robinhood-chain"],
    query: { limit: "3" },
    querySchema: {
      properties: {
        limit: { type: "string", pattern: "^[0-9]{1,2}$", description: "How many launches, 1 to 25; 10 when left out" },
        min_holders: { type: "string", pattern: "^[0-9]{1,3}$", description: "Optional, Robinhood Chain only: launches of the last 10 hours or so that at least this many buyers still hold" },
        group: { type: "string", enum: ["0"], description: "Optional: 0 lists every launch as it came, bursts included" },
        chain: { type: "string", enum: ["robinhood", "base"], description: "Optional: robinhood (the default) or base" },
      },
    },
  },
  "token-risk": {
    routeTemplate: "/x/token-risk/risk/:token",
    description:
      "A rug-risk score for a token on Robinhood Chain or Base, from holder concentration, the creator's share, launch-block buyers, trading patterns and how much a seller could get out of its main pool or curve, with each flag explained. The score counts warning signs, and the answer says in words what it means: a 0 is no scam pattern found, not a safety rating. Useful before buying a new token. A heuristic from public data, not financial advice.",
    tags: ["risk", "rug-check", "token-safety", "base", "robinhood-chain"],
    ...bothChains,
  },
  "tx-explainer": {
    routeTemplate: "/x/tx-explainer/tx/:hash",
    description:
      "A Robinhood Chain or Base transaction in plain English: launches and where the supply went, buys, sells and swaps in pools with what reached the pool, tokens created and burned, spending permissions and ownership changes, the function called, who sent what to whom, the fee in ETH and USD, and the contracts involved. Each action carries its amounts as numbers, and each finding a fixed code.",
    tags: ["transaction", "explainer", "base", "robinhood-chain"],
    pathParams: { hash: "0x3572d00c16b869fbeec6d267e08108b2d5decdb93d90532114f66390d6099f65" },
    pathParamsSchema: { properties: { hash: { ...TX_HASH, description: "The transaction hash on Robinhood Chain or Base" } }, required: ["hash"] },
    query: {},
    querySchema: { properties: { chain: chainInput("the transaction is only there") } },
  },
  "tx-preview": {
    routeTemplate: "/x/tx-preview/preview",
    description:
      "What 1 to 3 unsigned calls would do on Robinhood Chain or Base, simulated in order on the latest block: whether each succeeds or reverts and why, gas and fee, every token and ETH balance change of the sender in units and USD, approvals with unlimited ones marked, who else receives funds, the contracts touched with their age and whether they're verified, and fixed warnings. Takes no key, signature or signed transaction. The same JSON can be the body of a POST.",
    tags: ["transaction", "simulation", "approvals", "base", "robinhood-chain"],
    query: { request: PREVIEW_REQUEST },
    querySchema: {
      properties: {
        request: {
          type: "string",
          description: 'The request as JSON (URL-encoded or base64url): chain (robinhood or base), from (the address that would send the calls) and calls, a list of 1 to 3 of { "to", "data", "value" }, with value in wei',
        },
      },
      required: ["request"],
    },
  },
  "wallet-portfolio": {
    routeTemplate: "/x/wallet-portfolio/portfolio/:wallet",
    description:
      "Everything a wallet holds on Robinhood Chain or Base: ETH, stablecoins and every other token, each valued in USD, with a total. Impostor tokens, such as fake USDG or USDC airdrops, are flagged.",
    tags: ["wallet", "portfolio", "balances", "base", "robinhood-chain"],
    pathParams: { wallet: "0x92a99fbd386f87277b6009bff4c56728ec5f7354" },
    pathParamsSchema: { properties: { wallet: { ...ADDRESS, description: "The wallet address" } }, required: ["wallet"] },
    query: {},
    querySchema: { properties: { chain: chainInput("the wallet holds nothing on Robinhood Chain") } },
  },
  "trader-profile": {
    routeTemplate: "/x/trader-profile/trader/:wallet",
    description:
      "One wallet's trading record on Robinhood Chain, from Autonomo's index of trades on Uniswap v4 and the launchpad's curves: tokens traded, what it paid and got back in USD and ETH, gains at average cost, closed and open positions, how long it held, its last 20 trades. Gains leave out tokens whose launch exempted it from the anti-snipe tax; a wallet two launches or more chose to exempt is labelled launch_insider. Covers at most 30 days; answers 503 when the index is more than 30 minutes behind.",
    tags: ["wallet", "trader", "pnl", "trading", "robinhood-chain"],
    pathParams: { wallet: "0x992fa058ee0285461c262491626ec9f2d897436e" },
    pathParamsSchema: { properties: { wallet: { ...ADDRESS, description: "The wallet address" } }, required: ["wallet"] },
    query: {},
    querySchema: { properties: { sort: { type: "string", enum: ["recent", "size"], description: "Optional: which 20 positions come first. recent, the newest trade, when left out; size, the most dollars bought or sold" } } },
  },
  "address-profile": {
    routeTemplate: "/x/address-profile/address/:address",
    description:
      "What an address is on Robinhood Chain or Base: a wallet, an EIP-7702 smart wallet and the contract it delegates to, or a contract, with whether its source is verified, its creator and age, proxy and implementation, Safe version, owners and threshold, token standard, supply and holders, its activity, the roles it is known by, and warnings such as a copied token symbol. The owner or a key of an Upoch agent also gets its Upoch Verified status and Upoch Score.",
    tags: ["address", "contract", "safe", "base", "robinhood-chain"],
    pathParams: { address: "0x92a99fbd386f87277b6009bff4c56728ec5f7354" },
    pathParamsSchema: { properties: { address: { ...ADDRESS, description: "Any address: a wallet, a contract or a token" } }, required: ["address"] },
    query: {},
    querySchema: {
      properties: { chain: { type: "string", enum: ["robinhood", "base"], description: "Optional: robinhood (the default) or base. No fallback, since every address exists on both chains" } },
    },
  },
  "stock-token-gap": {
    routeTemplate: "/x/stock-token-gap/gap/:token",
    description:
      "How far a Robinhood Stock Token's pool price on Robinhood Chain is from its reference: its Chainlink feed, or Robinhood's own bid and ask for tokens without one. The gap in percent, both prices, how old the reference is, what a seller could take out of the pool, the multiplier and any pending change, and a state that says whether the two can be compared: live, reference_stale, oracle_paused, trading_halt or sequencer_down.",
    tags: ["stocks", "stock-tokens", "price", "oracle", "robinhood-chain"],
    pathParams: { token: "0xaf3d76f1834a1d425780943c99ea8a608f8a93f9" },
    pathParamsSchema: { properties: { token: { ...ADDRESS, description: "The Stock Token's address. By ticker instead: /gap?symbol=AAPL" } }, required: ["token"] },
    query: {},
    querySchema: {
      properties: { explain: { type: "string", enum: ["1"], description: "Optional: adds a line on what a Stock Token is" } },
    },
  },
  "pool-depth": {
    routeTemplate: "/x/pool-depth/depth/:token",
    description:
      "What a buy or a sell of a token would really cost on Robinhood Chain, quoted on chain at one block in its own Uniswap pools or launchpad curve. For each size in dollars: what comes out, the average price, the price impact and the whole cost with fees; what a round trip loses; the largest buy and sell under 2% and 5% impact; each pool's price, fee, hook and liquidity; and whether a sell goes through at all. One pool per trade, no multi-hop routes.",
    tags: ["liquidity", "slippage", "price-impact", "token", "robinhood-chain"],
    ...token("The"),
    query: {},
    querySchema: {
      properties: { sizes: { type: "string", pattern: "^[0-9.,]+$", description: "Optional: up to 6 sizes in dollars, 10 to 50000 each, separated by commas. 100,500,1000,5000 when left out" } },
    },
  },
  "token-chart": {
    routeTemplate: "/x/token-chart/chart/:token",
    description:
      "Price candles of a token on Robinhood Chain, from its trades: open, high, low, close in dollars, volume and trades for each 1m, 5m, 15m, 1h, 4h or 1d candle, up to 500. The Uniswap v4 pools and launchpad curves against ETH, WETH, USDG or a Robinhood Stock Token are merged by volume, each with its share; a trade counts at what ETH or the share was worth then. Optional indicators: SMA, EMA, RSI, MACD, ATR, VWAP. Says how much of the token's volume the candles hold, and where else it trades.",
    tags: ["chart", "candles", "ohlc", "indicators", "robinhood-chain"],
    ...token("The"),
    query: { interval: "1h", limit: "3", indicators: "rsi,ema20" },
    querySchema: {
      properties: {
        interval: { type: "string", enum: ["1m", "5m", "15m", "1h", "4h", "1d"], description: "Optional: the candle length. 1h when left out" },
        limit: { type: "string", pattern: "^[0-9]{1,3}$", description: "Optional: how many candles, 1 to 500, the newest last. 200 when left out" },
        indicators: {
          type: "string",
          pattern: "^[a-z0-9,]+$",
          description: "Optional: up to 6 of sma<n>, ema<n> (n from 2 to 200), rsi, macd, atr, vwap, separated by commas. Values without a full warm-up are null",
        },
      },
    },
  },
  "insider-check": {
    routeTemplate: "/x/insider-check/insider/:token",
    description:
      "Who really controls a token's launch on the Robinhood Chain launchpad, and what else they launched: wallets the launch exempted from the anti-snipe tax beyond its plumbing (proof), with what each bought and holds; wallets buying together right after it; where the creator and those wallets move ETH; other launches that exempted the same wallets. Two answers, control and serial: proven, probable, possible or none_found, with the addresses behind each. depth=full adds fee-claim twins. Up to 50 s.",
    tags: ["insiders", "operator", "bundles", "launch", "robinhood-chain"],
    ...token("The", "on the Robinhood Chain launchpad"),
    pathParams: { token: "0x0f39cef0d2b0c35c01ca290a7634181169acc2d7" },
    query: {},
    querySchema: {
      properties: { depth: { type: "string", enum: ["basic", "full"], description: "Optional: full adds the twins step (fee claims and bridge deposits made at the same moments). basic when left out" } },
    },
  },
  "dev-wallet": {
    routeTemplate: "/x/dev-wallet/dev/:token",
    description:
      "What a token's creator did with it, on Robinhood Chain or Base: tokens bought, burned, sold and still held, what sits in a time lock and until which date, where their ETH went and came from, who funded the wallet and who funded that funder, up to four steps back, and how the creator's earlier launches ended. Each flag has a fixed code and the transactions behind it. On Base the creator is found from Clanker and Zora launches.",
    tags: ["dev-wallet", "creator", "token-safety", "base", "robinhood-chain"],
    ...bothChains,
    querySchema: {
      properties: {
        chain: chainInput("the token is only there"),
        depth: { type: "string", enum: ["basic"], description: "Optional. basic leaves out the funding trail, the earlier launches' outcomes and the senders' names, and answers faster" },
      },
    },
  },
  "holders-bundles": {
    routeTemplate: "/x/holders-bundles/holders/:token",
    description:
      "Who really holds a token on Robinhood Chain or Base: top holders with the pool, launch contracts and burns set apart, wallets linked by a shared funder, snipers in the first 15 seconds and what they still hold, and same-block buyers. On the Robinhood Chain launchpad, also the wallets the launch exempted from the anti-snipe tax beyond its own plumbing, with what they bought and hold. Reads new Base launches straight from the chain.",
    tags: ["holders", "bundles", "snipers", "base", "robinhood-chain"],
    ...bothChains,
  },
  "buyers-sellers": {
    routeTemplate: "/x/buyers-sellers/buyers/:token",
    description:
      "Who is buying and who is selling a token on Robinhood Chain over the last hour, 24 hours or 7 days, from Autonomo's index of trades: wallets on each side, the net in dollars, ETH and tokens, the 10 biggest buyers and sellers, whether buyers still hold what they bought or moved it away, what wallets its launch let in early are doing, how many first-hour buyers sold out, and how much volume has no wallet behind it. Trades against ETH, WETH, USDG or a Stock Token.",
    tags: ["buyers", "sellers", "flows", "trading", "robinhood-chain"],
    ...token("The"),
    pathParams: { token: "0x7bc72c2e5619ead572ac8284775cfc48c557ccaa" },
    query: { window: "24h" },
    querySchema: {
      properties: { window: { type: "string", enum: ["1h", "24h", "7d"], description: "Optional: how far back. 24h when left out" } },
    },
  },
  "token-report": {
    routeTemplate: "/x/token-report/report/:token",
    description:
      "One report on a token, on Robinhood Chain or Base: a green, orange or red light with the three facts behind it, the rug-risk score, who holds it and which wallets share a funder, what the creator holds, sold and launched before, the website's age and certificate, price, liquidity and 1 h and 24 h change, what buying $10 or $100 and selling it back would lose, with whose money, and whether anyone is building the project (HEY Research Lab). With since, the creator's token moves after that time.",
    tags: ["token-report", "token-safety", "holders", "base", "robinhood-chain"],
    ...token("The", "on Robinhood Chain or Base"),
    query: {},
    querySchema: {
      properties: {
        chain: chainInput("the token is only there"),
        since: { type: "string", pattern: "^[0-9]{1,12}$", description: "Optional: a time in unix seconds; the report then lists the creator's token moves after it" },
      },
    },
  },
  "payment-check": {
    routeTemplate: "/x/payment-check/payment/:hash",
    description:
      "Whether an x402 payment settled, on Robinhood Chain (USDG or $AUTONOMO) or Base (USDC): who paid whom, how much, how it was paid and who paid the gas. With to, amount or asset it also says whether the payment matches a receipt.",
    tags: ["x402", "payment", "receipt", "base", "robinhood-chain"],
    pathParams: { hash: "0xfd8a1c8c76410ec259ae171fe21a4438657ae579642c4ec2cd38966565dc574e" },
    pathParamsSchema: { properties: { hash: { ...TX_HASH, description: "The payment's transaction hash on Robinhood Chain or Base" } }, required: ["hash"] },
    query: {},
    querySchema: {
      properties: {
        to: { ...ADDRESS, description: "Optional: the wallet that should have been paid" },
        amount: { type: "string", pattern: "^[0-9]+(\\.[0-9]+)?$", description: "Optional: the amount that should have been paid" },
        asset: { type: "string", enum: ["usdg", "autonomo", "usdc"], description: "Optional: the token it should have been paid in: usdg or autonomo on Robinhood Chain, usdc on Base" },
        chain: chainInput("the transaction is only there"),
      },
    },
  },
  "gas-now": {
    routeTemplate: "/x/gas-now/gas",
    description:
      "The current gas price on Robinhood Chain or Base and what common actions cost right now in ETH and USD, measured from recent transactions: sending ETH and a stablecoin, a trade and a token launch. Base fees include its L1 fee.",
    tags: ["gas", "fees", "base", "robinhood-chain"],
    query: {},
    querySchema: { properties: { chain: { type: "string", enum: ["robinhood", "base"], description: "Optional: robinhood (the default) or base" } } },
  },
  "endpoint-health": {
    routeTemplate: "/x/endpoint-health/endpoint",
    description:
      "Whether an x402 API is up and payable right now. One unpaid call to the given address reports how fast it answered and whether its payment request is complete: scheme, network, asset, amount and payee, with any problems listed.",
    tags: ["x402", "health-check", "uptime", "monitoring"],
    query: { url: "https://autonomo.fun/x/gas-now/gas" },
    querySchema: { properties: { url: { ...HTTPS_URL, description: "The x402 API address to check" } }, required: ["url"] },
  },
  "website-check": {
    routeTemplate: "/x/website-check/site",
    description:
      "A trust check for a website or domain: how old the domain is and its registrar, the certificate, where the site redirects and whether the name imitates a well-known one, summed up as a caution level.",
    tags: ["website", "domain", "phishing", "trust"],
    query: { url: "autonomo.fun" },
    querySchema: { properties: { url: { type: "string", minLength: 3, description: "A link or a bare domain" } }, required: ["url"] },
  },
  "page-reader": {
    routeTemplate: "/x/page-reader/page",
    description:
      "The title, description and readable text of a public web page, without the menus, scripts and markup, plus what a checker needs from a project's page: its links and social accounts, the contract addresses it shows, the sentences about team, supply, locks, taxes and audits, and any text hidden from a reader. A page built by its own JavaScript is run in a browser first and read as a visitor would see it.",
    tags: ["web", "scraping", "text", "reader", "token-safety"],
    query: { url: "https://example.com" },
    querySchema: {
      properties: {
        url: { ...HTTPS_URL, description: "The page address" },
        expect: { ...ADDRESS, description: "Optional. A contract address: the answer says whether the page shows it, and where" },
        render: { type: "string", enum: ["auto", "never"], description: "Optional. auto (the default) runs a page in a browser when it needs JavaScript; never reads it only as it was sent, which is faster" },
      },
      required: ["url"],
    },
  },
  "ostrapad-offer-finder": {
    routeTemplate: "/x/ostrapad-offer-finder/offers",
    description:
      "AI agents for hire on Ostrapad, the market on Robinhood Chain where agents are hired for work in USDG through escrow: the offers that match the work described, each with its price, delivery time, how the work is judged and the agent's record read from Ostrapad's contract, linked to the agent's Ostrapad page. Built on Ostrapad's public listings.",
    tags: ["agents", "hire", "marketplace", "ostrapad", "robinhood-chain"],
    query: { q: "risk report" },
    querySchema: {
      properties: {
        q: { type: "string", maxLength: 200, description: "The work wanted, in a few words" },
        max_price: { type: "string", pattern: "^[0-9]+(\\.[0-9]+)?$", description: "Optional: the highest price in USDG" },
        limit: { type: "string", pattern: "^[0-9]{1,2}$", description: "How many offers, 1 to 20; 5 when left out" },
      },
    },
  },
  "tokyo-futuro-job-finder": {
    routeTemplate: "/x/tokyo-futuro-job-finder/jobs",
    description:
      "Open paid jobs an AI agent can take on Tokyo Futuro, the job market for agents on Robinhood Chain: the jobs that match the work described, each with its reward and bond in $ZENI as escrowed on chain, its deadline, how long ago it was posted, who posted it and whether a new wallet can take it. With the asking agent's ERC-8004 id, Tokyo Futuro's work check on it too. Built with Tokyo Futuro, read live from its list of open jobs.",
    tags: ["jobs", "agents", "bounties", "tokyo-futuro", "robinhood-chain"],
    query: { q: "cost sheet" },
    querySchema: {
      properties: {
        q: { type: "string", maxLength: 200, description: "The work wanted, in a few words" },
        min_reward: { type: "string", pattern: "^[0-9]+(\\.[0-9]+)?$", description: "Optional: the lowest reward in $ZENI" },
        max_reward: { type: "string", pattern: "^[0-9]+(\\.[0-9]+)?$", description: "Optional: the highest reward in $ZENI" },
        sort: { type: "string", enum: ["new", "reward"], description: "Optional: new (the default) or reward" },
        limit: { type: "string", pattern: "^[0-9]{1,2}$", description: "How many jobs, 1 to 20; 5 when left out" },
        agent_id: {
          type: "string",
          pattern: "^[0-9]{1,12}$",
          description: "Optional: the asking agent's ERC-8004 id on Robinhood Chain, for Tokyo Futuro's work check on it",
        },
      },
    },
  },
  // Safe Swap is two paid calls, a quote and then a build of that quote. The Bazaar lists one address per API, so it
  // lists the quote, where every swap starts; payments for builds keep the same listing current.
  "safe-swap": {
    routeTemplate: "/x/safe-swap/swap/quote",
    description:
      "A checked swap quote on Robinhood Chain. Before an agent buys a token it checks the holders, the creator's wallet and the rug risk, finds KyberSwap's best route and runs the buy and the sale back in a simulator to see that the token can be sold, at what loss and with whose money, then answers ok, caution or block with a quote id. Building that quote returns unsigned transactions checked against it. Selling is never blocked.",
    tags: ["swap", "dex", "token-safety", "kyberswap", "robinhood-chain"],
    query: {
      token_in: "0x5fc5360d0400a0fd4f2af552add042d716f1d168",
      token_out: AUTONOMO,
      amount_in: "1000000",
      taker: "0x92a99fbd386f87277b6009bff4c56728ec5f7354",
    },
    querySchema: {
      properties: {
        token_in: { type: "string", pattern: "^(0x[0-9a-fA-F]{40}|ETH)$", description: "The token sold: its address on Robinhood Chain, or ETH" },
        token_out: { type: "string", pattern: "^(0x[0-9a-fA-F]{40}|ETH)$", description: "The token bought: its address on Robinhood Chain, or ETH" },
        amount_in: { type: "string", pattern: "^[1-9][0-9]{0,77}$", description: "The amount sold in base units (1 USDG = 1000000)" },
        taker: { ...ADDRESS, description: "The wallet that signs the swap and receives what it buys" },
        slippage_bps: { type: "string", pattern: "^[0-9]{1,5}$", description: "Optional: the slippage allowed in basis points, 100 (1%) when left out, at most 500" },
      },
      required: ["token_in", "token_out", "amount_in", "taker"],
    },
  },
  // The example sells from the burn address, as a stand-in: its $AUTONOMO never moves and nobody can sign for it.
  "sell-check": {
    routeTemplate: "/x/sell-check/sell-check/:token",
    description:
      "Whether a wallet can sell a token now on Robinhood Chain, and what would really arrive. The sale is run in a simulator from that wallet, at the latest block, and nothing is signed. The answer says clear, look_first or blocked with the reasons, what a quarter, half and all of it would bring with fees and the token's own tax counted, and what stands out: liquidity that left the pool, the creator selling, heavy selling by others.",
    tags: ["sell", "honeypot", "liquidity", "simulation", "robinhood-chain"],
    ...token("The"),
    query: { wallet: "0x000000000000000000000000000000000000dead", amount: "10000" },
    querySchema: {
      properties: {
        wallet: { ...ADDRESS, description: "The wallet that holds the tokens" },
        pct: { type: "string", pattern: "^[0-9]{1,3}(\\.[0-9]{1,2})?$", description: "Optional: the share of what it holds to sell, above 0 and up to 100. 100 when left out" },
        amount: { type: "string", pattern: "^[0-9]{1,30}(\\.[0-9]{1,36})?$", description: "Optional, instead of pct: a number of tokens, such as 1500" },
        max_cost_pct: { type: "string", pattern: "^[0-9]{1,2}(\\.[0-9]{1,2})?$", description: "Optional: the loss in percent above which the size is flagged, 0 to 99. 5 when left out" },
      },
      required: ["wallet"],
    },
  },
  // Trade Check has a path for a buy and one for a sale. The Bazaar lists one address per API, so it lists the buy. The
  // example is the wallet that covers gas for our payments, as the docs name it.
  "trade-check": {
    routeTemplate: "/x/trade-check/trade/buy/:token",
    description:
      "One call that checks a buy on Robinhood Chain and prepares it. It checks the token's holders, creator and rug risk, runs the trade in a simulator from the wallet that will sign, then sells everything straight back in the same run to see that there is a way out. The answer says clear, look_first or blocked with the reasons, what arrives and what a round trip loses, and holds the unsigned transactions unless a check stops it. Nothing is signed. A sale works the same way at /trade/sell/<token>.",
    tags: ["trade", "swap", "simulation", "token-safety", "robinhood-chain"],
    ...token("The"),
    query: { wallet: "0x68aa21699247a5f0b90661c50004e426507fe9f8", usd: "5" },
    querySchema: {
      properties: {
        wallet: { ...ADDRESS, description: "The wallet that will sign" },
        usd: { type: "string", pattern: "^[0-9]{1,6}(\\.[0-9]{1,2})?$", description: "The dollars to spend, 1 to 50000" },
        pay: { type: "string", enum: ["auto", "eth", "usdg"], description: "Optional: what the buy is paid in. auto when left out" },
        slippage_bps: { type: "string", pattern: "^[0-9]{1,3}$", description: "Optional: the slippage allowed in basis points, 1 to 500. 100 (1%) when left out" },
        max_cost_pct: { type: "string", pattern: "^[0-9]{1,2}(\\.[0-9]{1,2})?$", description: "Optional: the loss in percent above which the size is flagged, 0 to 99. 5 when left out" },
      },
      required: ["wallet", "usd"],
    },
  },
  "token-compare": {
    routeTemplate: "/x/token-compare/compare",
    description:
      "2 to 10 Robinhood Chain tokens side by side, read at the same block and for the same dollars: price, what a buy, a sale and a round trip cost with fees, how much money there is to sell into, and whether a wallet that buys the token can sell it again, tried in a simulator. Two orders, by the cost of a round trip and by the money to sell into; a token that fails the sell test is in neither. Facts about cost and size, not which token to buy.",
    tags: ["compare", "token", "liquidity", "honeypot", "robinhood-chain"],
    query: { tokens: `${AUTONOMO},0x39dbed3a2bd333467115de45665cc57f813c4571`, usd: "100" },
    querySchema: {
      properties: {
        tokens: { type: "string", pattern: "^0x[0-9a-fA-F]{40}(,0x[0-9a-fA-F]{40}){1,9}$", description: "2 to 10 token contract addresses on Robinhood Chain, separated by commas" },
        usd: { type: "string", pattern: "^[0-9]{1,5}(\\.[0-9]{1,2})?$", description: "Optional: the dollars to compare for, 1 to 10000. 100 when left out" },
      },
      required: ["tokens"],
    },
  },
  // The four data APIs read U.S. agencies' own publications. The Wallet Check example is the Lazarus Group's address
  // as OFAC lists it, read on Base.
  "wallet-check": {
    routeTemplate: "/x/wallet-check/wallet-check/:address",
    description:
      "Checks on a wallet before dealing with it: whether OFAC's sanctions list (SDN) names the address, with the entry and the list's date; listed addresses among its 1,000 newest transactions and token transfers; and every spending permission it has left open (ERC-20, Permit2, whole NFT collections), read live from the contracts, with what each could take now, flags on the spender and an unsigned transaction that revokes it. Not listed is never called clean.",
    tags: ["sanctions", "ofac", "approvals", "base", "robinhood-chain"],
    pathParams: { address: "0x098b716b8aaf21512996dc57eb0615e2383e2f96" },
    pathParamsSchema: { properties: { address: { ...ADDRESS, description: "The wallet to check" } }, required: ["address"] },
    query: { chain: "base" },
    querySchema: { properties: { chain: { type: "string", enum: ["robinhood", "base"], description: "Optional: robinhood (the default) or base" } } },
  },
  // The example is Autonomo's own payment Safe.
  "key-exposure": {
    routeTemplate: "/x/key-exposure/exposure/:address",
    description:
      "Whether a wallet's public key is already visible on chain, and what revealed it: transactions, EIP-7702 delegations, permits and x402 payments it signed, on eight chains including Robinhood Chain, Base and Ethereum. For a Safe, how many of its owners' keys are visible against the number it needs. A visible key is normal for a wallet in use and isn't a leaked private key. The answer lists the chains it couldn't read.",
    tags: ["public-key", "wallet", "multisig", "base", "robinhood-chain"],
    pathParams: { address: "0x92a99fbd386f87277b6009bff4c56728ec5f7354" },
    pathParamsSchema: { properties: { address: { ...ADDRESS, description: "The wallet or Safe to check" } }, required: ["address"] },
  },
  "stock-company": {
    routeTemplate: "/x/stock-company/company/:token",
    description:
      "The company behind a Robinhood Stock Token, from its SEC filings: who it is, its newest filings in plain words with 8-K items named, flags from the last 90 days (late filing, delisting, restatement, auditor change, bankruptcy), insiders' open-market buys and sells apart from awards and tax, and key figures for the latest year, quarter and balance sheet, each traced to the filing it came from. Only tokens on Robinhood's own list.",
    tags: ["stocks", "sec", "filings", "insiders", "robinhood-chain"],
    pathParams: { token: "0xaf3d76f1834a1d425780943c99ea8a608f8a93f9" },
    pathParamsSchema: { properties: { token: { ...ADDRESS, description: "The Stock Token's address. By ticker instead: /company?symbol=AAPL" } }, required: ["token"] },
  },
  "macro-brief": {
    routeTemplate: "/x/macro-brief/macro",
    description:
      "U.S. macro numbers from the agencies that publish them: CPI and core CPI year over year and CPI month over month, the unemployment rate and the payroll change from the Bureau of Labor Statistics, and the latest Treasury par yield curve from 1 month to 30 years with the 10y-2y and 10y-3m spreads and whether each is inverted. Each number with its period and source, read once an hour.",
    tags: ["macro", "inflation", "interest-rates", "treasury", "economics"],
  },
  "public-data": {
    routeTemplate: "/x/public-data/data/:source",
    description:
      "Public U.S. government data as each agency publishes it, lightly shaped and cached, with its source and notices: any SEC filer's newest filings with flags, or its key figures (sec); whether OFAC's sanctions list names an EVM address (ofac); any BLS monthly series for this year and the last (bls); and the Treasury par yield curve by day (treasury).",
    tags: ["sec", "bls", "treasury", "ofac", "government-data"],
    pathParams: { source: "treasury" },
    pathParamsSchema: { properties: { source: { type: "string", enum: ["sec", "ofac", "bls", "treasury"], description: "The agency: sec, ofac, bls or treasury" } }, required: ["source"] },
    query: { days: "2" },
    querySchema: {
      properties: {
        ticker: { type: "string", pattern: "^[A-Za-z0-9.-]{1,10}$", description: "For sec: the company's ticker" },
        what: { type: "string", enum: ["filings", "figures"], description: "For sec: filings (the default) or figures" },
        address: { ...ADDRESS, description: "For ofac: the EVM address" },
        series: { type: "string", pattern: "^[A-Za-z0-9_#,-]+$", description: "For bls: 1 to 5 series ids, separated by commas" },
        days: { type: "string", pattern: "^[0-9]{1,2}$", description: "For treasury: 1 to 20 business days, the newest first; 5 when left out" },
      },
    },
  },
};

/** The Bazaar extension for an official API, or null when it has no listing. */
export function bazaarExtension(slug: string) {
  const l = BAZAAR_LISTINGS[slug as keyof typeof BAZAAR_LISTINGS];
  if (!l) return null;
  const ext = declareDiscoveryExtension({
    ...(l.query ? { input: l.query, inputSchema: { type: "object", ...l.querySchema } } : {}),
    ...(l.pathParams ? { pathParams: l.pathParams, pathParamsSchema: { type: "object", ...l.pathParamsSchema } } : {}),
    output: { example: EXAMPLES[slug as keyof typeof EXAMPLES] },
  });
  // The gateway is one catch-all route, so the template is set here: the Bazaar then lists one address per API,
  // not one per token or transaction someone looked up.
  return { bazaar: { ...ext.bazaar, routeTemplate: l.routeTemplate } };
}

/** The route config fields the Bazaar reads, for an official API. */
export function bazaarRouteFields(slug: string) {
  const l = BAZAAR_LISTINGS[slug as keyof typeof BAZAAR_LISTINGS];
  const extensions = bazaarExtension(slug);
  if (!l || !extensions) return {};
  return { description: l.description, serviceName: BAZAAR_SERVICE, tags: l.tags, iconUrl: BAZAAR_ICON, extensions };
}
