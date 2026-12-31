// The search for the last trade before a day. No network.
// Run: npx tsx --conditions=react-server --import ./scripts/test-setup.mjs --test src/lib/payments/pool-price.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { lastBefore } from "@/lib/payments/pool-price";

/** A chain with trades at these blocks, counting what is read. */
function chain(blocks: bigint[]) {
  const seen = { reads: 0, items: 0, ranges: [] as [bigint, bigint][] };
  const read = async (from: bigint, to: bigint) => {
    assert.ok(from <= to, "an empty range was asked for");
    const got = blocks.filter((b) => b >= from && b <= to);
    seen.reads++;
    seen.items += got.length;
    seen.ranges.push([from, to]);
    return got;
  };
  return { seen, read };
}

test("it finds the same trade as reading everything from the start", async () => {
  const first = 1_000n;
  // Trades with gaps from 1 block to over a million, the same every run.
  let at = first;
  let seed = 7;
  const blocks: bigint[] = [];
  for (let i = 0; i < 400; i++) {
    seed = (seed * 48_271) % 2_147_483_647;
    at += BigInt(1 + (seed % 10 === 0 ? seed % 1_500_000 : seed % 9_000));
    blocks.push(at);
  }
  for (const b of [first, first + 1n, blocks[0], blocks[0] + 1n, ...blocks.filter((_, i) => i % 7 === 0), at, at + 1n, at + 5_000_000n]) {
    const { read } = chain(blocks);
    assert.equal(await lastBefore(b, first, read), blocks.filter((x) => x < b).at(-1), `before block ${b}`);
  }
});

test("a trade at the first block, and at each edge of a step, isn't missed", async () => {
  for (const gap of [1n, 49_999n, 50_000n, 50_001n, 249_999n, 250_000n, 250_001n]) {
    const { read } = chain([10_000_000n - gap]);
    assert.equal(await lastBefore(10_000_000n, 10_000_000n - gap, read), 10_000_000n - gap, `gap ${gap}`);
  }
});

test("no trade at all: it stops at the first block, without reading a block twice", async () => {
  const { seen, read } = chain([]);
  assert.equal(await lastBefore(3_000_000n, 1_000n, read), undefined);
  assert.equal(seen.ranges[0][1], 2_999_999n);
  assert.equal(seen.ranges.at(-1)![0], 1_000n);
  seen.ranges.slice(1).forEach(([, to], i) => assert.equal(to, seen.ranges[i][0] - 1n));
});

test("a busy pool: one read of the last few trades, not all of them", async () => {
  const { seen, read } = chain(Array.from({ length: 20_000 }, (_, i) => BigInt(i) * 2_000n));
  assert.equal(await lastBefore(40_000_000n, 0n, read), 39_998_000n);
  assert.equal(seen.reads, 1);
  assert.ok(seen.items <= 25);
});
