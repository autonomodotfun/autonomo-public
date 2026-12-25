// A token's pools on Robinhood Chain: which there are (DexScreener), what they hold, and reading a price out of one.
// Shared by Stock Token Gap (_gap.js) and Pool Depth (_depth.js).
//
// The addresses are Uniswap's own list for chain 4663, read Dec 2, 2026: github.com/Uniswap/contracts,
// deployments/json/4663.json. A contract's name proves nothing here: that day 36 verified contracts were called V4Quoter.

import { USDG, WETH } from "./_lib.js";

export const UNISWAP = {
  poolManager: "0x8366a39cc670b4001a1121b8f6a443a643e40951",
  positionManager: "0x58daec3116aae6d93017baaea7749052e8a04fa7", // v4: knows a pool's key by its id
  stateView: "0xf3334192d15450cdd385c8b70e03f9a6bd9e673b", // v4
  v4Quoter: "0x8dc178efb8111bb0973dd9d722ebeff267c98f94",
  v3Factory: "0x1f7d7550b1b028f7571e69a784071f0205fd2efa",
  v3Quoter: "0x33e885ed0ec9bf04ecfb19341582aadcb4c8a9e7", // QuoterV2
  v2Factory: "0x8bceaa40b9acdfaedf85adf4ff01f5ad6517937f",
};
export const ETH = "0x0000000000000000000000000000000000000000";
// What a pool may be paired with to count: their prices are known. Address -> decimals.
export const QUOTE_DECIMALS = { [USDG]: 6, [WETH]: 18, [ETH]: 18 };
export const quoteName = (address) => (address === USDG ? "USDG" : address === WETH ? "WETH" : "ETH");
export const quoteUsd = (address, ethPrice) => (address === USDG ? 1 : ethPrice);
/** The same for a pool that may be against a Stock Token too: { decimals, usd, name }, or null for anything else. `stocks` are
 * those priced for this answer (_stockpaid.js). Only Pool Depth and Sell Check pass any: everywhere else such a pool has no
 * known price, as before. */
export function paidIn(address, ethPrice, stocks = null) {
  if (QUOTE_DECIMALS[address] !== undefined) return { decimals: QUOTE_DECIMALS[address], usd: quoteUsd(address, ethPrice), name: quoteName(address) };
  const s = stocks?.get(address);
  return s ? { decimals: s.decimals, usd: s.usd, name: s.symbol } : null;
}

const POOLS_MS = 5_000;
const low = (a) => String(a ?? "").toLowerCase();
const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** A token's pools on DexScreener (up to 30), or null when it doesn't answer (which isn't the same as having none). Its
 * other address, tokens/v1, gives one pool a token: enough for a price, never for a day's volume. */
export async function fetchPairs(token, fetcher = fetch, chainKey = "robinhood") {
  try {
    const res = await fetcher(`https://api.dexscreener.com/token-pairs/v1/${chainKey}/${token}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(POOLS_MS) });
    const pairs = res.ok ? await res.json() : null;
    return Array.isArray(pairs) ? pairs : null;
  } catch {
    return null;
  }
}

/**
 * Every pool of the token DexScreener lists, deepest first. Deepest is `exitLiquidityUsd`, what a seller could take
 * out: the USDG or ETH side. The other side counts for nothing here, since a pool prices it itself: a pool holding one
 * token "worth" a million would come first. Pools against another token (AAPL against SPY) have no such side: null, unless
 * it is one of `stocks` (paidIn).
 */
export function allPools(pairs, token, ethPrice, stocks = null) {
  const out = [];
  for (const p of pairs ?? []) {
    const quote = low(p.quoteToken?.address);
    if (low(p.baseToken?.address) !== token) continue;
    const side = num(p.liquidity?.quote);
    const paid = paidIn(quote, ethPrice, stocks);
    const usd = side === null || !paid?.usd ? null : side * paid.usd;
    const version = (p.labels ?? []).find((l) => l === "v2" || l === "v3" || l === "v4") ?? null;
    const id = low(p.pairAddress);
    const uniswap = p.dexId === "uniswap";
    out.push({
      id, quote, quoteSymbol: p.quoteToken?.symbol ?? null, version, dex: p.dexId ?? null, uniswap,
      readable: uniswap && ((version === "v3" && /^0x[0-9a-f]{40}$/.test(id)) || (version === "v4" && /^0x[0-9a-f]{64}$/.test(id))),
      listedUsd: num(p.priceUsd), liquidityUsd: num(p.liquidity?.usd), exitLiquidityUsd: usd > 0 ? usd : null, volume24hUsd: num(p.volume?.h24),
    });
  }
  return out.sort((a, b) => (b.exitLiquidityUsd ?? 0) - (a.exitLiquidityUsd ?? 0));
}

const DEX_LISTS = 30; // the most pools DexScreener gives for a token

/**
 * A token's last 24 hours over every pool DexScreener lists, not the deepest one alone: on Dec 24, 2026 CASHCAT's deepest
 * pool had $22,000 of volume and its pools together over $1 million. Pools where the token is the quote are left out, since
 * their buys and sells are the other token's. Null where no pool gives the number. `from` says how many pools were added up,
 * and that there may be more when the list is full.
 */
export function dayTotals(pairs, token) {
  const own = (pairs ?? []).filter((p) => low(p.baseToken?.address) === token);
  const sum = (pick) => {
    const known = own.map(pick).map(num).filter((v) => v !== null);
    return known.length ? known.reduce((s, v) => s + v, 0) : null;
  };
  const n = own.length;
  return {
    volumeUsd: sum((p) => p.volume?.h24),
    buys: sum((p) => p.txns?.h24?.buys),
    sells: sum((p) => p.txns?.h24?.sells),
    pools: n,
    from: !n ? null : (pairs ?? []).length >= DEX_LISTS
      ? `${n} pools on DexScreener, whose list stops at ${DEX_LISTS}: read it as at least this much`
      : `${n} pool${n === 1 ? "" : "s"} on DexScreener`,
  };
}

/** The day over every pool in `all`, or over the main one that was read another way when `all` couldn't be. */
export function dayOf(all, main, token) {
  if (all?.length) return dayTotals(all, token);
  const day = dayTotals(main, token);
  return { ...day, from: day.pools ? "the main pool alone: the others couldn't be read" : null };
}

/** The pools against USDG, WETH or ETH that hold any, deepest first. */
export const poolsFrom = (pairs, token, ethPrice) => allPools(pairs, token, ethPrice).filter((p) => p.exitLiquidityUsd !== null);

/** The token's price in the quote asset, from a pool's square-root price. */
export function priceFromSqrt(sqrtPriceX96, tokenIs0, tokenDecimals, quoteDecimals) {
  const raw = (Number(sqrtPriceX96) / 2 ** 96) ** 2; // token1 per token0, in smallest units
  if (!(raw > 0) || !Number.isFinite(raw)) return null;
  return tokenIs0 ? raw * 10 ** (tokenDecimals - quoteDecimals) : (1 / raw) * 10 ** (tokenDecimals - quoteDecimals);
}

/** The share of a trade left after a v4 pool's fees, per side: the LP fee, and the protocol's (12 bits each way, currency0
 * to currency1 in the low ones) taken before it, added up as the PoolManager does, in millionths. */
export function v4Keeps(protocolFee, lpFee, tokenIs0) {
  const lp = Number(lpFee);
  const share = (bits) => 1 - (bits + lp - Math.floor((bits * lp) / 1e6)) / 1e6;
  const zeroForOne = share(Number(protocolFee) & 0xfff);
  const oneForZero = share(Number(protocolFee) >> 12);
  return tokenIs0 ? { buy: oneForZero, sell: zeroForOne } : { buy: zeroForOne, sell: oneForZero };
}
