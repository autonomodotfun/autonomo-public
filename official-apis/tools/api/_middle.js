// A token whose main pool is paid in another normal token (on Dec 27, 2026 DECLAWDE's in AI, with 99% of its trading): the whole way, from USDG or
// ETH through that token in the middle, and back. Used by Token Compare (_tokencompare.js) and Sell Check (_sellcheck.js), and only when the main pool
// would otherwise go unread. Trade Check doesn't use it: its sales are transactions to sign, and stay as they are.
//
// Anyone can open a pool against a token of their own and put any price on it, so no such price is taken on trust. Dollars go in as USDG or ETH, in
// the middle token's own Uniswap pools, and count again only once they are out as USDG or ETH there. The money there is to sell into is what those pools
// would really pay for what the token's pool holds, and the sell test runs the whole way too. A made-up token brings back what its own pools hold in real
// money, whatever it says it is worth. Only the price shown for the token uses the middle one's, from its deepest pool with $2,000 or more to sell into.
//
// One token in the middle, never two, and never a Stock Token: those have a price of their own to check (_stockpaid.js).

import { amountOf, leftOut, quoterFor, rankOf, readPools, readToken, units } from "./_depth.js";
import { allPools, poolsFrom, QUOTE_DECIMALS } from "./_pools.js";
import { MIN_EXIT_USD } from "./_stockpaid.js";
import { stockTokens } from "./_stocks.js";

const MIDDLE_POOLS = 4; // of the middle token's own, the largest first
const OWN_POOLS = 2; // of the token's, paid in the middle one
const PARTS = 8; // sizes tried for what is paid for all of it: each a third of the one before
const LIST_MS = 3_000;
const MISSED_WARN = 0.5; // of the day's trading in pools that weren't read

const low = (a) => String(a ?? "").toLowerCase();

/** What a listed pool holds of what it is paid in, in dollars at DexScreener's own prices: only to tell which of two is larger. A price in dollars
 * over one in the paired token is what the paired token is worth to it. Pure. */
export function heldUsd(p) {
  const x = (p.liquidity?.quote ?? 0) * (Number(p.priceUsd) / Number(p.priceNative));
  return Number.isFinite(x) ? x : 0;
}

/**
 * The token's main pool, when it isn't among those read: { id, symbol, dex }, or null. Over half of the day's trading is then in pools that
 * weren't read, and one of them holds more to sell into than all of those read together. Trading alone isn't enough: on Dec 27, 2026 94% of PONS's was
 * in other DEXs' pools, and those read held $890,000. Neither is the size a pool is listed with, which counts the token itself. What an unread pool
 * holds is valued at DexScreener's own prices and only to tell which is larger: no figure in the answer comes from it. The pool a token was launched
 * in counts as larger when it couldn't be read and nobody lists it. Pure.
 */
export function mainMissed({ pairs, address, pools, missed, skipped = [], launchPair = null }) {
  const ids = new Set(pools.map((p) => p.id));
  const own = (pairs ?? []).filter((p) => low(p.baseToken?.address) === address);
  if (launchPair && skipped.some((s) => s.quote === launchPair) && !own.some((p) => low(p.quoteToken?.address) === launchPair)) return { id: null, symbol: null, dex: null };
  if (!(missed?.share > MISSED_WARN)) return null;
  const [top] = own.filter((p) => !ids.has(low(p.pairAddress))).sort((a, b) => heldUsd(b) - heldUsd(a));
  const read = pools.reduce((s, p) => s + (p.exitLiquidityUsd ?? 0), 0);
  return top && heldUsd(top) > read ? { id: low(top.pairAddress), symbol: top.quoteToken?.symbol ?? null, dex: top.dexId ?? null } : null;
}

/**
 * The token to go through, by its address, or null. `lost` is the main pool that wasn't read (mainMissed): its own token when Uniswap has the pool.
 * With no pool read at all, that of the largest listed one, or what the token was launched against. `not` holds the Stock Tokens. Pure.
 */
export function middleOf({ pairs, address, lost = null, launchPair = null, not }) {
  const fits = (a) => (/^0x[0-9a-f]{40}$/.test(a) && a !== address && QUOTE_DECIMALS[a] === undefined && !not.has(a) ? a : null);
  const quoteOf = (p) => fits(low(p?.quoteToken?.address));
  const own = (pairs ?? []).filter((p) => low(p.baseToken?.address) === address && p.dexId === "uniswap" && (p.labels ?? []).some((l) => /^v[234]$/.test(l)));
  if (lost) return quoteOf(own.find((p) => low(p.pairAddress) === lost.id));
  const [top] = own.filter((p) => quoteOf(p)).sort((a, b) => heldUsd(b) - heldUsd(a));
  return quoteOf(top) ?? fits(low(launchPair));
}

/**
 * The middle token with its own pools against USDG, WETH or ETH, deepest first: the shape a Stock Token has in stocksPaid's answer, plus `middle`. Or
 * { none: true } when it has no pool with real money in it, or { failed: true } when that couldn't be read. Never throws.
 */
export async function readMiddle(address, { block, ethPrice, client, pairsOf }) {
  try {
    const [pairs, token] = await Promise.all([pairsOf(address), readToken(address, client, block)]);
    if (pairs === null) return { failed: true };
    if (!token) return { none: true };
    const missed = [];
    const best = poolsFrom(pairs, address, ethPrice).filter((p) => p.uniswap && p.version).slice(0, MIDDLE_POOLS);
    const pools = await readPools(token, best, ethPrice, client, null, { missed });
    const deep = pools.filter((p) => p.active && (p.exitLiquidityUsd ?? 0) >= MIN_EXIT_USD);
    if (!deep.length) return missed.length ? { failed: true } : { none: true };
    return { address, symbol: token.symbol, name: token.name, decimals: token.decimals, usd: deep[0].priceUsd, pools: deep, middle: true };
  } catch (e) {
    console.error("token in the middle:", e?.shortMessage ?? e?.name ?? "error"); // never the RPC's address
    return { failed: true };
  }
}

const asking = (middle, { block, client, quoterOf = quoterFor }) => quoterOf({ address: middle.address, decimals: middle.decimals, block }, client);

/** The most of the middle token `usd` dollars of USDG or ETH buy: { pool, amountIn, out } in smallest units, or null. */
export async function middleFor(middle, usd, reader) {
  const asks = middle.pools.map((pool) => ({ pool, side: "buy", amountIn: units(usd / pool.quoteUsd, pool.quoteDecimals) }));
  const outs = await asking(middle, reader)(asks);
  const got = asks.map((a, i) => ({ pool: a.pool, amountIn: a.amountIn, out: outs[i] })).filter((a) => a.out !== null);
  return got.sort((a, b) => (a.out > b.out ? -1 : 1))[0] ?? null;
}

/** The most that selling each of these amounts of the middle token brings, in one pool: [{ pool, amountIn, out, usd }], null where nobody takes it. */
export async function middleSold(middle, amounts, reader) {
  const asks = amounts.flatMap((amountIn, n) => middle.pools.map((pool) => ({ n, pool, side: "sell", amountIn })));
  const outs = await asking(middle, reader)(asks);
  const worth = asks.map((a, i) => ({ ...a, out: outs[i], usd: outs[i] === null ? null : amountOf(outs[i], a.pool.quoteDecimals) * a.pool.quoteUsd }));
  return amounts.map((_, n) => worth.filter((a) => a.n === n && a.usd !== null).sort((a, b) => b.usd - a.usd)[0] ?? null);
}

/** The real money behind so much of the middle token: the most dollars one of its own pools pays for all of it, or for a part when it can't take all. */
export async function cashBehind(middle, amount, reader) {
  const raw = units(amount, middle.decimals);
  const parts = Array.from({ length: PARTS }, (_, i) => raw / 3n ** BigInt(i)).filter((x) => x > 0n);
  if (!parts.length) return 0;
  const sold = await middleSold(middle, parts, reader);
  return Math.max(0, ...sold.map((x) => x?.usd ?? 0));
}

/**
 * A token's pools paid in the middle one, read like any other, each holding no more than the real money behind it: [] when none can be. The pool it was
 * launched in counts when that is what it was launched against.
 */
export async function poolsThrough(token, middle, { pairs, ethPrice, client, stocks = new Map() }) {
  const paid = new Map([...stocks, [middle.address, middle]]);
  const own = allPools(pairs, token.address, ethPrice, paid).filter((p) => p.quote === middle.address && p.uniswap && p.version).slice(0, OWN_POOLS);
  const launch = low(token.launch?.pairToken) === middle.address ? token.launch : null;
  const read = await readPools({ ...token, launch }, own, ethPrice, client, paid);
  const held = read.reduce((s, p) => s + (p.exitLiquidityUsd ?? 0), 0);
  if (!(held > 0)) return read;
  const cash = Math.min(held, await cashBehind(middle, held / middle.usd, { block: token.block, client }));
  return read.map((p) => ({ ...p, exitLiquidityUsd: p.exitLiquidityUsd === null ? null : (p.exitLiquidityUsd / held) * cash }));
}

/** Robinhood's list of Stock Tokens, or null when it isn't there soon. */
export const listOf = ({ list = stockTokens } = {}) => Promise.race([list().catch(() => null), new Promise((resolve) => setTimeout(() => resolve(null), LIST_MS).unref?.())]);

/**
 * The market with the pools paid in another normal token added, or as it was: when its main pool wasn't read, or none could be. `middles` reads a middle
 * token, and `list` gives Robinhood's list, asked for only when it matters. Nothing is added without it, since that token could then be a Stock Token
 * without a price, nor to a Stock Token's own market. `halfway` says that a second try could find it, and `failed` that a read didn't come through.
 */
export async function withMiddle(token, market, { pairs, ethPrice, client, list, middles }) {
  const none = market.refusal?.status === 404;
  if (market.refusal && !none) return market;
  const launchPair = low(token.launch?.pairToken) || null;
  const lost = none ? null : mainMissed({ pairs, address: token.address, pools: market.pools, missed: leftOut(market.listed, market.pools), skipped: market.skipped, launchPair });
  if ((!none && !lost) || ethPrice === null) return market;
  const known = await list();
  if (!known || known.byAddress.has(token.address)) return market;
  const address = middleOf({ pairs, address: token.address, lost, launchPair, not: known.byAddress });
  if (!address) return market;
  try {
    const middle = await middles(address);
    if (!middle.middle) return middle.failed ? { ...market, halfway: true, failed: true } : market;
    const { pools = [], stocks = new Map(), skipped = [] } = market;
    const more = await poolsThrough(token, middle, { pairs, ethPrice, client, stocks });
    if (!more.length) return { ...market, halfway: true };
    const ids = new Set(more.map((p) => p.id));
    const all = [...more, ...pools.filter((p) => !ids.has(p.id))].sort((a, b) => Number(b.active) - Number(a.active) || rankOf(b) - rankOf(a));
    const paid = new Map([...stocks, [address, middle]]);
    return { pools: all, listed: allPools(pairs, token.address, ethPrice, paid), stocks: paid, skipped, middle };
  } catch (e) {
    console.error("token in the middle:", e?.shortMessage ?? e?.name ?? "error"); // never the RPC's address
    return { ...market, halfway: true, failed: true };
  }
}
