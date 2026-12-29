// A token's own pools on Base, and buying and selling in them, for the round trip Token Report runs (_roundtrip.js): Uniswap v2, v3 and v4, and
// Aerodrome's two kinds. Those were the deepest pool of 72 of 74 tokens looked at on Dec 29, 2026. Everything here is only run in a simulation;
// nothing is handed out to sign.
//
// Many Base tokens are paid in another token: 23 of those 74 in ZORA, others in VIRTUAL, cbBTC or AERO. The trade is made in that token, whatever
// it is, and what is lost is counted in it, so no price is needed for the loss. Dollars only size the trade: DexScreener's price of it.

import { encodeFunctionData, parseAbi } from "viem";
import { V4_INITIALIZE } from "./_chart.js";
import { keyFromInit } from "./_chartindex.js";
import { poolId, units, v2Out } from "./_depth.js";
import { CHAINS, logsBetween } from "./_lib.js";
import { APPROVALS, approving, buyCalls, FAR, saleCalls } from "./_orders.js";
import { ETH } from "./_pools.js";
import { lentRequest, WALLET } from "./_testwallet.js";
import { runCalls } from "./_tradecheck.js";

// Uniswap's own list for chain 8453, read Dec 29, 2026: github.com/Uniswap/contracts, deployments/json/8453.json. The router is 2.1.2, the same
// version as on Robinhood Chain, so _orders.js speaks to both.
const UNISWAP = {
  router: "0xd6145b2d3f379919e8cdeda7b97e37c4b2ca9c40",
  stateView: "0xa3c0c9b65bad0b08107aa264b0f3db444b867a71",
  v3Factory: "0x33128a8fc17869897dce68ed026d694621f6fdfd",
  v2Factory: "0x8909dc15e40173ff4699343b6eb8132c65e18ec6",
};
/** Uniswap v4 keeps every pool's money in this one contract, so it holds plenty of whatever Base tokens are paid in. */
export const LENDER = CHAINS.base.poolManager;

// Aerodrome's, from its own READMEs (github.com/aerodrome-finance/contracts and /slipstream, read Dec 29, 2026): one factory of simple pools, and
// one router for each factory of concentrated ones. The last factory is the newest, which its README doesn't have yet: its address is the one
// 0x's and Clanker's code name, and its router is the contract that swaps in its pools and answers factory() with it.
const AERO_ROUTER = "0xcf77a3ba9a5ca399b7c97c74d54e5b1beb874e43";
const AERO_FACTORY = "0x420dd381b31aef6683db6b902084cb0ffece40da";
const AERO_CL = {
  "0x5e7bb104d84c7cb9b682aac2f3d509f5f406809a": "0xbe6d8f0d05cc4be24d5167a3ef062215be6d18a5",
  "0xade65c38cd4849adba595a4323a8c7ddfe89716a": "0xcbbb8035cac7d4b3ca7abb74cf7bdf900215ce0d",
  "0xf8f2eb4940cfe7d13603dddd87f123820fc061ef": "0x698cb2b6dd822994581fea6ea4fc755d1363a92f",
  "0x9cb220581b91b0c83223012fe69688b92ad07a76": "0x9ee35bf1bd69a03c6f0393582030fce8bb93d418",
};

const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const WETH_BASE = "0x4200000000000000000000000000000000000006";
const POOLS = 3; // the deepest ones, each a few simulations
const SMALL_SHARE = 0.05; // a pool with less than this share of the deepest one's money is left out

const ELSEWHERE = 2; // times the money of the deepest pool that can be read
// A v4 pool without a hook that keeps more than this of every trade isn't where a token trades: on Dec 29, 2026 one token's three listed pools
// charged 50%, 95% and 99%, and it really traded on an exchange DexScreener doesn't list.
const MOST_FEE = 100_000; // millionths

const abi = parseAbi([
  "function decimals() view returns (uint8)",
  "function balanceOf(address owner) view returns (uint256)",
  "function factory() view returns (address)",
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function fee() view returns (uint24)",
  "function tickSpacing() view returns (int24)",
  "function stable() view returns (bool)",
  "function getReserves() view returns (uint256, uint256)",
  "function getAmountOut(uint256 amountIn, address tokenIn) view returns (uint256)",
  "function poolKeys(bytes25 id) view returns (address, address, uint24, int24, address)",
  "function getSlot0(bytes32 id) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
]);
const aeroAbi = parseAbi([
  "struct Route { address from; address to; bool stable; address factory; }",
  "function swapExactTokensForTokensSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, Route[] routes, address to, uint256 deadline)",
  "struct Single { address tokenIn; address tokenOut; int24 tickSpacing; address recipient; uint256 deadline; uint256 amountIn; uint256 amountOutMinimum; uint160 sqrtPriceLimitX96; }",
  "function exactInputSingle(Single params) payable returns (uint256 amountOut)",
]);

const low = (a) => String(a ?? "").toLowerCase();
const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/**
 * The listed pools worth reading, deepest first: Uniswap's and Aerodrome's. None when the token has far more money on another exchange: what a
 * side pool does would then be taken for what the token does. Pure.
 */
export function listed(pairs, token, ethPrice) {
  const out = [];
  let elsewhere = 0;
  for (const p of pairs ?? []) {
    if (low(p.baseToken?.address) !== token) continue;
    const version = p.dexId === "uniswap" ? (p.labels ?? []).find((l) => /^v[234]$/.test(l)) : /^aero(drome)?$/.test(p.dexId) ? "aero" : null;
    if (!version) {
      elsewhere = Math.max(elsewhere, num(p.liquidity?.usd) ?? 0);
      continue;
    }
    const quote = low(p.quoteToken?.address);
    // What the money token is worth: known for these three, and otherwise what DexScreener's two prices of this pool say.
    const said = num(p.priceUsd) / num(p.priceNative);
    const quoteUsd = quote === USDC ? 1 : quote === ETH || quote === WETH_BASE ? (ethPrice ?? said) : said;
    if (!(quoteUsd > 0) || !Number.isFinite(quoteUsd)) continue;
    const side = num(p.liquidity?.quote);
    out.push({ id: low(p.pairAddress), version, quote, quoteName: p.quoteToken?.symbol ?? "another token", quoteUsd, exitLiquidityUsd: side === null ? null : side * quoteUsd, liquidityUsd: num(p.liquidity?.usd) ?? 0, volume: num(p.volume?.h24) ?? 0 });
  }
  if (elsewhere > ELSEWHERE * Math.max(0, ...out.map((p) => p.liquidityUsd))) return [];
  const size = (p) => p.exitLiquidityUsd ?? 0;
  out.sort((a, b) => size(b) - size(a) || b.volume - a.volume);
  return out.filter((p) => size(p) >= size(out[0]) * SMALL_SHARE).slice(0, POOLS);
}

/** A v4 pool's key by its id: from Uniswap's PositionManager, or from the pool's own Initialize event, since Zora, Clanker and others make their
 * pools in the PoolManager directly. */
async function keyOf(id, { read, block, logsOf }) {
  const k = await read(CHAINS.base.positionManager, "poolKeys", [id.slice(0, 52)]);
  if (low(k[1]) !== ETH) return { currency0: low(k[0]), currency1: low(k[1]), fee: k[2], tickSpacing: k[3], hooks: low(k[4]) };
  const [made] = await logsOf({ address: LENDER, topics: [V4_INITIALIZE, id] }, 0n, block, CHAINS.base);
  return made ? keyFromInit(made) : null;
}

/**
 * The token's pools on Base that can be traded in, read at `block` and checked: a v4 key must hash to its id, any other pool must come from a
 * factory named above, and each must hold the token and what it is paid in. One that can't be read is left out.
 */
export async function basePools(token, { pairs, ethPrice, client, block, logsOf = logsBetween }) {
  const read = (address, functionName, args = []) => client.readContract({ address, abi, functionName, args, blockNumber: block });
  const one = async (p) => {
    const quoteDecimals = p.quote === ETH ? 18 : Number(await read(p.quote, "decimals"));
    const base = { ...p, quoteDecimals, hook: null, router: UNISWAP.router };
    if (p.version === "v4") {
      const [key, slot] = await Promise.all([keyOf(p.id, { read, block, logsOf }), read(UNISWAP.stateView, "getSlot0", [p.id])]);
      const pair = [key?.currency0, key?.currency1];
      if (!key || slot[0] === 0n || poolId(key) !== p.id || !pair.includes(token) || !pair.includes(p.quote)) return null;
      const hook = key.hooks === ETH ? null : key.hooks;
      return !hook && Number(slot[3]) > MOST_FEE ? null : { ...base, key, hook };
    }
    const [lenderHolds, ...said] = await Promise.all([read(p.quote, "balanceOf", [LENDER]), read(p.id, "factory"), read(p.id, "token0"), read(p.id, "token1")]);
    const [factory, t0, t1] = said.map(low);
    base.lenderHolds = lenderHolds;
    if (![t0, t1].includes(token) || ![t0, t1].includes(p.quote)) return null;
    if (p.version === "aero") {
      if (factory === AERO_FACTORY) return { ...base, version: "aero-v2", router: AERO_ROUTER, stable: await read(p.id, "stable") };
      return AERO_CL[factory] ? { ...base, version: "aero-cl", router: AERO_CL[factory], tickSpacing: await read(p.id, "tickSpacing") } : null;
    }
    if (factory !== UNISWAP[`${p.version}Factory`]) return null;
    if (p.version === "v3") return { ...base, fee: Number(await read(p.id, "fee")) };
    const r = await read(p.id, "getReserves");
    return { ...base, reserves: { tokenReserve: r[t0 === token ? 0 : 1], quoteReserve: r[t0 === token ? 1 : 0] } };
  };
  const failed = (e) => (console.error("base pool:", e?.shortMessage ?? e?.name ?? "error"), null); // never the RPC's address
  return (await Promise.all(listed(pairs, token, ethPrice).map((p) => one(p).catch(failed)))).filter(Boolean);
}

/** One of Aerodrome's routers told to swap in one pool, the approval first. */
function aeroCalls(from, to, pool, amount, approval) {
  const data =
    pool.version === "aero-v2"
      ? encodeFunctionData({ abi: aeroAbi, functionName: "swapExactTokensForTokensSupportingFeeOnTransferTokens", args: [amount, 0n, [{ from, to, stable: pool.stable, factory: AERO_FACTORY }], WALLET, FAR] })
      : encodeFunctionData({ abi: aeroAbi, functionName: "exactInputSingle", args: [{ tokenIn: from, tokenOut: to, tickSpacing: pool.tickSpacing, recipient: WALLET, deadline: FAR, amountIn: amount, amountOutMinimum: 0n, sqrtPriceLimitX96: 0n }] });
  return [...approving(from, pool.router, amount, approval), { to: pool.router, value: 0n, data }];
}
const isAero = (pool) => pool.version.startsWith("aero");

/** The calls that spend `amount` of what the pool is paid in on the token, for the made-up wallet. */
export const baseBuy = (token, pool, amount) =>
  isAero(pool) ? aeroCalls(pool.quote, token, pool, amount, "exact") : buyCalls(token, pool, amount, WALLET, { inEth: pool.quote === ETH, router: pool.router });
/** The calls that sell `amount` of the token into the pool, with saleCalls's own arguments. */
export const baseSale = (token, pool, amount, wallet, approval = "exact") =>
  isAero(pool) ? aeroCalls(token, pool.quote, pool, amount, approval) : saleCalls(token, pool, amount, wallet, approval, { router: pool.router });

/**
 * What the pools would pay for the token as they stand, as quoterFor (_depth.js) answers it: smallest units, or null where a pool refuses. A simple
 * pool says it itself. In any other the sale is run, with the tokens lent by the pool, or for v4 by the contract that keeps them.
 */
export const baseQuoter = (token, { client, request }) => (asks) =>
  Promise.all(
    asks.map(async ({ pool, amountIn }) => {
      if (pool.version === "v2") return v2Out(pool.reserves, "sell", amountIn);
      if (pool.version === "aero-v2") return client.readContract({ address: pool.id, abi, functionName: "getAmountOut", args: [amountIn, token.address], blockNumber: token.block });
      const lent = lentRequest(request, { token: token.address, amount: amountIn, from: pool.version === "v4" ? LENDER : pool.id });
      const r = await runCalls({ request: lent, wallet: WALLET, calls: baseSale(token.address, pool, amountIn, WALLET, APPROVALS[0]), gives: token.address, gets: pool.quote });
      if (r.status === "unread") throw new Error("a pool's price for the tokens couldn't be read");
      return r.status === "ok" && r.received > 0n ? r.received : null;
    }),
  );

/**
 * Who lends the made-up wallet the money for a buy. A concentrated pool can lend its own (cbXRP's is paid in RLUSD, which no v4 pool holds): it
 * counts what comes in, not what it had. A simple pool can't, since it compares its balance with what it last wrote down.
 */
export const lenderOf = (pool, amount) => (/^(v3|aero-cl)$/.test(pool.version) && pool.lenderHolds < amount ? pool.id : LENDER);

/** `usd` dollars of what the pool is paid in, in its smallest units. */
export const paidAmount = (pool, usd) => units(usd / pool.quoteUsd, pool.quoteDecimals);
