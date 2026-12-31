import { PassRoots } from "@/lib/private/pass-tree";

// The list of passes as the server keeps it: read from the contract page by page, and only the new end of it each time.
// The contract's list only grows, so what was read stays true. If the chain ever took a block back, the last pass read
// would no longer match: then the list is read again from the start.

export type ListReader = {
  count(): Promise<number>;
  /** Up to `max` commitments from `from` on, in the order sold. */
  commitments(from: number, max: number): Promise<readonly bigint[]>;
};

const PAGE = 500;
/** The list is read at most this often, however many calls ask for a length it doesn't have yet. */
const MIN_GAP_MS = 1_000;

export function passList(reader: ListReader, now: () => number = Date.now) {
  let roots = new PassRoots();
  let last: bigint | null = null;
  let readAt = -Infinity;
  let running: Promise<void> | null = null;

  async function read() {
    const total = await reader.count();
    if (roots.count > 0) {
      const [seen] = await reader.commitments(roots.count - 1, 1);
      if (seen !== last) [roots, last] = [new PassRoots(), null];
    }
    while (roots.count < total) {
      const page = await reader.commitments(roots.count, Math.min(PAGE, total - roots.count));
      if (!page.length) break;
      for (const c of page) {
        roots.add(c);
        last = c;
      }
    }
  }

  return {
    /** The root of the first `count` passes, or null when that many weren't sold. Throws when the chain can't be read. */
    async rootAt(count: number): Promise<bigint | null> {
      const known = roots.at(count);
      if (known !== null) return known;
      if (!running && now() - readAt >= MIN_GAP_MS) {
        running = read().finally(() => {
          readAt = now();
          running = null;
        });
      }
      if (running) await running;
      return roots.at(count);
    },
  };
}
