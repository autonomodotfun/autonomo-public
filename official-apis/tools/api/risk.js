// Official Autonomo API: a rug-risk check for tokens on Robinhood Chain, read most deeply for tokens launched on its
// launchpad.
//
// GET /v1/risk/<token address>   (header: x-api-key: <TOOLS_API_KEY>)
//
// Finds the token's launch event on the launchpad factory (creator, bonding curve, launch block), replays every
// transfer since launch to get current balances, and reads every curve trade plus, once the token has graduated,
// every swap in its Uniswap v4 pool. From that it reports holder concentration, what the creator and the
// launch-block buyers still hold, trading activity, price and curve progress,
// then turns those into plain-English flags and a low / medium / high score. Everything is read from the chain,
// except what a graduated token's deepest pool holds to sell into, which is DexScreener's count (_pools.js).
//
// A busy token (more than MAX_TRANSFERS transfers, by Blockscout's count) isn't replayed: its top holders and holder
// count come from Blockscout's list, the balances that matter from the chain, and its trades from the last day. The
// all-time trade counts are then null, the bot volume check doesn't run (checks.notRun), and `history` says so.
//
// A token the launchpad didn't launch (bridged in, a partner's, another launcher's) has no curve or launch block to
// read: its contract is checked instead (_riskcontract.js): verified or not, upgradeable or not, owner, paused,
// Blockscout's top holders with pools and lockers set apart, and the deepest DexScreener pool. The launch checks are
// named in `checks.notRun`, and `history.launchpad` is false.
//
// This is a heuristic, not advice: a low score doesn't make a token safe. The score counts warning signs, so a 0
// means none was found, and `risk.meaning` says so in words next to it (_riskscore.js).
//
// ?chain=base checks a token on Base instead (_riskbase.js). Left out, it's Robinhood Chain, or Base when Robinhood
// Chain has no launch of the token but Base has the token (_lib.js checkOnChain).

import { timingSafeEqual } from "node:crypto";
import { createPublicClient, defineChain, http, isAddress, parseAbi, toHex } from "viem";
import { base } from "viem/chains";
import {
  addressKinds, badChain, blockscout, CHAINS, chainNotReady, chainReady, chainRequest, checkOnChain, findLaunch, findPool, findsOldLaunches, hasBlockscout, isWalletKind, PLUMBING_V3, poolMoves, quoteInV3Pool,
  quotePerToken, QUOTES, toEth,
} from "./_lib.js";
import { lockedAway, readLocks, TIME_LOCKS } from "./_locks.js";
import { UNISWAP } from "./_pools.js";
import { allPools, fetchPairs } from "./_pools.js";
import { checkBaseRisk } from "./_riskbase.js";
import { checkContractRisk } from "./_riskcontract.js";
import { liquidityFlag, meaningOf, NOTHING_FOUND } from "./_riskscore.js";
import { copyOf } from "./_stockrules.js";
import { stockQuotes } from "./_stockquote.js";
import { stockTokens } from "./_stocks.js";

const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const BUY = "0xec36bf571f136799e8dc0b0b8bea4b04d8bd3d43de838aab0d5fc21d4cbfc455"; // data: ethIn, tokensOut, fee, fee
const SELL = "0x8113d738abdcb6b38357e9d53a54a7157861a09031b453651f0fe7fe151f59df"; // data: tokensIn, ethOut, fee, fee
const CHAINLINK_ETH_USD_BASE = "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70";
const EXPLORER = "https://robinhoodchain.blockscout.com";
const ZERO = "0x0000000000000000000000000000000000000000";
const DEAD = "0x000000000000000000000000000000000000dead";
// Graduated tokens move their liquidity from the curve into Uniswap v4, where the singleton PoolManager holds it.
// Like the curve, that's pool liquidity rather than a holder, so it's kept out of holder concentration.
const POOL_MANAGER = "0x8366a39cc670b4001a1121b8f6a443a643e40951";
// PonsV2LaunchLocker: at graduation the launchpad sends it the Uniswap v4 position and a fixed amount of tokens
// (4/49 of the original supply, about 8.16%, more as a share if holders burn). It has no withdraw function, so those
// tokens can never be sold: they're reported as locked and kept out of holder concentration and circulating supply,
// like burns.
const LOCKER = "0x267444d099b10fb5ed7c3cc7b7c767adca574952";
const V4_SWAP = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f"; // data: amount0, amount1, sqrtPriceX96, …
const signed = (w) => (w >= 2n ** 255n ? w - 2n ** 256n : w);

// Log queries filtered by contract may span millions of blocks; the RPC caps results, so big ranges split in half.
const BLOCKS_PER_DAY = 690_000n;
const ZERO_TOPIC = `0x${"0".repeat(64)}`;
const MULTICALL = "0xca11bde05977b3631167028862be2a173976ca11"; // Multicall3, deployed on Robinhood Chain

// Past this many transfers a token isn't replayed: its holders come from Blockscout's list, its trades from the last
// day, and the balances that matter (curve, pool, locker, burns, creator, launch-block buyers) from the chain. Replaying
// grows with the history: about 9 s for 330,000 transfers on Dec 11, 2026, and past the 30 s limit for 1.2 million,
// which made every Token Report on that token fail for a week. 100,000 replays in about 3 s.
export const MAX_TRANSFERS = 100_000;

/** Whether Blockscout's counters say the token has too many transfers to replay. Unknown counts are replayed. */
export const isBig = (counters) => Number(counters?.transfers_count ?? 0) > MAX_TRANSFERS;

/** Blockscout's holder list as [address, balance] pairs, biggest first, without the curve, pool, locker and burns. */
export function listedHolders(items, infra) {
  return items
    .map((h) => [String(h.address?.hash ?? "").toLowerCase(), BigInt(h.value ?? 0)])
    .filter(([a, b]) => b > 0n && !infra.has(a))
    .sort((x, y) => (y[1] > x[1] ? 1 : y[1] < x[1] ? -1 : 0));
}

/** Blockscout's holder count less the contracts it counts that aren't holders here (those with a balance). */
export function holderCountOf(counters, infraBalances) {
  const listed = Number(counters?.token_holders_count);
  if (!Number.isFinite(listed)) return null;
  return Math.max(0, listed - infraBalances.filter((b) => b > 0n).length);
}

/** What a busy token's answer was read from, in words. */
export function historyOf(counters) {
  return {
    transfers: Number(counters.transfers_count),
    note: "Too many transfers to replay on every call: holders come from Blockscout's list, trades and the 24-hour counts from the last day, and the all-time counts are left out.",
  };
}

/** Balances of these addresses, read from the token contract in one Multicall3 request. */
async function balancesOf(token, addresses) {
  const unique = [...new Set(addresses)];
  const values = await rh.multicall({
    multicallAddress: MULTICALL,
    allowFailure: false,
    contracts: unique.map((a) => ({ address: token, abi: erc20, functionName: "balanceOf", args: [a] })),
  });
  return new Map(unique.map((a, i) => [a, values[i]]));
}

const robinhood = defineChain({
  id: 4663,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [process.env.ROBINHOOD_RPC_URL || "https://rpc.mainnet.chain.robinhood.com"] } },
});
const rh = createPublicClient({ chain: robinhood, transport: http() });
const bs = createPublicClient({ chain: base, transport: http(process.env.BASE_RPC_URL || undefined) });
const erc20 = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
]);
const feedAbi = parseAbi(["function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)", "function decimals() view returns (uint8)"]);

// Five minutes, so a check that finished after a Token Report gave up (report.js waits for it) is still kept when the
// caller asks again a minute later.
const CACHE_MS = 5 * 60_000;
const YOUNG_CACHE_MS = 30_000; // a launch's first hour: its holders can go from 9 to 75 in five minutes (RushWorld, Dec 27, 2026)
const cacheMs = (body) => (Date.now() - Date.parse(body?.launch?.launchedAt ?? "") < 3_600_000 ? YOUNG_CACHE_MS : CACHE_MS);
const cache = new Map(); // token -> { at, status, body }

function authorized(req) {
  const expected = process.env.TOOLS_API_KEY;
  if (!expected) return true; // local development without a key
  const given = Buffer.from(String(req.headers["x-api-key"] ?? ""));
  const want = Buffer.from(expected);
  return given.length === want.length && timingSafeEqual(given, want);
}

const getLogs = (filter) => rh.request({ method: "eth_getLogs", params: [filter] });
const words = (data) => data.slice(2).match(/.{64}/g).map((w) => BigInt(`0x${w}`));
const addr = (topic) => `0x${topic.slice(26)}`.toLowerCase();

/** All logs for a contract-filtered query over [from, to], splitting the range when the RPC says too many. */
async function logsBetween(filter, from, to) {
  try {
    return await getLogs({ ...filter, fromBlock: toHex(from), toBlock: toHex(to) });
  } catch (e) {
    const said = `${e.details ?? e.message}`;
    // Being rate limited isn't a range problem: splitting would only send more requests.
    if (e.status === 429 || /too many requests|rate.?limit/i.test(said)) throw e;
    if (to - from < 1000n || !/exceed|limit|too many|spans|allowed/i.test(said)) throw e;
    const mid = from + (to - from) / 2n;
    const [a, b] = await Promise.all([logsBetween(filter, from, mid), logsBetween(filter, mid + 1n, to)]);
    return [...a, ...b];
  }
}

/** Every buy and sell on the curve, oldest first. Queried as two single-event queries: the RPC caps "buy or sell"
 * queries at 100,000 blocks (dozens of split requests for a token a few days old, enough to time out), but allows
 * far larger ranges for one event type on one contract. */
async function curveTrades(curve, from, to) {
  const [buys, sells] = await Promise.all([
    logsBetween({ address: curve, topics: [BUY] }, from, to),
    logsBetween({ address: curve, topics: [SELL] }, from, to),
  ]);
  const order = (l) => BigInt(l.blockNumber) * 100_000n + BigInt(l.logIndex);
  return [...buys, ...sells].sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
}

const stateAbi = parseAbi(["function getSlot0(bytes32 id) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)", "function getLiquidity(bytes32 id) view returns (uint128)"]);

/** What a V3 launch pool holds of its quote, raw, from the chain. Null when it couldn't be read. */
async function heldByV3Pool(pool, startTick) {
  try {
    const read = (functionName) => rh.readContract({ address: UNISWAP.stateView, abi: stateAbi, functionName, args: [pool.id] });
    const [slot, liquidity] = await Promise.all([read("getSlot0"), read("getLiquidity")]);
    return slot[0] > 0n ? quoteInV3Pool({ sqrtPriceX96: slot[0], liquidity, startTick, tokenIs0: pool.tokenIs0 }) : null;
  } catch {
    return null;
  }
}

const moveRow = (l) => ({ hash: l.transactionHash, block: BigInt(l.blockNumber), from: addr(l.topics[1]), to: addr(l.topics[2]), value: BigInt(l.data) });

const CREATOR_BLOCKS = 20; // blocks of a busy token's creator that are read whole
const TOPIC = (a) => `0x${a.slice(2).padStart(64, "0")}`;

/**
 * What a V3 token's creator and first buyers did. V3 has no curve, whose own events name the buyer: here it comes from the
 * token's transfers, by what each wallet is left with at the end of a transaction with the PoolManager. A busy token's
 * transfers aren't all read, so for it the launch block and the creator's own transfers are, and the blocks those fall in.
 * `creatorSales` is false when the creator's sales couldn't all be told: too many blocks to read, or a receipt that failed.
 * `given` is null when what they handed out couldn't be read in full.
 */
async function v3Moves({ token, launch, transfers, swaps, big, latest }) {
  const { creator, block } = launch;
  const filter = (...topics) => ({ address: token, topics: [TRANSFER, ...topics] });
  let rows = transfers.map(moveRow);
  let creatorSales = true;
  let complete = true;
  if (big) {
    const [first, out, into] = await Promise.all([
      logsBetween(filter(), block, block),
      logsBetween(filter(TOPIC(creator)), block, latest),
      logsBetween(filter(null, TOPIC(creator)), block, latest),
    ]);
    const blocks = [...new Set([...out, ...into].map((l) => BigInt(l.blockNumber)))].filter((b) => b !== block);
    creatorSales = complete = blocks.length <= CREATOR_BLOCKS;
    const read = complete ? await Promise.all(blocks.map((b) => logsBetween(filter(), b, b))) : [];
    rows = [...first, ...read.flat()].map(moveRow);
  }
  const moves = poolMoves(rows, POOL_MANAGER, PLUMBING_V3);
  const pooled = new Set(moves.filter((m) => m.wallet === creator).map((m) => m.hash));
  // Tokens the creator put in the PoolManager: a sale when the transaction swapped, in the launch pool or in any other pool
  // of the token, and liquidity added when it didn't. The launch pool's swaps are known; the rest is read from the receipt.
  const known = new Set(swaps.map((l) => l.transactionHash));
  const out = moves.filter((m) => m.wallet === creator && m.raw < 0n);
  const unknown = out.filter((m) => !known.has(m.hash));
  if (unknown.length > CREATOR_BLOCKS) creatorSales = false;
  else {
    const receipts = await Promise.all(unknown.map((m) => rh.getTransactionReceipt({ hash: m.hash }).catch(() => null)));
    if (receipts.includes(null)) creatorSales = false;
    receipts.forEach((r, i) => r?.logs.some((l) => l.address.toLowerCase() === POOL_MANAGER && l.topics[0] === V4_SWAP) && known.add(unknown[i].hash));
  }
  const sold = out.filter((m) => known.has(m.hash)).reduce((s, m) => s - m.raw, 0n);
  // Tokens the creator gave away: by who was left with them at the end of a transaction that wasn't a trade of theirs, so a
  // contract that hands them on to many wallets at once doesn't hide those.
  const handed = await handedOut(rows, creator, pooled, new Set([ZERO, DEAD, POOL_MANAGER, ...PLUMBING_V3]));
  return { moves, sold, creatorSales, given: complete ? handed : null };
}

/** What the creator handed to other wallets without selling: { wallets, raw, to: [[wallet, raw]] }, or null when an account's code can't
 * be read. `traded` are the transactions that were trades of theirs, `skip` accounts that are never a recipient. */
export async function handedOut(rows, creator, traded, skip, kindsOf = addressKinds) {
  const given = new Map();
  const others = new Map();
  for (const r of rows) if (!traded.has(r.hash)) others.set(r.hash, [...(others.get(r.hash) ?? []), r]);
  for (const list of others.values()) {
    if (!list.some((r) => r.from === creator)) continue;
    const net = new Map();
    for (const r of list) {
      net.set(r.from, (net.get(r.from) ?? 0n) - r.value);
      net.set(r.to, (net.get(r.to) ?? 0n) + r.value);
    }
    if ((net.get(creator) ?? 0n) >= 0n) continue;
    for (const [to, v] of net) if (v > 0n && !skip.has(to)) given.set(to, (given.get(to) ?? 0n) + v);
  }
  // Which of them are wallets: contracts (a time lock, a splitter) prove nothing either way. The biggest hundred are read,
  // and one whose code can't be read leaves the answer out rather than short.
  const biggest = [...given].sort((x, y) => (y[1] > x[1] ? 1 : -1)).slice(0, 100);
  const kinds = await kindsOf(biggest.map(([to]) => to));
  if (biggest.some(([to]) => !kinds.get(to))) return null;
  const wallets = biggest.filter(([to]) => isWalletKind(kinds.get(to)?.kind));
  return { wallets: wallets.length, raw: wallets.reduce((s, [, v]) => s + v, 0n), to: wallets };
}

async function ethUsd() {
  const [round, decimals] = await Promise.all([
    bs.readContract({ address: CHAINLINK_ETH_USD_BASE, abi: feedAbi, functionName: "latestRoundData" }),
    bs.readContract({ address: CHAINLINK_ETH_USD_BASE, abi: feedAbi, functionName: "decimals" }),
  ]);
  return Number(round[1]) / 10 ** decimals;
}

const pct = (part, whole) => (whole > 0n ? Number((part * 1_000_000n) / whole) / 10_000 : 0);

async function check(token) {
  const latest = await rh.getBlockNumber();
  const [launch, counters] = await Promise.all([
    findLaunch(token, latest),
    // How many transfers the token has had, so a busy one isn't replayed (null when Blockscout doesn't answer: replayed).
    hasBlockscout() ? blockscout(`/api/v2/tokens/${token}/counters`).catch(() => null) : null,
  ]);
  if (!launch) {
    // A token from anywhere else gets the contract-level check, which reads Blockscout. An address that isn't a token
    // here (a Base token, say) is a 404, so checkOnChain still looks for it on Base.
    if (hasBlockscout()) {
      return (await checkContractRisk(token)) ?? { status: 404, body: { error: "not_found", message: "No token found at this address on Robinhood Chain." } };
    }
    return {
      status: 404,
      body: { error: "not_found", message: findsOldLaunches() ? "No launch found for this token on the Robinhood Chain launchpad." : "No launch found for this token on the Robinhood Chain launchpad in the last ~13 days." },
    };
  }
  const { curve, creator, quote } = launch; // no curve on Pons V3
  const v3 = launch.version === 3;
  const launchBlock = launch.block;
  const dayAgo = latest - BLOCKS_PER_DAY;
  const big = isBig(counters);
  // A busy token's transfers and pool swaps are read for the last day only; its holders come from Blockscout's list.
  const since = (block) => (big && dayAgo > block ? dayAgo : block);

  // After graduation, trading moves to the launchpad's Uniswap v4 pool, so its swaps count as well.
  // On Pons V3 it starts there.
  const pool = launch.pool ?? (await findPool(token, latest, launchBlock, quote));
  const [name, symbol, decimals, supply, launchedBlock, transfers, trades, swaps, ethPrice, pairs, listed, burns] = await Promise.all([
    rh.readContract({ address: token, abi: erc20, functionName: "name" }).catch(() => null),
    rh.readContract({ address: token, abi: erc20, functionName: "symbol" }).catch(() => null),
    rh.readContract({ address: token, abi: erc20, functionName: "decimals" }).catch(() => 18),
    rh.readContract({ address: token, abi: erc20, functionName: "totalSupply" }),
    rh.getBlock({ blockNumber: launchBlock }),
    logsBetween({ address: token, topics: [TRANSFER] }, since(launchBlock), latest),
    curve ? curveTrades(curve, launchBlock, latest) : [],
    pool ? logsBetween({ address: POOL_MANAGER, topics: [V4_SWAP, pool.id] }, since(pool.block), latest) : [],
    ethUsd(),
    // Only a graduated token has pools to list. Null when DexScreener doesn't answer: the liquidity check then didn't run.
    pool ? fetchPairs(token) : null,
    big ? blockscout(`/api/v2/tokens/${token}/holders`).catch(() => null) : null,
    // What was burned to the zero address: one filtered query, a handful of logs.
    big ? logsBetween({ address: token, topics: [TRANSFER, null, ZERO_TOPIC] }, launchBlock, latest) : null,
  ]);
  if (big && !listed?.items?.length) {
    return { status: 503, body: { error: "too_busy", message: "This token has too many transfers to read in time, and Blockscout's list of its holders couldn't be read. Try again in a minute." } };
  }

  // Trades are counted in what the token launched against, and given in ETH: null when that has no price here.
  const stocks = await stockQuotes([quote]);
  const priced = toEth(quote, ethPrice, stocks);
  const quoteSymbol = QUOTES[quote]?.symbol ?? stocks.get(quote)?.symbol ?? null;
  const eth = priced ?? (() => null);
  const graduationEth = curve ? eth(launch.graduation) : null;
  const opened = v3 ? await v3Moves({ token, launch, transfers, swaps, big, latest }) : null;

  // Current balances from every transfer since launch (exact). Buys are tokens leaving the curve; sells are the
  // higher of curve sell events and transfers back to the curve, since aggregators batch some sells. For a busy token
  // the transfers are the last day's, so only the 24-hour counts are kept from them.
  const balances = new Map();
  const buyers = new Set();
  let buys = 0, sells = 0, buys24h = 0, sells24h = 0;
  const curveAddr = curve;
  for (const t of transfers) {
    const from = addr(t.topics[1]);
    const to = addr(t.topics[2]);
    const value = BigInt(t.data);
    if (from !== ZERO) balances.set(from, (balances.get(from) ?? 0n) - value);
    balances.set(to, (balances.get(to) ?? 0n) + value);
    const recent = BigInt(t.blockNumber) >= dayAgo;
    if (v3) continue; // no curve: buyers come from v3Moves, below
    if (from === curveAddr && to !== ZERO && to !== POOL_MANAGER && to !== LOCKER) { buys++; buyers.add(to); if (recent) buys24h++; }
    else if (to === curveAddr && from !== ZERO) { sells++; if (recent) sells24h++; }
    else if (from === POOL_MANAGER && to !== ZERO && to !== LOCKER) buyers.add(to); // bought in the v4 pool
  }

  // Trades: activity, buyers, and the wallets that bought in the launch block (often bundled with the launch).
  // ETH volume, launch-block buyers and the creator's own trades come from the curve's trade events.
  let ethIn = 0n, ethOut = 0n, sellEvents = 0, sellEvents24h = 0;
  const launchBlockBuyers = new Set();
  let creatorBought = 0n, creatorSold = 0n;
  // The creator's own tokens by transaction: a curve's Sell names the router that sold for them, so their sale is told by the tokens they
  // sent in it (IRA, Dec 27, 2026: 9.29% sold through a router in the first 19 seconds, and no sale said).
  const creatorSent = new Map();
  for (const t of transfers) if (addr(t.topics[1]) === creator) creatorSent.set(t.transactionHash, (creatorSent.get(t.transactionHash) ?? 0n) + BigInt(t.data));
  for (const t of trades) {
    const w = words(t.data);
    const who = addr(t.topics[2]);
    if (t.topics[0] === BUY) {
      ethIn += w[0];
      if (BigInt(t.blockNumber) === launchBlock) launchBlockBuyers.add(who);
      if (who === creator) creatorBought += w[1];
    } else {
      ethOut += w[1];
      sellEvents++;
      if (BigInt(t.blockNumber) >= dayAgo) sellEvents24h++;
      if (addr(t.topics[1]) === creator || who === creator) creatorSold += w[0];
      else if (creatorSent.has(t.transactionHash)) {
        const sent = creatorSent.get(t.transactionHash);
        creatorSold += sent < w[0] ? sent : w[0];
        creatorSent.delete(t.transactionHash);
      }
    }
  }
  // Pons V3: the same from the pool (v3Moves).
  if (v3) {
    creatorSold = opened.sold;
    for (const m of opened.moves) {
      if (m.raw <= 0n) continue;
      buyers.add(m.wallet);
      if (m.block === launchBlock) launchBlockBuyers.add(m.wallet);
      if (m.wallet === creator) creatorBought += m.raw;
    }
  }
  sells = Math.max(sells, sellEvents);
  sells24h = Math.max(sells24h, sellEvents24h);

  // A busy token's balances for the addresses that matter, read from the chain in one request (exact, like the replay).
  const infra = new Set([curve, POOL_MANAGER, LOCKER, DEAD, ZERO, ...(v3 ? PLUMBING_V3 : [])].filter(Boolean));
  const lockers = Object.keys(TIME_LOCKS.robinhood);
  const read = big ? await balancesOf(token, [curve ?? ZERO, POOL_MANAGER, LOCKER, DEAD, creator, ...lockers, ...(v3 ? PLUMBING_V3 : []), ...launchBlockBuyers]) : null;
  const held = (a) => (big ? read.get(a) ?? 0n : balances.get(a) ?? 0n);

  const inCurve = curve ? held(curve) : 0n;
  // Burns to the zero address have already left totalSupply; tokens sent to the dead address are still counted in it.
  const zeroBurned = big ? burns.reduce((s, l) => s + BigInt(l.data), 0n) : balances.get(ZERO) ?? 0n;
  const deadHeld = held(DEAD);
  const burned = zeroBurned + deadHeld;
  const inPool = held(POOL_MANAGER);
  const locked = held(LOCKER) + (v3 ? [...PLUMBING_V3].reduce((s, a) => s + held(a), 0n) : 0n); // V3's: rounding dust
  // What a known time lock holds for 30 days or more can't be sold, so it isn't a large wallet and doesn't circulate: DARWIN's lock was
  // "the largest wallet" with 21% (Dec 27, 2026). What it holds for less long, or when its dates can't be read, still counts as a holder.
  const inLocks = new Map(lockers.map((a) => [a, held(a)]).filter(([, b]) => b > 0n));
  const locks = inLocks.size ? await readLocks(CHAINS.robinhood, [...inLocks.keys()], token).catch(() => null) : [];
  const away = lockedAway(locks, inLocks);
  const bySize = (x, y) => (y[1] > x[1] ? 1 : y[1] < x[1] ? -1 : 0);
  const circulating = supply - inCurve - inPool - deadHeld - locked - away.total;
  const holders = (big ? listedHolders(listed.items, infra) : [...balances.entries()].filter(([a, b]) => b > 0n && !infra.has(a)))
    .map(([a, b]) => [a, b - (away.byLocker.get(a) ?? 0n)])
    .filter(([, b]) => b > 0n)
    .sort(bySize);
  // Blockscout counts every address with a balance, the curve, pool and locker among them.
  const holderCount = big ? holderCountOf(counters, [inCurve, inPool, locked, deadHeld]) : holders.length;
  const top10 = holders.slice(0, 10).reduce((s, [, b]) => s + b, 0n);
  const creatorHolds = held(creator);

  // Uniswap v4 swaps (amounts are from the swapper's side: negative ETH means they paid ETH in, i.e. a buy).
  let poolBuys = 0, poolSells = 0, poolBuys24h = 0, poolSells24h = 0, poolRaw = 0n;
  for (const sw of swaps) {
    const paid = signed(words(sw.data)[pool.tokenIs0 ? 1 : 0]);
    const recent = BigInt(sw.blockNumber) >= dayAgo;
    if (paid < 0n) { poolBuys++; if (recent) poolBuys24h++; } else { poolSells++; if (recent) poolSells24h++; }
    poolRaw += paid < 0n ? -paid : paid;
  }
  const curveStats = curve ? { buys, sells, volumeEth: eth(ethIn + ethOut) } : null;
  buys += poolBuys;
  sells += poolSells;
  buys24h += poolBuys24h;
  sells24h += poolSells24h;
  const bundleHolds = [...launchBlockBuyers].reduce((s, a) => s + (a === curve ? 0n : held(a)), 0n);

  let priceEth = null;
  const last = trades.at(-1);
  const lastSwap = swaps.at(-1);
  if (lastSwap) {
    priceEth = eth(quotePerToken(words(lastSwap.data)[2], pool.tokenIs0) * 10 ** Number(decimals));
  } else if (last && !(big && pool)) {
    const w = words(last.data);
    const [paid, tokens] = last.topics[0] === BUY ? [w[0], w[1]] : [w[1], w[0]];
    if (tokens > 0n) priceEth = eth((Number(paid) / Number(tokens)) * 10 ** Number(decimals));
  }
  const unit = 10 ** Number(decimals);
  const priceUsd = priceEth === null ? null : priceEth * ethPrice;
  const netEth = eth(ethIn - ethOut);

  // Plain-English flags and a simple score. Shares are of circulating supply (outside the curve, the v4 pool, the locker and burns).
  const flags = [];
  let score = 0;
  const flag = (points, text) => { score += points; flags.push({ severity: points >= 3 ? "high" : points >= 2 ? "medium" : "low", text }); };
  const largest = holders[0] ? pct(holders[0][1], circulating) : 0;
  const top10Share = pct(top10, circulating);
  const creatorShare = pct(creatorHolds, supply);
  const bundleShare = pct(bundleHolds, circulating);

  const lockName = holders[0] && TIME_LOCKS.robinhood[holders[0][0]]?.name;
  const [one, biggest] = lockName ? Array(2).fill(`A time lock (${lockName}) ${locks ? "that opens within 30 days, or is already open," : "whose dates couldn't be read"}`) : ["One wallet", "The largest wallet"];
  if (largest >= 30) flag(3, `${one} holds ${largest.toFixed(1)}% of circulating supply`);
  else if (largest >= 15) flag(2, `${biggest} holds ${largest.toFixed(1)}% of circulating supply`);
  if (top10Share >= 70) flag(3, `Top 10 wallets hold ${top10Share.toFixed(1)}% of circulating supply`);
  else if (top10Share >= 45) flag(2, `Top 10 wallets hold ${top10Share.toFixed(1)}% of circulating supply`);
  if (creatorShare >= 10) flag(3, `The creator still holds ${creatorShare.toFixed(1)}% of total supply`);
  else if (creatorShare >= 3) flag(1, `The creator holds ${creatorShare.toFixed(1)}% of total supply`);
  if (creatorSold > 0n && creatorBought > 0n && creatorSold * 2n >= creatorBought) flag(2, "The creator has sold at least half of what they bought");
  if (launchBlockBuyers.size > 0 && bundleShare >= 25) flag(3, `Wallets that bought in the launch block still hold ${bundleShare.toFixed(1)}% of circulating supply`);
  else if (launchBlockBuyers.size >= 3) flag(1, `${launchBlockBuyers.size} wallets bought in the launch block`);
  // Pons V3: the creator's first buy is part of the launch, so what they then handed to other wallets is worth a line.
  // On Pons V2 the trades are the curve's and the graduated pool's own events. A busy token's transfers aren't all read, so it isn't told there.
  const handed = v3 ? opened.given : big ? null : await handedOut(transfers.map(moveRow), creator, new Set([...trades, ...swaps].map((l) => l.transactionHash)), new Set([ZERO, DEAD, POOL_MANAGER, LOCKER, curve]));
  const givenAway = handed ? { wallets: handed.wallets, percent: pct(handed.raw, supply) } : null;
  if (givenAway) {
    // What those wallets still hold of it, as a share of what circulates: tokens split over many wallets are still one hand's.
    const kept = handed.to.reduce((s, [a, v]) => s + (held(a) < v ? held(a) : v), 0n);
    const keptShare = pct(kept, circulating);
    if (givenAway.percent >= 5) flag(1, `The creator sent ${givenAway.percent.toFixed(1)}% of the supply to ${givenAway.wallets} other wallet${givenAway.wallets === 1 ? "" : "s"}, without selling it`);
    if (keptShare >= 15) flag(keptShare >= 45 ? 5 : 2, `The wallets the creator sent tokens to still hold ${keptShare.toFixed(1)}% of circulating supply: probably one owner, not proven`);
  }
  // Nobody left after there were buyers is the end of a launch, not its start: it weighs as much as one wallet holding it all.
  if (holderCount === 0) flag(buyers.size ? 4 : 2, `No wallet holds this token outside the ${v3 ? "pool" : "curve"}`);
  else if (holderCount !== null && holderCount < 20) flag(2, `Only ${holderCount} holders so far`);
  // Every buyer since launch is known only from the whole history, so a busy token's bot volume check doesn't run.
  if (!big && buyers.size >= 10 && holders.length < buyers.size * 0.25) {
    flag(2, `Most buyers already sold: ${holders.length} of ${buyers.size} still hold (often a sign of bot volume)`);
  }
  if (sells24h > buys24h * 1.5 && sells24h >= 10) flag(1, "More sells than buys in the last 24 hours");
  // What a seller could get out: the ETH in the curve, or once graduated the ETH or USDG side of the deepest pool
  // DexScreener lists. A graduated token it lists no such pool for is left unjudged, not flagged: the chain shows it
  // has a pool.
  // Without a price for what the token launched against, its main pool can't be judged, and a side pool of a few dollars isn't it: on Dec 27,
  // 2026 IRA was said to hold $3 to sell into, while its DJT pool held $2,307.
  const deepest = pool && priced ? allPools(pairs, token, ethPrice, stocks).find((p) => p.exitLiquidityUsd !== null) ?? null : null;
  // A V3 pool is there from the first block, before DexScreener lists it: what it holds is then read from the chain.
  const onChain = v3 && !deepest && priced ? await heldByV3Pool(pool, launch.startTick) : null;
  const exit = pool
    ? deepest
      ? { usd: deepest.exitLiquidityUsd, quoteSymbol: deepest.quoteSymbol, from: "deepest pool on DexScreener" }
      : onChain !== null && { usd: eth(onChain) * ethPrice, quoteSymbol, from: "the launch pool, read from the chain" }
    : graduationEth > 0 && { usd: Math.max(0, netEth) * ethPrice, quoteSymbol, from: "bonding curve" };
  const thin = exit ? liquidityFlag({ exitUsd: exit.usd, quoteSymbol: exit.quoteSymbol, onCurve: !pool, launchPool: v3 }) : null;
  if (thin) flag(thin.points, thin.text);
  const copy = copyOf({ address: token, symbol, name }, await stockTokens());
  if (copy) flag(copy.level === "block" ? 6 : 1, copy.message);
  if (!flags.length) flags.push({ severity: "info", text: NOTHING_FOUND });
  const level = score >= 6 ? "high" : score >= 3 ? "medium" : "low";
  const noSales = opened !== null && !opened.creatorSales;
  // What the score rests on, so a quiet answer can be told from a thin one.
  const checks = {
    ran: ["holderConcentration", "creatorHoldings", ...(noSales ? [] : ["creatorSales"]), "launchBlockBuyers", "holderCount", ...(givenAway ? ["creatorTransfers"] : []), ...(big ? [] : ["botVolume"]), "sells24h", ...(exit ? ["liquidity"] : [])],
    notRun: [...(noSales ? ["creatorSales"] : []), ...(!givenAway ? ["creatorTransfers"] : []), ...(big ? ["botVolume"] : []), ...(exit ? [] : ["liquidity"])],
  };
  // Holders are every address with a balance, smart wallets (EIP-7702) and plain wallets alike; `kind` says which.
  const topKinds = await addressKinds(holders.slice(0, 5).map(([a]) => a));

  return {
    status: 200,
    body: {
      token,
      name,
      symbol,
      chain: "Robinhood Chain",
      risk: { level, score, meaning: meaningOf(score, level), flags, checks },
      launch: {
        launchedAt: new Date(Number(launchedBlock.timestamp) * 1000).toISOString(),
        creator,
        curve,
        launchTx: launch.tx,
        launchpad: v3 ? "Pons V3" : "Pons V2",
        // The relay's own contract, when the launch went through it: the event names that one, `creator` is the wallet behind.
        through: launch.through ?? null,
        pool: pool?.id ?? null,
        quote: { address: quote, symbol: quoteSymbol },
      },
      holders: {
        count: holderCount,
        largestPercent: largest,
        top10Percent: top10Share,
        top: holders.slice(0, 5).map(([address, b]) => ({ address, percent: pct(b, circulating), tokens: Number(b) / unit, kind: topKinds.get(address)?.kind ?? null })),
      },
      supply: {
        total: Number(supply) / unit,
        inCurvePercent: pct(inCurve, supply),
        inPoolPercent: pct(inPool, supply),
        burnedPercent: pct(burned, supply + zeroBurned), // of the supply before any burns
        lockedPercent: pct(locked, supply),
        lockedNote: locked > 0n && !v3 ? "Held by the Pons launch locker. Graduation sends it a fixed amount, about 8.16% of the original supply, and it has no way to send tokens out. The percentage reads higher if holders have burned tokens. It's a launchpad rule, not a choice by the team, and it isn't part of the liquidity pool." : null,
        // Held by known time locks for 30 days or more, so left out of circulating supply. Null when their dates couldn't be read.
        timeLockedPercent: locks === null ? null : pct(away.total, supply),
        timeLocks: away.list.map((l) => ({ locker: l.locker, name: l.name, percent: pct(l.raw, supply), unlocksAt: new Date(l.unlocksAt * 1000).toISOString() })),
        creatorPercent: creatorShare,
        launchBlockBuyers: launchBlockBuyers.size,
        launchBlockBuyersPercent: bundleShare,
        // Pons V3 only: what the creator sent to other wallets without a trade. Null otherwise, or when it wasn't read.
        creatorSent: givenAway,
      },
      // A busy token's all-time counts would need its whole history: null, with `history` saying why.
      trading: big
        ? {
            buys: null,
            sells: null,
            buys24h,
            sells24h,
            uniqueBuyers: null,
            stillHolding: holderCount,
            volumeEth: null,
            curve: curveStats && { buys: null, sells: null, volumeEth: curveStats.volumeEth },
            pool: pool ? { buys: null, sells: null, volumeEth: null } : null,
          }
        : {
            buys,
            sells,
            buys24h,
            sells24h,
            uniqueBuyers: buyers.size,
            stillHolding: holders.length,
            volumeEth: eth(ethIn + ethOut + poolRaw),
            curve: curveStats,
            pool: pool ? { buys: poolBuys, sells: poolSells, volumeEth: eth(poolRaw) } : null,
          },
      history: big ? historyOf(counters) : null,
      market: {
        priceEth,
        priceUsd,
        priceSource: lastSwap ? "uniswap-v4" : last ? "curve" : null,
        graduated: Boolean(pool),
        marketCapUsd: priceUsd === null ? null : (priceUsd * Number(supply)) / unit,
        // What a seller could get out, in dollars, and where the number is from. Null when it couldn't be read.
        exitLiquidityUsd: exit ? Math.round(exit.usd) : null,
        exitLiquidityFrom: exit ? exit.from : null,
        curveProgress: graduationEth > 0 ? { netEth, targetEth: graduationEth, percent: Math.max(0, Math.min(100, (netEth / graduationEth) * 100)) } : null,
      },
      explorer: `${EXPLORER}/token/${token}`,
      note: "Heuristic from public on-chain data, not financial advice. A low score does not make a token safe.",
      updatedAt: new Date().toISOString(),
    },
  };
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!authorized(req)) return res.status(401).json({ error: "unauthorized" });

  const token = String(req.query.token ?? "").trim().toLowerCase();
  if (!isAddress(token)) {
    return res.status(400).json({ error: "bad_token", message: "Pass a token contract address: /v1/risk/0x…" });
  }
  const asked = chainRequest(req.query);
  if (!asked) return res.status(400).json(badChain);
  if (!chainReady(asked.chain)) return res.status(503).json(chainNotReady);
  const key = asked.key(token);
  try {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < cacheMs(hit.body)) return res.status(hit.status).json(hit.body);
    const result = await checkOnChain(asked, token, { robinhood: check, base: checkBaseRisk });
    if (cache.size > 2000) cache.clear();
    cache.set(key, { at: Date.now(), ...result });
    return res.status(result.status).json(result.body);
  } catch (e) {
    // A viem error's message carries the RPC address, key and all, so only its short message is logged.
    console.error("risk", token, e?.shortMessage ?? e?.name);
    return res.status(502).json({ error: "upstream_error", message: "Couldn't read the chain right now. Try again." });
  }
}
