// Official Autonomo API: who really holds a token, who sniped its launch, and which wallets probably have one owner.
//
// GET /v1/holders/<token address>?depth=basic   (header: x-api-key: <TOOLS_API_KEY>)
//   depth=basic leaves step 4 out, up to 60 requests to Blockscout: Safe Swap asks for it, since a quote never uses it.
//
// 1. Top holders, with the pool, the launch contracts and burns set apart, and unnamed contracts counted on their own.
//    What each holder is comes from its code on the chain (_lib.js addressKinds): an EIP-7702 smart wallet is a
//    wallet, not a contract, so it counts in the largest wallet, the top 10, linked groups and snipers.
// 2. Linked wallets: top holders whose first ETH came from the same wallet. Exchanges and other services are ignored,
//    since thousands of strangers share them.
// 3. Snipers: wallets that bought from the launch contract in the first 15 seconds, how much they took and still hold,
//    and which of them bought in the same block. For a Robinhood Chain token the launchpad didn't launch, buys are what
//    left its pools or its curve (sellersOf, boughtFrom): the launch handing the whole supply to a pool isn't one.
// 4. Repeat snipers: whether the biggest early buyers also bought other tokens in those tokens' first 15 seconds.
// 5. Launch exemptions (Robinhood Chain's launchpad): the wallets the launch transaction exempted from the anti-snipe
//    tax beyond its own plumbing, what each bought and holds now. Whoever launched chose them, so a flag about them is
//    "proven". Read the way Insider Check reads it (_insider.js launchFacts); Insider Check goes further.
//
// Holders, trades and wallet histories come from the Blockscout PRO API (BLOCKSCOUT_KEY, roughly 60 to 110 requests for
// a token never asked about, far fewer once its wallets' first funders are on file: _facts.js); balances and wallet
// checks from the chain. Based on the audit method in an advisor's notes (Nov 2026).
//
// A shared funder is always "probable", never proven: each link flag says its strength in `strength`. Every claim comes
// with the addresses and transactions behind it.
//
// ?chain=base reads Base instead. Holders come from Base's Blockscout when it has indexed the token; it misses many
// new ones, so otherwise every transfer since the mint is read from the chain and added up. Snipers are read from
// the chain too: the blocks of the first seconds, where buys come from the Uniswap v4 pool, the contract that got
// the minted supply, or whichever address sent to the most wallets.

import { isAddress } from "viem";
import {
  addressKinds, authorized, badChain, chainNotReady, chainReady, chainRequest, checkOnChain, baseOrigin, blockPast, blockscout, blockscoutList, CHAINS, contractName, erc20, FACTORY_V3, findLaunch, firstLog, isPoolOf,
  hasBlockscout, inTime, isWalletKind, logsBetween, PLUMBING_V3, PONS_SENDERS, rh, sendJson, tokenMeta, TRANSFER, transferRow,
} from "./_lib.js";
import { pad } from "viem";
import { firstFunders, keepFirstTransfers, knownFirstTransfers } from "./_facts.js";
import { blockscoutReads, launchFacts, settled, withCreator } from "./_insider.js";

const ZERO = "0x0000000000000000000000000000000000000000";
const DEAD = "0x000000000000000000000000000000000000dead";
const LOCKER = "0x267444d099b10fb5ed7c3cc7b7c767adca574952"; // PonsV2LaunchLocker: no way to send tokens out
const TOP = 30; // holders looked at
const SNIPE_SECONDS = 15; // a buy this soon after the first transfer is a snipe
const EARLY_ROWS = 1000; // first transfers read when looking for snipers
const SNIPERS_LISTED = 40; // snipers whose current balance is read
const REPEAT_CHECKED = 10; // biggest early buyers checked against other launches
const REPEAT_TOKENS = 5; // other tokens looked at for each of them, newest first
const SERVICE_TXS = 5000; // a funder busier than this (busyCount) is an exchange or a service
const REPEAT_DEADLINE_MS = 14_000; // past this, the repeat-sniper step is skipped so the answer stays in time
const REPEAT_END_MS = 20_000; // and past this it's given up (the gateway waits 25 seconds)
const FAR_BLOCKS = 20_000; // a buy this many blocks after a launch is no snipe: they take about half an hour, never 15 seconds
const SELLERS_CHECKED = 12; // biggest early recipients checked for being a pool or a curve
const EXEMPT_BALANCES = 40; // exempted wallets whose current balance is read

const CACHE_MS = 10 * 60_000;
// Each server keeps its own answers, and Trade Check, Safe Swap and Token Report read them through here. In a launch's first hour ten minutes
// is another token: on Dec 27, 2026 RushWorld had 9 holders in Trade Check, 31 here, 75 in Safe Swap and 101 in Risk Checker within a minute.
const YOUNG_CACHE_MS = 30_000;
const cacheMs = (hit) => (hit.at - (hit.startedAt ?? 0) < 3_600_000 ? YOUNG_CACHE_MS : CACHE_MS);
const cache = new Map(); // token -> { at, status, body }
const firstTransferAt = new Map(); // token -> time of its first transfer, which never changes

const iso = (ts) => new Date(Number(ts) * 1000).toISOString();
const low = (a) => String(a ?? "").toLowerCase();
const positive = (t) => BigInt(t.value || 0) > 0n;

/** What a holder is, when it isn't a person: burned supply, the trading pool, or the launchpad's own contracts. */
export function infraKind(address, name, isContract, launchSource, chain = CHAINS.robinhood) {
  if (address === ZERO || address === DEAD) return "burn";
  if (address === chain.poolManager) return "pool";
  if (address === LOCKER || (chain === CHAINS.robinhood && PLUMBING_V3.has(address)) || (launchSource && address === launchSource)) return "launch";
  if (!isContract) return null;
  const n = (name ?? "").toLowerCase();
  if (/pool|pair/.test(n)) return "pool";
  if (/lock|curve|launch/.test(n)) return "launch";
  // Base launchpads' own contracts: Clanker's vaults and lockers, Virtuals' bonding curve.
  if (chain === CHAINS.base && /bonding|vault|clanker|vesting/.test(n)) return "launch";
  return null;
}

/**
 * How busy an address is: the higher of the transactions it sent and, when the explorer's counters were read, its
 * transactions and token transfers. An address that mostly sends tokens, or is paid through contracts, sends few
 * transactions of its own, so the sent count alone can leave an exchange looking like a person.
 */
export function busyCount(sent, counters = null) {
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return Math.max(n(sent), n(counters?.transactions_count), n(counters?.token_transfers_count));
}

/** Whether an address funds so many wallets that sharing it means nothing: a contract, or a very busy wallet. A smart
 * wallet is a wallet here: only how busy it is can make it a service. `counted` reads the explorer's counters too: one
 * more request, made only for a funder two holders or more share, since only those can make a group. */
async function isService(address, chain, counted = false) {
  const [sent, kinds, counters] = await Promise.all([
    chain.client.getTransactionCount({ address }).catch(() => 0),
    addressKinds([address], chain),
    // One try with a short wait: when the counters don't come back, the sent count decides, as before.
    counted ? blockscout(`/api/v2/addresses/${address}/counters`, {}, chain, { waitMs: 5_000, tries: 1 }).catch(() => null) : null,
  ]);
  return kinds.get(address)?.kind === "contract" || busyCount(sent, counters) > SERVICE_TXS;
}

/** A holder as Blockscout lists it, with what it says about the address kept as a hint for when the chain can't be read. */
const fromBlockscout = (h) => ({
  address: low(h.address.hash),
  value: h.value,
  name: h.address.name ?? null,
  isContract: Boolean(h.address.is_contract),
  proxyType: h.address.proxy_type ?? null,
  delegateName: h.address.implementations?.[0]?.name ?? null,
});

/** Sets `codeKind` (wallet, smart_wallet or contract, from the chain) on the top holders, and the smart wallets' delegate. */
async function classifyHolders(holders, chain) {
  const top = holders.slice(0, TOP);
  const kinds = await addressKinds(top.map((h) => h.address), chain, new Map(top.map((h) => [h.address, h])));
  for (const h of top) {
    const k = kinds.get(h.address);
    h.codeKind = k?.kind ?? (h.isContract ? "contract" : "wallet");
    h.isContract = h.codeKind === "contract";
    if (h.codeKind === "smart_wallet") h.delegate = k?.delegate ?? null;
  }
  return holders;
}

async function firstTransferTime(token, chain) {
  const key = transferKey(token, chain);
  if (firstTransferAt.has(key)) return firstTransferAt.get(key);
  let at = null;
  if (chain === CHAINS.robinhood) {
    const [first] = await blockscoutList("tokentx", { contractaddress: token, page: 1, offset: 1 });
    at = first ? Number(first.timeStamp) : null;
  } else {
    // Base's Blockscout misses many new tokens, so the first mint is read from the chain.
    const mint = await firstLog({ address: token, topics: [TRANSFER, pad("0x0")] }, 0n, await chain.client.getBlockNumber(), chain);
    at = mint?.blockTimestamp ? Number(mint.blockTimestamp) : null;
  }
  if (at !== null) rememberTransfer(key, at);
  return at;
}

// The same address can be a token on each chain.
const transferKey = (token, chain) => (chain === CHAINS.robinhood ? token : `${chain.key}:${token}`);

function rememberTransfer(key, at) {
  if (firstTransferAt.size > 20_000) firstTransferAt.clear();
  firstTransferAt.set(key, at);
}

/** The other tokens a wallet got most recently: [[token, { at, block, symbol, tx }]], each with its earliest receipt in these rows. */
async function otherTokens(wallet, token, chain) {
  const rows = await blockscoutList("tokentx", { address: wallet, sort: "desc", page: 1, offset: 200 }, chain);
  const earliest = new Map(); // other token -> the wallet's earliest receipt of it in these rows
  for (const t of rows) {
    const tk = low(t.contractAddress);
    if (tk === token || low(t.to) !== wallet) continue;
    earliest.set(tk, { at: Number(t.timeStamp), block: Number(t.blockNumber), symbol: t.tokenSymbol ?? null, tx: t.hash });
  }
  return [...earliest].slice(0, REPEAT_TOKENS);
}

/**
 * For each wallet, the other tokens it bought within the snipe window of their first transfer; null for a wallet whose
 * transfers couldn't be read. When each token first moved comes from memory, then what is on file, then Blockscout.
 */
export async function otherSnipes(wallets, token, chain) {
  const got = await Promise.all(wallets.map((w) => otherTokens(w, token, chain).catch(() => null)));
  const remembered = (tk) => firstTransferAt.get(transferKey(tk, chain));
  const wanted = [...new Set(got.flatMap((list) => (list ?? []).map(([tk]) => tk)))].filter((tk) => remembered(tk) === undefined);
  const onFile = chain === CHAINS.robinhood ? await knownFirstTransfers(wanted) : new Map();
  const asked = new Map(); // token -> its first transfer being asked for, once however many wallets bought it
  const learned = [];
  const ask = async (tk, launch) => {
    const block = launch ? await chain.client.getBlock({ blockNumber: BigInt(launch.block) }).catch(() => null) : null;
    const at = block ? Number(block.timestamp) : await firstTransferTime(tk, chain);
    if (at === null) return null;
    rememberTransfer(transferKey(tk, chain), at);
    learned.push([tk, at]);
    return at;
  };
  // The token's first transfer in seconds; null when it isn't known, or so long before the buy that it doesn't matter.
  const startOf = (tk, buy) => {
    const known = remembered(tk);
    if (known !== undefined) return known;
    const filed = onFile.get(tk);
    if (filed?.at) return filed.at;
    if (filed && buy.block - filed.block > FAR_BLOCKS) return null;
    if (!asked.has(tk)) asked.set(tk, ask(tk, filed).catch(() => null));
    return asked.get(tk);
  };
  const hits = await Promise.all(
    got.map(async (list) => {
      if (!list) return null;
      const each = await Promise.all(
        list.map(async ([tk, buy]) => {
          const start = await startOf(tk, buy);
          const after = start === null ? null : buy.at - start;
          return after !== null && after >= 0 && after <= SNIPE_SECONDS ? { token: tk, symbol: buy.symbol, secondsAfterLaunch: after, tx: buy.tx } : null;
        }),
      );
      return each.filter(Boolean);
    }),
  );
  if (chain === CHAINS.robinhood) keepFirstTransfers(learned);
  return hits;
}

/**
 * Where a token the launchpad didn't launch was sold in its first seconds: its pools, and a launch contract named as a
 * curve. `rows` are its transfers in that window. The first recipient alone isn't it: many launchers mint to themselves
 * and pass everything on to a pool, which is where people buy (CASHCAT, PONS).
 */
export async function sellersOf(rows, { poolManager, isPool, nameOf }) {
  const got = new Map();
  for (const e of rows) {
    const to = low(e.to);
    if (to !== ZERO && to !== DEAD) got.set(to, (got.get(to) ?? 0n) + BigInt(e.value || 0));
  }
  const sellers = new Set(got.has(poolManager) ? [poolManager] : []);
  const biggest = [...got].filter(([a]) => a !== poolManager).sort((x, y) => (y[1] > x[1] ? 1 : y[1] < x[1] ? -1 : 0)).slice(0, SELLERS_CHECKED);
  // A curve gets most of the supply, so only an address handed half of it or more is worth a look at its name.
  const whole = BigInt(rows[0]?.value || 0);
  const found = await Promise.all(biggest.map(async ([a, value]) => (await isPool(a)) || (value * 2n >= whole && /curve/i.test((await nameOf(a)) ?? ""))));
  biggest.forEach(([a], i) => { if (found[i]) sellers.add(a); });
  return sellers;
}

/**
 * Transfers as buys: one row from a seller to each address that ends a transaction holding tokens that came out of one.
 * Routers passing tokens on aren't buyers, arbitrage from one pool to another buys nothing, and what the launch hands to a
 * vault or a pool never came out of a pool. The first transfer stays in front, since it gives the launch's time.
 */
export function boughtFrom(transfers, sellers) {
  const txs = new Map();
  for (const t of transfers) txs.set(t.hash, [...(txs.get(t.hash) ?? []), t]);
  const buys = [];
  for (const rows of txs.values()) {
    const net = new Map();
    let out = 0n;
    for (const t of rows) {
      const [from, to, value] = [low(t.from), low(t.to), BigInt(t.value || 0)];
      net.set(from, (net.get(from) ?? 0n) - value);
      net.set(to, (net.get(to) ?? 0n) + value);
      if (sellers.has(from) && !sellers.has(to)) out += value;
    }
    if (out === 0n) continue;
    // Who the pools' tokens reached, directly or passed on.
    const source = new Map();
    for (let grew = true; grew; ) {
      grew = false;
      for (const t of rows) {
        const [from, to] = [low(t.from), low(t.to)];
        if (sellers.has(to) || source.has(to) || BigInt(t.value || 0) === 0n) continue;
        const seller = sellers.has(from) ? from : source.get(from);
        if (seller) { source.set(to, seller); grew = true; }
      }
    }
    for (const [to, seller] of source) {
      if (to === ZERO || to === DEAD || net.get(to) <= 0n) continue;
      const raw = net.get(to) < out ? net.get(to) : out;
      buys.push({ hash: rows[0].hash, blockNumber: rows[0].blockNumber, timeStamp: rows[0].timeStamp, from: seller, to, value: String(raw) });
    }
  }
  return [...transfers.slice(0, 1), ...buys];
}

async function checkRobinhood(token, basic) {
  const chain = CHAINS.robinhood;
  const started = Date.now();
  const [page, info, early, meta, supply, latest, about] = await Promise.all([
    blockscout(`/api/v2/tokens/${token}/holders`),
    blockscout(`/api/v2/tokens/${token}`),
    blockscoutList("tokentx", { contractaddress: token, page: 1, offset: EARLY_ROWS }),
    tokenMeta(token),
    rh.readContract({ address: token, abi: erc20, functionName: "totalSupply" }).catch(() => null),
    rh.getBlockNumber(),
    blockscout(`/api/v2/addresses/${token}`),
  ]);
  if (!supply || meta.symbol === null || !page?.items) {
    return { status: 404, body: { error: "not_found", message: "No token found at this address on Robinhood Chain." } };
  }
  const creationTx = about?.creation_transaction_hash ?? about?.creation_tx_hash ?? null;
  const [launch, created, createdLogs] = await Promise.all([
    findLaunch(token, latest).catch(() => null),
    creationTx ? blockscout(`/api/v2/transactions/${creationTx}`).catch(() => null) : null,
    creationTx ? blockscoutReads(chain).logs(creationTx).catch(() => null) : null,
  ]);
  // What the launch transaction exempted. Null when the token wasn't launched on the launchpad; `notRead` when it was
  // but the transaction's logs couldn't be read.
  const facts = created && createdLogs ? await withCreator(launchFacts(created, createdLogs), async () => launch?.creator) : null;
  // Without the launch, who sent the transaction: but never one of Pons's own wallets, which send other people's, nor
  // whoever set off a launch that was made for someone else.
  const sentBy = low(created?.from?.hash) || null;
  const dev = launch?.creator ?? (PONS_SENDERS.has(sentBy) || (facts && !facts.creator) ? null : sentBy);
  // Where the whole supply went first: the launch contract that buyers then buy from. Pons V3 has none: its supply goes
  // to the pool in the launch transaction, and every buy comes from there.
  // The first transfer says so too, for when the launch couldn't be read.
  const v3 = launch?.version === 3 || low(early[0]?.to) === FACTORY_V3;
  const mintedTo = early[0] && low(early[0].from) === ZERO ? low(early[0].to) : null;
  const elsewhere = !launch && !v3; // not the launchpad's, or its launch couldn't be read
  let launchSource = v3 ? null : launch?.curve ?? mintedTo;
  let sellers = v3 ? new Set([chain.poolManager]) : launchSource ? new Set([launchSource]) : null;
  if (elsewhere && early.length) {
    const t0 = Number(early[0].timeStamp);
    const [found, kinds] = await Promise.all([
      sellersOf(early.filter((e) => Number(e.timeStamp) <= t0 + SNIPE_SECONDS), { poolManager: chain.poolManager, isPool: (a) => isPoolOf(a, token, rh), nameOf: (a) => contractName(a) }),
      mintedTo ? addressKinds([mintedTo], chain) : new Map(),
    ]);
    sellers = found;
    // A wallet that minted its own token is a holder like any other, never a launch contract.
    if (kinds.get(mintedTo)?.kind !== "contract") launchSource = null;
  }
  const exemptions = facts?.token === token ? facts : created && !createdLogs && launch ? { notRead: true } : null;

  return report({
    chain, token, basic, started, meta, supply, dev, launchSource, exemptions,
    early: v3 ? settled(early, chain.poolManager) : elsewhere ? boughtFrom(early, sellers ?? new Set()) : early,
    holders: (await classifyHolders(page.items.map(fromBlockscout), chain)).map((h) => (elsewhere && sellers?.has(h.address) && h.address !== launchSource ? { ...h, pool: true } : h)),
    holdersCount: Number(info?.holders_count ?? info?.holders ?? 0) || null,
    buyFrom: sellers,
    noSeller: elsewhere && !sellers?.size,
    windowFullyRead: (t0) => early.length < EARLY_ROWS || Number(early.at(-1).timeStamp) > t0 + SNIPE_SECONDS,
  });
}

const OPENING_SECONDS = 86_400; // how long after the mint trading may start and still be looked for
const OPENING_STEPS = 12;
const OPENING_MS = 6_000; // past this the window opens at the mint, as it did before

/**
 * The block a token's trading started in: that of its mint for a launcher's token, later when whoever made it opened the pool
 * themselves (BRETT was minted at 06:47:51 and first bought at 07:02:27, so a window that opens at the mint finds no sniper). The
 * first transfer out of a contract that isn't the mint is the first buy. The mint's block when none is found in a day.
 */
export async function openingOf(token, origin, chain) {
  if (origin.launch) return origin.block; // a launcher opens the pool in the launch itself
  const until = Date.now() + OPENING_MS;
  const paid = new Map(); // address -> is it a pool of this token
  const isSeller = async (a) => {
    if (a === ZERO || a === origin.sender) return false;
    if (a === chain.poolManager || a === origin.mintedTo) return a === chain.poolManager || (await addressKinds([a], chain)).get(a)?.kind === "contract";
    if (!paid.has(a)) paid.set(a, isPoolOf(a, token, chain.client).catch(() => false));
    return paid.get(a);
  };
  const last = await blockPast(origin.block, origin.time ?? Number((await chain.client.getBlock({ blockNumber: origin.block })).timestamp), OPENING_SECONDS, origin.latest, chain);
  let [from, width] = [origin.block, 200n];
  for (let i = 0; i < OPENING_STEPS && from <= last && Date.now() < until; i++) {
    const to = from + width < last ? from + width : last;
    for (const t of (await logsBetween({ address: token, topics: [TRANSFER] }, from, to, chain)).map(transferRow)) {
      if (Date.now() > until) return origin.block;
      if (t.hash !== origin.tx && (await isSeller(t.from))) return BigInt(t.blockNumber);
    }
    [from, width] = [to + 1n, width * 2n];
  }
  return origin.block;
}

/** A token's transfers in the snipe window, from the chain. Blocks go by their time, since Base's pace has changed. */
export async function firstSeconds(token, origin, chain) {
  const start = await openingOf(token, origin, chain);
  const time = (start === origin.block && origin.time) || Number((await chain.client.getBlock({ blockNumber: start })).timestamp);
  const end = await blockPast(start, time, SNIPE_SECONDS, origin.latest, chain);
  const rows = (await logsBetween({ address: token, topics: [TRANSFER] }, start, end, chain)).map(transferRow);
  return rows.filter((t) => Number(t.timeStamp) <= time + SNIPE_SECONDS);
}

async function checkBase(token, basic) {
  const chain = CHAINS.base;
  const started = Date.now();
  const [page, info, meta, supply, origin] = await Promise.all([
    blockscout(`/api/v2/tokens/${token}/holders`, {}, chain).catch(() => null),
    blockscout(`/api/v2/tokens/${token}`, {}, chain).catch(() => null),
    tokenMeta(token, chain),
    chain.client.readContract({ address: token, abi: erc20, functionName: "totalSupply" }).catch(() => null),
    baseOrigin(token).catch(() => null),
  ]);
  const indexed = Boolean(page?.items?.length);
  if (!supply || meta.symbol === null || (!indexed && !origin)) {
    return { status: 404, body: { error: "not_found", message: "No token found at this address on Base." } };
  }
  const dev = origin?.launch?.creator ?? origin?.sender ?? null;
  const launchSource = origin?.mintedTo ?? null;

  // The first seconds after the mint, read from the chain.
  const early = origin ? await firstSeconds(token, origin, chain) : [];

  let holders, holdersCount;
  if (indexed) {
    holders = await classifyHolders(page.items.map(fromBlockscout), chain);
    holdersCount = Number(info?.holders_count ?? info?.holders ?? 0) || null;
  } else {
    // Not indexed yet: add up every transfer since the mint.
    const balances = new Map();
    const logs = await logsBetween({ address: token, topics: [TRANSFER] }, origin.block, origin.latest, chain);
    for (const l of logs) {
      const t = transferRow(l);
      const value = BigInt(t.value);
      if (t.from !== ZERO) balances.set(t.from, (balances.get(t.from) ?? 0n) - value);
      balances.set(t.to, (balances.get(t.to) ?? 0n) + value);
    }
    const held = [...balances].filter(([a, b]) => b > 0n && a !== ZERO);
    holdersCount = held.length;
    const top = held.sort((x, y) => (y[1] > x[1] ? 1 : y[1] < x[1] ? -1 : 0)).slice(0, TOP);
    holders = await classifyHolders(top.map(([address, value]) => ({ address, value: value.toString(), name: null, isContract: false })), chain);
    await Promise.all(holders.filter((h) => h.isContract).map(async (h) => { h.name = await contractName(h.address, chain); }));
  }

  // Unnamed contracts among the top holders may be the token's own v2 or v3 pool.
  await Promise.all(
    holders.slice(0, TOP).map(async (h) => {
      if (h.isContract && !/pool|pair/i.test(h.name ?? "") && (await isPoolOf(h.address, token, chain.client))) h.pool = true;
    }),
  );

  // The launch transaction itself hands the supply to the pool, vaults and airdrops: those aren't buys.
  const launchTx = origin?.tx ?? null;
  const trading = early.filter((e) => e.hash !== launchTx);

  // Buys in the first seconds come from the v4 pool, the contract the supply was minted to, or the market that sent
  // to the most wallets (a v3 pool or a curve this API doesn't know by name).
  const fanOut = new Map();
  for (const e of trading) if (e.from !== ZERO) fanOut.set(e.from, new Set([...(fanOut.get(e.from) ?? []), e.to]));
  const busiest = [...fanOut].sort((x, y) => y[1].size - x[1].size)[0]?.[0] ?? null;
  const pools = holders.filter((h) => h.pool).map((h) => h.address);
  const buyFrom = new Set([chain.poolManager, launchSource, busiest, ...pools].filter(Boolean));

  return report({
    chain, token, basic, started, meta, supply, dev, launchSource, early, holders, holdersCount, buyFrom,
    notBuys: launchTx ? new Set([launchTx]) : null,
    windowFullyRead: () => true,
    holdersFrom: indexed ? "Base's Blockscout" : "every transfer since the mint, read from the chain",
  });
}

/**
 * The launch's exemptions beyond its plumbing, as a block of the answer. `facts` is launchFacts() of the launch
 * transaction, `kinds` what addressKinds() says each exempted account is, `early` the token's first transfers (oldest
 * first), `venues` where a buy comes from (the curve, the pool manager), `balances` what each wallet holds now (raw,
 * or null when it couldn't be read), `pct` raw -> percent of the supply. Contracts (a vault, a locker) are listed apart
 * and prove nothing; an account whose code couldn't be read is `unread`.
 */
export function exemptionsOf(facts, kinds, early, { venues, balances = new Map(), pct }) {
  const beyond = facts.beyond.map((e) => e.address);
  const wallets = beyond.filter((a) => isWalletKind(kinds.get(a)?.kind));
  const set = new Set(wallets);
  const bought = new Map();
  // Bought for them inside the launch transaction itself: told apart, and never left out (TrumpIRA, Dec 27, 2026: "bought 0.0%", with 16%
  // of the supply bought for three wallets in it).
  const inLaunch = new Map();
  for (const e of early) {
    const to = low(e.to);
    if (!set.has(to) || !venues.has(low(e.from))) continue;
    const at = low(e.hash) === low(facts.tx) ? inLaunch : bought;
    at.set(to, (at.get(to) ?? 0n) + BigInt(e.value || 0));
  }
  const rows = wallets.map((address) => {
    const held = balances.get(address);
    return { address, kind: kinds.get(address).kind, boughtPercent: pct(bought.get(address) ?? 0n), ...(inLaunch.has(address) ? { boughtInLaunchTxPercent: pct(inLaunch.get(address)) } : {}), holdsPercent: held === null || held === undefined ? null : pct(held) };
  });
  return {
    wallets: rows,
    contracts: beyond.filter((a) => kinds.get(a) && !isWalletKind(kinds.get(a).kind)),
    unread: beyond.filter((a) => !kinds.get(a)),
    boughtPercent: Number(rows.reduce((s, r) => s + r.boughtPercent, 0).toFixed(4)),
    boughtInLaunchTxPercent: Number(rows.reduce((s, r) => s + (r.boughtInLaunchTxPercent ?? 0), 0).toFixed(4)),
    holdPercent: Number(rows.reduce((s, r) => s + (r.holdsPercent ?? 0), 0).toFixed(4)),
    // Wallets that bought or still hold: an exemption that was used.
    used: rows.filter((r) => r.boughtPercent > 0 || r.holdsPercent > 0).length,
    undecodedLogs: facts.undecodedLogs,
    launchTx: facts.tx,
  };
}

/** How many holders one transaction must have funded before they're taken for one owner's, when a service or a shared contract sent it. */
export const FUNDED_TOGETHER = 3;

/**
 * Top holders that are probably one owner's: those a same wallet funded first, and those whose first ETH came in the very same transaction,
 * whoever sent it. A service pays thousands of wallets, but not three of a token's top holders at once: on Dec 27, 2026 27 of RushWorld's
 * top holders, with 35% of the supply, had got 0.00052 ETH each in two transactions of one contract. It was taken for a service and left
 * out, "nothing linked" was said, and seven minutes later 67 wallets sent their tokens to one address, which emptied the pool.
 * `wallets` are { address, percent, funding }, `byFunder` those of each funder that isn't a service. Pure.
 */
export function linkedOf(wallets, { service = new Map(), byFunder = new Map(), dev = null } = {}) {
  const sum = (list) => list.reduce((s, r) => s + r.percent, 0);
  const byTx = new Map();
  for (const r of wallets) if (r.funding?.tx && service.get(r.funding.funder)) byTx.set(r.funding.tx, [...(byTx.get(r.funding.tx) ?? []), r]);
  const group = (funder, list, extra = {}) => {
    const times = list.map((r) => r.funding.at);
    return {
      funder,
      funderIsCreator: funder === dev,
      ...extra,
      wallets: list.map((r) => ({ address: r.address, percent: r.percent, fundedEth: r.funding.eth, fundedAt: r.funding.time, tx: r.funding.tx })),
      percent: sum(list),
      fundedWithinADay: Math.max(...times) - Math.min(...times) <= 86_400,
      confidence: "probable",
    };
  };
  return [
    ...[...byFunder].filter(([, list]) => list.length > 1).map(([funder, list]) => group(funder, list)),
    ...[...byTx].filter(([, list]) => list.length >= FUNDED_TOGETHER).map(([tx, list]) => group(list[0].funding.funder, list, { sameTransaction: tx })),
  ].sort((a, b) => b.percent - a.percent);
}

/** The report from what was read, the same on both chains. */
async function report({ chain, token, basic = false, started, meta, supply, dev, launchSource, early, exemptions = null, holders, holdersCount, buyFrom, notBuys, noSeller = false, windowFullyRead, holdersFrom }) {
  const client = chain.client;
  const unit = 10 ** meta.decimals;
  const pct = (raw) => Number((BigInt(raw) * 1_000_000n) / supply) / 10_000;

  // ---- 5. The launch's exemptions, started first so they run beside the other steps: one code read per exempted
  // account and one balance per exempted wallet.
  const exempting = (async () => {
    if (!exemptions?.beyond) return null;
    const beyond = exemptions.beyond.map((e) => e.address);
    const kinds = beyond.length ? await addressKinds(beyond, chain) : new Map();
    const wallets = beyond.filter((a) => isWalletKind(kinds.get(a)?.kind)).slice(0, EXEMPT_BALANCES);
    const held = await Promise.all(wallets.map((a) => client.readContract({ address: token, abi: erc20, functionName: "balanceOf", args: [a] }).catch(() => null)));
    const balances = new Map(wallets.map((a, i) => [a, held[i]]));
    const venues = new Set([launchSource, chain.poolManager].filter(Boolean).map(low));
    return exemptionsOf(exemptions, kinds, early, { venues, balances, pct });
  })().catch(() => ({ failed: true }));

  // ---- 1. Top holders
  // kind: burn, pool or launch (set apart), else what the chain's code says: wallet, smart_wallet or contract.
  const rows = holders.slice(0, TOP).map((h) => {
    const { address, isContract } = h;
    const infra = h.pool ? "pool" : infraKind(address, h.name, isContract, launchSource, chain);
    const kind = infra ?? h.codeKind ?? (isContract ? "contract" : "wallet");
    return {
      address,
      name: h.name ?? null,
      percent: pct(h.value),
      kind,
      ...(kind === "smart_wallet" ? { delegate: h.delegate ?? null, delegateName: h.delegateName ?? null } : {}),
      ...(address === dev ? { isCreator: true } : {}),
    };
  });
  const sum = (list) => list.reduce((s, r) => s + r.percent, 0);
  const wallets = rows.filter((r) => isWalletKind(r.kind));

  // ---- 2. Linked wallets: the same first funder, once exchanges and other services are set aside
  // Started here and collected after the sniper steps, so the two run side by side.
  const linking = (async () => {
  const funders = await firstFunders(wallets.map((r) => r.address), chain);
  for (const r of wallets) r.funding = funders.get(r.address) ?? null;
  const funded = new Map();
  for (const r of wallets) if (r.funding?.funder) funded.set(r.funding.funder, (funded.get(r.funding.funder) ?? 0) + 1);
  const service = new Map(await Promise.all([...funded.keys()].map(async (f) => [f, await isService(f, chain, funded.get(f) >= 2)])));
  const byFunder = new Map();
  for (const r of wallets) {
    const f = r.funding?.funder;
    if (!f) continue;
    r.funding.funderIsService = service.get(f);
    if (!service.get(f)) byFunder.set(f, [...(byFunder.get(f) ?? []), r]);
  }
  const linkedGroups = linkedOf(wallets, { service, byFunder, dev });
  const fundedByCreator = dev ? wallets.filter((r) => r.funding?.funder === dev && r.address !== dev) : [];
  for (const r of wallets) if (r.funding) delete r.funding.at;
  return { linkedGroups, fundedByCreator, service };
  })();

  // ---- 3. Snipers: buys from the launch contract in the first seconds, leaving out the creator
  const snipers = { windowSeconds: SNIPE_SECONDS, count: 0, boughtPercent: 0, stillHoldPercent: 0, buyers: [] };
  const sameBlock = new Map();
  if (early.length && buyFrom?.size) {
    const t0 = Number(early[0].timeStamp);
    const bought = new Map();
    for (const e of early) {
      const to = low(e.to);
      if (!buyFrom.has(low(e.from)) || Number(e.timeStamp) > t0 + SNIPE_SECONDS || notBuys?.has(e.hash)) continue;
      if (to === dev || buyFrom.has(to) || infraKind(to, null, false, launchSource, chain)) continue;
      const b = bought.get(to) ?? { address: to, raw: 0n, firstTx: e.hash, secondsAfterLaunch: Number(e.timeStamp) - t0 };
      b.raw += BigInt(e.value);
      bought.set(to, b);
      sameBlock.set(e.blockNumber, new Set([...(sameBlock.get(e.blockNumber) ?? []), to]));
    }
    const all = [...bought.values()].sort((a, b) => (a.raw > b.raw ? -1 : 1));
    const listed = all.slice(0, SNIPERS_LISTED);
    const held = await Promise.all(
      listed.map((s) => client.readContract({ address: token, abi: erc20, functionName: "balanceOf", args: [s.address] }).catch(() => null)),
    );
    snipers.count = all.length;
    snipers.boughtPercent = all.reduce((s, b) => s + pct(b.raw), 0);
    snipers.buyers = listed.map(({ raw, ...s }, i) => ({ ...s, boughtPercent: pct(raw), stillHoldsPercent: held[i] === null ? null : pct(held[i]) }));
    snipers.stillHoldPercent = snipers.buyers.reduce((s, b) => s + (b.stillHoldsPercent ?? 0), 0);
    // The first rows may not reach the end of the window on a very busy launch.
    snipers.windowFullyRead = windowFullyRead(t0);
  }
  const sameBlockBuyers = [...sameBlock]
    .filter(([, set]) => set.size > 1)
    .map(([block, set]) => ({ block: Number(block), wallets: [...set] }));

  // ---- 4. Repeat snipers: did the biggest early buyers snipe other launches too?
  let repeatChecked = false;
  if (!basic && snipers.buyers.length && Date.now() - started < REPEAT_DEADLINE_MS) {
    const top = snipers.buyers.slice(0, REPEAT_CHECKED);
    const found = await inTime(otherSnipes(top.map((s) => s.address), token, chain), started + REPEAT_END_MS - Date.now());
    if (found) top.forEach((s, i) => { s.otherLaunchesSniped = found[i]; });
    repeatChecked = found !== null;
  }
  const repeaters = snipers.buyers.filter((s) => s.otherLaunchesSniped?.length);
  const { linkedGroups, fundedByCreator, service } = await linking;
  const exempt = await exempting;
  const launchExemptions = exempt && !exempt.failed ? exempt : null;
  const exemptedSet = new Set(launchExemptions?.wallets.map((w) => w.address) ?? []);
  for (const r of rows) if (exemptedSet.has(r.address)) r.exemptedAtLaunch = true;
  for (const b of snipers.buyers) if (exemptedSet.has(b.address)) b.exemptedAtLaunch = true;

  const infra = rows.filter((r) => ["burn", "pool", "launch"].includes(r.kind));
  const contracts = rows.filter((r) => r.kind === "contract");
  const unknown = contracts.filter((r) => !r.name);
  const ranked = [...wallets].sort((a, b) => b.percent - a.percent);
  const summary = {
    poolLaunchBurnPercent: sum(infra),
    // Contracts with no verified name: not smart wallets (those are wallets), not the pool, the launch contracts or burns.
    unknownContractsPercent: sum(unknown),
    largestWalletPercent: ranked[0]?.percent ?? 0,
    top10WalletsPercent: sum(ranked.slice(0, 10)),
    snipersBoughtPercent: snipers.boughtPercent,
    snipersStillHoldPercent: snipers.stillHoldPercent,
    linkedGroupsPercent: sum(linkedGroups),
    // Counted in the wallet numbers above; given apart so a caller can see how much of the supply sits in them.
    smartWalletsPercent: sum(rows.filter((r) => r.kind === "smart_wallet")),
    namedContractsPercent: sum(contracts.filter((r) => r.name)),
  };

  const flags = [];
  // `code` never changes, so a caller can act on a flag without reading its sentence. A flag about a link between
  // wallets says how strong it is in `strength`: "proven" (a direct transfer) or "probable".
  const flag = (severity, code, text, extra = {}) => flags.push({ code, severity, text, ...extra });
  const n = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
  if (launchExemptions?.used) {
    const x = launchExemptions;
    flag("warn", "launch_exempted_wallets", `The launch exempted ${n(x.wallets.length, "wallet")} from the anti-snipe tax beyond its own plumbing; they bought ${(x.boughtPercent + x.boughtInLaunchTxPercent).toFixed(1)}% of the supply${x.boughtInLaunchTxPercent > 0 ? ` (${x.boughtInLaunchTxPercent.toFixed(1)}% inside the launch transaction)` : ""} and hold ${x.holdPercent.toFixed(1)}%`, { strength: "proven" });
  }
  if (snipers.boughtPercent >= 10) {
    flag("warn", "snipers", `${n(snipers.count, "wallet")} bought ${snipers.boughtPercent.toFixed(1)}% of the supply in the first ${SNIPE_SECONDS} seconds and still hold ${snipers.stillHoldPercent.toFixed(1)}%`);
  }
  if (linkedGroups.length) {
    flag("warn", "linked_wallets", `${n(linkedGroups.length, "group")} of top holders share a first funder, or were funded in one same transaction, and hold ${summary.linkedGroupsPercent.toFixed(1)}% together: probably one owner, not proven`, { strength: "probable" });
  }
  if (fundedByCreator.length) {
    flag("warn", "funded_by_creator", `${n(fundedByCreator.length, "top holder")} got their first ETH from the creator's wallet and hold ${sum(fundedByCreator).toFixed(1)}%`, { strength: "proven" });
  }
  if (sameBlockBuyers.length) flag("info", "same_block_buys", `Several wallets bought in the same block at launch, ${n(sameBlockBuyers.length, "time")}: typical of a bundled buy`);
  if (repeaters.length) flag("info", "repeat_snipers", `${n(repeaters.length, "early buyer")} of the top ${Math.min(REPEAT_CHECKED, snipers.buyers.length)} also sniped other launches`);
  if (summary.unknownContractsPercent >= 10) flag("info", "unknown_contracts", `Unnamed contracts hold ${summary.unknownContractsPercent.toFixed(1)}%: bots, vaults or other contracts, not counted as wallets`);
  if (summary.top10WalletsPercent >= 30) flag("warn", "concentrated", `The ten largest wallets hold ${summary.top10WalletsPercent.toFixed(1)}% of the supply`);
  else if (summary.largestWalletPercent >= 5) flag("info", "largest_wallet", `The largest wallet holds ${summary.largestWalletPercent.toFixed(1)}% of the supply`);
  // "Nothing stands out" only when every step ran in full: otherwise say what wasn't checked.
  const notChecked = [
    ...(noSeller ? [`snipers (no trading pool or curve found in the token's first ${SNIPE_SECONDS} seconds)`] : []),
    ...(snipers.windowFullyRead === false ? ["the end of the sniper window (too many early transfers)"] : []),
    ...(snipers.buyers.length && !repeatChecked ? [`whether early buyers sniped other launches (${basic ? "depth=basic leaves it out" : "out of time"})`] : []),
    ...(exemptions?.notRead || exempt?.failed ? ["which wallets the launch exempted from the anti-snipe tax (its transaction couldn't be read)"] : []),
    ...(launchExemptions?.unread.length ? [`whether ${n(launchExemptions.unread.length, "account")} the launch exempted ${launchExemptions.unread.length === 1 ? "is a wallet" : "are wallets"} (the chain couldn't be read)`] : []),
  ];
  if (notChecked.length) flag("info", "partly_checked", `Not checked: ${notChecked.join("; ")}`);
  else if (!flags.length) flag("info", "nothing_stands_out", "Nothing stands out in who holds this token or how it launched");

  return {
    status: 200,
    startedAt: early.length ? Number(early[0].timeStamp) * 1000 : 0, // the token's first transfer, for how long this may be kept
    body: {
      ...(chain === CHAINS.robinhood ? {} : { chain: chain.key, holdersFrom }),
      token: { address: token, name: meta.name, symbol: meta.symbol, holders: holdersCount },
      creator: dev,
      flags,
      summary,
      topHolders: rows,
      linkedGroups,
      servicesIgnored: [...service].filter(([, is]) => is).map(([a]) => a),
      snipers,
      sameBlockBuyers,
      repeatSnipersChecked: repeatChecked,
      ...(basic ? { depth: "basic" } : {}),
      // Robinhood Chain's launchpad only: null on Base and for tokens launched elsewhere.
      launchExemptions,
      explorer: `${chain.explorer}/token/${token}`,
      note: `Read from public on-chain data. Covers the top ${TOP} holders. Smart wallets (EIP-7702) count as wallets. Linked groups share a first funder, with exchanges and services left out, or got their first ETH in the same transaction: probable, never proven. Not financial advice.`,
      updatedAt: new Date().toISOString(),
    },
  };
}

export default async function handler(req, res) {
  if (!authorized(req)) return sendJson(res, 401, { error: "unauthorized" });
  if (!hasBlockscout()) return sendJson(res, 503, { error: "not_configured", message: "This API isn't set up yet." });
  const token = String(req.query.token ?? "").trim().toLowerCase();
  if (!isAddress(token)) {
    return sendJson(res, 400, { error: "bad_token", message: "Pass a token contract address: /v1/holders/0x…" });
  }
  const asked = chainRequest(req.query);
  if (!asked) return sendJson(res, 400, badChain);
  if (!chainReady(asked.chain)) return sendJson(res, 503, chainNotReady);
  const basic = String(req.query.depth ?? "").trim().toLowerCase() === "basic";
  const key = asked.key(token);
  // A full answer serves a basic question too; a basic one never serves a full one.
  const fresh = (k) => { const hit = cache.get(k); return hit && Date.now() - hit.at < cacheMs(hit) ? hit : null; };
  try {
    const hit = fresh(key) ?? (basic ? fresh(`${key}:basic`) : null);
    if (hit) return sendJson(res, hit.status, hit.body);
    // Left out, the chain is Robinhood Chain, or Base when the token is only there (src: _lib.js checkOnChain).
    const result = await checkOnChain(asked, token, { robinhood: (t) => checkRobinhood(t, basic), base: (t) => checkBase(t, basic) });
    const { startedAt = 0, ...answer } = result;
    if (cache.size > 2000) cache.clear();
    cache.set(basic ? `${key}:basic` : key, { at: Date.now(), startedAt, ...answer });
    return sendJson(res, answer.status, answer.body);
  } catch (e) {
    console.error(e.message);
    return sendJson(res, 502, { error: "upstream_error", message: "Couldn't read the chain data right now. Try again." });
  }
}
