// Smart Money: trades in the pools that hold their own tokens, which is every exchange on Robinhood Chain but Uniswap v4
// and the launchpad's curves. Works on a transaction's logs alone, without the network (files starting with "_" aren't
// routes).
//
// Most exchanges here are copies of Uniswap v2 or v3 and announce a trade with the same event, so they are found by the
// event, whoever runs them. Measured Dec 27, 2026: Uniswap v2 and v3, Ramses v2 and v3, Aero, Up, Nami, Alandale, Topaz,
// SushiSwap, Giga and several without a name. Metric has an event of its own, without the amounts as plain numbers.
//
// Anyone can deploy a contract that announces trades that never happened. So an event alone counts for nothing: the pool
// must have received and paid out what it says, by the tokens' own Transfer events in the same transaction. Those also
// say which two tokens it trades, so no pool has to be asked. For Metric they give the amounts too.

import { addr, TRANSFER, words } from "./_lib.js";

/** Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160, uint128, int24) */
export const V3_SWAP = "0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67";
/** The same with two uint128 more: PancakeSwap v3 and its copies. */
export const PANCAKE_SWAP = "0x19b47279256b2a23a1665c810c8d55a1758940ee09377d4f8d26497a3577dc83";
/** Swap(address indexed sender, uint256 amount0In, uint256 amount1In, uint256 amount0Out, uint256 amount1Out, address indexed to) */
export const V2_SWAP = "0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822";
/** Swap(address indexed sender, address indexed to, uint256 amount0In, uint256 amount1In, uint256 amount0Out, uint256 amount1Out) */
export const AERO_SWAP = "0xb3e2773606abfd36b5bd91394b3a54d1398336c65005baf7bf7a05efeffaf75b";
/** Metric's event for a trade: no amounts we can read, so its pool's transfers say them. */
export const METRIC_SWAP = "0xcad09799f755048f0fd388c6b2fcc8e0cebefd15756c6903522cc2a95f661f70";
export const POOL_SWAPS = [V3_SWAP, PANCAKE_SWAP, V2_SWAP, AERO_SWAP, METRIC_SWAP];

/** The exchanges read this way, as DexScreener names them (its dexId, and its version label when it has one). */
export const READ_EXCHANGES = new Set([
  "uniswap v2", "uniswap v3", "ramses v2", "ramses v3", "aero", "up v3", "nami", "alandale", "topaz", "sushiswap v3", "giga v3", "goo-exchange", "metric",
]);

const VENUE = { [V3_SWAP]: "v3", [PANCAKE_SWAP]: "v3", [V2_SWAP]: "v2", [AERO_SWAP]: "v2", [METRIC_SWAP]: "metric" };
const low = (a) => String(a ?? "").toLowerCase();
const abs = (n) => (n < 0n ? -n : n);

/** What an event says went into the pool of its two tokens: [amount0, amount1], negative for what it paid out. Null for
 * one that says no amounts. */
export function amountsOf(topic, data) {
  if (topic === METRIC_SWAP) return null;
  const w = words(data);
  if (topic === V3_SWAP || topic === PANCAKE_SWAP) return [BigInt.asIntN(256, w[0] ?? 0n), BigInt.asIntN(256, w[1] ?? 0n)];
  return [(w[0] ?? 0n) - (w[2] ?? 0n), (w[1] ?? 0n) - (w[3] ?? 0n)];
}

/** The pools that announced a trade in these logs, true or not: never a trader. */
export const poolsHere = (logs) => new Set(logs.filter((l) => POOL_SWAPS.includes(l.topics?.[0])).map((l) => low(l.address)));

/**
 * The trades in these pools, one per pool: [{ venue, pool, index, gave: { asset, amount }, got: { asset, amount } }], `gave`
 * being what went into the pool. A pool whose transfers don't bear out its event, or fit two pairs of tokens, is left out.
 */
export function poolTrades(logs) {
  const pools = new Map();
  for (const l of logs) {
    const topic = l.topics?.[0];
    if (!POOL_SWAPS.includes(topic)) continue;
    const pool = low(l.address);
    const p = pools.get(pool) ?? { pool, venue: VENUE[topic], index: Number(l.logIndex), said: topic === METRIC_SWAP ? null : [0n, 0n], moved: new Map() };
    const amounts = amountsOf(topic, l.data);
    if (amounts && p.said) p.said = [p.said[0] + amounts[0], p.said[1] + amounts[1]];
    pools.set(pool, p);
  }
  if (!pools.size) return [];
  for (const l of logs) {
    if (l.topics?.[0] !== TRANSFER || l.topics.length !== 3) continue;
    const [from, to] = [addr(l.topics[1]), addr(l.topics[2])];
    if (from === to) continue;
    const value = BigInt(l.data === "0x" ? 0 : l.data);
    const token = low(l.address);
    for (const [who, way] of [[from, "out"], [to, "in"]]) {
      const p = pools.get(who);
      if (!p || token === who) continue; // the pool's own shares, made or burned with its liquidity
      const m = p.moved.get(token) ?? { in: 0n, out: 0n };
      m[way] += value;
      p.moved.set(token, m);
    }
  }
  return [...pools.values()].flatMap((p) => {
    const sides = p.said ? bornOut(p.said, p.moved) : byTransfers(p.moved);
    return sides ? [{ venue: p.venue, pool: p.pool, index: p.index, ...sides }] : [];
  });
}

/** The two tokens whose transfers fit what the events said. A pool's token0 is the one with the lower address. */
function bornOut([a0, a1], moved) {
  if (a0 === 0n || a1 === 0n || a0 > 0n === a1 > 0n) return null; // nothing went one way and came back the other
  const tokens = [...moved.keys()].sort();
  const fits = (exact) => {
    const ok = (t, a) => {
      const m = moved.get(t)[a > 0n ? "in" : "out"];
      return exact ? m === abs(a) : m >= abs(a);
    };
    return tokens.flatMap((x, i) => tokens.slice(i + 1).filter((y) => ok(x, a0) && ok(y, a1)).map((y) => [x, y]));
  };
  // Exactly the amounts first; more than them when the pool also took or paid something else, such as a fee.
  const exact = fits(true);
  const pairs = exact.length ? exact : fits(false);
  if (pairs.length !== 1) return null;
  const [s0, s1] = [{ asset: pairs[0][0], amount: abs(a0) }, { asset: pairs[0][1], amount: abs(a1) }];
  return a0 > 0n ? { gave: s0, got: s1 } : { gave: s1, got: s0 };
}

/** The same from the transfers alone: one token went in and one other came out. */
function byTransfers(moved) {
  const net = [...moved].map(([asset, m]) => ({ asset, amount: m.in - m.out })).filter((x) => x.amount !== 0n);
  if (net.length !== 2 || net[0].amount > 0n === net[1].amount > 0n) return null;
  const [gave, got] = net[0].amount > 0n ? net : [net[1], net[0]];
  return { gave, got: { asset: got.asset, amount: -got.amount } };
}
