// Smart Money: who really made each trade in a transaction, worked out from its logs without the network, so it can be
// tested on the logs of real transactions (files starting with "_" aren't routes). The index (_smindex.js) reads the
// logs and finds out which addresses are pools or contracts; this file only applies the rules.
//
// The rules, from the spec's measurements (Dec 6, 2026):
// 1. A transaction holding exactly one ERC-4337 user operation, whose account takes part in its transfers: that account
//    made every trade in it. With several, each trade goes to the account that received (a buy) or paid (a sell) the token.
// 2. Otherwise whoever ended the transaction with the token (a buy) or without it (a sell), as the Tx Explainer reads it
//    (v4Trades), passing over pools and routers on the way.
// 3. That address must hold at least 90% of what the pool paid out or took in (all the token's pools together, when the
//    transaction traded in several); otherwise the trade has no trader and counts in the token's volume only.
// 4. A trader's own amount is what it ended up with or parted with (`walletAmount`), split over the pools by what each
//    traded: a pool's hook or a router may keep a part. The pool's amount stays the trade's, for its price and volume.
// 5. One transaction can trade for several wallets, a swap for each. A swap whose amount is exactly what one wallet was sent
//    and kept (or sent in) is that wallet's own trade; swaps that fit nobody stay together, without a trader (splitSwaps).
// Trades are against ETH, WETH, USDG or one of Robinhood's Stock Tokens (`stocks`). A pool with ETH, WETH or USDG on both
// sides isn't a token trade, and neither is one between two Stock Tokens. A Stock Token against ETH or USDG is a trade
// of the Stock Token. Bought only to pay for something else in the same transaction, it is a step on the way: it counts
// in the Stock Token's volume, never as the wallet's own trade.

import { CURVE_BUY, CURVE_SELL, POOL_MANAGER } from "./_chart.js";
import { addr, TRANSFER, USDG, V4_SWAP, WETH, words } from "./_lib.js";
import { amountsOf, POOL_SWAPS, poolsHere, poolTrades } from "./_smpools.js";
import { isBurnAddress, v4Trades } from "./_txfacts.js";

/** UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, …) */
export const USER_OP = "0x49628fd1471006c1482da88028e9ce4dbb080b815c9b0344d39e5a8e6ec1419f";
/** The ERC-4337 EntryPoints seen on Robinhood Chain (v0.7, v0.8 and v0.6). */
export const ENTRY_POINTS = ["0x0000000071727de22e5e9d8baf0edac6f37da032", "0x4337084d9e255ff0702461cf8895ce9e3b5ff108", "0x5ff137d4b0fdcd49dca30c7cf57e578a026d2789"];
/** Never a trader: the v4 PoolManager and the launchpad's router. Other pools are found by the index (they answer token0). */
export const ROUTERS = new Set([POOL_MANAGER, "0x65050a9b7e5075a2ba5ced7b1b64ee66262c40dc"]);
/** A trader must hold at least this share of what the pool paid out (a buy) or took in (a sell). */
export const MIN_SHARE = 0.9;

const low = (a) => String(a ?? "").toLowerCase();
const PAYING = new Set([USDG]); // with ETH and WETH, which v4Trades already counts
/** What a trade was paid in: "eth" (ETH or WETH), "usdg", a Stock Token's address, or null for anything else. */
export const quoteOf = (asset, stocks = null) => (asset === "eth" || asset === WETH ? "eth" : asset === USDG ? "usdg" : stocks?.has(asset) ? asset : null);

/** token -> address -> change over the whole transaction, from its Transfer events. */
function netFlows(logs) {
  const net = new Map();
  for (const l of logs) {
    if (l.topics?.[0] !== TRANSFER || l.topics.length !== 3) continue;
    const token = low(l.address);
    const [from, to] = [addr(l.topics[1]), addr(l.topics[2])];
    const value = BigInt(l.data === "0x" ? 0 : l.data);
    const n = net.get(token) ?? new Map();
    n.set(from, (n.get(from) ?? 0n) - value);
    n.set(to, (n.get(to) ?? 0n) + value);
    net.set(token, n);
  }
  return net;
}

/** The address that gained the most of a token (sign 1) or lost the most (sign -1), and how much, leaving out `skip`. */
function topHolder(net, token, sign, skip) {
  let best = null;
  for (const [a, v] of net.get(token) ?? []) {
    if (isBurnAddress(a) || skip.has(a)) continue;
    const amount = sign > 0 ? v : -v;
    if (amount > 0n && (!best || amount > best.amount)) best = { address: a, amount };
  }
  return best;
}

const share = (part, whole) => (whole > 0n ? Number((part * 10_000n) / whole) / 10_000 : 0);

/**
 * The trades of one transaction. `logs` are its logs that matter here: the PoolManager's Swap events, the curves' Buy and
 * Sell events, the other exchanges' (_smpools.js), Transfer events and UserOperationEvents. `curves` maps a launchpad curve to { token, quote } (only curves
 * the factory lists). `skip` holds addresses known to be pools or routers. `stocks` (a Map or Set) holds the Stock Tokens,
 * `pools` the currencies of the v4 pools that are known (v4Trades).
 *
 * Returns { trades, candidates }: one row per pool traded, or one per wallet in it (rule 5), { tx, block, index, venue, pool, token, side, tokenAmount,
 * quote, quoteAmount, wallet, via, walletAmount }, amounts in base units, `walletAmount` null when it is the pool's, `wallet` null when nobody holds 90% of the flow, `via`
 * "userop" or "flow"; and `candidates`, the addresses taken as traders, for the index to check (a pool among them
 * means reading the transaction again with it skipped).
 */
export function tradesOfTx(logs, { curves = new Map(), skip = new Set(), stocks = new Map(), pools = null } = {}) {
  if (!logs.length) return { trades: [], candidates: [] };
  const tx = low(logs[0].transactionHash);
  const block = Number(logs[0].blockNumber);
  // A curve traded in this transaction is where a step's Stock Token ends up, never a trader.
  const curvesHere = logs.filter((l) => l.topics?.[0] === CURVE_BUY || l.topics?.[0] === CURVE_SELL).map((l) => low(l.address));
  const passOver = new Set([...ROUTERS, ...skip, ...curvesHere.filter((a) => curves.has(a)), ...poolsHere(logs)]);
  const net = netFlows(logs);
  let rows = [];

  // Uniswap v4: one row per pool.
  const firstIndex = new Map();
  for (const l of logs) {
    if (low(l.address) !== POOL_MANAGER) continue;
    const id = low(l.topics[1]);
    if (!firstIndex.has(id)) firstIndex.set(id, Number(l.logIndex));
  }
  for (const t of v4Trades(logs, POOL_MANAGER, WETH, { quotes: PAYING, skip: passOver, pools })) {
    if (t.kind === "swap") {
      // Neither side is ETH or USDG: a trade when exactly one of them is a Stock Token.
      const [paid, got] = [stocks.has(t.gave.asset), stocks.has(t.got.asset)];
      const [tokenSide, quoteSide, side, sign] = paid ? [t.got, t.gave, "buy", 1] : [t.gave, t.got, "sell", -1];
      if (paid === got || tokenSide.asset === "unknown" || quoteOf(tokenSide.asset)) continue;
      const top = topHolder(net, tokenSide.asset, sign, passOver);
      const enough = top && share(top.amount, tokenSide.amount) >= MIN_SHARE;
      rows.push({
        tx, block, index: firstIndex.get(low(t.pool)) ?? 0, venue: "v4", pool: low(t.pool), token: tokenSide.asset, side,
        tokenAmount: tokenSide.amount, quote: quoteSide.asset, quoteAmount: quoteSide.amount, wallet: enough ? top.address : null, via: enough ? "flow" : null,
      });
      continue;
    }
    const [tokenSide, quoteSide] = t.kind === "buy" ? [t.got, t.gave] : [t.gave, t.got];
    const quote = quoteOf(quoteSide.asset);
    if (!quote || tokenSide.asset === "unknown" || quoteOf(tokenSide.asset)) continue;
    const enough = t.trader && share(t.traderAmount, tokenSide.amount) >= MIN_SHARE;
    rows.push({
      tx, block, index: firstIndex.get(low(t.pool)) ?? 0, venue: "v4", pool: low(t.pool), token: tokenSide.asset, side: t.kind,
      tokenAmount: tokenSide.amount, quote, quoteAmount: quoteSide.amount, wallet: enough ? t.trader : null, via: enough ? "flow" : null,
    });
  }

  // The other exchanges: one row per pool, the same rules.
  for (const { venue, pool, index, gave, got } of poolTrades(logs)) {
    const [paid, sold] = [quoteOf(gave.asset), quoteOf(got.asset)];
    if (paid && sold) continue;
    // Against ETH or USDG, or else against a Stock Token when exactly one side is one.
    const buy = paid ? true : sold ? false : stocks.has(gave.asset);
    const [tokenSide, quoteSide] = buy ? [got, gave] : [gave, got];
    const quote = paid ?? sold ?? (stocks.has(quoteSide.asset) && !stocks.has(tokenSide.asset) ? quoteSide.asset : null);
    if (!quote) continue;
    const top = topHolder(net, tokenSide.asset, buy ? 1 : -1, passOver);
    const enough = top && share(top.amount, tokenSide.amount) >= MIN_SHARE;
    rows.push({
      tx, block, index, venue, pool, token: tokenSide.asset, side: buy ? "buy" : "sell",
      tokenAmount: tokenSide.amount, quote, quoteAmount: quoteSide.amount, wallet: enough ? top.address : null, via: enough ? "flow" : null,
    });
  }

  // Launchpad curves: Buy(sender, recipient; quoteIn, tokensOut, …) and Sell(sender, recipient; tokensIn, quoteOut, …).
  for (const l of logs) {
    const topic = l.topics?.[0];
    if (topic !== CURVE_BUY && topic !== CURVE_SELL) continue;
    const curve = curves.get(low(l.address));
    const quote = curve && quoteOf(curve.quote === "0x0000000000000000000000000000000000000000" ? "eth" : curve.quote, stocks);
    if (!quote) continue;
    const w = words(l.data);
    const buy = topic === CURVE_BUY;
    const [quoteAmount, tokenAmount] = buy ? [w[0], w[1]] : [w[1], w[0]];
    if (!(tokenAmount > 0n) || !(quoteAmount > 0n)) continue;
    const skipHere = new Set([...passOver, low(l.address)]);
    // A buy's recipient is named in the event; it counts if it ended up with the tokens. Otherwise, and for every sell,
    // the token's flow says who.
    const named = buy && l.topics[2] ? addr(l.topics[2]) : null;
    const namedGot = named && !skipHere.has(named) ? (net.get(curve.token)?.get(named) ?? 0n) : 0n;
    const top = namedGot > 0n ? { address: named, amount: namedGot } : topHolder(net, curve.token, buy ? 1 : -1, skipHere);
    const enough = top && share(top.amount, tokenAmount) >= MIN_SHARE;
    rows.push({
      tx, block, index: Number(l.logIndex), venue: "curve", pool: low(l.address), token: curve.token, side: buy ? "buy" : "sell",
      tokenAmount, quote, quoteAmount, wallet: enough ? top.address : null, via: enough ? "flow" : null,
    });
  }

  // ERC-4337: the account behind a user operation made the trade, whoever the token passed through.
  const accounts = [...new Set(logs.filter((l) => l.topics?.[0] === USER_OP && ENTRY_POINTS.includes(low(l.address))).map((l) => addr(l.topics[2])))];
  if (accounts.length) {
    const inTransfers = new Set([...net.values()].flatMap((m) => [...m.keys()]));
    for (const r of rows) {
      let account = null;
      if (accounts.length === 1) account = inTransfers.has(accounts[0]) ? accounts[0] : null;
      else {
        const moved = accounts.filter((a) => {
          const v = net.get(r.token)?.get(a) ?? 0n;
          return r.side === "buy" ? v > 0n : v < 0n;
        });
        account = moved.length === 1 ? moved[0] : null;
      }
      if (account) Object.assign(r, { wallet: account, via: "userop" });
    }
  }

  rows = rows.flatMap((r) => (r.via === "userop" ? [r] : splitSwaps(r, logs, net, passOver, accounts)));

  // A Stock Token bought only to pay for the next step, or received from the step before and sold on, isn't the account's
  // own trade: it ends the transaction with none of it. (The flow rule already finds nobody holding it.)
  const paidIn = new Set(rows.map((r) => r.quote).filter((q) => stocks.has(q)));
  for (const r of rows) {
    if (r.via !== "userop" || !paidIn.has(r.token)) continue;
    const v = net.get(r.token)?.get(r.wallet) ?? 0n;
    if (share(r.side === "buy" ? v : -v, r.tokenAmount) < 1 - MIN_SHARE) Object.assign(r, { wallet: null, via: null });
  }

  rows.sort((a, b) => a.index - b.index);
  ownAmounts(rows, net);
  return { trades: rows, candidates: [...new Set(rows.filter((r) => r.via === "flow").map((r) => r.wallet))] };
}

/**
 * A pool's row as one row per wallet, when its swaps were made for several (rule 5), or [row] as it is. Each swap is held
 * against the token's transfers of exactly its amount, to a wallet that kept them (a buy) or from one that parted with
 * them (a sell). Swaps of the same amount are taken in the order of the logs, and only when there are as many transfers.
 * What fits nobody stays one row without a wallet, so the row's amounts always add up to the pool's.
 */
function splitSwaps(row, logs, net, passOver, accounts, manager = POOL_MANAGER) {
  const swaps = logs.filter((l) => (row.venue === "v4" ? l.topics?.[0] === V4_SWAP && low(l.address) === manager && low(l.topics[1]) === row.pool : POOL_SWAPS.includes(l.topics?.[0]) && low(l.address) === row.pool));
  // What went into the pool of its two tokens, by swap. Uniswap v4 says it from the trader's side.
  const amounts = swaps.map((l) => (row.venue === "v4" ? words(l.data).slice(0, 2).map((w) => -BigInt.asIntN(256, w)) : amountsOf(l.topics[0], l.data)));
  if (amounts.length < 2 || amounts.some((x) => !x)) return [row]; // one swap, or Metric's, which says no amounts
  const buy = row.side === "buy";
  const total = (list) => list.reduce((n, x) => n + x, 0n);
  // Which of the two is the token: the one whose swaps, all going the row's way, add up to its amounts.
  const token = [0, 1].find((i) => {
    const [t, q] = [amounts.map((x) => (buy ? -x[i] : x[i])), amounts.map((x) => (buy ? x[1 - i] : -x[1 - i]))];
    return [...t, ...q].every((x) => x > 0n) && total(t) === row.tokenAmount && total(q) === row.quoteAmount;
  });
  if (token === undefined) return [row];
  const abs = (n) => (n < 0n ? -n : n);
  const parts = amounts.map((x, i) => ({ index: Number(swaps[i].logIndex), tokenAmount: abs(x[token]), quoteAmount: abs(x[1 - token]), wallet: null }));

  const moves = logs.flatMap((l) => {
    if (l.topics?.[0] !== TRANSFER || l.topics.length !== 3 || low(l.address) !== row.token) return [];
    const wallet = addr(l.topics[buy ? 2 : 1]);
    const value = BigInt(l.data === "0x" ? 0 : l.data);
    const change = net.get(row.token)?.get(wallet) ?? 0n;
    return passOver.has(wallet) || isBurnAddress(wallet) || share(buy ? change : -change, value) < MIN_SHARE ? [] : [{ wallet, value }];
  });
  for (const amount of new Set(parts.map((p) => p.tokenAmount))) {
    const [same, sent] = [parts.filter((p) => p.tokenAmount === amount), moves.filter((m) => m.value === amount)];
    if (same.length === sent.length) same.forEach((p, i) => (p.wallet = sent[i].wallet));
  }
  // A pool's hook can keep a part of each buy (the launchpad's keeps 3%), so no wallet is sent the swap's exact amount. What the
  // swap paid out is then the token's transfers from the pool between it and the next one: when they add up to exactly its
  // amount, it is the buy of the one wallet that got and kept at least 90% of it.
  if (buy) {
    const source = row.venue === "v4" ? manager : row.pool;
    parts.forEach((p) => {
      if (p.wallet) return;
      const next = Math.min(...parts.map((o) => o.index).filter((i) => i > p.index), Infinity);
      const legs = logs
        .filter((l) => l.topics?.[0] === TRANSFER && l.topics.length === 3 && low(l.address) === row.token && addr(l.topics[1]) === source && Number(l.logIndex) > p.index && Number(l.logIndex) < next)
        .map((l) => ({ wallet: addr(l.topics[2]), value: BigInt(l.data === "0x" ? 0 : l.data) }));
      if (total(legs.map((x) => x.value)) !== p.tokenAmount) return;
      const main = legs.find((x) => share(x.value, p.tokenAmount) >= MIN_SHARE && moves.some((m) => m.wallet === x.wallet && m.value === x.value));
      if (main) p.wallet = main.wallet;
    });
  }
  const byWallet = Map.groupBy(parts, (p) => p.wallet);
  const found = [...byWallet.keys()].filter(Boolean);
  // A row that has a trader keeps it, unless its swaps show there were several.
  if (!found.length || (row.wallet && found.length < 2)) return [row];
  return [...byWallet].map(([wallet, list]) => ({
    ...row, index: list[0].index, wallet, via: wallet ? (accounts.includes(wallet) ? "userop" : "flow") : null,
    tokenAmount: total(list.map((p) => p.tokenAmount)), quoteAmount: total(list.map((p) => p.quoteAmount)),
  }));
}

/**
 * One of v4Trades's rows as one per wallet when its swaps were made for several, in the same shape, for the Tx Explainer: on Dec 27, 2026
 * it gave one wallet a whole buy that three had made together. What fits none of them comes last, with `trader` null and `rest` true.
 */
export function perWallet(trade, logs, manager = POOL_MANAGER) {
  const buy = trade.kind !== "sell"; // a token-for-token swap is split as a buy of what was got
  const [mine, paid] = buy ? [trade.got, trade.gave] : [trade.gave, trade.got];
  if (!/^0x/.test(mine.asset)) return [trade];
  const pm = low(manager);
  const row = { venue: "v4", pool: low(trade.pool), side: buy ? "buy" : "sell", token: mine.asset, tokenAmount: mine.amount, quoteAmount: paid.amount, wallet: trade.kind === "swap" ? null : trade.trader };
  const rows = splitSwaps(row, logs, netFlows(logs), new Set([...ROUTERS, pm, ...poolsHere(logs)]), [], pm);
  if (rows.length < 2 || (trade.kind === "swap" && rows.some((r) => !r.wallet))) return [trade];
  // What the wallet itself was left with, when a hook kept a little of what the pool paid out.
  const kept = (r) => {
    const own = netFlows(logs).get(r.token)?.get(r.wallet) ?? 0n;
    const change = buy ? own : -own;
    return change < r.tokenAmount && share(change, r.tokenAmount) >= MIN_SHARE ? change : r.tokenAmount;
  };
  const sides = (r) => { const [t, q] = [{ ...mine, amount: r.tokenAmount }, { ...paid, amount: r.quoteAmount }]; return buy ? { gave: q, got: t } : { gave: t, got: q }; };
  return rows
    .map((r) => ({ ...trade, ...sides(r), trader: r.wallet, traderAmount: r.wallet ? kept(r) : null, kept: [], split: true, ...(r.wallet ? {} : { rest: true }) }))
    .sort((a, b) => Number(Boolean(a.rest)) - Number(Boolean(b.rest)));
}

/**
 * Gives each trade its `walletAmount`: the wallet's own change in the token over the transaction, split over the pools it
 * traded in by what each one traded, or null when that is what the pools say. A buy never counts more than the pools
 * paid out, and a sale never more than a tenth above what they took in: beyond that the tokens went elsewhere. A wallet
 * taken by the flow rule that has less than 90% of all of it isn't the trader: two buyers can share a transaction.
 */
function ownAmounts(rows, net) {
  const groups = new Map();
  for (const r of rows) {
    r.walletAmount = null;
    if (!r.wallet) continue;
    const key = `${r.wallet}|${r.token}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  for (const group of groups.values()) {
    const [{ wallet, token, side }] = group;
    if (group.some((r) => r.side !== side)) continue; // bought and sold in one transaction: only the difference shows
    const pools = group.reduce((n, r) => n + r.tokenAmount, 0n);
    const change = net.get(token)?.get(wallet) ?? 0n;
    const own = side === "buy" ? change : -change;
    if (own <= 0n || share(own, pools) < MIN_SHARE) {
      for (const r of group) if (r.via === "flow") Object.assign(r, { wallet: null, via: null });
      continue;
    }
    const counted = side === "buy" ? (own < pools ? own : pools) : share(pools, own) < MIN_SHARE ? pools : own;
    if (counted === pools) continue;
    let left = counted;
    group.forEach((r, i) => {
      r.walletAmount = i === group.length - 1 ? left : (counted * r.tokenAmount) / pools;
      left -= r.walletAmount;
    });
  }
}

/** Groups logs by transaction, in block order. */
export function byTx(logs) {
  const out = new Map();
  for (const l of [...logs].sort((a, b) => Number(a.blockNumber) - Number(b.blockNumber) || Number(a.logIndex) - Number(b.logIndex))) {
    const h = low(l.transactionHash);
    if (!out.has(h)) out.set(h, []);
    out.get(h).push(l);
  }
  return out;
}
