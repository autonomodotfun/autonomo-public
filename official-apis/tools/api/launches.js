// Official Autonomo API: the newest token launches on the Robinhood Chain launchpad, Pons: its first launchpad (V2) and V3.
//
// GET /v1/launches?limit=10   (header: x-api-key: <TOOLS_API_KEY>)
//
// Every launch emits one event from its factory, carrying the token, the creator and, on V2, its bonding curve. A V3
// token has no curve: it opens in its own Uniswap v4 pool. For each of the newest launches this reads the token's name
// and supply, every buy and sell on its curve or in its pool since launch, and the latest trade price. USD uses Chainlink's ETH/USD feed on Base.
// The launches come from one search a launchpad, all their trades from one search across their curves and two across
// their pools and tokens, and their names, supplies and pools from one multicall, so the number of launches doesn't set the number of reads.
// Everything comes straight from public chains, so every number can be checked on the explorer.
//
// ?chain=base lists the newest launches on Base's Clanker and Zora instead, from their factories' launch events,
// with each token's price, market cap, main pool and 24 hour trades from DexScreener (Base has no curve to read).
// Left out, it's Robinhood Chain, as before.

import { timingSafeEqual } from "node:crypto";
import { createPublicClient, defineChain, http, parseAbi } from "viem";
import {
  addr as lowAddr, badChain, BASE_LAUNCHPADS, BUY, chainNotReady, chainReady, chainRequest, CHAINS, erc20 as erc20Full, ethUsd as ethUsdCached, FACTORY, FACTORY_V3, LAUNCHED, LAUNCHED_V3, launchedToken, logsBetween,
  launchedFor, launchesForOthers, loadPonsSenders, PLUMBING_V3, poolMoves, quotePerToken, QUOTES, readLaunch, relayLogs, searchBack, SELL, signed, toEth, tokenMeta, TRANSFER, V4_SWAP, v3Creator, v3Record, words,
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

const robinhood = defineChain({
  id: 4663,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [process.env.ROBINHOOD_RPC_URL || "https://rpc.mainnet.chain.robinhood.com"] } },
  contracts: { multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" } },
});
// Reads asked for at the same moment (every launch's name, symbol and supply) go out as one Multicall3 call.
const rh = createPublicClient({ chain: robinhood, transport: http(), batch: { multicall: true } });
const erc20 = parseAbi(["function name() view returns (string)", "function symbol() view returns (string)", "function totalSupply() view returns (uint256)"]);

const CACHE_MS = 20_000;
const cache = new Map(); // limit -> { at, body }

function authorized(req) {
  const expected = process.env.TOOLS_API_KEY;
  if (!expected) return true; // local development without a key
  const given = Buffer.from(String(req.headers["x-api-key"] ?? ""));
  const want = Buffer.from(expected);
  return given.length === want.length && timingSafeEqual(given, want);
}

/** The newest `limit` launches of both launchpads, newest first. One search each: the public RPC allows a search for
 * "either event" only over 100,000 blocks. */
async function newestLaunches(limit) {
  const latest = await rh.getBlockNumber();
  const from = latest > LOOKBACK ? latest - LOOKBACK : 0n;
  const lists = await Promise.all([
    logsBetween({ address: FACTORY, topics: [LAUNCHED] }, from, latest),
    logsBetween({ address: FACTORY_V3, topics: [LAUNCHED_V3] }, from, latest),
  ]);
  const order = (l) => BigInt(l.blockNumber) * 100_000n + BigInt(l.logIndex ?? 0);
  const newest = lists.flat().filter(readLaunch).sort((a, b) => (order(b) > order(a) ? 1 : -1)).slice(0, limit);
  // One search tells who the relay launched for, for all of them.
  const read = newest.map(readLaunch).filter((l) => l.version === 3);
  await loadPonsSenders();
  const relays = read.length ? await relayLogs(read.at(-1).block, latest) : [];
  const launches = await Promise.all(
    newest.map(async (log) => {
      const l = { ...readLaunch(log), timestamp: Number(log.blockTimestamp ?? 0) };
      // Launched for someone else, and for whom couldn't be read: no creator rather than who launched it.
      if (l.version !== 3) return launchesForOthers(l.creator) ? { ...l, ...(await launchedFor(l).catch(() => ({ creator: null }))) } : l;
      // Without its record a V3 launch is still listed, with its trades left out rather than shown as none.
      const record = await v3Record(l.token, { client: rh }).catch(() => null);
      const who = record ? await v3Creator(l, record, { client: rh, relays }).catch(() => ({ creator: null })) : launchesForOthers(l.creator) ? { creator: null } : {};
      return { ...l, ...who, pool: record && { id: record.pool, tokenIs0: record.key.currency0 === l.token } };
    }),
  );
  return { latest, launches };
}

/** Every log of `filter` since the oldest of these launches, oldest first, in windows the public RPC allows. */
async function since(launches, latest, filter) {
  const logs = [];
  let from = launches.reduce((oldest, l) => (l.block < oldest ? l.block : oldest), latest);
  for (; from <= latest; from += TRADE_WINDOW) {
    const to = from + TRADE_WINDOW - 1n < latest ? from + TRADE_WINDOW - 1n : latest;
    logs.push(...(await logsBetween(filter, from, to)));
  }
  return logs;
}

/** Every trade of the launches since each launched, oldest first, by token: { buy, paid, tokens, wallet } in raw units.
 * The first launchpad's come from its curves' own events. V3's come from its pools' swaps, which don't name the buyer:
 * that is read from the tokens' transfers out of the pool, and `wallet` is null when it couldn't be told. */
async function tradesOf(launches, latest) {
  const byToken = new Map(launches.map((l) => [l.token, []]));
  const curves = new Map(launches.filter((l) => l.curve).map((l) => [l.curve, l]));
  const pools = new Map(launches.filter((l) => l.pool).map((l) => [l.pool.id, l]));
  const onPools = [...pools.values()];
  const [curveLogs, swaps, transfers] = await Promise.all([
    curves.size ? since([...curves.values()], latest, { address: [...curves.keys()], topics: [[BUY, SELL]] }) : [],
    pools.size ? since(onPools, latest, { address: POOL_MANAGER, topics: [V4_SWAP, [...pools.keys()]] }) : [],
    pools.size ? since(onPools, latest, { address: onPools.map((l) => l.token), topics: [TRANSFER] }) : [],
  ]);
  for (const t of curveLogs) {
    const l = curves.get(t.address.toLowerCase());
    const w = words(t.data);
    const buy = t.topics[0] === BUY;
    if (l) byToken.get(l.token).push({ buy, paid: buy ? w[0] : w[1], tokens: buy ? w[1] : w[0], wallet: lowAddr(t.topics[2]) });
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
  for (const t of swaps) {
    const l = pools.get(t.topics[1]);
    if (!l) continue;
    const w = words(t.data);
    const [quote, tokens] = l.pool.tokenIs0 ? [signed(w[1]), signed(w[0])] : [signed(w[0]), signed(w[1])];
    const buy = quote < 0n; // the swapper paid the quote in
    byToken.get(l.token).push({
      buy, paid: buy ? -quote : quote, tokens: tokens < 0n ? -tokens : tokens, wallet: buy ? (buyers.get(`${l.token}|${t.transactionHash}`)?.wallet ?? null) : null,
      ratio: quotePerToken(w[2], l.pool.tokenIs0), // the pool's price after the swap
    });
  }
  return byToken;
}

/** Name, supply and trading activity for one launch. `trades` is tradesOf() for all the launches. */
async function describe(launch, ethPrice, trades) {
  const { token, curve, creator, quote } = launch;
  const v3 = launch.version === 3;
  const eth = toEth(quote, ethPrice) ?? (() => null); // null when it launched against a token with no price here

  const [name, symbol, quoteSymbol, supply, launchedAt, byToken] = await Promise.all([
    rh.readContract({ address: token, abi: erc20, functionName: "name" }).catch(() => null),
    rh.readContract({ address: token, abi: erc20, functionName: "symbol" }).catch(() => null),
    QUOTES[quote]?.symbol ?? rh.readContract({ address: quote, abi: erc20, functionName: "symbol" }).catch(() => null),
    rh.readContract({ address: token, abi: erc20, functionName: "totalSupply" }).catch(() => null),
    // The provider's logs carry their block's time; the public RPC's say 0, and then the block is read.
    launch.timestamp || rh.getBlock({ blockNumber: launch.block }).then((b) => Number(b.timestamp)),
    trades,
  ]);
  const list = byToken.get(token);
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
    trades: v3 && !launch.pool ? null : { buys, sells, uniqueBuyers: buyers.size, volumeEth: eth(paidIn + paidOut) },
    priceEth,
    priceUsd,
    marketCapUsd: priceUsd !== null && supplyTokens !== null ? priceUsd * supplyTokens : null,
    // Net ETH bought into the curve against the launch's graduation target (approximate: fees are ignored).
    curveProgress: target > 0 ? { netEth, targetEth: target, percent: Math.max(0, Math.min(100, (netEth / target) * 100)) } : null,
    explorer: `${EXPLORER}/token/${token}`,
    launchTx: launch.tx,
  };
}

async function feed(limit) {
  const [{ latest, launches }, ethPrice] = await Promise.all([newestLaunches(limit), ethUsdCached()]);
  // One search for every launch's trades, read while each launch's own facts are.
  const trades = tradesOf(launches, latest);
  const items = await Promise.all(launches.map((l) => describe(l, ethPrice, trades)));
  return {
    chain: "Robinhood Chain",
    launchpad: FACTORY,
    launchpads: { "Pons V2": FACTORY, "Pons V3": FACTORY_V3 },
    count: items.length,
    launches: items,
    ethUsd: ethPrice,
    source: "Launch events from both Pons launch factories, trades on each bonding curve and swaps in each V3 pool (Robinhood Chain); ETH/USD from Chainlink on Base.",
    updatedAt: new Date().toISOString(),
  };
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!authorized(req)) return res.status(401).json({ error: "unauthorized" });

  const n = Number(req.query.limit ?? 10);
  const limit = Number.isInteger(n) && n > 0 ? Math.min(n, 25) : 10;
  const asked = chainRequest(req.query);
  if (!asked) return res.status(400).json(badChain);
  if (!chainReady(asked.chain)) return res.status(503).json(chainNotReady);
  const onBase = asked.chain === CHAINS.base;
  const key = onBase ? `base:${limit}` : limit;
  try {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return res.status(200).json(hit.body);
    const body = onBase ? await baseFeed(limit) : await feed(limit);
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
