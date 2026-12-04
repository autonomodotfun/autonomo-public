// Offline tests for windows given in seconds (api/_lib.js) and what uses them on Base: no network. Base made a block every
// 2 seconds until November 2026 and every 0.2 seconds since.
// Run from official-apis/tools: node --test test/

import assert from "node:assert/strict";
import { test } from "node:test";
import { pad, toHex } from "viem";
import { blockPast, blocksIn, LAUNCH_WINDOWS, searchBack, TRANSFER } from "../api/_lib.js";
import { onceOnly } from "../api/gas.js";
import { firstSeconds, inTime } from "../api/holders.js";

const NEWEST = 65_000_000n;
const NOW = 1_796_300_000;
const TOKEN = "0x00000000000000000000000000000000000a11ce";
let n = 0;

/** A chain that makes a block every `pace` seconds; before block `since` every `before` seconds. Times are whole seconds, as on Base. */
function chainAt(pace, { key = `test-${n++}`, since = 0n, before = pace, logs = [], down = false, asked = [] } = {}) {
  const timeOf = (b) => {
    const at = (from, to, p) => Number(to - from) * p;
    return Math.floor(b >= since ? NOW - at(b, NEWEST, pace) : NOW - at(since, NEWEST, pace) - at(b, since, before));
  };
  return {
    key,
    timeOf,
    client: {
      getBlock: async ({ blockNumber = NEWEST } = {}) => {
        asked.push(blockNumber);
        if (down) throw new Error("down");
        return { number: blockNumber, timestamp: BigInt(timeOf(blockNumber)) };
      },
      request: async ({ params: [f] }) => {
        asked.push([BigInt(f.fromBlock), BigInt(f.toBlock)]);
        return logs.filter((l) => BigInt(l.blockNumber) >= BigInt(f.fromBlock) && BigInt(l.blockNumber) <= BigInt(f.toBlock));
      },
    },
  };
}

test("a window in seconds becomes blocks at the pace the chain has now", async () => {
  for (const [pace, hour, day] of [[0.2, 18_000n, 432_000n], [2, 1_800n, 43_200n], [0.1, 36_000n, 864_000n]]) {
    const chain = chainAt(pace);
    assert.equal(await blocksIn(3_600, chain), hour);
    assert.equal(await blocksIn(86_400, chain), day);
  }
  assert.equal(await blocksIn(1, chainAt(2)), 1n); // never none
});

test("the pace is measured once in a while, not on every call", async () => {
  const asked = [];
  const chain = chainAt(0.2, { asked });
  for (let i = 0; i < 5; i++) await blocksIn(60, chain);
  assert.equal(asked.length, 2);
});

test("when the pace can't be read, the usual one is used, and measuring is tried again", async () => {
  assert.equal(await blocksIn(86_400, chainAt(0.2, { key: "base", down: true })), 432_000n);
  assert.equal(await blocksIn(86_400, chainAt(0.2, { key: "robinhood", down: true })), 864_000n);
  // A node whose clock stands still doesn't give an endless window.
  const stuck = { key: "base", client: { getBlock: async () => ({ number: NEWEST, timestamp: 5n }) } };
  assert.equal(await blocksIn(86_400, stuck), 432_000n);
  const asked = [];
  await blocksIn(10, chainAt(0.2, { key: "base", asked }));
  assert.ok(asked.length > 0);
});

test("the block past some seconds: at today's pace, at the old one, and on a chain that gets faster", async () => {
  for (const chain of [chainAt(0.2), chainAt(0.2, { since: NEWEST - 1_000_000n, before: 2 }), chainAt(0.2, { since: NEWEST - 1_000_000n, before: 0.05 })]) {
    const block = NEWEST - 3_000_000n;
    const end = await blockPast(block, chain.timeOf(block), 15, NEWEST, chain);
    assert.ok(chain.timeOf(end) > chain.timeOf(block) + 15, "nothing of the window is after it");
    assert.ok(end - block <= 700n);
  }
  // At today's pace one read is enough.
  const asked = [];
  const chain = chainAt(0.2, { asked });
  await blocksIn(1, chain);
  asked.length = 0;
  assert.equal(await blockPast(NEWEST - 5_000n, chain.timeOf(NEWEST - 5_000n), 15, NEWEST, chain), NEWEST - 4_920n);
  assert.equal(asked.length, 1);
  // A launch seconds ago: all there is so far.
  assert.equal(await blockPast(NEWEST - 20n, chain.timeOf(NEWEST - 20n), 15, NEWEST, chain), NEWEST);
});

test("the search for launches widens by time, stops when there are enough, and never goes below block 0", async () => {
  const chain = chainAt(0.2);
  const seen = [];
  const search = (counts) => async (from) => (seen.push(NEWEST - from), Array(counts.shift()).fill(0));
  assert.equal((await searchBack(search([3, 8, 20]), (l) => l.length >= 10, NEWEST, chain)).length, 20);
  assert.deepEqual(seen.splice(0), [18_000n, 108_000n, 432_000n]);
  assert.equal((await searchBack(search([12]), (l) => l.length >= 10, NEWEST, chain)).length, 12);
  assert.equal(seen.splice(0).length, 1);
  assert.equal((await searchBack(search([0, 1, 2]), (l) => l.length >= 10, NEWEST, chain)).length, 2); // what a day holds
  assert.equal(LAUNCH_WINDOWS.at(-1), 86_400);
  const from = [];
  await searchBack(async (b) => (from.push(b), []), () => false, 1_000n, chain);
  assert.deepEqual(from, [0n, 0n, 0n]);
});

test("Holders & Bundles on Base reads all of the first 15 seconds, and nothing after them", async () => {
  const launch = NEWEST - 100_000n;
  const buy = (chain, block, to) => ({
    address: TOKEN, topics: [TRANSFER, pad("0x01"), pad(to)], data: toHex(5n, { size: 32 }), blockNumber: toHex(block), blockTimestamp: toHex(chain.timeOf(block)), transactionHash: `0x${block}`, logIndex: "0x0",
  });
  const run = async (options, offsets) => {
    const plain = chainAt(0.2, options);
    const chain = chainAt(0.2, { ...options, logs: offsets.map((o) => buy(plain, launch + o, "0x02")) });
    const origin = { block: launch, time: options?.noTime ? null : chain.timeOf(launch), latest: NEWEST };
    return (await firstSeconds(TOKEN, origin, chain)).map((t) => BigInt(t.blockNumber) - launch);
  };
  // The tenth block is now 2 seconds in: those bought from 2 to 15 seconds after the launch were missed.
  assert.deepEqual(await run({}, [0n, 9n, 11n, 50n, 74n, 81n, 300n]), [0n, 9n, 11n, 50n, 74n]);
  // A launch from when blocks took 2 seconds.
  assert.deepEqual(await run({ since: NEWEST - 50_000n, before: 2 }, [0n, 3n, 7n, 9n, 75n]), [0n, 3n, 7n]);
  // An RPC whose logs carry no time: the block's own.
  assert.deepEqual(await run({ noTime: true }, [0n, 60n, 90n]), [0n, 60n]);
});

test("the repeat-sniper step is given up when it takes too long", async () => {
  assert.equal(await inTime(new Promise(() => {}), 15), null);
  assert.equal(await inTime(new Promise(() => {}), -5), null);
  assert.deepEqual(await inTime(Promise.resolve([1]), 1_000), [1]);
});

test("Gas Now's plain transfers are looked for among transactions that move the token once", () => {
  const logs = ["a", "b", "b", "c", "d", "d", "d"].map((transactionHash) => ({ transactionHash }));
  assert.deepEqual(onceOnly(logs).map((l) => l.transactionHash), ["a", "c"]);
});
