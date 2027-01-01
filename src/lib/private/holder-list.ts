import { poseidon2 } from "poseidon-lite/poseidon2";
import type { Hex } from "viem";
import { AVERAGE_DAYS, callsForSum, DAY_S, HOLDER_DEPTH, leastSum } from "@/lib/private/holder-rules";

// The list of holders for a day: who held how much at each of the last seven midnights UTC, today's included, and the calls
// a week that gives.
//
// The holder's computer works the list out itself, from a node Autonomo doesn't run. That matters: a list Autonomo could
// choose would tell it who is asking. It could hand out one with half the wallets, see whether a proof still comes, and go
// on halving. So all it is told is which addresses to look at, and it checks that nobody with calls is missing: what the
// addresses hold is taken from the token's whole supply at each of the seven midnights, and what is left, all seven
// together, must be less than the smallest holder with calls has. Crumbs can be left out, so sending some to thousands of
// wallets doesn't make the list too long to send.

export type HolderChain = {
  /** The newest block. */
  latest: () => Promise<{ block: number; unix: number }>;
  unixOf: (block: number) => Promise<number>;
  supply: (block: number) => Promise<bigint>;
  /** Balances at a block, in the order asked. */
  balances: (wallets: Hex[], block: number) => Promise<bigint[]>;
};

export type Holder = { wallet: Hex; calls: number };
export type HolderList = {
  day: number;
  /** Everyone with calls this week, by address. Contracts too: they can't prove a thing, so they don't count as company. */
  holders: Holder[];
  /** The addresses that are enough to work the list out: everyone who held some, but for the smallest. */
  enough: Hex[];
  root: bigint;
};

/** Addresses are missing, so the list can't be trusted. */
export class ListIncomplete extends Error {}

/** More than any list here will have for a long time. A reader that is handed more stops. */
export const MAX_CANDIDATES = 50_000;

/** The first block at or after a moment, or null when there is none yet. Between two neighbours, by their times. */
export async function firstBlockAt(chain: Pick<HolderChain, "unixOf">, unix: number, low: { block: number; unix: number }, high: { block: number; unix: number }) {
  if (high.unix < unix) return null;
  let [lo, hi] = [low, high];
  if (lo.unix >= unix) throw new Error("the search starts too late");
  for (let i = 0; hi.block - lo.block > 1; i++) {
    // Guessed from the times, with every third step a plain halving, so an uneven stretch can't slow it down for long.
    const share = i % 3 === 2 ? 0.5 : (unix - lo.unix) / (hi.unix - lo.unix);
    const at = Math.min(hi.block - 1, Math.max(lo.block + 1, Math.round(lo.block + (hi.block - lo.block) * share)));
    const t = await chain.unixOf(at);
    if (t >= unix) hi = { block: at, unix: t };
    else lo = { block: at, unix: t };
  }
  return hi.block;
}

/** The blocks of the seven midnights that `day`'s list is made from, oldest first. */
export async function midnightBlocks(chain: HolderChain, day: number, known: Map<number, number> = new Map()) {
  const days = Array.from({ length: AVERAGE_DAYS }, (_, i) => day - AVERAGE_DAYS + 1 + i);
  if (days.some((d) => !known.has(d))) {
    const top = await chain.latest();
    const start = days[0] * DAY_S;
    // A block from before the first midnight: back by a guess, further each time.
    let back = 1 << 20;
    let low = { block: 1, unix: 0 };
    for (; back < top.block; back *= 2) {
      const unix = await chain.unixOf(top.block - back);
      if (unix < start) {
        low = { block: top.block - back, unix };
        break;
      }
    }
    if (low.unix === 0) low = { block: 1, unix: await chain.unixOf(1) };
    for (const d of days) {
      if (known.has(d)) continue;
      const block = await firstBlockAt(chain, d * DAY_S, low, top);
      if (block === null) throw new Error("this day's first block isn't there yet");
      known.set(d, block);
    }
  }
  return days.map((d) => known.get(d)!);
}

/** The value of an empty branch, by height. */
const EMPTY: bigint[] = [0n];
for (let i = 0; i < HOLDER_DEPTH; i++) EMPTY.push(poseidon2([EMPTY[i], EMPTY[i]]));

const leafOf = (h: Holder) => poseidon2([BigInt(h.wallet), BigInt(h.calls)]);
function levels(holders: Holder[]) {
  if (holders.length > 2 ** HOLDER_DEPTH) throw new Error("the list is longer than the tree");
  const all = [holders.map(leafOf)];
  for (let d = 0; d < HOLDER_DEPTH; d++) {
    const row = all[d];
    const up: bigint[] = [];
    for (let i = 0; i < row.length; i += 2) up.push(poseidon2([row[i], row[i + 1] ?? EMPTY[d]]));
    all.push(up);
  }
  return all;
}
export const holderRoot = (holders: Holder[]) => levels(holders)[HOLDER_DEPTH][0] ?? EMPTY[HOLDER_DEPTH];

/** A holder's place in the tree, as the circuit wants it. */
export function holderPlace(holders: Holder[], wallet: Hex) {
  let i = holders.findIndex((h) => h.wallet === wallet.toLowerCase());
  if (i < 0) return null;
  const { calls } = holders[i];
  const rows = levels(holders);
  const path: bigint[] = [];
  const right: boolean[] = [];
  for (let d = 0; d < HOLDER_DEPTH; d++) {
    path.push(rows[d][i ^ 1] ?? EMPTY[d]);
    right.push((i & 1) === 1);
    i >>= 1;
  }
  return { calls, path, right, root: rows[HOLDER_DEPTH][0] };
}

/** Works out a day's list from the chain. `candidates` can come from anyone: one that leaves somebody out is refused. */
export async function holderList(a: { chain: HolderChain; day: number; decimals: number; candidates: Iterable<string>; blocks?: Map<number, number> }): Promise<HolderList> {
  const wallets = [...new Set([...a.candidates].map((c) => String(c).toLowerCase()))].filter((c): c is Hex => /^0x[0-9a-f]{40}$/.test(c)).sort();
  if (wallets.length > MAX_CANDIDATES) throw new Error("too many addresses");
  const sums = new Map<Hex, bigint>();
  let missing = 0n;
  for (const block of await midnightBlocks(a.chain, a.day, a.blocks)) {
    const [supply, held] = await Promise.all([a.chain.supply(block), a.chain.balances(wallets, block)]);
    if (held.length !== wallets.length) throw new Error("the node left balances out");
    const rest = supply - held.reduce((x, y) => x + y, 0n);
    if (rest < 0n) throw new Error("the balances are more than the supply");
    missing += rest;
    held.forEach((v, i) => v > 0n && sums.set(wallets[i], (sums.get(wallets[i]) ?? 0n) + v));
  }
  const least = leastSum(a.decimals);
  if (missing >= least) throw new ListIncomplete("Some holders are missing from the list.");
  const holders = wallets.map((wallet) => ({ wallet, calls: callsForSum(sums.get(wallet) ?? 0n, a.decimals) })).filter((h) => h.calls > 0);
  // The smallest first, while what is left out stays well under what one holder with calls has.
  const left = new Set<Hex>();
  let out = missing;
  for (const [wallet, sum] of [...sums].sort((x, y) => (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0))) {
    out += sum;
    if (out > least / 2n) break;
    left.add(wallet);
  }
  return { day: a.day, holders, enough: wallets.filter((w) => sums.has(w) && !left.has(w)), root: holderRoot(holders) };
}

