// Tokens traded against one of Robinhood's Stock Tokens instead of ETH or USDG: what that Stock Token is worth, and where it can
// be sold on. Used by Pool Depth (_depth.js) and Sell Check (_sellcheck.js). On Dec 24, 2026 about one launch in ten on Pons was
// paired this way (97 of 1,038 in a day), and on Dec 23 21% of the trades on its curves were (_smstocks.js).
//
// Which tokens count: Robinhood's own list (_stocks.js) and nothing else. Anyone can name a token NVDA, or pair a launch with a
// token of their own and trade it at any price.
//
// The price is what the Stock Token's own Uniswap pools say at the block, since that is what a seller gets for it. A pool counts
// only when it is near a reference, Chainlink's feed or Robinhood's quote: anyone can open one at any price (Dec 25, 2026: QQQ at
// twice its price in a pool holding $180,000). Without a reference, the two deepest pools have to agree. With neither, the Stock
// Token has no price here, and that is said, never guessed.

import { amountOf, quoterFor, readPools, units } from "./_depth.js";
import { CHAINS, codeClient } from "./_lib.js";
import { fetchPairs, poolsFrom, QUOTE_DECIMALS } from "./_pools.js";
import { readReferences } from "./_smstocks.js";
import { stockTokens } from "./_stocks.js";

export const OFF_REFERENCE = 0.1; // the same 10% the Smart Money index allows (_smstocks.js)
export const AGREE = 0.02;
export const MIN_EXIT_USD = 2_000; // a smaller pool says little about the price
const MAX_STOCKS = 3; // Stock Tokens looked up for one token
const POOLS_READ = 6;
const REFERENCE_MS = 5_000;
const TRY_MS = 5_500; // for one read of a Stock Token's price
const BOTH_MS = 9_000; // for that and a second one
const PAUSE_MS = 300; // between the two

/** The Stock Token's price from its pools (deepest first) and its reference: { usd, from, pools }, or null when nothing says.
 * `pools` are those near that price, where it can be sold on. `missed` are its pools that couldn't be read: without a reference, one
 * that holds more than the two that agree could be the one that doesn't. Pure. */
export function priceOf(pools, reference, missed = []) {
  const deep = pools.filter((p) => p.active && (p.exitLiquidityUsd ?? 0) >= MIN_EXIT_USD);
  const near = (usd, within) => deep.filter((p) => Math.abs(p.priceUsd / usd - 1) <= within);
  if (reference > 0) {
    const good = near(reference, OFF_REFERENCE);
    return good.length ? { usd: good[0].priceUsd, from: "its deepest pool near the reference", pools: good } : { usd: reference, from: "the reference", pools: [] };
  }
  const [first, second] = deep;
  if (!first || !second || Math.abs(second.priceUsd / first.priceUsd - 1) > AGREE) return null;
  if (missed.some((p) => (p.exitLiquidityUsd ?? 0) > second.exitLiquidityUsd)) return null;
  return { usd: first.priceUsd, from: "its two deepest pools, which agree", pools: near(first.priceUsd, AGREE) };
}

const low = (a) => String(a ?? "").toLowerCase();

/** What a token is traded against besides USDG, WETH and ETH: its launch's paired token first, then its listed pools'. */
export function otherPairs(token, pairs) {
  const quotes = [low(token.launch?.pairToken), ...(pairs ?? []).filter((p) => low(p.baseToken?.address) === token.address).map((p) => low(p.quoteToken?.address))];
  return [...new Set(quotes)].filter((a) => /^0x[0-9a-f]{40}$/.test(a) && QUOTE_DECIMALS[a] === undefined && a !== token.address);
}

/** One Stock Token's price: what priceOf says, with `listless` when its pools couldn't be listed (the reference is then all there is), or
 * null. A pool that can't be read doesn't stop the others from saying it. Anything missing is asked for a second time. Never throws. */
async function priceNow(s, { block, ethPrice, client, pairsOf, referencesOf }) {
  const token = { address: s.address, decimals: s.decimals ?? 18, block, launch: null };
  const began = Date.now();
  const by = (promise, ms, other) => Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(other), ms).unref?.())]);
  const read = async () => {
    const missed = [];
    const [{ pairs, pools }, reference] = await Promise.all([
      Promise.resolve(pairsOf(s.address)).then(async (found) => ({
        pairs: found,
        pools: found === null ? [] : await readPools(token, poolsFrom(found, s.address, ethPrice).filter((p) => p.uniswap && p.version).slice(0, POOLS_READ), ethPrice, client, null, { missed }),
      })),
      by(Promise.resolve(referencesOf([{ address: s.address, symbol: s.symbol }], { client })).then((m) => m.get(s.address)?.usd ?? null, () => null), REFERENCE_MS, null),
    ]);
    const price = priceOf(pools, reference, missed);
    // The reference alone, because the pools weren't read, doesn't say that it can't be sold on.
    if (!price || (missed.length && !price.pools.length)) return { short: 3, why: `no price: ${pools.length} pools read, ${missed.length} not, ${reference ? "a" : "no"} reference` };
    return { short: pairs === null ? 2 : missed.length ? 1 : 0, price: pairs === null ? { ...price, listless: true } : price };
  };
  const attempt = (ms) => by(read(), ms, { short: 3, why: "too slow" }).catch((e) => ({ short: 3, why: e?.shortMessage ?? e?.name ?? "error" }));
  let best = await attempt(TRY_MS);
  if (best.short) {
    await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
    const second = await attempt(Math.min(TRY_MS, BOTH_MS - (Date.now() - began)));
    if (second.short < best.short) best = second;
  }
  if (!best.price) console.error("stock paid:", s.symbol, best.why); // never the RPC's address
  return best.price ?? null;
}

/**
 * The Stock Tokens among `addresses`, priced at a block: { stocks: Map(address -> { address, symbol, name, decimals, usd, from,
 * pools, listless? }), unread: Set(address) }. An address that isn't on Robinhood's list is in neither; one that may be, or whose price
 * couldn't be read, is in `unread`. Nothing is looked up when `of`, the token asked about, is a Stock Token itself: its pools against
 * others say nothing its own don't. Never throws.
 */
export async function stocksPaid(addresses, { of = null, block, ethPrice, client = codeClient(CHAINS.robinhood), list = stockTokens, pairsOf = fetchPairs, referencesOf = readReferences } = {}) {
  const asked = [...new Set(addresses)];
  const out = { stocks: new Map(), unread: new Set() };
  if (!asked.length) return out;
  const known = await list().catch(() => null);
  if (!known) {
    console.error("stock paid: no list of Stock Tokens");
    return { ...out, unread: new Set(asked) };
  }
  if (known.byAddress.has(of)) return out;
  const listed = asked.map((a) => known.byAddress.get(a)).filter(Boolean);
  for (const s of listed.slice(MAX_STOCKS)) out.unread.add(s.address);
  await Promise.all(
    listed.slice(0, MAX_STOCKS).map(async (s) => {
      const price = await priceNow(s, { block, ethPrice, client, pairsOf, referencesOf });
      if (price) out.stocks.set(s.address, { address: s.address, symbol: s.symbol, name: s.name ?? null, decimals: s.decimals ?? 18, ...price });
      else out.unread.add(s.address);
    }),
  );
  return out;
}

/**
 * What selling some of a Stock Token on would bring, for each amount in dollars at its price: [{ usd, available, receives_usd,
 * cost_pct, in, pool }], in the best of its pools for each. `sizes` are dollars.
 */
export async function soldOn(stock, sizes, { block, client = codeClient(CHAINS.robinhood) } = {}) {
  const pools = stock.pools.slice(0, 4);
  const asks = sizes.flatMap((usd) => pools.map((pool) => ({ usd, pool, side: "sell", amountIn: units(usd / stock.usd, stock.decimals) })));
  const outs = asks.length ? await quoterFor({ address: stock.address, decimals: stock.decimals, block }, client)(asks) : [];
  asks.forEach((a, i) => (a.worth = outs[i] === null ? null : amountOf(outs[i], a.pool.quoteDecimals) * a.pool.quoteUsd));
  return sizes.map((usd) => {
    const best = asks.filter((a) => a.usd === usd && a.worth !== null).sort((a, b) => b.worth - a.worth)[0];
    if (!best) return { usd, available: false };
    return { usd, available: true, receives_usd: Number(best.worth.toFixed(2)), cost_pct: Number(((1 - best.worth / usd) * 100).toFixed(3)), in: best.pool.quoteName, pool: best.pool.id };
  });
}
