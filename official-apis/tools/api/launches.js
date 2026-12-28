// Official Autonomo API: the newest token launches on the Robinhood Chain launchpad, Pons: its first launchpad (V2) and V3.
//
// GET /v1/launches?limit=10&group=0&min_holders=3   (header: x-api-key: <TOOLS_API_KEY>)
//
// Every launch emits one event from its factory, carrying the token, the creator and, on V2, its bonding curve. A V3
// token has no curve: it opens in its own Uniswap v4 pool. For each of the newest launches this reads the token's name
// and supply, every buy and sell on its curve or in its pool since launch, and the latest trade price. USD uses Chainlink's ETH/USD feed on Base.
// The launches come from one search a launchpad, all their trades from one search across their curves and two across
// their pools and tokens, and their names, supplies and pools from one multicall, so the number of launches doesn't set the number of reads.
// Everything comes straight from public chains, so every number can be checked on the explorer.
//
// One creator can launch dozens of tokens in a few minutes that nobody buys. Those are a burst: one entry in `bursts`,
// taking no place in `launches`, unless somebody else holds one of its tokens (it keeps its own row). ?group=0 lists
// every launch as it came. Each launch says how many of its buyers still hold (`trades.holdingBuyers`), by their
// balances now, and ?min_holders=3 keeps the launches of the last ~10 hours with at least that many.
//
// ?chain=base lists the newest launches on Base's Clanker and Zora instead, from their factories' launch events,
// with each token's price, market cap, main pool and 24 hour trades from DexScreener (Base has no curve to read).
// Left out, it's Robinhood Chain, as before.

import { stockQuotes } from "./_stockquote.js";
import { timingSafeEqual } from "node:crypto";
import { createPublicClient, defineChain, http, parseAbi } from "viem";
import {
  addr as lowAddr, badChain, BASE_LAUNCHPADS, blocksIn, BUY, chainNotReady, chainReady, chainRequest, CHAINS, erc20 as erc20Full, ethUsd as ethUsdCached, FACTORY, FACTORY_V3, HOOK_V3, LAUNCHED, LAUNCHED_V3, launchedToken, logsBetween,
  launchedFor, launchesForOthers, loadPonsSenders, PLUMBING_V3, PONS_SENDERS, POOL_REGISTERED, poolMoves, quotePerToken, QUOTES, readLaunch, registeredCreator, relayLogs, searchBack, SELL, signed, toEth, tokenMeta, TRANSFER, V4_SWAP, v3Creator, v3Record, words,
} from "./_lib.js";
import { dexPools } from "./_riskbase.js";

const POOL_MANAGER = CHAINS.robinhood.poolManager;
const EXPLORER = "https://robinhoodchain.blockscout.com";

// How far back to look for enough launches: about 10 hours of Robinhood Chain's blocks. One search covers it: the RPCs
// allow millions of blocks for one contract's one event.
const LOOKBACK = 348_000n;
// A search for two kinds of event (buys and sells) may span 100,000 blocks on the public RPC, so trades are read in
// windows under that, every curve in the same search. A window whose answer is too big is split (logsBetween).
const TRADE_WINDOW = 90_000n;
// How many launches' trades one search asks for.
const LAUNCHES_A_SEARCH = 100;

// A burst: this many launches by one creator within this many seconds, and on for as long as that keeps being true.
const BURST_LAUNCHES = 3;
const BURST_SECONDS = 600;
// Different creators' bursts that both start and end this close together may be one operator's, launching from many wallets.
const BATCH_SECONDS = 60;
// A buyer counts as holding from this much paid, when what they paid has a price here: less than that is dust, which
// costs nothing to spread over many wallets.
const MIN_PAID_USD = 1;
const MOST_MIN_HOLDERS = 100;

const robinhood = defineChain({
  id: 4663,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [process.env.ROBINHOOD_RPC_URL || "https://rpc.mainnet.chain.robinhood.com"] } },
  contracts: { multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" } },
});
// Reads asked for at the same moment (every launch's name, symbol and supply, then every buyer's balance) go out as one
// Multicall3 call, or a few when there are hundreds.
const rh = createPublicClient({ chain: robinhood, transport: http(), batch: { multicall: { batchSize: 8_192 } } });
const erc20 = parseAbi(["function name() view returns (string)", "function symbol() view returns (string)", "function totalSupply() view returns (uint256)", "function balanceOf(address) view returns (uint256)"]);

const CACHE_MS = 20_000;
const cache = new Map(); // what was asked for -> { at, body }

function authorized(req) {
  const expected = process.env.TOOLS_API_KEY;
  if (!expected) return true; // local development without a key
  const given = Buffer.from(String(req.headers["x-api-key"] ?? ""));
  const want = Buffer.from(expected);
  return given.length === want.length && timingSafeEqual(given, want);
}

const order = (l) => l.block * 100_000n + BigInt(l.logIndex);

/** The last ~10 hours' launches on both launchpads, newest first. One search each: the public RPC allows a search for
 * "either event" only over 100,000 blocks. `creator` is still who the event names (withCreators). */
async function recentLaunches() {
  const latest = await rh.getBlockNumber();
  const from = latest > LOOKBACK ? latest - LOOKBACK : 0n;
  const [v2, v3] = await Promise.all([
    logsBetween({ address: FACTORY, topics: [LAUNCHED] }, from, latest),
    logsBetween({ address: FACTORY_V3, topics: [LAUNCHED_V3] }, from, latest),
    loadPonsSenders(), // for withCreators, asked once an hour
  ]);
  const launches = [...v2, ...v3].filter(readLaunch).map((log) => ({ ...readLaunch(log), logIndex: Number(log.logIndex ?? 0), timestamp: Number(log.blockTimestamp ?? 0) }));
  return { latest, launches: launches.sort((a, b) => (order(b) > order(a) ? 1 : -1)) };
}

/** The launches with who really made them, since more than half go out through a wallet or contract that launches for
 * others. One search names the wallets behind Pons's Launch API and one those behind the relay, for all of them.
 * A creator that couldn't be read is null, rather than who sent the launch. */
async function withCreators(launches, latest) {
  const v3 = launches.filter((l) => l.version === 3);
  const from = v3.at(-1)?.block;
  const [relays, registered] = await Promise.all([
    v3.length ? relayLogs(from, latest) : [],
    v3.some((l) => PONS_SENDERS.has(l.creator)) ? logsBetween({ address: HOOK_V3, topics: [POOL_REGISTERED] }, from, latest) : [],
  ]);
  const byTx = new Map();
  for (const log of registered) byTx.set(log.transactionHash, [...(byTx.get(log.transactionHash) ?? []), log]);
  const whoMade = async (l) => {
    if (l.version !== 3) return launchesForOthers(l.creator) ? launchedFor(l) : {};
    if (!PONS_SENDERS.has(l.creator)) return v3Creator(l, null, { client: rh, relays });
    const creator = (byTx.get(l.tx) ?? []).map((log) => registeredCreator(log, l.token)).find(Boolean);
    // Pons can open a pool with another hook than its usual one: then the launch's own record says where to look.
    return creator ? { creator, sender: l.creator } : v3Creator(l, await v3Record(l.token, { client: rh }), { client: rh, relays });
  };
  return Promise.all(launches.map(async (l) => ({ ...l, ...(await whoMade(l).catch(() => ({ creator: null }))) })));
}

/** The bursts among these launches (newest first), the one that went on longest ago last: { creator, launches, batch },
 * its launches oldest first. */
async function burstsOf(launches) {
  const byCreator = new Map();
  for (const l of launches.toReversed()) if (l.creator) byCreator.set(l.creator, [...(byCreator.get(l.creator) ?? []), l]);
  const many = [...byCreator].filter(([, list]) => list.length >= BURST_LAUNCHES);
  if (!many.length) return [];
  // The public RPC's logs carry no time. How far apart two launches are is then told by the blocks between them.
  const pace = launches.every((l) => l.timestamp) ? null : BURST_SECONDS / Number(await blocksIn(BURST_SECONDS, CHAINS.robinhood));
  const at = (l) => (pace ? Number(l.block) * pace : l.timestamp);
  const bursts = [];
  for (const [creator, list] of many) {
    let open = null; // the burst that launch belongs to, when the one before it was in one
    for (let first = 0, last = BURST_LAUNCHES - 1; last < list.length; first++, last++) {
      if (at(list[last]) - at(list[first]) > BURST_SECONDS) continue;
      if (open && first <= open.last) open.last = last;
      else bursts.push((open = { creator, list, first, last }));
    }
  }
  const near = (a, b) => Math.abs(at(a) - at(b)) <= BATCH_SECONDS;
  return bursts
    .map(({ creator, list, first, last }) => ({ creator, launches: list.slice(first, last + 1) }))
    .map((b, _, all) => ({ ...b, batch: all.some((o) => o.creator !== b.creator && near(o.launches[0], b.launches[0]) && near(o.launches.at(-1), b.launches.at(-1))) }))
    .sort((a, b) => (order(b.launches.at(-1)) > order(a.launches.at(-1)) ? 1 : -1));
}

/** Every log about these launches (newest first) since each launched, oldest first for each, in windows the public RPC
 * allows. `filterOf` gives the search for some of them. */
async function since(launches, latest, filterOf) {
  const searches = [];
  for (let i = 0; i < launches.length; i += LAUNCHES_A_SEARCH) {
    const some = launches.slice(i, i + LAUNCHES_A_SEARCH);
    for (let from = some.at(-1).block; from <= latest; from += TRADE_WINDOW) {
      const to = from + TRADE_WINDOW - 1n < latest ? from + TRADE_WINDOW - 1n : latest;
      searches.push(logsBetween(filterOf(some), from, to));
    }
  }
  return (await Promise.all(searches)).flat();
}

/** What each address was left with at the end of each transaction, by "token|hash": Map(address -> raw), from the tokens' transfers. */
export function leftWith(transfers) {
  const nets = new Map();
  for (const t of transfers) {
    if (t.topics.length !== 3) continue;
    const key = `${t.address.toLowerCase()}|${t.transactionHash}`;
    if (!nets.has(key)) nets.set(key, new Map());
    const net = nets.get(key);
    const [from, to, value] = [lowAddr(t.topics[1]), lowAddr(t.topics[2]), BigInt(t.data === "0x" ? 0 : t.data)];
    net.set(from, (net.get(from) ?? 0n) - value);
    net.set(to, (net.get(to) ?? 0n) + value);
  }
  return nets;
}

/**
 * Who a curve's buy was for. Its event names the recipient, and often that is a router that passes the tokens on in the same
 * transaction: on Dec 27, 2026 five of REVKEY's six buys named one, and its three holders were counted as none. So a recipient that
 * kept nothing gives way to the wallet that ended with exactly the tokens bought, else with the most. `net` is that transaction's
 * leftWith (without one, the event is believed), `taken` the wallets already found for another buy in it. Null when nobody kept any.
 */
export function boughtFor(named, tokens, net, curve, taken = new Set()) {
  if (!net || (net.get(named) ?? 0n) > 0n) return named;
  const kept = [...net].filter(([a, v]) => v > 0n && a !== curve && a !== POOL_MANAGER && !PLUMBING_V3.has(a) && !/^0x0{40}$|dead$/.test(a)).sort((x, y) => (y[1] > x[1] ? 1 : y[1] < x[1] ? -1 : 0));
  return (kept.find(([a, v]) => v === tokens && !taken.has(a)) ?? kept.find(([a]) => !taken.has(a)) ?? kept[0])?.[0] ?? null;
}

/** The trades of these launches (newest first) since each launched, by token: { list, bought }. `list` has every trade,
 * oldest first: { buy, paid, tokens, wallet } in raw units. `bought` has each buyer's total: { tokens, paid }.
 * The first launchpad's come from its curves' own events, and the buyer from the tokens' transfers (boughtFor). V3's come from its pools' swaps, which don't name the buyer:
 * that is read from the tokens' transfers out of the pool, and `wallet` is null when it couldn't be told. With `minBuys`
 * the buyers are only read for tokens bought at least that many times. */
async function tradesOf(launches, latest, minBuys = 0) {
  const byToken = new Map(launches.map((l) => [l.token, { list: [], bought: new Map() }]));
  const onCurves = launches.filter((l) => l.curve);
  const onPools = launches.filter((l) => l.pool);
  const curves = new Map(onCurves.map((l) => [l.curve, l]));
  const pools = new Map(onPools.map((l) => [l.pool.id, l]));
  const add = (l, wallet, tokens, paid) => {
    const { bought } = byToken.get(l.token);
    const had = bought.get(wallet) ?? { tokens: 0n, paid: 0n };
    bought.set(wallet, { tokens: had.tokens + tokens, paid: had.paid + paid });
  };
  const readSwap = (log) => {
    const l = pools.get(log.topics[1]);
    if (!l) return null;
    const w = words(log.data);
    const [quote, tokens] = l.pool.tokenIs0 ? [signed(w[1]), signed(w[0])] : [signed(w[0]), signed(w[1])];
    const buy = quote < 0n; // the swapper paid the quote in
    return { l, hash: log.transactionHash, buy, paid: buy ? -quote : quote, tokens: tokens < 0n ? -tokens : tokens, ratio: quotePerToken(w[2], l.pool.tokenIs0) }; // the pool's price after the swap
  };
  const swapsRead = since(onPools, latest, (some) => ({ address: POOL_MANAGER, topics: [V4_SWAP, some.map((l) => l.pool.id)] })).then((logs) => logs.map(readSwap).filter(Boolean));
  const transfersOf = (some) => since(some, latest, (part) => ({ address: part.map((l) => l.token), topics: [TRANSFER] }));
  const boughtEnough = (swaps) => {
    const buys = new Map();
    for (const s of swaps) if (s.buy) buys.set(s.l, (buys.get(s.l) ?? 0) + 1);
    return onPools.filter((l) => buys.get(l) >= minBuys);
  };
  const curveRead = since(onCurves, latest, (some) => ({ address: some.map((l) => l.curve), topics: [[BUY, SELL]] }));
  // The transfers of a curve's token are read only when somebody besides its creator bought it.
  const soldToOthers = (logs) => {
    const buys = new Map(); // curve -> { all, others }
    for (const t of logs) {
      if (t.topics[0] !== BUY) continue;
      const l = curves.get(t.address.toLowerCase());
      const n = buys.get(l) ?? { all: 0, others: 0 };
      buys.set(l, { all: n.all + 1, others: n.others + (lowAddr(t.topics[2]) === l?.creator ? 0 : 1) });
    }
    return onCurves.filter((l) => buys.get(l)?.others > 0 && buys.get(l).all >= minBuys);
  };
  const [curveLogs, passedOn, swaps, transfers] = await Promise.all([
    curveRead,
    curveRead.then((logs) => transfersOf(soldToOthers(logs))).then(leftWith),
    swapsRead,
    minBuys ? swapsRead.then((read) => transfersOf(boughtEnough(read))) : transfersOf(onPools),
  ]);
  const taken = new Map(); // "token|hash" -> the wallets its buys were for
  for (const t of curveLogs) {
    const l = curves.get(t.address.toLowerCase());
    if (!l) continue;
    const w = words(t.data);
    const buy = t.topics[0] === BUY;
    const key = `${l.token}|${t.transactionHash}`;
    const wallet = buy ? boughtFor(lowAddr(t.topics[2]), w[1], passedOn.get(key), l.curve, taken.get(key)) : lowAddr(t.topics[2]);
    if (buy && wallet) taken.set(key, new Set([...(taken.get(key) ?? []), wallet]));
    byToken.get(l.token).list.push({ buy, paid: buy ? w[0] : w[1], tokens: buy ? w[1] : w[0], wallet });
    if (buy && wallet) add(l, wallet, w[1], w[0]);
  }
  const buyers = new Map(); // "token|hash" -> who ended up with the most tokens
  const rows = new Map(); // token -> its transfers
  for (const t of transfers) {
    if (t.topics.length !== 3) continue;
    const token = t.address.toLowerCase();
    if (!rows.has(token)) rows.set(token, []);
    rows.get(token).push({ hash: t.transactionHash, from: lowAddr(t.topics[1]), to: lowAddr(t.topics[2]), value: t.data });
  }
  for (const [token, list] of rows) {
    for (const m of poolMoves(list, POOL_MANAGER, PLUMBING_V3)) {
      const key = `${token}|${m.hash}`;
      if (m.raw > (buyers.get(key)?.raw ?? 0n)) buyers.set(key, m);
    }
  }
  const counted = new Set(); // a transaction can buy in several swaps: what its buyer was left with counts once
  for (const { l, hash, buy, paid, tokens, ratio } of swaps) {
    const key = `${l.token}|${hash}`;
    const buyer = buy ? buyers.get(key) : null;
    byToken.get(l.token).list.push({ buy, paid, tokens, wallet: buyer?.wallet ?? null, ratio });
    if (buyer) add(l, buyer.wallet, counted.has(key) ? 0n : buyer.raw, paid);
    counted.add(key);
  }
  return byToken;
}

/** How many of each launch's buyers still hold at least half of what they bought, by token: read from their balances now,
 * so tokens sold after graduation or sent to another wallet are gone too. The creator isn't counted, nor whoever launched
 * for them, nor who paid under a dollar. Null when that can't be told: the creator or the pool couldn't be read. With
 * `minHolders`, launches with too few buyers to reach it are left out. */
async function holdingBuyers(launches, trades, ethPrice, minHolders = 0) {
  const counts = new Map();
  await Promise.all(
    launches.map(async (l) => {
      if (!l.creator || !(l.curve || l.pool)) return counts.set(l.token, null);
      const eth = toEth(l.quote, ethPrice, l.stocks);
      const dust = ({ paid }) => eth !== null && eth(paid) * ethPrice < MIN_PAID_USD;
      const others = [...trades.get(l.token).bought].filter(([wallet, b]) => ![l.creator, l.sender, l.through].includes(wallet) && b.tokens > 0n && !dust(b));
      if (others.length < minHolders) return;
      const held = await Promise.all(others.map(([wallet]) => rh.readContract({ address: l.token, abi: erc20, functionName: "balanceOf", args: [wallet] })));
      counts.set(l.token, others.filter(([, b], i) => held[i] * 2n >= b.tokens).length);
    }),
  );
  return counts;
}

/** When a launch was made, in seconds. The provider's logs carry it; the public RPC's say 0, and then the block is read. */
const launchTime = (l) => l.timestamp || rh.getBlock({ blockNumber: l.block }).then((b) => Number(b.timestamp));

/** What a launch's token says of itself, its quote's symbol, and when it launched. */
const factsOf = ({ token, quote, ...l }) =>
  Promise.all([
    rh.readContract({ address: token, abi: erc20, functionName: "name" }).catch(() => null),
    rh.readContract({ address: token, abi: erc20, functionName: "symbol" }).catch(() => null),
    QUOTES[quote]?.symbol ?? rh.readContract({ address: quote, abi: erc20, functionName: "symbol" }).catch(() => null),
    rh.readContract({ address: token, abi: erc20, functionName: "totalSupply" }).catch(() => null),
    launchTime(l),
  ]);

/** One launch as the answer gives it, from factsOf(), its trades and how many of its buyers still hold. */
function describe(launch, ethPrice, [name, symbol, quoteSymbol, supply, launchedAt], { list }, holding) {
  const { token, curve, creator, quote } = launch;
  const v3 = launch.version === 3;
  const eth = toEth(quote, ethPrice, launch.stocks) ?? (() => null); // null when it launched against a token with no price here
  let buys = 0, sells = 0, paidIn = 0n, paidOut = 0n;
  const buyers = new Set();
  for (const t of list) {
    if (t.buy) {
      buys++;
      paidIn += t.paid;
      if (t.wallet) buyers.add(t.wallet);
    } else {
      sells++;
      paidOut += t.paid;
    }
  }

  const last = list.at(-1);
  const ratio = !last ? null : (last.ratio ?? (last.tokens > 0n ? Number(last.paid) / Number(last.tokens) : null));
  const priceEth = ratio === null ? null : eth(ratio * 1e18); // launchpad tokens have 18 decimals
  const supplyTokens = supply === null ? null : Number(supply) / 1e18;
  const priceUsd = priceEth === null ? null : priceEth * ethPrice;
  const netEth = eth(paidIn - paidOut);
  const target = curve ? eth(launch.graduation) : null;

  return {
    token,
    name,
    symbol,
    launchpad: v3 ? "Pons V3" : "Pons V2",
    launchedAt: new Date(launchedAt * 1000).toISOString(),
    ageMinutes: Math.max(0, Math.round((Date.now() / 1000 - launchedAt) / 60)),
    creator,
    curve, // null on V3: it has none, and trades in `pool` from the start
    pool: launch.pool?.id ?? null,
    // What it trades against. The amounts below are in ETH whatever that is, and null when it has no price here.
    quote: { address: quote, symbol: quoteSymbol },
    trades: v3 && !launch.pool ? null : { buys, sells, uniqueBuyers: buyers.size, holdingBuyers: holding, volumeEth: eth(paidIn + paidOut) },
    priceEth,
    priceUsd,
    marketCapUsd: priceUsd !== null && supplyTokens !== null ? priceUsd * supplyTokens : null,
    // Net ETH bought into the curve against the launch's graduation target (approximate: fees are ignored).
    curveProgress: target > 0 ? { netEth, targetEth: target, percent: Math.max(0, Math.min(100, (netEth / target) * 100)) } : null,
    explorer: `${EXPLORER}/token/${token}`,
    launchTx: launch.tx,
  };
}

async function feed(limit, { grouped, minHolders }) {
  const [{ latest, launches }, ethPrice] = await Promise.all([recentLaunches(), ethUsdCached()]);
  const all = await withCreators(grouped || minHolders ? launches : launches.slice(0, limit), latest);
  const bursts = grouped ? await burstsOf(all) : [];
  const inBurst = new Set(bursts.flatMap((b) => b.launches));
  // The newest launches back to where `limit` of them are in no burst, and all of them when min_holders picks.
  const outside = all.filter((l) => !inBurst.has(l));
  const read = minHolders || outside.length < limit ? all : all.slice(0, all.indexOf(outside[limit - 1]) + 1);

  const facts = new Map();
  const askFacts = (l) => facts.get(l) ?? facts.set(l, factsOf(l)).get(l);
  // Most launches outside a burst end up in the answer: their facts are read along with the pools.
  if (!minHolders) for (const l of read) if (!inBurst.has(l)) askFacts(l).catch(() => {});
  await Promise.all(
    read.map(async (l) => {
      // Without its record a V3 launch is still listed, with its trades left out rather than shown as none.
      const record = l.version === 3 ? await v3Record(l.token, { client: rh }).catch(() => null) : null;
      l.pool = record && { id: record.pool, tokenIs0: record.key.currency0 === l.token };
    }),
  );
  const [trades, stocks] = await Promise.all([tradesOf(read, latest, minHolders), stockQuotes(read.map((l) => l.quote))]);
  for (const l of read) l.stocks = stocks;
  const holding = await holdingBuyers(read, trades, ethPrice, minHolders);
  const rows = read.filter((l) => (minHolders ? holding.get(l.token) >= minHolders : !inBurst.has(l) || holding.get(l.token) > 0)).slice(0, limit);
  const listed = new Set(rows);
  // The bursts since the oldest launch listed, or, with min_holders, those a listed launch is part of.
  const told = bursts.filter((b) => (minHolders ? b.launches.some((l) => listed.has(l)) : rows.length < limit || order(b.launches.at(-1)) > order(rows.at(-1))));
  const iso = async (l) => new Date((await launchTime(l)) * 1000).toISOString();

  const [items, entries] = await Promise.all([
    Promise.all(rows.map(async (l) => describe(l, ethPrice, await askFacts(l), trades.get(l.token), holding.get(l.token)))),
    Promise.all(
      told.map(async ({ creator, launches: made, batch }) => ({
        creator,
        count: made.length,
        firstAt: await iso(made[0]),
        lastAt: await iso(made.at(-1)),
        // Other wallets' bursts started and ended within a minute of this one. Often one operator, never proof of it.
        possibleBatch: batch,
        listed: made.filter((l) => listed.has(l)).map((l) => l.token), // somebody else holds these, so they're in `launches` too
        tokens: made.map((l) => l.token),
      })),
    ),
  ]);
  return {
    chain: "Robinhood Chain",
    launchpad: FACTORY,
    launchpads: { "Pons V2": FACTORY, "Pons V3": FACTORY_V3 },
    count: items.length,
    launches: items,
    bursts: grouped ? entries : null, // null when they weren't looked for (?group=0)
    ethUsd: ethPrice,
    source: "Launch events from both Pons launch factories, trades on each bonding curve and swaps in each V3 pool, and buyers' balances now (Robinhood Chain); ETH/USD from Chainlink on Base.",
    updatedAt: new Date().toISOString(),
  };
}

const badMinHolders = { error: "bad_min_holders", message: `min_holders is a whole number from 1 to ${MOST_MIN_HOLDERS}: how many buyers must still hold a token for it to be listed.` };
const noHoldersOnBase = { error: "bad_min_holders", message: "min_holders works on Robinhood Chain only: on Base the buyers aren't read." };

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!authorized(req)) return res.status(401).json({ error: "unauthorized" });

  const n = Number(req.query.limit ?? 10);
  const limit = Number.isInteger(n) && n > 0 ? Math.min(n, 25) : 10;
  const asked = chainRequest(req.query);
  if (!asked) return res.status(400).json(badChain);
  if (!chainReady(asked.chain)) return res.status(503).json(chainNotReady);
  const onBase = asked.chain === CHAINS.base;
  const grouped = !["0", "false"].includes(String(req.query.group ?? "").toLowerCase());
  const minHolders = Number(req.query.min_holders || 0);
  // Never an answer without the filter that was asked for: it would be paid for and wrong.
  if (!Number.isInteger(minHolders) || minHolders < 0 || minHolders > MOST_MIN_HOLDERS) return res.status(400).json(badMinHolders);
  if (onBase && minHolders) return res.status(400).json(noHoldersOnBase);
  const key = onBase ? `base:${limit}` : `${limit}:${grouped}:${minHolders}`;
  try {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return res.status(200).json(hit.body);
    const body = onBase ? await baseFeed(limit) : await feed(limit, { grouped, minHolders });
    if (cache.size >= 200) cache.clear();
    cache.set(key, { at: Date.now(), body });
    return res.status(200).json(body);
  } catch (e) {
    console.error(e);
    return res.status(502).json({ error: "upstream_error", message: "Couldn't read the chain right now. Try again." });
  }
}

// ---- Base: Clanker and Zora launches (the launchpads _lib.js knows). The search widens from an hour to a day until
// there are enough.
async function baseFeed(limit) {
  const chain = CHAINS.base;
  const client = chain.client;
  const [latest, ethPrice] = await Promise.all([client.getBlockNumber(), ethUsdCached()]);
  const launchesFrom = async (from) => {
    const lists = await Promise.all(
      BASE_LAUNCHPADS.map((p) => logsBetween({ address: p.factory, topics: [p.topic0] }, from, latest, chain).then((logs) => logs.map((log) => ({ p, log })))),
    );
    return lists.flat();
  };
  const found = await searchBack(launchesFrom, (list) => list.length >= limit, latest, chain);
  const order = (x) => BigInt(x.log.blockNumber) * 100_000n + BigInt(x.log.logIndex);
  const newest = found.sort((a, b) => (order(b) > order(a) ? 1 : -1)).slice(0, limit);

  const items = await Promise.all(
    newest.map(async ({ p, log }) => {
      const token = launchedToken(p, log);
      const [meta, supply, pools] = await Promise.all([
        tokenMeta(token, chain),
        client.readContract({ address: token, abi: erc20Full, functionName: "totalSupply" }).catch(() => null),
        dexPools(token, ethPrice),
      ]);
      const main = pools?.find((x) => x.priceUsd != null) ?? null;
      const at = log.blockTimestamp ? Number(log.blockTimestamp) : null;
      return {
        token,
        name: meta.name,
        symbol: meta.symbol,
        launchpad: p.name,
        launchedAt: at ? new Date(at * 1000).toISOString() : null,
        ageMinutes: at ? Math.max(0, Math.round((Date.now() / 1000 - at) / 60)) : null,
        creator: lowAddr(log.topics[2]),
        trades24h: main ? { buys: main.buys24h, sells: main.sells24h, volumeUsd: main.volume24hUsd } : null,
        priceEth: main ? main.priceUsd / ethPrice : null,
        priceUsd: main?.priceUsd ?? null,
        marketCapUsd: main?.marketCapUsd ?? (main && supply !== null ? (main.priceUsd * Number(supply)) / 10 ** meta.decimals : null),
        pool: main && { dex: main.dex, quote: main.quoteSymbol, liquidityUsd: main.liquidityUsd, exitUsd: main.exitUsd, url: main.url },
        curveProgress: null,
        explorer: `${chain.explorer}/token/${token}`,
        launchTx: log.transactionHash,
      };
    }),
  );
  return {
    chain: "Base",
    launchpads: [...new Set(BASE_LAUNCHPADS.map((x) => x.name))],
    count: items.length,
    launches: items,
    ethUsd: ethPrice,
    source: "Launch events from the Clanker and Zora factories on Base; price, market cap, pool and 24 hour trades from DexScreener; ETH/USD from Chainlink on Base.",
    updatedAt: new Date().toISOString(),
  };
}
