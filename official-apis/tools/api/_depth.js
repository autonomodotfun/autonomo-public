// Pool Depth: what a buy or a sell of a given size would really cost in a token's own pools. The route is depth.js, and
// Stock Token Gap uses depthUnder for its `depth` field.
//
// Everything is quoted against the chain at one block, by eth_call: Uniswap's own quoters for v3 and v4 pools (they
// include the pool's fee and what a hook takes), the reserves for a v2 pool, and the launchpad's own formula for a token
// still on its curve. Nothing is sent. Only the token's pools against USDG, WETH, ETH or a Robinhood
// Stock Token (_stockpaid.js) are quoted, one pool per trade: routes through several pools aren't searched, so KyberSwap may do
// better on a token with many.
//
// A quote never moves the token, so it doesn't see a transfer tax, or a token that refuses to be sold. Launchpad tokens
// share one contract with neither. For any other token transfer_tax_pct is null, "not checked", until there is a
// simulator to check it with (Tx Preview).

import { decodeFunctionResult, encodeAbiParameters, encodeFunctionData, keccak256, parseAbi } from "viem";
import { initOf, keyFromInit } from "./_chartindex.js";
import { CHAINS, codeClient, erc20, ethUsd, FACTORY, findLaunch, quoteInV3Pool, USDG, v3Record, WETH } from "./_lib.js";
import { otherPairs, soldOn, stocksPaid } from "./_stockpaid.js";
import { allPools, ETH, fetchPairs, paidIn, poolsFrom, priceFromSqrt, QUOTE_DECIMALS, UNISWAP, v4Keeps } from "./_pools.js";

export const DEFAULT_SIZES = [100, 500, 1_000, 5_000];
export const MAX_SIZES = 6;
export const MIN_USD = 10;
export const MAX_USD = 50_000;
const THRESHOLDS = [2, 5]; // percent of price impact
const POOLS_QUOTED = 4; // the deepest pools, each quoted for every size
const POOLS_LISTED = 12;
const SMALL_SHARE = 0.01; // a pool with less than this share of the deepest one's dollars can't be the best for any size
const POOLS_SEARCHED = 3; // of those, the ones searched for the largest size under each threshold
const OFF_PRICE = 0.05; // a pool priced further than this from the deepest isn't searched: its price is the story there
const SEARCH_MAX_USD = 1_000_000;
const GRID = 10; // sizes tried per pool and side in the first pass, spread evenly by ratio...
const GRID_SPAN = 3_000; // ...from 1/3000 of the largest
const REFINE = 8; // sizes tried between two neighbours in each of the two passes after: the answer ends about 1% apart
// For Stock Token Gap: one pass less, so one round trip less, and about 2.5% apart.
const QUICK = { thresholds: [2], grid: 24, refine: 14, passes: 1 };
const MULTICALL = "0xca11bde05977b3631167028862be2a173976ca11";
const PER_CALL = 8; // quotes in one eth_call: a quote far past a pool's depth walks its whole tick range, up to 10M gas
const CALL_GAS = 50_000_000n;
const THIN_USD = 1_000;
const DISAGREE = 0.02;
const ANYONE = "0x000000000000000000000000000000000000dead"; // whose snipe tax is asked for: someone with no exemption

const low = (a) => String(a ?? "").toLowerCase();
const round = (n, d) => (n === null || n === undefined ? null : Number(n.toFixed(d)));
const sig = (n, d = 6) => (n === null || n === undefined ? null : Number(n.toPrecision(d)));

// ---------------------------------------------------------------- amounts

/** A decimal amount in smallest units. Float precision is plenty: a quote isn't a payment. */
export const units = (amount, decimals) => (BigInt(Math.round(amount * 1e12)) * 10n ** BigInt(decimals)) / 10n ** 12n;
export const amountOf = (raw, decimals) => Number(raw) / 10 ** decimals;

// ---------------------------------------------------------------- the launchpad's curve

/**
 * What the launchpad's bonding curve would give, as PonsV2BondingCurve computes it (its verified source, Dec 2, 2026):
 * fees come off the ETH side, and a buy past the tokens it may sell is filled only up to them, so it isn't available at
 * that size. `c`: quoteReserve, tokenReserve, sellable, realQuote, feeBps, taxBps, snipeBps.
 */
export function curveOut(c, side, amountIn) {
  if (c.sellable <= 0n || amountIn <= 0n) return null;
  const share = (amount, bps) => (amount * BigInt(bps)) / 10_000n;
  if (side === "buy") {
    const snipe = Math.min(c.snipeBps, 10_000 - c.feeBps - c.taxBps - 100);
    const net = amountIn - share(amountIn, c.feeBps) - share(amountIn, c.taxBps) - share(amountIn, snipe);
    const out = (net * c.tokenReserve) / (c.quoteReserve + net);
    return out <= 0n || out > c.sellable ? null : out;
  }
  const gross = (amountIn * c.quoteReserve) / (c.tokenReserve + amountIn);
  const out = gross - share(gross, c.feeBps) - share(gross, c.taxBps);
  return out <= 0n || gross > c.realQuote ? null : out;
}

/** The most ETH (or other paired token) a curve takes in before its last token is sold, in smallest units. */
export function curveRoom(c) {
  if (c.sellable <= 0n || c.sellable >= c.tokenReserve) return 0n;
  const net = (c.sellable * c.quoteReserve) / (c.tokenReserve - c.sellable);
  return (net * 10_000n) / BigInt(10_000 - c.feeBps - c.taxBps - Math.min(c.snipeBps, 10_000 - c.feeBps - c.taxBps - 100));
}

/** Uniswap v2's formula, with its 0.3% fee. `r`: quoteReserve, tokenReserve. */
export function v2Out(r, side, amountIn) {
  const [reserveIn, reserveOut] = side === "buy" ? [r.quoteReserve, r.tokenReserve] : [r.tokenReserve, r.quoteReserve];
  if (amountIn <= 0n || reserveIn <= 0n || reserveOut <= 0n) return null;
  const withFee = amountIn * 997n;
  const out = (withFee * reserveOut) / (reserveIn * 1000n + withFee);
  return out > 0n ? out : null;
}

// ---------------------------------------------------------------- reading the chain

const abi = parseAbi([
  "struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }",
  "struct QuoteV4 { PoolKey poolKey; bool zeroForOne; uint128 exactAmount; bytes hookData; }",
  "function poolKeys(bytes25 id) view returns (address, address, uint24, int24, address)",
  "function getSlot0(bytes32 id) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
  "function quoteExactInputSingle(QuoteV4 params) returns (uint256 amountOut, uint256 gasEstimate)",
  "function getLiquidity(bytes32 id) view returns (uint128)",
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick)",
  "function factory() view returns (address)",
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function fee() view returns (uint24)",
  "function liquidity() view returns (uint128)",
  "function getReserves() view returns (uint256, uint256)",
  "function sellableTokens() view returns (uint256)",
  "function realQuoteReserve() view returns (uint256)",
  "function feeBps() view returns (uint256)",
  "function creatorTaxBps() view returns (uint256)",
  "function currentSnipeTaxBps(address) view returns (uint256)",
  "function graduated() view returns (bool)",
  "function memeHook() view returns (address)",
]);
const v3Abi = parseAbi([
  "struct QuoteV3 { address tokenIn; address tokenOut; uint256 amountIn; uint24 fee; uint160 sqrtPriceLimitX96; }",
  "function quoteExactInputSingle(QuoteV3 params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 ticksCrossed, uint256 gasEstimate)",
]);
const launchAbi = parseAbi([
  "struct Launch { address token; address curve; address deployer; address creatorFeeRecipient; address pairToken; uint256 graduationThreshold; uint24 poolFee; int24 tickSpacing; uint16 creatorTaxBps; bool buybackEnabled; uint8 phase; uint256 sweptQuote; uint256 sweptTokens; uint64 sweptAt; bool exists; }",
  "function getLaunchedToken(address token) view returns (Launch)",
]);
const multicallAbi = parseAbi([
  "struct Call { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call[] calls) payable returns (Result[] returnData)",
]);
const PHASE_CURVE = 0;
export const PHASE_POOL = 2;

export const poolId = (k) =>
  keccak256(encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }], [k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks]));

/** Whether a read failed because the contract said no (or ran out of the gas it was given), rather than the RPC. */
export function refused(e) {
  return Boolean(e?.walk?.((x) => x?.name === "ExecutionRevertedError" || x?.name === "ContractFunctionRevertedError" || x?.name === "ContractFunctionZeroDataError" || x?.code === 3 || /out of gas/i.test(x?.details ?? "")));
}

/** A read that is null when the contract refuses, and throws when the chain can't be read. */
const orNull = (promise) => promise.catch((e) => { if (refused(e)) return null; throw e; });

/** The token itself and what the launchpad says of it, at the newest block. Null when there's no token here. `launch` is
 * the factory's record, or for Pons V3 the same with its pool and the pool's key (v3Record in _lib.js). */
export async function readToken(token, client = codeClient(CHAINS.robinhood), at = null) {
  const blockNumber = at ?? (await client.getBlockNumber());
  const read = (functionName) => orNull(client.readContract({ address: token, abi: erc20, functionName, blockNumber }));
  const [block, decimals, symbol, name, launch] = await Promise.all([
    client.getBlock({ blockNumber }), read("decimals"), read("symbol"), read("name"),
    client.readContract({ address: FACTORY, abi: launchAbi, functionName: "getLaunchedToken", args: [token], blockNumber }),
  ]);
  if (decimals === null || Number(decimals) > 36) return null;
  const v3 = launch.exists ? null : await v3Record(token, { client, blockNumber });
  return { address: token, decimals: Number(decimals), symbol, name, block: blockNumber, blockTime: Number(block.timestamp), launch: launch.exists ? launch : v3 };
}

const KEY_MS = 6_000;
const NO_KEY = { currency0: ETH, currency1: ETH };
/**
 * A v4 pool's key, by its id: from Uniswap's PositionManager, or from the pool's own Initialize event. Several launchers make
 * their pools in the PoolManager directly, and the PositionManager then answers zeros (Dec 25, 2026: MAXIMUSK's only real pool,
 * beside a $3 one it did know). Null when neither has it, or when the search fails or takes more than KEY_MS: the pool is then left
 * out, and leftOut says how much that matters. A key is checked against its id by the caller.
 */
export async function keyOf(id, { read, client, block }) {
  const k = await read(UNISWAP.positionManager, "poolKeys", [id.slice(0, 52)]).catch((e) => { if (refused(e)) return null; throw e; });
  const key = k ? { currency0: low(k[0]), currency1: low(k[1]), fee: k[2], tickSpacing: k[3], hooks: low(k[4]) } : NO_KEY;
  if (key.currency1 !== ETH) return key;
  if (typeof client.request !== "function") return null;
  const late = new Promise((resolve) => setTimeout(() => resolve(null), KEY_MS).unref?.());
  const made = await Promise.race([initOf(id, block, { client }), late]).catch((e) => (console.error("pool key:", e?.shortMessage ?? e?.name ?? "error"), null)); // never the RPC's address
  return made ? keyFromInit(made) : null;
}

/** How a pool ranks: by what a seller could take out, or, where DexScreener lists no size, by the day's volume, its only sign of
 * life. A pool with neither comes last. */
export const rankOf = (p) => p.exitLiquidityUsd ?? p.volume24hUsd ?? 0;
/** Whether a pool may say the token's price ahead of its launch pool. Once everybody has sold, that one holds nothing, and any pool with a
 * dollar in it came first: on Dec 27, 2026 LEZ was priced 5.7 times too high from a $1 pool with an 82% fee, and a $2 buy "received" $11.10. */
export const CREDIBLE_USD = 100;
export const credible = (p) => Boolean(p.launchpad) || (p.exitLiquidityUsd ?? 0) >= CREDIBLE_USD;

/** The listed pools worth reading: those with money in them on the side sellers are paid in, and those traded today whose size
 * isn't listed. */
export const worthReading = (listed, ethPrice, stocks) => listed.filter((p) => p.exitLiquidityUsd !== null || (p.volume24hUsd > 0 && paidIn(p.quote, ethPrice, stocks)?.usd));

/**
 * How much of a token's trading today is in listed pools that aren't in `read`: { share, dexes }, share from 0 to 1 of the day's
 * volume, or of the listed liquidity on a day without any. An answer from what is left could be far from what a sale would
 * bring. Pure.
 */
export function leftOut(listed, read) {
  const ids = new Set(read.map((p) => p.id));
  const of = (pick) => {
    const all = listed.reduce((s, p) => s + (pick(p) ?? 0), 0);
    return all > 0 ? listed.filter((p) => !ids.has(p.id)).reduce((s, p) => s + (pick(p) ?? 0), 0) / all : null;
  };
  const share = of((p) => p.volume24hUsd) ?? of((p) => p.liquidityUsd) ?? 0;
  const by = (p) => p.volume24hUsd ?? 0;
  const dexes = [...new Set(listed.filter((p) => !ids.has(p.id)).sort((a, b) => by(b) - by(a)).map((p) => p.dex).filter(Boolean))].slice(0, 3);
  return { share: round(share, 3), dexes };
}

/**
 * The pools that can be quoted, read at the token's block and checked: a v4 pool's key must hash to its id, a v3 or v2
 * pool must come from Uniswap's own factory, and each must hold this token and its paired one. `pools` are candidates
 * from allPools; the launchpad's own venue is added from the chain. Each comes back with priceUsd and what quoting needs.
 * With `stocks` (_stockpaid.js), pools against those Stock Tokens count too. A pool the chain couldn't be read for fails the
 * whole read, or with `missed`, a list, is put there instead.
 */
export async function readPools(token, pools, ethPrice, client = codeClient(CHAINS.robinhood), stocks = null, { missed = null } = {}) {
  const at = { blockNumber: token.block };
  const read = (address, functionName, args = []) => client.readContract({ address, abi, functionName, args, ...at });
  const inUsd = (inQuote, quote) => (inQuote === null ? null : inQuote * paidIn(quote, ethPrice, stocks).usd);
  const list = [...pools];

  const launch = token.launch;
  const launchQuote = low(launch?.pairToken);
  const launchQuoted = launch && paidIn(launchQuote, ethPrice, stocks) !== null;
  if (launchQuoted && launch.phase === PHASE_POOL) {
    const [currency0, currency1] = BigInt(launchQuote) < BigInt(token.address) ? [launchQuote, token.address] : [token.address, launchQuote];
    const key = launch.version === 3 ? launch.key : { currency0, currency1, fee: launch.poolFee, tickSpacing: launch.tickSpacing, hooks: low(await read(FACTORY, "memeHook")) };
    const id = poolId(key);
    const listed = list.find((p) => p.id === id);
    if (listed) Object.assign(listed, { key, launchpad: true });
    else list.push({ id, quote: launchQuote, version: "v4", dex: "uniswap", uniswap: true, key, launchpad: true, listedUsd: null, liquidityUsd: null, exitLiquidityUsd: null, volume24hUsd: null });
  }
  if (launchQuoted && launch.version !== 3 && launch.phase === PHASE_CURVE) list.push({ id: low(launch.curve), quote: launchQuote, version: "curve", dex: "pons", launchpad: true, listedUsd: null, liquidityUsd: null, exitLiquidityUsd: null, volume24hUsd: null });

  const one = async (p) => {
    const { decimals: qd, usd } = paidIn(p.quote, ethPrice, stocks) ?? {};
    if (qd === undefined || !usd) return null;
    if (p.version === "curve") {
      const [reserves, sellable, realQuote, feeBps, taxBps, snipeBps, graduated] = await Promise.all([
        read(p.id, "getReserves"), read(p.id, "sellableTokens"), read(p.id, "realQuoteReserve"), read(p.id, "feeBps"), read(p.id, "creatorTaxBps"), read(p.id, "currentSnipeTaxBps", [ANYONE]), read(p.id, "graduated"),
      ]);
      if (graduated || sellable === 0n) return null;
      const curve = { quoteReserve: reserves[0], tokenReserve: reserves[1], sellable, realQuote, feeBps: Number(feeBps), taxBps: Number(taxBps), snipeBps: Number(snipeBps) };
      const real = amountOf(realQuote, qd) * usd;
      const share = 1 - (curve.feeBps + curve.taxBps) / 10_000;
      const taxed = 1 - (curve.feeBps + curve.taxBps + Math.min(curve.snipeBps, 10_000 - curve.feeBps - curve.taxBps - 100)) / 10_000;
      return { ...p, curve, hook: null, active: true, keeps: { buy: taxed, sell: share }, roomUsd: amountOf(curveRoom(curve), qd) * usd, priceUsd: inUsd(amountOf(curve.quoteReserve, qd) / amountOf(curve.tokenReserve, token.decimals), p.quote), exitLiquidityUsd: real, liquidityUsd: null };
    }
    if (!p.uniswap) return null;
    if (p.version === "v4") {
      const key = p.key ?? (await keyOf(p.id, { read, client, block: token.block }));
      if (!key || poolId(key) !== p.id || ![key.currency0, key.currency1].includes(token.address) || ![key.currency0, key.currency1].includes(p.quote)) return null;
      const [s, liquidity] = await Promise.all([read(UNISWAP.stateView, "getSlot0", [p.id]), read(UNISWAP.stateView, "getLiquidity", [p.id])]);
      if (s[0] === 0n) return null;
      // The launchpad's pool is one full-range position, so its liquidity says what its ETH side holds: used until
      // DexScreener has a row for it. On Pons V3 that position starts at the launch price instead, holding tokens only.
      const alone = p.launchpad && p.exitLiquidityUsd === null;
      const tokenIs0 = key.currency0 === token.address;
      const sqrt = Number(s[0]) / 2 ** 96;
      const opened = alone && launch.version === 3 ? await findLaunch(token.address, token.block).catch(() => null) : null;
      const side = alone && launch.version === 3 ? (opened ? amountOf(quoteInV3Pool({ sqrtPriceX96: s[0], liquidity, startTick: opened.startTick, tokenIs0 }), qd) * usd : null) : alone ? (amountOf(tokenIs0 ? Number(liquidity) * sqrt : Number(liquidity) / sqrt, qd) * usd) || null : p.exitLiquidityUsd;
      return {
        ...p, key, hook: key.hooks === ETH ? null : key.hooks, exitLiquidityUsd: side, active: liquidity > 0n, feePct: round((1 - v4Keeps(s[2], s[3], tokenIs0).sell) * 100, 4),
        keeps: key.hooks === ETH ? v4Keeps(s[2], s[3], tokenIs0) : null, priceUsd: inUsd(priceFromSqrt(s[0], tokenIs0, token.decimals, qd), p.quote),
      };
    }
    if (p.version !== "v3" && p.version !== "v2") return null;
    const [factory, t0, t1] = await Promise.all([read(p.id, "factory"), read(p.id, "token0"), read(p.id, "token1")]);
    const pair = [low(t0), low(t1)];
    if (low(factory) !== (p.version === "v3" ? UNISWAP.v3Factory : UNISWAP.v2Factory) || !pair.includes(token.address) || !pair.includes(p.quote)) return null;
    const tokenIs0 = pair[0] === token.address;
    if (p.version === "v3") {
      const [s, fee, liquidity] = await Promise.all([read(p.id, "slot0"), read(p.id, "fee"), read(p.id, "liquidity")]);
      return { ...p, fee: Number(fee), hook: null, active: liquidity > 0n, feePct: Number(fee) / 10_000, keeps: { buy: 1 - Number(fee) / 1e6, sell: 1 - Number(fee) / 1e6 }, priceUsd: inUsd(priceFromSqrt(s[0], tokenIs0, token.decimals, qd), p.quote) };
    }
    const r = await read(p.id, "getReserves");
    const reserves = { tokenReserve: r[tokenIs0 ? 0 : 1], quoteReserve: r[tokenIs0 ? 1 : 0] };
    if (reserves.tokenReserve === 0n || reserves.quoteReserve === 0n) return null;
    return { ...p, reserves, hook: null, active: true, feePct: 0.3, keeps: { buy: 0.997, sell: 0.997 }, priceUsd: inUsd(amountOf(reserves.quoteReserve, qd) / amountOf(reserves.tokenReserve, token.decimals), p.quote) };
  };
  const orMissed = (p) => (e) => {
    if (!missed) throw e;
    missed.push(p);
    return null;
  };
  const readable = (await Promise.all(list.filter((p) => p.version).map((p) => orNull(one(p)).catch(orMissed(p))))).filter((p) => p?.priceUsd > 0);
  // A pool with no liquidity at its price comes after the others, whatever DexScreener says it holds: its price is a
  // leftover. It is still quoted, since a hook may add liquidity as a swap arrives.
  return readable
    .map((p) => {
      const { decimals, usd, name } = paidIn(p.quote, ethPrice, stocks);
      return { ...p, quoteDecimals: decimals, quoteUsd: usd, quoteName: name };
    })
    .sort((a, b) => Number(b.active) - Number(a.active) || Number(credible(b)) - Number(credible(a)) || rankOf(b) - rankOf(a));
}

// ---------------------------------------------------------------- quoting

const MIN_SQRT = 4295128740n; // a v3 price pushed to either end: the pool ran out before taking the whole amount
const MAX_SQRT = 1461446703485210103287273052203988822378723970341n;

// The v4 quoter's UnexpectedRevertBytes around its NotEnoughLiquidity: the pool ran out, whatever gas it had.
const ranOut = (data) => data.startsWith("0x6190b2b0") && data.slice(138, 146) === "7a5ed734";

/** The list in groups of the same key, in order. */
function by(list, key) {
  const groups = new Map();
  for (const x of list) groups.set(key(x), [...(groups.get(key(x)) ?? []), x]);
  return [...groups.values()];
}

/** The call a quote makes, and how to read its answer. */
function quoteCall(token, { pool: p, side, amountIn }) {
  const buying = side === "buy";
  if (p.version === "v4") {
    const zeroForOne = (p.key.currency0 === token.address) !== buying;
    return {
      target: UNISWAP.v4Quoter,
      callData: encodeFunctionData({ abi, functionName: "quoteExactInputSingle", args: [{ poolKey: p.key, zeroForOne, exactAmount: amountIn, hookData: "0x" }] }),
      read: (data) => decodeFunctionResult({ abi, functionName: "quoteExactInputSingle", data })[0],
    };
  }
  return {
    target: UNISWAP.v3Quoter,
    callData: encodeFunctionData({ abi: v3Abi, functionName: "quoteExactInputSingle", args: [{ tokenIn: buying ? p.quote : token.address, tokenOut: buying ? token.address : p.quote, amountIn, fee: p.fee, sqrtPriceLimitX96: 0n }] }),
    read: (data) => {
      const [out, after] = decodeFunctionResult({ abi: v3Abi, functionName: "quoteExactInputSingle", data });
      return after <= MIN_SQRT || after >= MAX_SQRT ? 0n : out;
    },
  };
}

/**
 * Quotes many trades at the token's block: an amount out for each, or null where the pool refuses. Several quotes of one
 * pool go in one eth_call. One that fails there, for anything but a pool run dry, may only have run short of shared gas,
 * so it's asked again alone: the smallest and the middle one of each pool and side first, and the others only if either
 * answers. A pool whose hook burns all the gas it's given would otherwise cost dozens of calls. A chain that can't be read
 * throws, so it's never taken for a pool that refuses.
 */
export function quoterFor(token, client = codeClient(CHAINS.robinhood)) {
  const at = { blockNumber: token.block };
  const alone = async (c) => {
    const r = await orNull(client.call({ to: c.target, data: c.callData, gas: CALL_GAS, ...at }));
    return r?.data && r.data !== "0x" ? c.read(r.data) : null;
  };
  return async (requests) => {
    const out = new Array(requests.length).fill(null);
    const todo = [];
    requests.forEach((r, i) => {
      if (r.amountIn <= 0n || r.amountIn >= 2n ** 127n) return; // the quoters take a uint128, signed inside
      if (r.pool.version === "curve") out[i] = curveOut(r.pool.curve, r.side, r.amountIn);
      else if (r.pool.version === "v2") out[i] = v2Out(r.pool.reserves, r.side, r.amountIn);
      else todo.push({ i, r, call: quoteCall(token, r) });
    });
    const groups = by(todo, (t) => t.r.pool.id).flatMap((list) => Array.from({ length: Math.ceil(list.length / PER_CALL) }, (_, n) => list.slice(n * PER_CALL, (n + 1) * PER_CALL)));
    const again = [];
    await Promise.all(
      groups.map(async (group) => {
        const data = encodeFunctionData({ abi: multicallAbi, functionName: "aggregate3", args: [group.map((g) => ({ target: g.call.target, allowFailure: true, callData: g.call.callData }))] });
        const r = await orNull(client.call({ to: MULTICALL, data, gas: CALL_GAS, ...at }));
        const results = r?.data && r.data !== "0x" ? decodeFunctionResult({ abi: multicallAbi, functionName: "aggregate3", data: r.data }) : null;
        group.forEach((g, n) => {
          const one = results?.[n];
          if (one?.success && one.returnData !== "0x") out[g.i] = g.call.read(one.returnData);
          else if (!one || !ranOut(one.returnData)) again.push(g);
        });
      }),
    );
    const ask = (list) => Promise.all(list.map(async (g) => (out[g.i] = await alone(g.call))));
    await Promise.all(
      by(again, (g) => `${g.r.pool.id}:${g.r.side}`).map(async (list) => {
        const sorted = list.sort((a, b) => (a.r.amountIn < b.r.amountIn ? -1 : 1));
        const probes = new Set([sorted[0], sorted[sorted.length >> 1]]);
        const answers = await ask([...probes]);
        if (answers.some((v) => v !== null)) await ask(sorted.filter((g) => !probes.has(g)));
      }),
    );
    return out.map((v) => (v !== null && v > 0n ? v : null));
  };
}

// ---------------------------------------------------------------- measuring

/** A size to 12 digits. What a power comes to in its last digit isn't the same on every machine, and the tests look recorded answers up
 * by the exact request: until Dec 28, 2026 thirteen of them failed on some computers over one unit in a size of 17 digits. */
export const evenSize = (usd) => Number(usd.toPrecision(12));
const spread = (from, to, n) => Array.from({ length: n }, (_, i) => evenSize(from * (to / from) ** (i / (n - 1))));
const between = (from, to, n) => Array.from({ length: n }, (_, i) => evenSize(from * (to / from) ** ((i + 1) / (n + 1))));

/**
 * What the pools would give for each size, and the largest size under each impact. `quoteMany` answers a list of
 * { pool, side, amountIn } with amounts out (null where the pool refuses). Pools come deepest first.
 *
 * Sizes are dollars. A buy pays that much of the paired token in; a sell puts in the tokens that many dollars buy at
 * the current price. `cost` is everything lost against the current price: fees, what a hook takes, and the size's
 * effect. `impact` is the size's effect alone, against the pool's own price after its fees. A hook's take can't be read,
 * so for a pool with one it's measured: what a very small trade loses (a $1 quote, or less in a small pool).
 */
export async function measure(token, pools, sizes, quoteMany, { thresholds = THRESHOLDS, grid = GRID, refine = REFINE, passes = 2 } = {}) {
  const price = pools[0].priceUsd;
  const deepest = rankOf(pools[0]);
  const quoted = pools.filter((p, i) => i === 0 || p.launchpad || rankOf(p) >= deepest * SMALL_SHARE).slice(0, POOLS_QUOTED);
  const searched = quoted.filter((p) => Math.abs(p.priceUsd / price - 1) <= OFF_PRICE).slice(0, POOLS_SEARCHED);

  const request = (pool, side, usd) => ({ pool, side, usd, amountIn: side === "buy" ? units(usd / pool.quoteUsd, pool.quoteDecimals) : units(usd / price, token.decimals) });
  // What comes out, in dollars at the current price: tokens for a buy, the paired token for a sell.
  const worth = (r, out) => (out === null ? null : r.side === "buy" ? amountOf(out, token.decimals) * price : amountOf(out, r.pool.quoteDecimals) * r.pool.quoteUsd);

  const tiny = (p, side) => (p.curve && side === "sell" ? Math.min(1, p.exitLiquidityUsd / 2) : Math.min(1, Math.max(0.05, (p.exitLiquidityUsd ?? 10_000) / 10_000)));
  const top = (p, side) => Math.min(SEARCH_MAX_USD, Math.max(MIN_USD, side === "buy" ? (p.roomUsd ?? 2 * (p.liquidityUsd ?? 2 * (p.exitLiquidityUsd || MAX_USD))) : p.exitLiquidityUsd || MAX_USD));
  const first = [];
  for (const p of quoted) {
    for (const side of ["buy", "sell"]) {
      first.push({ ...request(p, side, tiny(p, side)), kind: "tiny" });
      for (const usd of sizes) first.push({ ...request(p, side, usd), kind: "size" });
      if (searched.includes(p)) for (const usd of spread(top(p, side) / GRID_SPAN, top(p, side), grid)) first.push({ ...request(p, side, usd), kind: "grid" });
    }
  }
  const outs = await quoteMany(first);
  first.forEach((r, i) => ((r.out = outs[i]), (r.worth = worth(r, outs[i]))));

  // What a trade is worth at the pool's own price: a pool dearer than the reference gives fewer tokens for a dollar, and
  // more dollars for a token, than the reference says.
  const par = (r) => (r.side === "buy" ? price / r.pool.priceUsd : r.pool.priceUsd / price);
  // The share a very small trade keeps, per pool and side. Null: the pool doesn't trade that way at all.
  const small = new Map();
  for (const r of first) if (r.kind === "tiny") small.set(`${r.pool.id}:${r.side}`, r.worth === null ? null : r.worth / r.usd / par(r));
  const impactOf = (r) => {
    const keep = r.pool.keeps?.[r.side] ?? small.get(`${r.pool.id}:${r.side}`);
    return r.worth === null || !keep ? null : Math.max(0, (1 - r.worth / r.usd / par(r) / keep) * 100);
  };
  const best = (side, usd) => first.filter((r) => r.kind === "size" && r.side === side && r.usd === usd && r.worth !== null).sort((a, b) => b.worth - a.worth)[0] ?? null;

  // The largest size under each threshold: the last point under it and the first one over it, per pool, narrowed twice.
  const brackets = [];
  for (const side of ["buy", "sell"]) {
    for (const limit of thresholds) {
      for (const p of searched) {
        if (!small.get(`${p.id}:${side}`)) continue;
        const points = first.filter((r) => r.kind === "grid" && r.pool === p && r.side === side);
        const over = points.findIndex((r) => impactOf(r) === null || impactOf(r) > limit);
        brackets.push({ side, limit, pool: p, lo: over === -1 ? points.at(-1).usd : over === 0 ? 0 : points[over - 1].usd, hi: over === -1 ? null : points[over].usd });
      }
    }
  }
  const open = () => brackets.filter((b) => b.hi !== null && brackets.every((o) => o.side !== b.side || o.limit !== b.limit || o === b || b.hi > o.lo));
  const narrow = (b) => between(b.lo || b.hi / 1_000, b.hi, refine).map((usd) => ({ ...request(b.pool, b.side, usd), bracket: b }));
  const settle = (rs) => {
    for (const b of new Set(rs.map((r) => r.bracket))) {
      const points = rs.filter((r) => r.bracket === b);
      const over = points.findIndex((r) => impactOf(r) === null || impactOf(r) > b.limit);
      const lo = over === -1 ? points.at(-1).usd : over === 0 ? b.lo : points[over - 1].usd;
      if (over !== -1) b.hi = points[over].usd;
      b.lo = lo;
    }
  };

  // Selling back what each buy gave, in the same round trip of calls as the first narrowing.
  const backs = sizes.map((usd) => ({ usd, buy: best("buy", usd) })).filter((x) => x.buy).flatMap(({ usd, buy }) => quoted.map((pool) => ({ pool, side: "sell", usd, amountIn: buy.out, buy })));
  const second = open().flatMap(narrow);
  const answers = await quoteMany([...second, ...backs]);
  second.forEach((r, i) => (r.worth = worth(r, answers[i])));
  backs.forEach((r, i) => (r.worth = worth(r, answers[second.length + i])));
  settle(second);
  const third = passes > 1 ? open().flatMap(narrow) : [];
  if (third.length) {
    const more = await quoteMany(third);
    third.forEach((r, i) => (r.worth = worth(r, more[i])));
    settle(third);
  }

  const row = (side, usd) => {
    const r = best(side, usd);
    if (!r) return { usd, available: false, why: side === "buy" ? "more than any pool quoted here could fill" : "more than any pool quoted here could pay out" };
    const tokens = amountOf(side === "buy" ? r.out : r.amountIn, token.decimals);
    return {
      usd, available: true, tokens, ...(side === "sell" ? { receivesUsd: round(r.worth, 4) } : {}),
      avgPrice: sig((side === "buy" ? usd : r.worth) / tokens), impact_pct: round(impactOf(r), 3), cost_pct: round((1 - r.worth / usd) * 100, 3), pool: r.pool.id,
    };
  };
  // A curve always takes sells; one that holds nothing yet just can't pay for any.
  const works = (side) => quoted.some((p) => p.curve || small.get(`${p.id}:${side}`)) || sizes.some((usd) => best(side, usd));
  const feesKeep = (p, side) => p.keeps?.[side] ?? small.get(`${p.id}:${side}`) ?? null;
  const largest = (side) =>
    Object.fromEntries(
      thresholds.map((limit) => {
        const b = brackets.filter((x) => x.side === side && x.limit === limit).sort((x, y) => y.lo - x.lo)[0];
        return [`under${limit}pct`, !b ? null : { usd: sig(b.lo, 3), pool: b.pool.id, ...(b.hi === null ? { capped: true } : {}) }];
      }),
    );
  return {
    price, quoted, small,
    buy: works("buy") ? sizes.map((usd) => row("buy", usd)) : "unavailable",
    sell: works("sell") ? sizes.map((usd) => row("sell", usd)) : "unavailable",
    round_trip: sizes.map((usd) => {
      const back = backs.filter((r) => r.usd === usd && r.worth !== null).sort((a, b) => b.worth - a.worth)[0];
      const buy = back?.buy ?? best("buy", usd);
      const sellPool = back?.pool ?? buy?.pool;
      const kept = buy && sellPool ? feesKeep(buy.pool, "buy") * feesKeep(sellPool, "sell") : 0;
      return { usd, loss_pct: back ? round((1 - back.worth / usd) * 100, 3) : null, fees_pct: kept > 0 ? round((1 - kept) * 100, 3) : null, ...(back ? { backUsd: round(back.worth, 4), buyPool: buy.pool.id, sellPool: sellPool.id } : {}) };
    }),
    max_size: { buy: largest("buy"), sell: largest("sell") },
  };
}

// ---------------------------------------------------------------- the answer

const whyNot = (p, stocks, unread) =>
  unread?.has(p.quote) ? `paired with ${p.quoteSymbol ?? "a Stock Token"}, whose price couldn't be read right now`
  : QUOTE_DECIMALS[p.quote] === undefined && !stocks?.has(p.quote) ? `paired with ${p.quoteSymbol ?? "another token"}, which isn't USDG, WETH or ETH`
  : p.exitLiquidityUsd === null ? `nothing on its ${stocks?.get(p.quote)?.symbol ?? "USDG or ETH"} side`
  : !p.uniswap ? "not a Uniswap pool"
  : "couldn't be read";

/** The answer from what was measured. No network. `listed` is every pool DexScreener gave, null when it didn't answer. `paid`: the
 * Stock Tokens its quoted pools pay in, [{ stock, sold }] with soldOn's rows; `stocks` every one priced, `unread` those that couldn't be. */
export function describe({ token, listed, pools, m, ethPrice, paid = [], stocks = null, unread = null }) {
  const keep = (p, side) => m.small.get(`${p.id}:${side}`);
  const lost = (k) => (k ? round(Math.max(0, (1 - k) * 100), 3) : null);
  const quotedIds = new Set(m.quoted.map((p) => p.id));
  const readIds = new Set(pools.map((p) => p.id));
  const rows = [
    ...pools.map((p) => ({
      pool: p.id, dex: p.dex, version: p.version, pairedWith: p.quoteName ?? paidIn(p.quote, ethPrice).name, priceUsd: sig(p.priceUsd, 8), feePct: p.version === "curve" ? round((p.curve.feeBps + p.curve.taxBps) / 100, 4) : (p.feePct ?? null), hook: p.hook ?? null,
      liquidityUsd: p.liquidityUsd === null ? null : Math.round(p.liquidityUsd), exitLiquidityUsd: p.exitLiquidityUsd === null ? null : Math.round(p.exitLiquidityUsd),
      ...(p.launchpad ? { launchpad: true } : {}),
      ...(p.active ? {} : { activeLiquidity: false }),
      quoted: quotedIds.has(p.id),
      ...(quotedIds.has(p.id) ? { smallBuyCost_pct: lost(keep(p, "buy")), smallSellCost_pct: lost(keep(p, "sell")) } : { why: (p.exitLiquidityUsd ?? 0) < (m.quoted[0].exitLiquidityUsd ?? 0) * SMALL_SHARE ? "holds under 1% of what the deepest does" : `only the ${POOLS_QUOTED} deepest are quoted` }),
    })),
    ...(listed ?? []).filter((p) => !readIds.has(p.id)).map((p) => ({
      pool: p.id, dex: p.dex, version: p.version, pairedWith: p.quoteSymbol, liquidityUsd: p.liquidityUsd === null ? null : Math.round(p.liquidityUsd), exitLiquidityUsd: p.exitLiquidityUsd === null ? null : Math.round(p.exitLiquidityUsd), quoted: false, why: whyNot(p, stocks, unread),
    })),
  ];

  const flags = [];
  const flag = (severity, code, text) => flags.push({ severity, code, text });
  if (m.sell === "unavailable") flag("high", "sell_unavailable", "No pool quoted here would take a sell, at any size.");
  if (m.buy === "unavailable") flag("caution", "buy_unavailable", "No pool quoted here would fill a buy, at any size.");
  if (!m.quoted[0].active) flag("high", "no_active_liquidity", "The token's pools have no liquidity at their price right now, whatever they are listed as holding.");
  if (m.quoted.some((p) => p.curve && p.exitLiquidityUsd < 1)) flag("caution", "curve_empty", "The launchpad's curve holds under a dollar: until someone buys, it has nothing to pay a seller with.");
  const deepest = Math.max(0, ...m.quoted.filter((p) => p.active).map((p) => p.exitLiquidityUsd ?? 0));
  if (deepest > 0 && deepest < THIN_USD) flag("caution", "thin_pool", `The deepest pool holds only about $${Math.round(deepest)} a seller could take out.`);
  if (m.quoted.some((p) => Math.abs(p.priceUsd / m.price - 1) > DISAGREE)) flag("caution", "pools_disagree", "The pools quoted differ in price by more than 2%: see pools.");
  const snipe = m.quoted.find((p) => p.curve?.snipeBps > 0);
  if (snipe) flag("caution", "snipe_tax", `The launchpad takes ${snipe.curve.snipeBps / 100}% of a buy right now: its opening tax, which falls to nothing within seconds of the launch.`);

  for (const { stock, sold } of paid) if (!sold.some((r) => r.available)) flag("caution", "stock_not_sold_on", `Some of its pools pay in ${stock.symbol}, and no pool was found here to sell that on.`);

  const missed = leftOut(listed ?? [], pools);
  if (missed.share > 0.5) flag("caution", "main_pools_not_quoted", `${Math.round(missed.share * 100)}% of this token's trading today is in pools that aren't quoted here${missed.dexes.length ? ` (${missed.dexes.join(", ")})` : ""}: a trade could cost much less there. See pools.`);

  const launchpad = Boolean(token.launch);
  const notes = ["Each size is quoted in one of the token's own pools, the best for that size. Routes through several pools aren't searched."];
  notes.push("A round trip quotes each leg on the pools as they are now, so it counts both sides' impact: what a buy and a later sell would lose if the price came back in between. Selling back in the same moment would lose about fees_pct.");
  if (paid.length) notes.push(`Sizes in a pool against ${paid.map((x) => x.stock.symbol).join(" or ")} are dollars' worth of it at price_usd: a sale there pays in ${paid.length === 1 ? "that Stock Token" : "those Stock Tokens"}, and a buy has to be paid in it. paid_in_stock says what selling it on costs.`);
  if (unread?.size) notes.push("One Stock Token this token is traded against couldn't be priced right now, so its pools aren't quoted.");
  if (listed === null) notes.push("DexScreener didn't answer, so only the launchpad's own pool is quoted.");
  if (!launchpad) notes.push("A quote never moves the token, so a transfer tax or a block on selling would not show here.");

  return {
    token: { address: token.address, symbol: token.symbol, name: token.name, decimals: token.decimals, launchpad },
    chain: "robinhood",
    block: Number(token.block),
    as_of: new Date(token.blockTime * 1000).toISOString(),
    price: sig(m.price, 8),
    priceFrom: m.quoted[0].id,
    ethUsd: ethPrice === null ? null : round(ethPrice, 2),
    pools: rows.slice(0, POOLS_LISTED),
    poolsFound: rows.length,
    buy: m.buy,
    sell: m.sell,
    round_trip: m.round_trip,
    max_size: m.max_size,
    ...(paid.length ? { paid_in_stock: paid.map(({ stock, sold }) => ({ symbol: stock.symbol, name: stock.name, address: stock.address, price_usd: sig(stock.usd, 8), price_from: stock.from, sold_on: sold })), eligibility: ELIGIBILITY } : {}),
    transfer_tax_pct: launchpad ? 0 : null,
    transfer_tax: launchpad ? "none: the launchpad's standard token, which has no transfer tax" : "not checked",
    flags,
    note: notes.join(" "),
    disclaimer: "Data, not financial advice.",
  };
}

const unavailable = (message) => ({ status: 503, body: { error: "source_unavailable", message } });

/** Said wherever an answer has someone end up with a Stock Token. */
export const ELIGIBILITY = "A Stock Token is a debt security issued by Robinhood Assets (Jersey) Limited, not the share itself, and it isn't offered everywhere. Its issuer can pause it or block a wallet. Terms: https://robinhood.com/stocktoken/rhj";

/** Reads and answers for one token: { status, body }. The last argument is its readers, for the tests. */
export async function depthFor(address, sizes, client = codeClient(CHAINS.robinhood), { ethPriceOf = ethUsd, pairsOf = fetchPairs, ...stockDeps } = {}) {
  const [pairs, ethPrice, token] = await Promise.all([pairsOf(address), ethPriceOf().catch(() => null), readToken(address, client)]);
  if (!token) return { status: 404, body: { error: "not_found", message: "No token found at this address on Robinhood Chain." } };
  if (pairs === null && !token.launch) return unavailable("Couldn't read this token's pools right now. Try again in a moment.");
  const { stocks, unread } = await stocksPaid(otherPairs(token, pairs), { of: address, block: token.block, ethPrice, client, pairsOf, ...stockDeps });
  const listed = pairs === null ? null : allPools(pairs, address, ethPrice, stocks);
  // Without the ETH price, a pool against ETH can't be valued: a failed read, not a token without pools.
  if (ethPrice === null && (token.launch || allPools(pairs, address, 1).some((p) => p.quote !== USDG && p.exitLiquidityUsd !== null))) return unavailable("Couldn't read the ETH price right now. Try again in a moment.");
  const pools = await readPools(token, worthReading(listed ?? [], ethPrice, stocks), ethPrice, client, stocks);
  // The pool it was launched in can't be left out without a word: the others would look like all there is.
  if (unread.has(low(token.launch?.pairToken)) || (!pools.length && unread.size)) return unavailable("Couldn't price the Stock Token this token is traded against right now. Try again in a moment.");
  if (!pools.length) {
    const others = (listed ?? []).length;
    return { status: 404, body: { error: "no_pool", message: `${token.symbol ?? "This token"} has no Uniswap pool or launchpad curve against USDG, WETH, ETH or a Robinhood Stock Token that can be quoted${others ? ` (${others} other pool${others === 1 ? "" : "s"} found)` : ""}.` } };
  }
  const m = await measure(token, pools, sizes, quoterFor(token, client));
  const used = [...new Set(m.quoted.map((p) => p.quote))].map((a) => stocks.get(a)).filter(Boolean);
  const paid = await Promise.all(used.map(async (stock) => ({ stock, sold: await soldOn(stock, sizes, { block: token.block, client }) })));
  return { status: 200, body: describe({ token, listed, pools, m, ethPrice, paid, stocks, unread }) };
}

/**
 * For Stock Token Gap: the largest buy and sell, in dollars, under 2% impact, at a given block. Null when unknown. Only
 * the deepest pools DexScreener lists are read, so a token with dozens costs no more than one with a few.
 */
export async function depthUnder2({ address, decimals }, pairs, ethPrice, blockNumber, client = codeClient(CHAINS.robinhood)) {
  const token = { address, decimals: decimals ?? 18, block: blockNumber, launch: null };
  const pools = await readPools(token, poolsFrom(pairs, address, ethPrice).slice(0, POOLS_QUOTED + 2), ethPrice, client);
  if (!pools.length) return null;
  const m = await measure(token, pools, [], quoterFor(token, client), QUICK);
  const usd = (side) => m.max_size[side].under2pct?.usd ?? null;
  return { buyUsd: usd("buy"), sellUsd: usd("sell"), under: "2% price impact", from: "Pool Depth" };
}

export const NOT_TOKENS = new Set([USDG, WETH, ETH]);
