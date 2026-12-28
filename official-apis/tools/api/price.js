// GET /v1/price/<token address>  (header: x-api-key)
// Live price of a Robinhood Chain token. A launchpad token's is read on chain, from the latest trade on its bonding curve
// or in its Uniswap v4 pool. USDG is always $1 and WETH tracks ETH. Any other token (CASHCAT, PONS, a Stock Token) is priced
// from its deepest pool against USDG, WETH, ETH or one of Robinhood's Stock Tokens on DexScreener, with the same fields as a
// Base token. When only a thin pool can be priced and the token trades more in another, there is no price: 404, not charged.
//
// ?chain=base prices a Base token from its deepest pool on DexScreener, with its market cap and what the pool holds
// in ETH or USDC; USDC is $1 and WETH tracks ETH. Left out, the chain is Robinhood Chain, or Base when the token
// has no price on Robinhood Chain but is a token on Base (_lib.js checkOnChain).

import { isAddress } from "viem";
import {
  AUTONOMO, authorized, badChain, chainNotReady, chainReady, chainRequest, CHAINS, checkOnChain, erc20, ethUsd, EXPLORER, findLaunch,
  launchPrice, QUOTES, rh, sendJson, tokenMeta, USDG, WETH, toEth,
} from "./_lib.js";
import { allPools, dayTotals, fetchPairs, QUOTE_DECIMALS } from "./_pools.js";
import { dexPools } from "./_riskbase.js";
import { readReferences } from "./_smstocks.js";
import { stockQuotes } from "./_stockquote.js";
import { stockTokens } from "./_stocks.js";

const USDC_BASE = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const WETH_BASE = "0x4200000000000000000000000000000000000006";

const cache = new Map();

export default async function handler(req, res) {
  if (!authorized(req)) return sendJson(res, 401, { error: "unauthorized" });
  // "autonomo" is accepted as a name, so the original /v1/price/autonomo path keeps working.
  const raw = String(req.query.token ?? "").trim().toLowerCase();
  const token = raw === "autonomo" || raw === "$autonomo" ? AUTONOMO : raw;
  if (!isAddress(token)) return sendJson(res, 400, { error: "bad_token", message: "Pass a token contract address: /v1/price/0x…" });

  const asked = chainRequest(req.query);
  if (!asked) return sendJson(res, 400, badChain);
  if (!chainReady(asked.chain)) return sendJson(res, 503, chainNotReady);
  // $AUTONOMO lives on Robinhood Chain; asked for by name, it's always looked up there.
  const key = asked.key(token);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 15_000) return sendJson(res, hit.status, hit.body);
  try {
    const result = await checkOnChain(asked, token, { robinhood: price, base: basePrice });
    if (cache.size > 2000) cache.clear();
    cache.set(key, { at: Date.now(), ...result });
    return sendJson(res, result.status, result.body);
  } catch (e) {
    console.error(e);
    return sendJson(res, 502, { error: "upstream_error", message: "Couldn't read the chain right now. Try again." });
  }
}

async function price(token) {
  const [meta, eth] = await Promise.all([tokenMeta(token), ethUsd()]);
  if (token === USDG || token === WETH) {
    const usd = token === USDG ? 1 : eth;
    return { status: 200, body: { token, ...meta, priceUsd: usd, priceEth: usd / eth, source: token === USDG ? "USDG is a dollar stablecoin" : "Wrapped ETH, priced by Chainlink ETH/USD", updatedAt: new Date().toISOString() } };
  }
  const latest = await rh.getBlockNumber();
  const launch = await findLaunch(token, latest);
  if (!launch) return poolPrice(token, meta, eth);
  const [last, supply] = await Promise.all([
    launchPrice(token, launch, latest),
    rh.readContract({ address: token, abi: erc20, functionName: "totalSupply" }),
  ]);
  const stocks = last?.priceEth === null && last.ratio ? await stockQuotes([launch.quote]) : null;
  const stock = stocks?.get(launch.quote) ?? null;
  if (stock) last.priceEth = toEth(launch.quote, eth, stocks)(last.ratio) * 1e18;
  if (last && last.priceEth === null && !QUOTES[launch.quote]) {
    return { status: 404, body: { error: "no_price", message: `This token trades against another token (${launch.quote}), not ETH, WETH or USDG, so there's no dollar price to read.` } };
  }
  if (!last || last.priceEth === null) return { status: 404, body: { error: "no_trades", message: launch.curve ? "No trades on this token's curve yet." : "No trades in this token's pool yet." } };
  const priceEth = last.priceEth * 10 ** (meta.decimals - 18);
  const priceUsd = priceEth * eth;
  return {
    status: 200,
    body: {
      token,
      name: meta.name,
      symbol: meta.symbol,
      chain: "Robinhood Chain",
      priceUsd,
      priceEth,
      marketCapUsd: (priceUsd * Number(supply)) / 10 ** meta.decimals,
      ethUsd: eth,
      ...(stock ? { quote: { address: launch.quote, symbol: stock.symbol, usd: stock.usd } } : {}),
      lastTrade: { side: last.side, time: last.time, tx: last.tx },
      explorer: `${EXPLORER}/token/${token}`,
      venue: last.venue,
      source:
        last.venue === "curve"
          ? "Latest trade on the token's launchpad bonding curve (Robinhood Chain); ETH/USD from Chainlink on Base."
          : `Latest swap in the token's launchpad Uniswap v4 pool${launch.version === 3 ? ", where it launched" : ", after graduating from its curve"} (Robinhood Chain); ETH/USD from Chainlink on Base.`,
      updatedAt: new Date().toISOString(),
    },
  };
}

const THIN_USD = 1_000; // a pool with less ETH or dollars in it than this can show a price nobody could sell at

const OFF_REFERENCE = 0.1; // a pool that values its Stock Token further than this from the share's price isn't believed
const STOCKS_MS = 5_000;

/**
 * The Stock Tokens this token's pools are paid in: Map(address -> { decimals, usd, symbol }), at the share's reference price.
 * Only Robinhood's own list counts: anyone can name a token NVDA. One without a reference is left out, and so is one whose
 * pool values it more than 10% away from it, since DexScreener's dollar price of the token rests on that value. Never throws.
 */
export async function stocksIn(pairs, token, { list = stockTokens, referencesOf = readReferences } = {}) {
  const low = (a) => String(a ?? "").toLowerCase();
  const own = (pairs ?? []).filter((p) => low(p.baseToken?.address) === token);
  const quotes = [...new Set(own.map((p) => low(p.quoteToken?.address)))].filter((q) => QUOTE_DECIMALS[q] === undefined);
  if (!quotes.length) return new Map();
  const read = async () => {
    const known = await list();
    if (!known || known.byAddress.has(token)) return new Map();
    const stocks = quotes.map((q) => known.byAddress.get(q)).filter(Boolean);
    const refs = stocks.length ? await referencesOf(stocks) : new Map();
    return new Map(
      stocks.flatMap((s) => {
        const usd = refs.get(s.address)?.usd;
        const valued = own.filter((p) => low(p.quoteToken?.address) === s.address).map((p) => Number(p.priceUsd) / Number(p.priceNative));
        const off = !(usd > 0) || valued.some((v) => !(Math.abs(v / usd - 1) <= OFF_REFERENCE));
        return off ? [] : [[s.address, { decimals: s.decimals ?? 18, usd, symbol: s.symbol }]];
      }),
    );
  };
  return Promise.race([read().catch(() => new Map()), new Promise((resolve) => setTimeout(() => resolve(new Map()), STOCKS_MS).unref?.())]);
}

/** The pool a token trades in more than in `main`, when that one is too thin to show its price: Dec 27, 2026, NI was priced 45%
 * too high from a pool holding $5, while it traded against NVDA in one holding $22,000. Null when `main` will do. */
export function busierThan(main, pools) {
  if (main.exitLiquidityUsd >= THIN_USD) return null;
  const [day, held] = [(p) => p.volume24hUsd ?? 0, (p) => p.liquidityUsd ?? 0];
  return pools.filter((p) => p.exitLiquidityUsd === null && day(p) > day(main) && held(p) > held(main)).sort((a, b) => day(b) - day(a))[0] ?? null;
}

/**
 * The price of a Robinhood Chain token the launchpad didn't launch, from its deepest pool. Deepest is what a seller could
 * take out: a pool of a worthless token against itself says nothing. Its own "not found" keeps the look on Base going.
 */
async function poolPrice(token, meta, eth) {
  const [supply, pairs] = await Promise.all([
    rh.readContract({ address: token, abi: erc20, functionName: "totalSupply" }).catch(() => null),
    fetchPairs(token),
  ]);
  if (meta.symbol === null || supply === null) return { status: 404, body: { error: "not_found", message: "No token found at this address on Robinhood Chain." } };
  if (pairs === null) return { status: 503, body: { error: "source_unavailable", message: "This token wasn't launched on the launchpad, so its price comes from DexScreener, which didn't answer. Try again in a moment." } };
  const pools = allPools(pairs, token, eth, await stocksIn(pairs, token));
  const main = pools.find((p) => p.exitLiquidityUsd !== null && p.listedUsd > 0) ?? null;
  if (!main) return { status: 404, body: { error: "not_found", message: "This token wasn't launched on the Robinhood Chain launchpad, and no pool against USDG, WETH or ETH, or against a Stock Token with a known price, gives it a price." } };
  const busier = busierThan(main, pools);
  if (busier) {
    const where = `${busier.quoteSymbol ?? "another token"} on ${[busier.dex, busier.version].filter(Boolean).join(" ") || "another exchange"}`;
    return {
      status: 404,
      body: {
        error: "main_pool_unread",
        message: `${meta.symbol} trades mainly against ${where}, a pool that can't be priced here. The only one that can holds about $${main.exitLiquidityUsd.toFixed(2)} for a seller, so its price could be far off: no price is given.`,
        main_pool: { pair: busier.id, quote: busier.quoteSymbol, dex: busier.dex, liquidityUsd: busier.liquidityUsd, volume24hUsd: busier.volume24hUsd },
      },
    };
  }
  const raw = pairs.find((p) => String(p.pairAddress ?? "").toLowerCase() === main.id);
  const day = dayTotals(pairs, token);
  return {
    status: 200,
    body: {
      token,
      name: meta.name,
      symbol: meta.symbol,
      chain: "Robinhood Chain",
      priceUsd: main.listedUsd,
      priceEth: main.listedUsd / eth,
      marketCapUsd: (main.listedUsd * Number(supply)) / 10 ** meta.decimals,
      ethUsd: eth,
      pool: {
        dex: [main.dex, main.version].filter(Boolean).join(" "), pair: main.id, quote: main.quoteSymbol, liquidityUsd: main.liquidityUsd, exitUsd: main.exitLiquidityUsd,
        createdAt: raw?.pairCreatedAt ? new Date(raw.pairCreatedAt).toISOString() : null, url: raw?.url ?? null,
      },
      trades24h: { buys: day.buys, sells: day.sells, volumeUsd: day.volumeUsd, from: day.from },
      thinPool: main.exitLiquidityUsd < THIN_USD,
      explorer: `${EXPLORER}/token/${token}`,
      venue: "dexscreener",
      source: "Not a launchpad token: the price of its deepest pool against USDG, WETH, ETH or a Robinhood Stock Token on Robinhood Chain, as DexScreener reports it; ETH/USD from Chainlink on Base.",
      updatedAt: new Date().toISOString(),
    },
  };
}

/** A Base token's price from its deepest DexScreener pool; USDC and WETH from their pegs. */
async function basePrice(token) {
  const chain = CHAINS.base;
  const [meta, eth, supply] = await Promise.all([
    tokenMeta(token, chain),
    ethUsd(),
    chain.client.readContract({ address: token, abi: erc20, functionName: "totalSupply" }).catch(() => null),
  ]);
  if (meta.symbol === null || supply === null) return { status: 404, body: { error: "not_found", message: "No token found at this address on Base." } };
  if (token === USDC_BASE || token === WETH_BASE) {
    const usd = token === USDC_BASE ? 1 : eth;
    return { status: 200, body: { token, ...meta, chain: "Base", priceUsd: usd, priceEth: usd / eth, source: token === USDC_BASE ? "USDC is a dollar stablecoin" : "Wrapped ETH, priced by Chainlink ETH/USD", updatedAt: new Date().toISOString() } };
  }
  const pools = await dexPools(token, eth, { withDay: true });
  const main = pools?.find((p) => p.priceUsd != null) ?? null;
  if (!main) {
    return { status: 404, body: { error: "no_trades", message: pools === null ? "DexScreener didn't answer just now. Try again." : "No pool with a price for this token on Base yet." } };
  }
  return {
    status: 200,
    body: {
      token,
      name: meta.name,
      symbol: meta.symbol,
      chain: "Base",
      priceUsd: main.priceUsd,
      priceEth: main.priceUsd / eth,
      marketCapUsd: main.marketCapUsd ?? (main.priceUsd * Number(supply)) / 10 ** meta.decimals,
      ethUsd: eth,
      pool: { dex: main.dex, pair: main.pair, quote: main.quoteSymbol, liquidityUsd: main.liquidityUsd, exitUsd: main.exitUsd, createdAt: main.createdAt, url: main.url },
      trades24h: { buys: pools.day.buys, sells: pools.day.sells, volumeUsd: pools.day.volumeUsd, from: pools.day.from },
      thinPool: main.exitUsd != null ? main.exitUsd < THIN_USD : null,
      explorer: `${chain.explorer}/token/${token}`,
      venue: "dexscreener",
      source: "The token's deepest pool on Base, as DexScreener reports it; ETH/USD from Chainlink on Base.",
      updatedAt: new Date().toISOString(),
    },
  };
}
