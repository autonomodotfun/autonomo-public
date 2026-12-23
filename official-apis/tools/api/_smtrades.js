// Smart Money: who really made each trade in a transaction, worked out from its logs without the network, so it can be
// tested on the logs of real transactions (files starting with "_" aren't routes). The index (_smindex.js) reads the
// logs and finds out which addresses are pools or contracts; this file only applies the rules.
//
// The rules, from the spec's measurements (Dec 6, 2026):
// 1. A transaction holding exactly one ERC-4337 user operation, whose account takes part in its transfers: that account
//    made every trade in it. With several, each trade goes to the account that received (a buy) or paid (a sell) the token.
// 2. Otherwise whoever ended the transaction with the token (a buy) or without it (a sell), as the Tx Explainer reads it
//    (v4Trades), passing over pools and routers on the way.
// 3. That address must hold at least 90% of what the pool paid out or took in; otherwise the trade has no trader and
//    counts in the token's volume only.
// Trades are against ETH, WETH, USDG or one of Robinhood's Stock Tokens (`stocks`). A pool with ETH, WETH or USDG on both
// sides isn't a token trade, and neither is one between two Stock Tokens. A Stock Token against ETH or USDG is a trade
// of the Stock Token. Bought only to pay for something else in the same transaction, it is a step on the way: it counts
// in the Stock Token's volume, never as the wallet's own trade.

import { CURVE_BUY, CURVE_SELL, POOL_MANAGER } from "./_chart.js";
import { addr, TRANSFER, USDG, WETH, words } from "./_lib.js";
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
 * Sell events, Transfer events and UserOperationEvents. `curves` maps a launchpad curve to { token, quote } (only curves
 * the factory lists). `skip` holds addresses known to be pools or routers. `stocks` (a Map or Set) holds the Stock Tokens,
 * `pools` the currencies of the v4 pools that are known (v4Trades).
 *
 * Returns { trades, candidates }: one row per pool traded, { tx, block, index, venue, pool, token, side, tokenAmount,
 * quote, quoteAmount, wallet, via }, amounts in base units, `wallet` null when nobody holds 90% of the flow, `via`
 * "userop" or "flow"; and `candidates`, the addresses taken as traders, for the index to check (a pool among them
 * means reading the transaction again with it skipped).
 */
export function tradesOfTx(logs, { curves = new Map(), skip = new Set(), stocks = new Map(), pools = null } = {}) {
  if (!logs.length) return { trades: [], candidates: [] };
  const tx = low(logs[0].transactionHash);
  const block = Number(logs[0].blockNumber);
  // A curve traded in this transaction is where a step's Stock Token ends up, never a trader.
  const curvesHere = logs.filter((l) => l.topics?.[0] === CURVE_BUY || l.topics?.[0] === CURVE_SELL).map((l) => low(l.address));
  const passOver = new Set([...ROUTERS, ...skip, ...curvesHere.filter((a) => curves.has(a))]);
  const net = netFlows(logs);
  const rows = [];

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

  // A Stock Token bought only to pay for the next step, or received from the step before and sold on, isn't the account's
  // own trade: it ends the transaction with none of it. (The flow rule already finds nobody holding it.)
  const paidIn = new Set(rows.map((r) => r.quote).filter((q) => stocks.has(q)));
  for (const r of rows) {
    if (r.via !== "userop" || !paidIn.has(r.token)) continue;
    const v = net.get(r.token)?.get(r.wallet) ?? 0n;
    if (share(r.side === "buy" ? v : -v, r.tokenAmount) < 1 - MIN_SHARE) Object.assign(r, { wallet: null, via: null });
  }

  rows.sort((a, b) => a.index - b.index);
  return { trades: rows, candidates: [...new Set(rows.filter((r) => r.via === "flow").map((r) => r.wallet))] };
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
