// GET /v1/tx/<transaction hash>  (header: x-api-key)
// Explains a Robinhood Chain transaction in plain English: launches, bonding curve buys and sells, token
// transfers and ETH sent, with amounts, symbols and the fee.
//
// ?chain=base explains a Base transaction: Clanker and Zora launches, swaps (what the sender gave and got back),
// transfers, ETH sent, and the fee including Base's charge for posting to Ethereum. Left out, the chain is Robinhood
// Chain, or Base when Robinhood Chain has no such transaction (_lib.js checkOnChain).

import { formatEther, formatUnits, parseUnits } from "viem";

const parseUnitsSafe = (amount, decimals) => {
  try {
    return parseUnits(String(amount), decimals);
  } catch {
    return 0n;
  }
};
import {
  addr, authorized, badChain, baseLaunchFromLogs, blockscout, BUY, chainNotReady, chainReady, chainRequest, CHAINS, checkOnChain, contractName, erc20, ethUsd,
  EXECUTOR_V3, FACTORY, FACTORY_V3, FEE_ESCROWS, hasBlockscout, HOOK_V3, LOCKER_V3, curveQuote, launchedFor, launchesForOthers, loadPonsSenders, PLUMBING_V3, PONS_SENDERS, QUOTES, readLaunch, registeredCreator, hooksOf, relayedFor, SELL, sendJson, short, tokenMeta, TRANSFER, USDG, WETH, words,
} from "./_lib.js";
import { V4_SWAP } from "./_chart.js";
import { v4Keys } from "./_chartindex.js";
import { poolsHere, poolTrades } from "./_smpools.js";
import { perWallet } from "./_smtrades.js";
import { controlEvents, isBurnAddress, methodOf, mintsAndBurns, v4Trades } from "./_txfacts.js";

const KNOWN = {
  [FACTORY]: "the launchpad",
  "0x267444d099b10fb5ed7c3cc7b7c767adca574952": "the launchpad's liquidity locker",
  "0xe5e702641ea86f4ae6cc3cdaed2b886f976be044": "the launchpad's pool hook",
  [FACTORY_V3]: "the launchpad (Pons V3)",
  [LOCKER_V3]: "the launchpad's liquidity locker (Pons V3)",
  [HOOK_V3]: "the launchpad's pool hook (Pons V3)",
  [EXECUTOR_V3]: "the launchpad's pool opener (Pons V3)",
  [FEE_ESCROWS[0]]: "the launchpad's fee escrow",
  [FEE_ESCROWS[1]]: "the launchpad's fee escrow (Pons V3)",
  "0x8366a39cc670b4001a1121b8f6a443a643e40951": "the Uniswap v4 PoolManager",
  "0x402085c248eea27d92e8b30b2c58ed07f9e20001": "the x402 Permit2 proxy",
  "0x000000000022d473030f116ddee9f6b43ac78ba3": "Permit2",
};
// Base: the same Permit2 contracts, plus the tokens people pay and swap with.
const KNOWN_BASE = {
  "0x402085c248eea27d92e8b30b2c58ed07f9e20001": "the x402 Permit2 proxy",
  "0x000000000022d473030f116ddee9f6b43ac78ba3": "Permit2",
  "0x498581ff718922c3f8e6a244956af099b2652b2b": "the Uniswap v4 PoolManager",
};
const USDC_BASE = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const WETH_BASE = "0x4200000000000000000000000000000000000006";
const POOLS_MS = 4_000; // for naming the pools a transaction traded in
const NAMES_LOOKED_UP = 6; // addresses in one transaction whose contract name is asked for
const cache = new Map();
const unnamed = new WeakSet(); // receipts with a pool that couldn't be named just now: their explanation isn't kept

export default async function handler(req, res) {
  if (!authorized(req)) return sendJson(res, 401, { error: "unauthorized" });
  const hash = String(req.query.hash ?? "").trim().toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(hash)) return sendJson(res, 400, { error: "bad_hash", message: "Pass a transaction hash: /v1/tx/0x…" });
  const asked = chainRequest(req.query);
  if (!asked) return sendJson(res, 400, badChain);
  if (!chainReady(asked.chain)) return sendJson(res, 503, chainNotReady);

  const key = asked.key(hash);
  if (cache.has(key)) return sendJson(res, 200, cache.get(key));
  try {
    const result = await checkOnChain(asked, hash, { robinhood: (h) => explainOn(h, CHAINS.robinhood), base: (h) => explainOn(h, CHAINS.base) }, {
      exists: async (h) => Boolean(await CHAINS.base.client.getTransactionReceipt({ hash: h }).catch(() => null)),
      noun: "transaction",
    });
    if (result.status === 200 && !result.unsure) {
      cache.set(key, result.body); // mined transactions never change
      if (cache.size > 2000) cache.clear();
    }
    return sendJson(res, result.status, result.body);
  } catch (e) {
    console.error(e);
    return sendJson(res, 502, { error: "upstream_error", message: "Couldn't read the chain right now. Try again." });
  }
}

async function explainOn(hash, chain) {
  const [tx, receipt] = await Promise.all([
    chain.client.getTransaction({ hash }).catch(() => null),
    chain.client.getTransactionReceipt({ hash }).catch(() => null),
  ]);
  if (!tx || !receipt) return { status: 404, body: { error: "not_found", message: `No such transaction on ${chain.name} (or it isn't mined yet).` } };
  const body = await explain(tx, receipt, chain);
  return { status: 200, body, ...(unnamed.has(receipt) ? { unsure: true } : {}) };
}

/** What the explorer knows about a transaction (the function called, why it failed, ETH moved inside it), or null:
 * without a key, on an error, or when it takes over 4 s. Base's explorer can be slow, and none of this is essential. */
const explorerSays = (path, chain) =>
  hasBlockscout() ? Promise.race([blockscout(path, {}, chain).catch(() => null), new Promise((done) => setTimeout(() => done(null), 4_000))]) : Promise.resolve(null);

const usd = (n) => (n >= 1 ? n.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 }) : n.toPrecision(2));
const fmt = (n) => {
  const x = Number(n);
  if (x === 0) return "0";
  if (x >= 1e9) return `${(x / 1e9).toFixed(2)}B`;
  if (x >= 1e6) return `${(x / 1e6).toFixed(2)}M`;
  if (x >= 1e3) return x.toLocaleString("en-US", { maximumFractionDigits: 2 });
  return x >= 1 ? x.toFixed(4).replace(/\.?0+$/, "") : x.toPrecision(3);
};

/** The two currencies of the v4 pools in these logs: Map(id -> [currency0, currency1]). A pool that can't be named is left
 * out, and its side without a transfer is then said as unknown, never as ETH. Never throws. */
async function poolCurrencies(receipt, chain) {
  const { logs, blockNumber: block } = receipt;
  const ids = [...new Set(logs.filter((l) => l.topics[0] === V4_SWAP && l.address.toLowerCase() === chain.poolManager).map((l) => l.topics[1].toLowerCase()))];
  if (!ids.length) return new Map();
  const late = new Promise((done) => setTimeout(() => done(new Map()), POOLS_MS).unref?.());
  const found = await Promise.race([v4Keys(ids, block, { deadline: Date.now() + POOLS_MS, chain }).catch(() => new Map()), late]);
  if (found.size < ids.length) unnamed.add(receipt);
  return new Map([...found].map(([id, { key }]) => [id, [key.currency0, key.currency1]]));
}

/**
 * Who made a token-for-token swap, or null: the sender when they parted with what was given or ended with what was got, else the
 * one of the two whose balance changed in that token alone. An address that gave one token and took another on the way (a pool,
 * a router's exchange) carried a step of the route: it isn't the person.
 */
function swapperOf(logs, t, poolManager, sender) {
  const net = new Map(); // address -> token -> change
  for (const l of logs) {
    if (l.topics[0] !== TRANSFER || l.topics.length !== 3) continue;
    const [token, value] = [l.address.toLowerCase(), BigInt(l.data === "0x" ? 0 : l.data)];
    for (const [a, v] of [[addr(l.topics[1]), -value], [addr(l.topics[2]), value]]) {
      const own = net.get(a) ?? new Map();
      own.set(token, (own.get(token) ?? 0n) + v);
      net.set(a, own);
    }
  }
  const most = (token, sign) =>
    [...net]
      .map(([a, own]) => ({ a, v: BigInt(sign) * (own.get(token) ?? 0n), alone: [...own.values()].filter((x) => x !== 0n).length === 1 }))
      .filter((x) => x.v > 0n && x.a !== poolManager && !isBurnAddress(x.a))
      .sort((x, y) => (y.v > x.v ? 1 : -1))[0];
  const ends = [most(t.gave.asset, -1), most(t.got.asset, 1)].filter(Boolean);
  return (ends.find((x) => x.a === sender) ?? ends.find((x) => x.alone))?.a ?? null;
}

/** Whether the sender's own transfers show both what they gave and what they got, the ETH sent along counted. Pure. */
export function bothSides(tx, logs) {
  const me = tx.from.toLowerCase();
  const net = new Map();
  for (const l of logs) {
    if (l.topics[0] !== TRANSFER || l.topics.length !== 3) continue;
    const token = l.address.toLowerCase();
    const v = BigInt(l.data === "0x" ? 0 : l.data);
    net.set(token, (net.get(token) ?? 0n) + (addr(l.topics[2]) === me ? v : 0n) - (addr(l.topics[1]) === me ? v : 0n));
  }
  const moved = [...net.values()];
  return (tx.value > 0n || moved.some((v) => v < 0n)) && moved.some((v) => v > 0n);
}

/**
 * The part of a v4 trade's token that was sold into, or bought from, pools outside Uniswap v4 in the same transaction. What the
 * trader parted with is then for all the pools together: on Base, Dec 28, 2026, a sale of 146,772 $Surplus was said to have
 * brought 0.0193 ETH, which is what the 94,114 of the v4 pool brought. The rest went into a Uniswap v3 pool.
 *
 * Null when the token touched no other pool. Else [{ address, amount, against: { asset, amount } }], largest first, and empty when
 * the pools together don't come to what the trader moved (within a tenth): part of it is then someone else's. `trades` are all
 * the v4 trades of the transaction. Pure.
 */
export function otherPools(logs, t, trades) {
  const [mine, theirs] = t.kind === "sell" ? ["gave", "got"] : ["got", "gave"];
  const token = t[mine].asset;
  if (t.kind === "swap" || t.split || t.traderAmount === null || !/^0x/.test(token)) return null;
  const pools = poolsHere(logs);
  const touched = logs.some((l) => l.address.toLowerCase() === token && l.topics[0] === TRANSFER && l.topics.length === 3 && pools.has(addr(l.topics[t.kind === "sell" ? 2 : 1])));
  if (!touched) return null;
  const rest = poolTrades(logs).filter((p) => p[mine].asset === token).map((p) => ({ address: p.pool, amount: p[mine].amount, against: p[theirs] }));
  const all = [...trades.filter((x) => x.kind === t.kind && x[mine].asset === token).map((x) => x[mine].amount), ...rest.map((p) => p.amount)].reduce((n, v) => n + v, 0n);
  if (all * 10n < t.traderAmount * 9n || t.traderAmount * 10n < all * 9n) return [];
  return rest.sort((p, q) => (q.amount > p.amount ? 1 : q.amount < p.amount ? -1 : 0));
}

/** These v4 trades (v4Trades) without a pool outside v4 as the trader: a route took the token on into it, or out of it, and the
 * trader never held it. Pure. */
export function notPools(trades, logs) {
  const pools = poolsHere(logs);
  return trades.map((t) => {
    const kept = t.kept.filter((k) => !pools.has(k.address));
    return pools.has(t.trader) ? { ...t, trader: null, traderAmount: null, kept } : { ...t, kept };
  });
}

/** The tokens these v4 trades (v4Trades) took through more than one pool: Set(address). Pure. */
export function inSeveralPools(trades) {
  const pools = new Map();
  for (const t of trades) for (const { asset } of [t.gave, t.got]) pools.set(asset, (pools.get(asset) ?? new Set()).add(t.pool));
  return new Set([...pools].filter(([, ids]) => ids.size > 1).map(([asset]) => asset));
}

async function explain(tx, receipt, chain = CHAINS.robinhood) {
  const onBase = chain === CHAINS.base;
  const known = onBase ? KNOWN_BASE : KNOWN;
  const [block, eth, seen, inside] = await Promise.all([
    chain.client.getBlock({ blockNumber: receipt.blockNumber }),
    ethUsd(),
    explorerSays(`/api/v2/transactions/${tx.hash}`, chain),
    explorerSays(`/api/v2/transactions/${tx.hash}/internal-transactions`, chain),
  ]);
  const logs = receipt.logs;
  // ETH that moved inside the transaction (a pool paying a seller, a router passing a fee on). Logs don't show it.
  const ethMoves = Array.isArray(inside?.items)
    ? inside.items
        .filter((m) => m.success !== false && BigInt(m.value ?? 0) > 0n && m.from?.hash && m.to?.hash)
        .map((m) => ({ from: m.from.hash.toLowerCase(), to: m.to.hash.toLowerCase(), eth: Number(formatEther(BigInt(m.value))) }))
    : null;
  const ethReceivedBy = (who) => (ethMoves ? ethMoves.filter((m) => m.to === who).reduce((sum, m) => sum + m.eth, 0) : null);
  const control = controlEvents(logs);

  // The two currencies of the Uniswap v4 pools traded in. A token that goes from one v4 pool straight into the next has no
  // Transfer event, and without the pool's own key it was taken for ETH: 670,272 HOOKR read as $1 billion.
  // On Base only when the sender's own token moves don't already say what was swapped (the "Base swaps" lines below): until
  // Dec 28, 2026 it wasn't asked there at all, and a token passed on that way was still taken for ETH.
  const pools = onBase && bothSides(tx, logs) ? null : await poolCurrencies(receipt, chain);

  // Token metadata for every token that moved, and for those that only passed from pool to pool.
  const tokens = [
    ...new Set([
      ...[...(pools?.values() ?? [])].flat().filter((a) => !/^0x0{40}$/.test(a)),
      ...logs.filter((l) => l.topics[0] === TRANSFER && l.topics.length === 3).map((l) => l.address.toLowerCase()),
      ...control.filter((e) => e.type === "approve").map((e) => e.token),
    ]),
  ];
  const meta = Object.fromEntries(await Promise.all(tokens.map(async (t) => [t, await tokenMeta(t, chain)])));
  const sym = (t) => (meta[t]?.symbol ? `$${meta[t].symbol}` : short(t));

  // Curves in this tx: the token whose transfers touch the curve address.
  const launches = onBase ? [] : logs.map(readLaunch).filter(Boolean);
  const curveToken = new Map(launches.filter((l) => l.curve).map((l) => [l.curve, l.token]));
  for (const l of logs) {
    if (l.topics[0] !== TRANSFER || l.topics.length !== 3) continue;
    for (const side of [addr(l.topics[1]), addr(l.topics[2])]) {
      if (logs.some((x) => x.address.toLowerCase() === side && (x.topics[0] === BUY || x.topics[0] === SELL)) && !curveToken.has(side)) {
        curveToken.set(side, l.address.toLowerCase());
      }
    }
  }
  // Contracts we don't already know get their verified name ("PoolManager"), so the summary reads better than a
  // row of short addresses. Only a few are looked up, and a failed lookup just leaves the short address.
  const unknown = new Set();
  const consider = (a) => {
    const k = a?.toLowerCase();
    if (k && !known[k] && !curveToken.has(k) && k !== tx.from.toLowerCase() && !/^0x0{40}$/.test(k)) unknown.add(k);
  };
  consider(tx.to);
  for (const l of logs) if (l.topics[0] === TRANSFER && l.topics.length === 3) for (const side of [addr(l.topics[1]), addr(l.topics[2])]) consider(side);
  const lookedUp = [...unknown].slice(0, NAMES_LOOKED_UP);
  // Base's Blockscout can take seconds to name a contract; there a name that takes over 5 s is left out.
  const nameOf = (a) => (onBase ? Promise.race([contractName(a, chain), new Promise((r) => setTimeout(() => r(null), 5_000))]) : contractName(a, chain));
  const named = new Map((await Promise.all(lookedUp.map(async (a) => [a, await nameOf(a)]))).filter(([, n]) => n));

  const label = (a) => {
    const k = a.toLowerCase();
    if (known[k]) return known[k];
    if (curveToken.has(k)) return `the ${sym(curveToken.get(k))} bonding curve`;
    if (named.has(k)) return `${named.get(k)} (${short(k)})`;
    return short(k);
  };

  const actions = [];
  if (launches.length) await loadPonsSenders();
  for (const l of launches) {
    const token = l.token;
    const m = meta[token] ?? (await tokenMeta(token, chain));
    // Through Pons's Launch API, Pons's wallet sends it for the creator the launch registers.
    const viaApi = l.version === 3 && PONS_SENDERS.has(l.creator) ? (logs.filter((x) => hooksOf(logs).has(x.address.toLowerCase())).map((x) => registeredCreator(x, token)).find(Boolean) ?? null) : null;
    const wallet = l.version === 3 ? relayedFor(logs, l.creator) : null;
    // Where the logs don't name the wallet: Pons's API on the first launchpad, and the shared launcher.
    const asked = !viaApi && launchesForOthers(l.creator) ? ((await launchedFor(l).catch(() => null))?.creator ?? null) : null;
    // Who it was for can't be read: said as the launcher's, not as a creator's.
    const unread = !viaApi && !asked && launchesForOthers(l.creator);
    const creator = unread ? null : (viaApi ?? wallet ?? asked ?? l.creator);
    const byPons = PONS_SENDERS.has(l.creator);
    const launcher = unread ? (byPons ? "Pons's Launch API" : "A shared launcher contract") : creator === tx.to?.toLowerCase() ? `${label(tx.from)} (through a launcher contract)` : label(creator);
    actions.push({ type: "launch", text: `${launcher} launched $${m.symbol ?? "?"}${m.name && m.name !== m.symbol ? ` (${m.name})` : ""} on the Robinhood Chain launchpad${viaApi || (asked && byPons) ? ", through its Launch API" : wallet ? ", through a launch relay" : asked ? ", through a shared launcher contract" : ""}.`, token, details: { creator: creator === tx.to?.toLowerCase() ? tx.from.toLowerCase() : creator, launchpad: "Robinhood Chain launchpad" } });
  }
  if (onBase) {
    for (const token of tokens) {
      const launch = baseLaunchFromLogs(token, logs);
      if (!launch) continue;
      const m = meta[token];
      actions.push({ type: "launch", text: `${label(launch.creator)} launched $${m?.symbol ?? "?"}${m?.name && m.name !== m.symbol ? ` (${m.name})` : ""} on ${launch.launchpad}.`, token, details: { creator: launch.creator, launchpad: launch.launchpad } });
    }
  }
  // What each curve sells for: ETH, USDG or another token, whose amounts aren't in ETH's units.
  const sold = [...new Set(logs.filter((l) => l.topics[0] === BUY || l.topics[0] === SELL).map((l) => curveToken.get(l.address.toLowerCase())).filter(Boolean))];
  const paidIn = new Map(
    await Promise.all(
      sold.map(async (token) => {
        const quote = launches.find((l) => l.token === token)?.quote ?? (await curveQuote(token));
        if (!quote || QUOTES[quote]?.symbol === "ETH") return [token, { asset: "eth", symbol: "ETH", decimals: 18, usd: eth }];
        const known_ = QUOTES[quote];
        const m = known_ ?? (await tokenMeta(quote, chain));
        return [token, { asset: quote, symbol: m.symbol ?? short(quote), decimals: m.decimals, usd: !known_ ? null : known_.dollars ? 1 : eth }];
      }),
    ),
  );
  for (const l of logs) {
    const curve = l.address.toLowerCase();
    if (l.topics[0] !== BUY && l.topics[0] !== SELL) continue;
    const token = curveToken.get(curve);
    const d = meta[token]?.decimals ?? 18;
    const w = words(l.data);
    const who = label(addr(l.topics[2]));
    const q = paidIn.get(token) ?? { asset: "eth", symbol: "ETH", decimals: 18, usd: eth };
    const paid = formatUnits(l.topics[0] === BUY ? w[0] : w[1], q.decimals);
    const paidUsd = q.usd === null ? null : Number(paid) * q.usd;
    const price = `${fmt(paid)} ${q.symbol}${paidUsd === null || q.symbol === "USDG" ? "" : ` (~$${usd(paidUsd)})`}`;
    if (l.topics[0] === BUY) {
      actions.push({
        type: "buy",
        text: `${who} bought ${fmt(formatUnits(w[1], d))} ${token ? sym(token) : "tokens"} for ${price}.`,
        token,
        details: {
          venue: "curve",
          trader: addr(l.topics[2]),
          gave: { asset: q.asset, symbol: q.symbol, amount: Number(paid), usd: paidUsd },
          got: { asset: token ?? null, symbol: meta[token]?.symbol ?? null, amount: Number(formatUnits(w[1], d)), usd: null },
        },
      });
    } else {
      actions.push({
        type: "sell",
        text: `${who} sold ${fmt(formatUnits(w[0], d))} ${token ? sym(token) : "tokens"} for ${price}.`,
        token,
        details: {
          venue: "curve",
          trader: addr(l.topics[2]),
          gave: { asset: token ?? null, symbol: meta[token]?.symbol ?? null, amount: Number(formatUnits(w[0], d)), usd: null },
          got: { asset: q.asset, symbol: q.symbol, amount: Number(paid), usd: paidUsd },
        },
      });
    }
  }
  // Plain transfers that aren't part of a curve trade or a mint/burn.
  const transfers = [];
  for (const l of logs) {
    if (l.topics[0] !== TRANSFER || l.topics.length !== 3) continue;
    const token = l.address.toLowerCase();
    const from = addr(l.topics[1]);
    const to = addr(l.topics[2]);
    const amount = formatUnits(BigInt(l.data), meta[token]?.decimals ?? 18);
    transfers.push({ token, symbol: meta[token]?.symbol ?? null, from, to, amount });
    if (curveToken.has(from) || curveToken.has(to)) continue;
    // Tokens made (from the zero address) or destroyed (to the zero or the dead address) are a change in supply,
    // said further down.
    if (isBurnAddress(from) || isBurnAddress(to)) continue;
    const usdNote = token === USDG || (onBase && token === USDC_BASE) ? ` (~$${usd(Number(amount))})` : "";
    actions.push({ type: "transfer", text: `${label(from)} sent ${fmt(amount)} ${sym(token)}${usdNote} to ${label(to)}.`, token, details: { from, to, symbol: meta[token]?.symbol ?? null, amount: Number(amount) } });
  }
  // Base launches: the launch hands its supply to pools, vaults and airdrops in a row of transfers. Said as one line:
  // where the supply ended up, with shares, and what anyone else (a creator's buy) got.
  const launched = new Set(actions.filter((a) => a.type === "launch").map((a) => a.token));
  if (onBase && launched.size) {
    for (const token of launched) {
      const d = meta[token]?.decimals ?? 18;
      const ended = new Map();
      let minted = 0n;
      const passedOn = new Set(); // contracts that handed the supply on (a locker may keep a speck)
      for (const l of logs) {
        if (l.topics[0] !== TRANSFER || l.topics.length !== 3 || l.address.toLowerCase() !== token) continue;
        const [from, to, v] = [addr(l.topics[1]), addr(l.topics[2]), BigInt(l.data)];
        if (/^0x0{40}$/.test(from)) minted += v;
        else {
          ended.set(from, (ended.get(from) ?? 0n) - v);
          passedOn.add(from);
        }
        ended.set(to, (ended.get(to) ?? 0n) + v);
      }
      // Shares of at least 0.01% are where the supply went; smaller amounts are buys made in the launch itself.
      const big = (v) => minted > 0n && v * 10_000n >= minted;
      const parts = [...ended].filter(([, v]) => v > 0n && big(v)).sort((a, b) => (b[1] > a[1] ? 1 : -1));
      const buys = [...ended].filter(([a, v]) => v > 0n && !big(v) && !passedOn.has(a) && !/^0x0{40}$/.test(a));
      const share = (v) => (minted > 0n ? `${(Number((v * 10_000n) / minted) / 100).toFixed(2).replace(/\.?0+$/, "")}%` : `${fmt(formatUnits(v, d))} ${sym(token)}`);
      const listed = parts.slice(0, 5).map(([a, v]) => `${label(a)} (${share(v)})`);
      if (listed.length) actions.push({ type: "supply", text: `Its supply went to ${listed.join(", ")}.`, token });
      for (const [a, v] of buys.slice(0, 5)) actions.push({ type: "buy", text: `${label(a)} got ${fmt(formatUnits(v, d))} ${sym(token)} in the launch transaction (a first buy).`, token });
    }
    // The hops that did it, and the WETH dust of a creator's first buy, stay in `transfers` only.
    for (let i = actions.length - 1; i >= 0; i--) {
      const a = actions[i];
      if (a.type === "transfer" && (launched.has(a.token) || a.token === WETH_BASE)) actions.splice(i, 1);
    }
  }

  // Base swaps: what the sender gave and got back across all its token moves, said as one line. The pool and router
  // hops in between are left out of the summary (they stay in `transfers`).
  let swapped = false;
  if (onBase) {
    const me = tx.from.toLowerCase();
    const net = new Map();
    for (const t of transfers) {
      const v = parseUnitsSafe(t.amount, meta[t.token]?.decimals ?? 18);
      if (t.from === me) net.set(t.token, (net.get(t.token) ?? 0n) - v);
      if (t.to === me) net.set(t.token, (net.get(t.token) ?? 0n) + v);
    }
    // ETH paid in with the transaction counts as given, as WETH would.
    const gave = [...net].filter(([, v]) => v < 0n);
    const got = [...net].filter(([, v]) => v > 0n);
    if (tx.value > 0n) gave.push(["eth", -tx.value]);
    const amountOf = ([t, v]) => {
      const n = v < 0n ? -v : v;
      if (t === "eth") return `${fmt(formatEther(n))} ETH`;
      const text = `${fmt(formatUnits(n, meta[t]?.decimals ?? 18))} ${sym(t)}`;
      return t === USDC_BASE ? `${text} (~$${usd(Number(formatUnits(n, 6)))})` : t === WETH_BASE ? `${text} (~$${usd(Number(formatEther(n)) * eth)})` : text;
    };
    if (gave.length && got.length && !actions.some((a) => a.type === "launch")) {
      for (let i = actions.length - 1; i >= 0; i--) if (actions[i].type === "transfer") actions.splice(i, 1);
      const part = ([t, v]) => {
        const size = v < 0n ? -v : v;
        if (t === "eth") return { asset: "eth", symbol: "ETH", amount: Number(formatEther(size)), usd: Number(formatEther(size)) * eth };
        const amount = Number(formatUnits(size, meta[t]?.decimals ?? 18));
        return { asset: t, symbol: meta[t]?.symbol ?? null, amount, usd: t === USDC_BASE ? amount : t === WETH_BASE ? amount * eth : null };
      };
      actions.push({
        type: "swap",
        text: `${label(me)} swapped ${gave.map(amountOf).join(" and ")} for ${got.map(amountOf).join(" and ")}.`,
        token: got[0][0],
        details: { trader: me, gave: gave.map(part), got: got.map(part) },
      });
      swapped = true;
    }
  }
  // Trades in Uniswap v4 pools, read from the pool manager's own events: what was bought or sold, for how much and
  // by whom. Robinhood Chain's graduated tokens trade there, and so does a Base swap the lines above couldn't sum up
  // (a sale for ETH, or a trade filled for someone else).
  const sender = tx.from.toLowerCase();
  const stable = onBase ? USDC_BASE : USDG;
  const wrapped = onBase ? WETH_BASE : WETH;
  const sideAmount = (s) => Number(s.asset === "eth" ? formatEther(s.amount) : formatUnits(s.amount, meta[s.asset]?.decimals ?? 18));
  const sideUsd = (s) => (s.asset === "eth" || s.asset === wrapped ? sideAmount(s) * eth : s.asset === stable ? sideAmount(s) : null);
  const sideText = (s) => `${fmt(sideAmount(s))} ${s.asset === "eth" ? "ETH" : s.asset === "unknown" ? "of another asset" : sym(s.asset)}${sideUsd(s) === null ? "" : ` (~$${usd(sideUsd(s))})`}`;
  const sideOut = (s) => ({ asset: s.asset, symbol: s.asset === "eth" ? "ETH" : (meta[s.asset]?.symbol ?? null), amount: sideAmount(s), usd: sideUsd(s) });
  const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
  // A Pons V3 launch passes the whole supply through the launchpad's contracts into its pool, and buys for the creator there:
  // said as the pool opening and that first buy, not as the hops (they stay in `transfers`).
  for (const l of launches.filter((x) => x.version === 3)) {
    const own = (a) => PLUMBING_V3.has(a) || a === chain.poolManager;
    for (let i = actions.length - 1; i >= 0; i--) {
      const a = actions[i];
      if (a.type === "transfer" && a.token === l.token && (own(a.details.from) || own(a.details.to))) actions.splice(i, 1);
    }
    actions.push({ type: "supply", text: `It opened in its own Uniswap v4 pool, with no bonding curve.`, token: l.token });
    for (const t of v4Trades(logs, chain.poolManager, wrapped, { skip: PLUMBING_V3, pools })) {
      if (t.kind === "sell" || t.got.asset !== l.token || !t.trader) continue;
      actions.push({
        type: "buy",
        text: `${cap(label(t.trader))} got ${sideText(t.got)} for ${sideText(t.gave)} in the launch transaction (a first buy).`,
        token: l.token,
        details: { venue: "uniswap-v4", pool: t.pool, trader: t.trader, gave: sideOut(t.gave), got: sideOut(t.got) },
      });
    }
  }
  let pooledBuy = false;
  if (!swapped && !actions.some((a) => a.type === "launch")) {
    const tradedTokens = new Set();
    let sentSaid = false; // a grouped buy names who sent the transaction once
    const trades = notPools(v4Trades(logs, chain.poolManager, wrapped, { pools }), logs).flatMap((x) => perWallet(x, logs, chain.poolManager));
    const several = inSeveralPools(trades);
    const restSaid = new Set(); // the part traded outside v4 is said once, however many v4 pools there were
    for (const t of trades) {
      if (t.rest) {
        const [what, forWhat] = t.kind === "buy" ? [t.got, t.gave] : [t.gave, t.got];
        actions.push({ type: t.kind, text: `${cap(sideText(what))} more ${t.kind === "buy" ? "was bought" : "was sold"} for ${sideText(forWhat)} in the same pool, by a wallet this transaction doesn't show.`, token: what.asset, details: { venue: "uniswap-v4", pool: t.pool, trader: null, sentBy: sender, gave: sideOut(t.gave), got: sideOut(t.got) } });
        continue;
      }
      const who = (t.kind === "swap" && !t.split ? swapperOf(logs, t, chain.poolManager, sender) : t.trader) ?? sender;
      const [first, second] = t.kind === "buy" ? [t.got, t.gave] : [t.gave, t.got];
      const token = first.asset === "eth" || first.asset === "unknown" ? null : first.asset;
      const details = { venue: "uniswap-v4", pool: t.pool, trader: who, sentBy: sender, gave: sideOut(t.gave), got: sideOut(t.got) };
      // Said from the trader's side: what they ended up with, or parted with. The pool's own figure follows when it differs.
      // Not for a token that went through several pools, in v4 or outside it: what they parted with is then the sum of them.
      const differs = t.kind !== "swap" && token && t.traderAmount !== null && t.traderAmount !== first.amount;
      const rest = differs ? otherPools(logs, t, trades) : null;
      const theirs = differs && !several.has(token) && !rest ? { asset: token, amount: t.traderAmount } : first;
      if (theirs !== first) {
        details.poolAmount = sideAmount(first);
        details[t.kind === "buy" ? "got" : "gave"] = sideOut(theirs);
      }
      let text = `${cap(label(who))} ${t.kind === "buy" ? "bought" : t.kind === "sell" ? "sold" : "swapped"} ${sideText(theirs)} for ${sideText(second)} in a Uniswap v4 pool.`;
      if (theirs !== first) text += t.kind === "buy" ? ` The pool paid out ${sideText(first)}.` : ` ${cap(sideText(first))} of it reached the pool.`;
      const more = rest && !restSaid.has(`${t.kind} ${token}`);
      if (more) restSaid.add(`${t.kind} ${token}`);
      if (more && !rest.length && t.traderAmount > first.amount) {
        // Pools we can't read took the rest: only the total is known.
        const total = { asset: token, amount: t.traderAmount };
        details.traderTotal = sideAmount(total);
        text += ` In the whole transaction ${label(who)} ${t.kind === "buy" ? "got" : "parted with"} ${sideText(total)}.`;
      }
      if (more && rest.length) {
        details.otherPools = rest.map((p) => ({ address: p.address, amount: sideAmount({ asset: token, amount: p.amount }), against: sideOut(p.against) }));
        const [most, ...others] = rest;
        const at = label(most.address);
        text += ` Another ${sideText({ asset: token, amount: most.amount })} was ${t.kind === "buy" ? "bought" : "sold"} for ${sideText(most.against)} in ${/^0x/.test(at) ? `another pool (${at})` : at}${others.length ? `, and more in ${others.length} other pool${others.length > 1 ? "s" : ""}` : ""}.`;
      }
      if (who !== sender && !sentSaid) text += ` The transaction was sent by ${label(sender)}.`;
      sentSaid ||= who !== sender;
      if (t.kind === "buy" && who === sender && tx.value > 0n) {
        pooledBuy = true;
        details.ethSentWithTransaction = Number(formatEther(tx.value));
        // What was sent and what reached the pool differ by whatever a router or a hook took on the way in.
        if (tx.value > t.gave.amount) text += ` ${fmt(formatEther(tx.value))} ETH was sent with the transaction and ${fmt(formatEther(t.gave.amount))} ETH reached the pool.`;
      }
      if (t.kind === "sell") {
        const received = ethReceivedBy(who);
        if (received) {
          details.ethReceived = received;
          text += ` ${fmt(received)} ETH reached ${label(who)}.`;
        }
      }
      if (t.kept.length && token) {
        details.kept = t.kept.map((k) => ({ address: k.address, amount: Number(formatUnits(k.amount, meta[token]?.decimals ?? 18)) }));
        for (const k of details.kept) text += ` ${cap(label(k.address))} kept ${fmt(k.amount)} ${sym(token)} of it.`;
      }
      actions.push({ type: t.kind, text, token, details });
      for (const s of [t.gave, t.got]) if (s.asset !== "eth" && s.asset !== "unknown") tradedTokens.add(s.asset);
    }
    // The hops that carried a trade stay in `transfers` only.
    for (let i = actions.length - 1; i >= 0; i--) if (actions[i].type === "transfer" && tradedTokens.has(actions[i].token)) actions.splice(i, 1);
  }

  // Router trades: the sender pays ETH to a router, the router buys on the curve and forwards the tokens back.
  // Say it the way a person would: "<sender> bought … via a router".
  const router = tx.to?.toLowerCase();
  const routed = actions.filter((a) => (a.type === "buy" || a.type === "sell") && router && a.text.startsWith(`${label(router)} `));
  let routedTrade = false;
  for (const a of routed) {
    // The sender is then the one who traded: that they sent it needn't be said again.
    a.text = a.text.replace(`${label(router)} `, `${label(sender)} `).replace(` The transaction was sent by ${label(sender)}.`, "").replace(/\.$/, " via a router.");
    routedTrade = true;
  }
  if (routedTrade) {
    for (let i = actions.length - 1; i >= 0; i--) {
      const a = actions[i];
      if (a.type === "transfer" && (a.text.startsWith(`${label(router)} sent`) && a.text.endsWith(`to ${label(sender)}.`))) actions.splice(i, 1);
    }
  }

  // Tokens made and destroyed. A launch mints its own supply, which the launch line already says.
  const failed = receipt.status !== "success";
  const flags = [];
  const flag = (code, severity, text) => flags.push({ code, severity, text, evidence: [tx.hash] });
  const supply = mintsAndBurns(logs, new Set(actions.filter((a) => a.type === "launch").map((a) => a.token)));
  const supplyTokens = [...new Set([...supply.minted, ...supply.burned].map((r) => r.token))].slice(0, 4);
  const supplies = new Map(
    await Promise.all(supplyTokens.map(async (t) => [t, await chain.client.readContract({ address: t, abi: erc20, functionName: "totalSupply" }).catch(() => null)])),
  );
  const shareOf = (token, amount) => (supplies.get(token) ? Number((amount * 1_000_000n) / supplies.get(token)) / 10_000 : null);
  const shareText = (p) => (p === null ? "" : ` (${p >= 0.01 ? p.toFixed(2).replace(/\.?0+$/, "") : "under 0.01"}% of today's supply)`);
  for (const m of supply.minted.slice(0, 5)) {
    const amount = Number(formatUnits(m.amount, meta[m.token]?.decimals ?? 18));
    const percent = shareOf(m.token, m.amount);
    actions.push({ type: "mint", text: `${fmt(amount)} new ${sym(m.token)} ${amount === 1 ? "was" : "were"} created and sent to ${label(m.wallet)}${shareText(percent)}.`, token: m.token, details: { to: m.wallet, amount, percentOfSupply: percent } });
    flag("tokens_minted", percent !== null && percent >= 5 ? "warn" : "info", `New ${sym(m.token)} were created in this transaction${shareText(percent)}`);
  }
  for (const b of supply.burned.slice(0, 5)) {
    const amount = Number(formatUnits(b.amount, meta[b.token]?.decimals ?? 18));
    const percent = shareOf(b.token, b.amount);
    actions.push({ type: "burn", text: `${cap(label(b.wallet))} burned ${fmt(amount)} ${sym(b.token)}${shareText(percent)}.`, token: b.token, details: { from: b.wallet, amount, percentOfSupply: percent } });
    flag("tokens_burned", "info", `${sym(b.token)} were burned in this transaction${shareText(percent)}`);
  }

  // Who may do what, changed in this transaction. A permission that was used up by a move in the same transaction
  // is the move's own plumbing and is left out, unless it is for any amount.
  const thing = (a) => (meta[a]?.symbol ? `the ${sym(a)} token` : label(a));
  for (const e of control.slice(0, 8)) {
    if (e.type === "approve") {
      if (!e.unlimited && transfers.some((t) => t.token === e.token && t.from === e.owner)) continue;
      const amount = e.unlimited ? null : Number(formatUnits(e.amount, meta[e.token]?.decimals ?? 18));
      const text = e.unlimited
        ? `${cap(label(e.owner))} let ${label(e.spender)} spend any amount of their ${sym(e.token)}.`
        : e.amount === 0n
          ? `${cap(label(e.owner))} took back ${label(e.spender)}'s permission to spend their ${sym(e.token)}.`
          : `${cap(label(e.owner))} let ${label(e.spender)} spend up to ${fmt(amount)} ${sym(e.token)}.`;
      actions.push({ type: "approve", text, token: e.token, details: { owner: e.owner, spender: e.spender, amount, unlimited: e.unlimited } });
      if (e.unlimited) flag("unlimited_approval", "info", `${label(e.owner)} gave ${label(e.spender)} permission to spend any amount of ${sym(e.token)}`);
    } else if (e.type === "ownership") {
      const text = e.renounced
        ? `Ownership of ${thing(e.contract)} was given up: its owner-only functions can't be called any more.`
        : isBurnAddress(e.from)
          ? `${cap(label(e.to))} was made the owner of ${thing(e.contract)}.`
          : `Ownership of ${thing(e.contract)} moved from ${label(e.from)} to ${label(e.to)}.`;
      actions.push({ type: "ownership", text, details: { contract: e.contract, from: e.from, to: e.to, renounced: e.renounced } });
      flag(e.renounced ? "ownership_renounced" : "ownership_moved", e.renounced ? "good" : "info", e.renounced ? `Ownership of ${thing(e.contract)} was given up` : `${thing(e.contract)} has a new owner, ${label(e.to)}`);
    } else if (e.type === "paused" || e.type === "unpaused") {
      actions.push({ type: e.type, text: `${thing(e.contract)[0].toUpperCase()}${thing(e.contract).slice(1)} was ${e.type}.`, details: { contract: e.contract } });
      flag(e.type === "paused" ? "contract_paused" : "contract_unpaused", e.type === "paused" ? "warn" : "info", `${thing(e.contract)} was ${e.type}`);
    } else if (e.type === "upgraded") {
      actions.push({ type: "upgrade", text: `${thing(e.contract)[0].toUpperCase()}${thing(e.contract).slice(1)} was pointed at new code (${short(e.implementation)}).`, details: { contract: e.contract, implementation: e.implementation } });
      flag("code_changed", "warn", `The code behind ${thing(e.contract)} was replaced`);
    } else if (e.type === "role") {
      actions.push({ type: "role", text: `${cap(label(e.account))} was given a role on ${thing(e.contract)}.`, details: { contract: e.contract, account: e.account, role: e.role } });
      flag("role_granted", "info", `${label(e.account)} was given a role on ${thing(e.contract)}`);
    }
  }

  // The function that was called: the explorer's reading when the contract's code is published, else a common name.
  const method = methodOf(tx.input, seen?.decoded_input?.method_call ?? null);
  const called = method?.name ? `${method.name}()` : null;
  if (tx.value > 0n && !routedTrade && !swapped && !pooledBuy) {
    actions.unshift({
      type: "eth",
      text: `${label(tx.from)} sent ${fmt(formatEther(tx.value))} ETH (~$${usd(Number(formatEther(tx.value)) * eth)}) to ${tx.to ? label(tx.to) : "a new contract"}.`,
      details: { from: sender, to: tx.to?.toLowerCase() ?? null, eth: Number(formatEther(tx.value)) },
    });
  }
  if (!actions.length) {
    actions.push({
      type: "call",
      text: `${label(tx.from)} called ${called ? `${called} on ` : ""}${tx.to ? label(tx.to) : "a new contract"} with no token or ETH movement.`,
      details: { method: method?.name ?? null },
    });
  }
  if (method?.changesSettings && !failed && tx.to) {
    flag("settings_call", "info", `This transaction called ${called} on ${thing(tx.to.toLowerCase())}, a function that changes how a contract behaves or who controls it`);
  }

  // On Base the fee also covers posting the transaction to Ethereum (l1Fee).
  const feeWei = receipt.gasUsed * (receipt.effectiveGasPrice ?? 0n) + (receipt.l1Fee ?? 0n);
  // Keep the summary readable: many buys of one token in a single tx (a bundled launch) become one line.
  const lines = [];
  const buysByToken = new Map();
  for (const a of actions) if (a.type === "buy" && a.token && a.details?.venue === "curve") buysByToken.set(a.token, [...(buysByToken.get(a.token) ?? []), a]);
  const bundled = new Set([...buysByToken].filter(([, list]) => list.length > 3).map(([t]) => t));
  for (const a of actions) {
    if (a.type === "buy" && a.details?.venue === "curve" && bundled.has(a.token)) {
      if (a !== buysByToken.get(a.token)[0]) continue;
      const list = buysByToken.get(a.token);
      const ethTotal = logs
        .filter((l) => (l.topics[0] === BUY) && curveToken.get(l.address.toLowerCase()) === a.token)
        .reduce((sum, l) => sum + words(l.data)[0], 0n);
      lines.push(`${list.length} wallets bought ${sym(a.token)} in this same transaction for ${fmt(formatEther(ethTotal))} ETH in total (~$${usd(Number(formatEther(ethTotal)) * eth)}), a bundled buy.`);
      continue;
    }
    if (a.type === "transfer" && bundled.has(a.token)) continue;
    lines.push(a.text);
  }
  if (bundled.size) flag("bundled_buy", "warn", "Several wallets bought the same token in this one transaction, which one sender arranged");
  if (actions.some((a) => a.type === "launch")) flag("token_launch", "info", "A token was launched in this transaction");
  // Why it failed, when the explorer could tell.
  const reverted = failed ? (typeof seen?.revert_reason === "string" ? seen.revert_reason : (seen?.revert_reason?.raw ?? seen?.revert_reason?.method_call ?? null)) : null;
  const revertReason = reverted ? String(reverted).slice(0, 200) : null;
  if (failed) flag("failed", "info", `This transaction failed${revertReason ? ` with "${revertReason}"` : ""} and changed nothing`);
  const summary = failed ? `This transaction failed and changed nothing${revertReason ? ` (it said: "${revertReason}")` : ""}. ${actions[0].text}` : lines.join(" ");
  return {
    hash: tx.hash,
    chain: chain.name,
    status: failed ? "failed" : "success",
    summary,
    flags,
    method: method && { name: method.name, signature: method.signature && method.signature.slice(0, 300), selector: method.selector, source: method.source },
    ...(failed ? { revertReason } : {}),
    actions,
    from: tx.from.toLowerCase(),
    to: tx.to?.toLowerCase() ?? null,
    valueEth: Number(formatEther(tx.value)),
    feeEth: Number(formatEther(feeWei)),
    feeUsd: Number(formatEther(feeWei)) * eth,
    time: new Date(Number(block.timestamp) * 1000).toISOString(),
    block: Number(receipt.blockNumber),
    transfers,
    // ETH moved inside the transaction, from the explorer; null when it couldn't be read.
    ethMoves: ethMoves && ethMoves.slice(0, 20),
    contracts: [...named].map(([address, name]) => ({ address, name })),
    explorer: `${chain.explorer}/tx/${tx.hash}`,
  };
}
