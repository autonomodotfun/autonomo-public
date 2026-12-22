// The weekly price behind Verified and Bonded. Every listed wallet's badge asks for it at the same moment, and one
// calculation answers them all. No network: fetch is answered here.
// Run: npx tsx --conditions=react-server --test src/lib/trust/verified.test.ts

import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { test, type TestContext } from "node:test";
import { toHex } from "viem";

// What Next's cached reads need outside a page. This cache never holds anything, which is also how it is when one cached
// read asks for another.
const __incrementalCache = { isOnDemandRevalidate: false, generateSimpleCacheKey: async (key: string) => key, get: async () => null, set: async () => {} };
Object.assign(globalThis, { AsyncLocalStorage, __incrementalCache });
const { weeklyPriceUsd } = await import("@/lib/trust/verified");

const WEEK_S = 7 * 24 * 3600;
const BLOCKS_A_WEEK = WEEK_S / 0.125;
const LATEST = 200_000_000;
const NOW = Math.floor(Date.now() / 1000);
const thisWeek = LATEST - Math.round((NOW % WEEK_S) / 0.125); // the block this week started at

const word = (n: number | bigint) => BigInt(n).toString(16).padStart(64, "0");
const swap = (block: number) => ({ blockNumber: toHex(block), data: `0x${word(1)}${word(1)}${word(20_000n * 2n ** 96n)}` });

const TOO_MANY = { status: 429, code: 429, message: "Too Many Requests" };
const TIMED_OUT = { status: 200, code: -32000, message: "execution timed out" };

/** Both chains, returning the blocks of every search for trades. With `refuse`, those searches get that error. */
function chain(t: TestContext, refuse?: typeof TOO_MANY) {
  const searches: { from: number; to: number }[] = [];
  const block = (n: number) => ({ number: toHex(n), timestamp: toHex(NOW - Math.round((LATEST - n) * 0.125)), transactions: [] });
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const { id, method, params } = JSON.parse(String(init.body));
    if (method === "eth_getLogs") {
      const [from, to] = [Number(params[0].fromBlock), Number(params[0].toBlock)];
      searches.push({ from, to });
      if (refuse) return Response.json({ jsonrpc: "2.0", id, error: { code: refuse.code, message: refuse.message } }, { status: refuse.status });
      return Response.json({ jsonrpc: "2.0", id, result: [swap(from), swap(to)] });
    }
    if (method === "eth_getBlockByNumber") return Response.json({ jsonrpc: "2.0", id, result: block(params[0] === "latest" ? LATEST : Number(params[0])) });
    // ETH at $4,000, from Chainlink: the round, then its decimals.
    const round = params[0].data === "0xfeaf968c";
    return Response.json({ jsonrpc: "2.0", id, result: round ? `0x${word(1)}${word(4_000n * 10n ** 8n)}${word(NOW)}${word(NOW)}${word(1)}` : `0x${word(8)}` });
  });
  return searches;
}

for (const refusal of [TOO_MANY, TIMED_OUT]) {
  test(`an error from the chain (${refusal.message}) means last week's price is tried, never one from the unfinished week`, async (t) => {
    t.mock.method(console, "error", () => {});
    const searches = chain(t, refusal);
    await assert.rejects(weeklyPriceUsd(), new RegExp(refusal.message));
    const started = [...new Set(searches.map((s) => Math.round((thisWeek - s.from) / BLOCKS_A_WEEK)))];
    assert.deepEqual(started, [1, 2], "searches start one week and two weeks before this one");
  });
}

test("many asking at once share one calculation, and a price that couldn't be read wasn't kept", async (t) => {
  const searches = chain(t);
  const prices = await Promise.all(Array.from({ length: 12 }, weeklyPriceUsd));
  assert.equal(searches.length, 2, "the week's trades, and the last one before it");
  assert.equal(new Set(prices).size, 1);
  assert.ok(Math.abs(prices[0] - 4_000 / 20_000 ** 2) < 1e-12, String(prices[0]));
});

test("asked again later, the price is there without a read", async (t) => {
  const searches = chain(t, TOO_MANY);
  assert.ok((await weeklyPriceUsd()) > 0);
  assert.equal(searches.length, 0);
});
