// Stock Token Gap: how far a Robinhood Stock Token's pool price is from its reference price. The route is gap.js.
//
// Only tokens on Robinhood's own list (_stocks.js). The reference is the token's Chainlink feed, read on chain; a token
// without a feed is compared with the middle of Robinhood's token bid and ask instead. Every answer names which one it
// used. The pool price is read from the pool itself at the same block; DexScreener only says which pools there are.
//
// A gap is an opportunity only when both prices are live, so every answer carries a state. The 24/5 feeds update when
// the price has moved 0.5% or a day has passed, and not at all while US overnight trading is shut: on Dec 2, 2026, 400
// rounds of AAPL (Sep 29 to Dec 1) and of TSLA (Nov 13 to Dec 2) had no update on a Saturday or a Sunday. So neither 15
// minutes nor a day of silence says a feed is stale. The trading calendar does (session below), and a day-old price is
// stale as well while the market is open.

import { parseAbi } from "viem";
import { codeClient, CHAINS, ethUsd, USDG, WETH } from "./_lib.js";
import { FEED_DEVIATION_PCT, FEED_HEARTBEAT_SEC, STOCK_FEEDS } from "./_stockfeeds.js";

export const STATE_VIEW = "0xf3334192d15450cdd385c8b70e03f9a6bd9e673b"; // Uniswap v4 StateView, from the standard deployer
const ETH = "0x0000000000000000000000000000000000000000";
const DECIMALS = { [USDG]: 6, [WETH]: 18, [ETH]: 18 };
const POOLS_READ = 3; // the deepest pools, each priced on chain: the first answers, the others are the cross-check
const HEARTBEAT_GRACE_SEC = 3_600;
const SEQUENCER_SEC = 300; // Robinhood Chain makes about 8 blocks a second; a head this old means it has stopped
const DISAGREE_PCT = 2;
const LISTED_OFF_PCT = 10; // a v4 pool's currencies can't be read back from its id, so its price must be near the listed one
const THIN_USD = 1_000;
const QUOTE_MS = 3_000;
const POOLS_MS = 5_000;

// ---------------------------------------------------------------- when the 24/5 feeds trade

/** The date (UTC milliseconds at midnight) of Easter Sunday, for Good Friday. */
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), n = h + l - 7 * m + 114;
  return Date.UTC(y, Math.floor(n / 31) - 1, (n % 31) + 1);
}
const DAY = 86_400_000;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
/** The nth weekday (0 Sunday) of a month; -1 is the last. */
function nth(y, month, weekday, n) {
  if (n > 0) return Date.UTC(y, month, 1 + ((weekday - new Date(Date.UTC(y, month, 1)).getUTCDay() + 7) % 7) + (n - 1) * 7);
  const last = Date.UTC(y, month + 1, 0);
  return last - ((new Date(last).getUTCDay() - weekday + 7) % 7) * DAY;
}
/** A fixed holiday as the NYSE observes it: a Sunday moves to Monday, a Saturday to Friday. */
function observed(ms) {
  const d = new Date(ms).getUTCDay();
  return d === 0 ? ms + DAY : d === 6 ? ms - DAY : ms;
}
const holidayCache = new Map();
/** The days the NYSE is closed in a year. A January 1 on a Saturday isn't moved into the year before. */
export function holidays(y) {
  if (holidayCache.has(y)) return holidayCache.get(y);
  const jan1 = Date.UTC(y, 0, 1);
  const days = [
    new Date(jan1).getUTCDay() === 6 ? null : observed(jan1), nth(y, 0, 1, 3), nth(y, 1, 1, 3), easter(y) - 2 * DAY, nth(y, 4, 1, -1),
    observed(Date.UTC(y, 5, 19)), observed(Date.UTC(y, 6, 4)), nth(y, 8, 1, 1), nth(y, 10, 4, 4), observed(Date.UTC(y, 11, 25)),
  ];
  const set = new Set(days.filter(Boolean).map(isoDay));
  holidayCache.set(y, set);
  return set;
}
const nyClock = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });

/**
 * Whether US overnight trading (24 hours, 5 days) is on. A trading day runs from 20:00 in New York the evening before
 * to 20:00; Saturdays, Sundays and NYSE holidays have none. The feeds' own history fits this: they go quiet on Friday
 * and start again at 20:00 on Sunday, and were silent over Labor Day and Thanksgiving 2026. Early closes (the day after
 * Thanksgiving, Christmas Eve) aren't modelled: those evenings read as open.
 */
export function marketOpen(ms) {
  const p = Object.fromEntries(nyClock.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  let day = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day));
  if (Number(p.hour) >= 20) day += DAY;
  const weekday = new Date(day).getUTCDay();
  return weekday !== 0 && weekday !== 6 && !holidays(new Date(day).getUTCFullYear()).has(isoDay(day));
}

// ---------------------------------------------------------------- what the outside says

const low = (a) => String(a ?? "").toLowerCase();
const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** Robinhood's quote for a token from its answer, or null when it isn't a usable quote for this very address. */
export function quoteFrom(json, token) {
  const q = (json?.quotes ?? []).find((x) => (x.deployments ?? []).some((d) => Number(d.chainId) === 4663 && low(d.contractAddress) === token));
  if (!q) return null;
  const bid = num(q.tokenBid);
  const ask = num(q.tokenAsk);
  if (!(bid > 0) || !(ask > 0) || ask < bid) return null;
  return { source: "Robinhood", bid, ask, shareBid: num(q.bid), shareAsk: num(q.ask), generatedAt: q.generatedAt ?? null, isTradingHalt: q.isTradingHalt === true };
}

export async function fetchQuote(stock, fetcher = fetch) {
  try {
    const res = await fetcher(`https://api.robinhood.com/rhj/prices/${encodeURIComponent(stock.symbol)}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(QUOTE_MS) });
    return res.ok ? quoteFrom(await res.json(), stock.address) : null;
  } catch {
    return null;
  }
}

/**
 * A token's pools, deepest first. Deepest is what a seller could take out: the USDG or ETH side. The other side counts
 * for nothing here, since a pool prices it itself: a pool holding one token "worth" a million would come first. Pools
 * against another token (AAPL against SPY, a meme against AAPL) have no such side and are left out.
 */
export function poolsFrom(pairs, token, ethPrice) {
  const out = [];
  for (const p of pairs ?? []) {
    const quote = low(p.quoteToken?.address);
    if (low(p.baseToken?.address) !== token || DECIMALS[quote] === undefined) continue;
    const side = num(p.liquidity?.quote);
    const exit = side === null ? null : quote === USDG ? side : ethPrice ? side * ethPrice : null;
    if (!(exit > 0)) continue;
    const version = (p.labels ?? []).find((l) => l === "v3" || l === "v4") ?? null;
    const id = low(p.pairAddress);
    const readable = p.dexId === "uniswap" && ((version === "v3" && /^0x[0-9a-f]{40}$/.test(id)) || (version === "v4" && /^0x[0-9a-f]{64}$/.test(id)));
    out.push({ id, quote, version, dex: p.dexId ?? null, readable, listedUsd: num(p.priceUsd), liquidityUsd: num(p.liquidity?.usd), exitLiquidityUsd: exit, volume24hUsd: num(p.volume?.h24) });
  }
  return out.sort((a, b) => b.exitLiquidityUsd - a.exitLiquidityUsd);
}

/** A token's pools on DexScreener, or null when it doesn't answer (which isn't the same as having none). */
export async function fetchPairs(token, fetcher = fetch) {
  try {
    const res = await fetcher(`https://api.dexscreener.com/token-pairs/v1/robinhood/${token}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(POOLS_MS) });
    const pairs = res.ok ? await res.json() : null;
    return Array.isArray(pairs) ? pairs : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- what the chain says

const abi = parseAbi([
  "function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)",
  "function decimals() view returns (uint8)",
  "function uiMultiplier() view returns (uint256)",
  "function newUIMultiplier() view returns (uint256)",
  "function effectiveAt() view returns (uint256)",
  "function oraclePaused() view returns (bool)",
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick)",
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function fee() view returns (uint24)",
  "function getSlot0(bytes32 id) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
]);

/** The token's price in the quote asset, from a pool's square-root price. */
export function priceFromSqrt(sqrtPriceX96, tokenIs0, tokenDecimals, quoteDecimals) {
  const raw = (Number(sqrtPriceX96) / 2 ** 96) ** 2; // token1 per token0, in smallest units
  if (!(raw > 0) || !Number.isFinite(raw)) return null;
  return tokenIs0 ? raw * 10 ** (tokenDecimals - quoteDecimals) : (1 / raw) * 10 ** (tokenDecimals - quoteDecimals);
}

/** Everything read from the chain at one block. A feed or token read that fails throws; a pool that can't be read, or
 * doesn't hold this token and its quote asset, is left out. */
export async function readChain(stock, pools, client = codeClient(CHAINS.robinhood)) {
  const blockNumber = await client.getBlockNumber();
  const at = { blockNumber };
  const token = stock.address;
  const read = (address, functionName, args = []) => client.readContract({ address, abi, functionName, args, ...at });
  const feeds = STOCK_FEEDS[token];
  const round = async (feed) => {
    const [r, decimals] = await Promise.all([read(feed, "latestRoundData"), read(feed, "decimals")]);
    if (r[1] <= 0n) throw new Error("the feed answered no price");
    return { feed, priceUsd: Number(r[1]) / 10 ** Number(decimals), updatedAt: Number(r[3]) };
  };
  const pool = async (p) => {
    try {
      if (p.version === "v3") {
        const [s, t0, t1, fee] = await Promise.all([read(p.id, "slot0"), read(p.id, "token0"), read(p.id, "token1"), read(p.id, "fee")]);
        const pair = [low(t0), low(t1)];
        if (!pair.includes(token) || !pair.includes(p.quote)) return null;
        return { ...p, inQuote: priceFromSqrt(s[0], pair[0] === token, stock.decimals ?? 18, DECIMALS[p.quote]), feePct: Number(fee) / 10_000 };
      }
      // A v4 pool is an id in the PoolManager; its two currencies are in address order. lpFee is 0 for a dynamic fee.
      const s = await read(STATE_VIEW, "getSlot0", [p.id]);
      if (s[0] === 0n) return null;
      return { ...p, checkListed: true, inQuote: priceFromSqrt(s[0], BigInt(token) < BigInt(p.quote), stock.decimals ?? 18, DECIMALS[p.quote]), feePct: Number(s[3]) > 0 ? Number(s[3]) / 10_000 : null };
    } catch {
      return null;
    }
  };
  const [block, multiplier, nextMultiplier, effectiveAt, oraclePaused, feed, feed247, read_] = await Promise.all([
    client.getBlock(at),
    read(token, "uiMultiplier"), read(token, "newUIMultiplier").catch(() => null), read(token, "effectiveAt").catch(() => null), read(token, "oraclePaused"),
    feeds ? round(feeds.feed) : null, feeds?.feed247 ? round(feeds.feed247) : null,
    Promise.all(pools.filter((p) => p.readable).slice(0, POOLS_READ).map(pool)),
  ]);
  return {
    block: Number(blockNumber), blockTime: Number(block.timestamp), oraclePaused, feed, feed247,
    multiplier: Number(multiplier) / 1e18,
    nextMultiplier: nextMultiplier === null ? null : Number(nextMultiplier) / 1e18, effectiveAt: effectiveAt === null ? null : Number(effectiveAt),
    pools: read_.filter((p) => p && p.inQuote !== null),
  };
}

// ---------------------------------------------------------------- the answer

const round = (n, d) => (n === null ? null : Number(n.toFixed(d)));
const pct = (a, b) => (a / b - 1) * 100;
const iso = (sec) => new Date(sec * 1000).toISOString();

/** Which feed answers, and whether it counts as moving. The 24/7 feed takes over while the 24/5 market is shut. */
export function pickReference(chain, quote, open) {
  const f = !open && chain.feed247 ? chain.feed247 : chain.feed;
  if (f) return { kind: "feed", ...f, hours: f === chain.feed247 ? "24/7" : "24/5" };
  return quote ? { kind: "quote", priceUsd: (quote.bid + quote.ask) / 2, hours: "24/5" } : null;
}

/** The state of a gap, worst first. */
export function stateOf({ chain, reference, quote, open, nowSec }) {
  if (nowSec - chain.blockTime > SEQUENCER_SEC) return "sequencer_down";
  if (chain.oraclePaused) return "oracle_paused";
  if (quote?.isTradingHalt) return "trading_halt";
  if (reference.hours === "24/5" && !open) return "reference_stale";
  if (reference.kind === "feed" && chain.blockTime - reference.updatedAt > FEED_HEARTBEAT_SEC + HEARTBEAT_GRACE_SEC) return "reference_stale";
  return "live";
}

/**
 * The answer, from what was read. No network. Null pool means no pool price could be had: the caller answers 404 or 503.
 * `mode` "address" leaves out the feed's value and Robinhood's quote, so the agent reads the reference itself.
 */
export function describe({ stock, chain, pools, quote, ethPrice, nowMs, mode = "value", explain = false }) {
  const open = marketOpen(chain.blockTime * 1000);
  const reference = pickReference(chain, quote, open);
  if (!reference) return null;
  const inUsd = (p) => (p.quote === USDG ? p.inQuote : ethPrice ? p.inQuote * ethPrice : null);
  const trusted = (p) => p.priceUsd > 0 && (!p.checkListed || p.listedUsd === null || Math.abs(pct(p.priceUsd, p.listedUsd)) <= LISTED_OFF_PCT);
  const priced = chain.pools.map((p) => ({ ...p, priceUsd: inUsd(p), priceFrom: "the pool, on chain" })).filter(trusted);
  // No Uniswap pool to read (another exchange's, say): DexScreener's price for the deepest pool, named as such.
  if (!priced.length) {
    const listed = pools.find((p) => p.listedUsd > 0);
    if (listed) priced.push({ ...listed, priceUsd: listed.listedUsd, priceFrom: "DexScreener", feePct: null });
  }
  const main = priced[0];
  if (!main) return null;
  const state = stateOf({ chain, reference, quote, open, nowSec: nowMs / 1000 });
  const blind = state === "oracle_paused" || state === "sequencer_down";
  const gap = blind ? null : round(pct(main.priceUsd, reference.priceUsd), 3);
  const others = priced.slice(1).map((p) => ({ pool: p.id, version: p.version, priceUsd: round(p.priceUsd, 4), exitLiquidityUsd: Math.round(p.exitLiquidityUsd) }));
  const disagree = priced.slice(1).some((p) => Math.abs(pct(p.priceUsd, main.priceUsd)) > DISAGREE_PCT);

  const value = mode !== "address";
  const isFeed = reference.kind === "feed";
  const pending = chain.effectiveAt !== null && chain.nextMultiplier !== null && chain.effectiveAt > chain.blockTime ? { value: chain.nextMultiplier, effectiveAt: iso(chain.effectiveAt) } : null;
  const notes = [noteFor({ state, reference, chain, open, value })];
  if (pending) notes.push(`A new multiplier of ${pending.value} takes effect at ${pending.effectiveAt}: the price steps then for a reason that isn't the market.`);
  if (disagree) notes.push(`The token's deepest pools differ by more than ${DISAGREE_PCT}%: see pool.others.`);
  if (main.priceFrom === "DexScreener") notes.push("The pool's price is DexScreener's, from its last trade: this pool couldn't be read on chain.");
  else if (pools[0].id !== main.id && pools[0].exitLiquidityUsd > main.exitLiquidityUsd) notes.push(`A deeper pool (${pools[0].dex ?? "another exchange"}, about $${Math.round(pools[0].exitLiquidityUsd)}) couldn't be read on chain.`);
  if (main.exitLiquidityUsd < THIN_USD) notes.push(`This pool holds only about $${Math.round(main.exitLiquidityUsd)} on its ${main.quote === USDG ? "USDG" : "ETH"} side, so a small trade moves its price.`);
  if (gap !== null && !isFeed && main.priceUsd >= quote.bid && main.priceUsd <= quote.ask) notes.push("The pool's price is between Robinhood's bid and ask.");
  if (gap !== null && main.feePct !== null && Math.abs(gap) < main.feePct) notes.push(`The gap is smaller than this pool's ${main.feePct}% fee.`);
  if (stock.status && stock.status !== "active") notes.push(`Robinhood lists this token as ${stock.status}.`);
  if (explain) notes.push("A Stock Token is a debt security issued by Robinhood Assets (Jersey) Limited that follows the share's price. It isn't the share and carries no shareholder rights. The feed doesn't price issuer risk.");

  return {
    token: { address: stock.address, symbol: stock.symbol, name: stock.name, issuer: "Robinhood Assets (Jersey) Limited", status: stock.status },
    chain: "robinhood",
    block: chain.block,
    as_of: iso(chain.blockTime),
    state,
    gap_pct: gap,
    reference: {
      source: isFeed ? "Chainlink" : "Robinhood",
      ...(isFeed ? { feed: reference.feed } : { url: `https://api.robinhood.com/rhj/prices/${stock.symbol}` }),
      hours: reference.hours,
      ...(value ? { priceUsd: round(reference.priceUsd, 6) } : {}),
      ...(isFeed && value ? { updatedAt: iso(reference.updatedAt), ageSeconds: Math.max(0, chain.blockTime - reference.updatedAt) } : {}),
      ...(isFeed ? { deviationPct: FEED_DEVIATION_PCT } : { basis: "middle of Robinhood's token bid and ask: this token has no Chainlink feed" }),
    },
    pool: {
      pool: main.id, dex: main.dex, version: main.version, pairedWith: main.quote === USDG ? "USDG" : main.quote === WETH ? "WETH" : "ETH",
      priceUsd: round(main.priceUsd, 6), priceFrom: main.priceFrom, feePct: main.feePct,
      liquidityUsd: main.liquidityUsd === null ? null : Math.round(main.liquidityUsd), exitLiquidityUsd: Math.round(main.exitLiquidityUsd), volume24hUsd: main.volume24hUsd === null ? null : Math.round(main.volume24hUsd),
      liquidityFrom: "DexScreener", others, poolsFound: pools.length,
    },
    multiplier: { now: chain.multiplier, pending },
    quote: value && quote ? { source: "Robinhood", bid: quote.bid, ask: quote.ask, shareBid: quote.shareBid, shareAsk: quote.shareAsk, gap_pct: blind ? null : round(pct(main.priceUsd, (quote.bid + quote.ask) / 2), 3), generatedAt: quote.generatedAt, isTradingHalt: quote.isTradingHalt } : null,
    depth: null,
    note: notes.join(" "),
    disclaimer: "Data, not financial advice.",
  };
}

function noteFor({ state, reference, chain, open, value }) {
  const feed = reference.kind === "feed";
  if (state === "sequencer_down") return `Robinhood Chain's newest block is from ${iso(chain.blockTime)}, so no price here is current.`;
  if (state === "oracle_paused") return "The issuer has paused this token's oracle while a split or a dividend is applied. The reference is frozen on purpose.";
  if (state === "trading_halt") return "Robinhood reports a trading halt in the share, so the reference may not reflect its next price.";
  if (state === "reference_stale") {
    const since = feed && value ? ` since ${iso(reference.updatedAt)}` : "";
    return open ? `The reference has not moved${since}, longer than its feed should go without an update. The pool is trading alone.` : `The reference has not moved${since}: US trading is closed. The pool is trading alone.`;
  }
  return feed ? `Both prices are live. The feed updates when the price has moved ${FEED_DEVIATION_PCT}%, so a gap of that size or less can be the feed waiting.` : "Both prices are live. The reference is Robinhood's own bid and ask.";
}

/** Reads and answers for one listed token: { status, body }. */
export async function gapFor(stock, { mode = "value", explain = false } = {}) {
  const [pairs, quote, ethPrice] = await Promise.all([fetchPairs(stock.address), fetchQuote(stock), ethUsd().catch(() => null)]);
  if (pairs === null) return { status: 503, body: { error: "source_unavailable", message: "Couldn't read this token's pools right now. Try again in a moment." } };
  const pools = poolsFrom(pairs, stock.address, ethPrice);
  if (!pools.length) {
    // Without the ETH price, pools against ETH can't be valued: that's a failed read, not a token without pools.
    if (ethPrice === null && poolsFrom(pairs, stock.address, 1).length) return { status: 503, body: { error: "source_unavailable", message: "Couldn't read the ETH price right now. Try again in a moment." } };
    return { status: 404, body: { error: "no_pool", message: `${stock.symbol} has no pool against USDG or ETH on Robinhood Chain.` } };
  }
  const chain = await readChain(stock, pools);
  const body = describe({ stock, chain, pools, quote, ethPrice, nowMs: Date.now(), mode, explain });
  if (!body) return { status: 503, body: { error: "source_unavailable", message: "Couldn't read this token's reference or pool price right now. Try again in a moment." } };
  return { status: 200, body };
}
