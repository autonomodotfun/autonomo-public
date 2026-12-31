import { poseidon2 } from "poseidon-lite/poseidon2";
import { FIELD, TREE_DEPTH } from "@/lib/private/pass-rules";

// The list of passes as a tree, the way Semaphore's circuit reads it (a "lean" incremental Merkle tree): each pair of
// neighbours is hashed together, and a last one without a neighbour goes up as it is. Buyers and the server each build it
// from the list on chain, so nobody has to be trusted for the root.

const hash = (a: bigint, b: bigint) => poseidon2([a, b]);

function check(leaf: bigint) {
  if (leaf <= 0n || leaf >= FIELD) throw new Error("not a commitment");
}

/** The tree's roots as passes are added one by one. It keeps one number per level, not the whole tree. */
export class PassRoots {
  /** roots[n - 1] is the root of the first n passes. */
  private roots: bigint[] = [];
  private left: bigint[] = [];

  get count() {
    return this.roots.length;
  }

  add(leaf: bigint) {
    check(leaf);
    const index = this.roots.length;
    if (index >= 2 ** TREE_DEPTH) throw new Error("the list is full");
    let node = leaf;
    // Levels up to the root of index + 1 leaves.
    const depth = index === 0 ? 0 : 32 - Math.clz32(index);
    for (let level = 0; level < depth; level++) {
      if ((index >> level) & 1) node = hash(this.left[level], node);
      else this.left[level] = node;
    }
    this.left[depth] = node;
    this.roots.push(node);
    return node;
  }

  /** The root of the first `count` passes, or null when the list isn't that long. */
  at(count: number): bigint | null {
    return this.roots[count - 1] ?? null;
  }
}

/** What the circuit needs to know about one pass's place: its neighbours on the way up, and on which side they are. */
export type PassPlace = { root: bigint; index: number; length: number; siblings: bigint[] };

/** The place of the pass at `position` in the list `leaves`. */
export function passPlace(leaves: bigint[], position: number): PassPlace {
  if (!Number.isInteger(position) || position < 0 || position >= leaves.length) throw new Error("this pass isn't in the list");
  if (leaves.length > 2 ** TREE_DEPTH) throw new Error("the list is too long");
  leaves.forEach(check);
  const siblings: bigint[] = [];
  let index = 0;
  let level = leaves;
  let at = position;
  while (level.length > 1) {
    const other = at % 2 ? at - 1 : at + 1;
    if (other < level.length) {
      if (at % 2) index |= 1 << siblings.length;
      siblings.push(level[other]);
    }
    const next: bigint[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? hash(level[i], level[i + 1]) : level[i]);
    level = next;
    at = at >> 1;
  }
  return { root: level[0], index, length: siblings.length, siblings: [...siblings, ...Array<bigint>(TREE_DEPTH - siblings.length).fill(0n)] };
}
