// The desk's free reads: DexScreener pools and the chain's graduation events, stubbed.
// Run: npx tsx --conditions=react-server --test src/lib/desk/market.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { pad } from "viem";
import { marketsFrom, readMarkets } from "@/lib/desk/market";
import { graduationsFrom, scanGraduations } from "@/lib/desk/universe";

const A = "0x00000000000000000000000000000000000000aa";
const B = "0x00000000000000000000000000000000000000bb";
const pair = (token: string, over: Record<string, unknown> = {}) => ({
  baseToken: { address: token.toUpperCase().replace("0X", "0x"), symbol: "TKN" },
  quoteToken: { address: "0x0000000000000000000000000000000000000000" },
  pairAddress: "0xPOOL",
  priceUsd: "0.002",
  priceNative: "0.000001", // so ETH is $2,000
  liquidity: { usd: 40_000, quote: 10 },
  volume: { h24: 9_000 },
  priceChange: { h1: -1, h24: 5 },
  pairCreatedAt: 1793000000000,
  ...over,
});

test("each token's deepest pool, its ETH side in dollars at the pair's own ETH price, and USDG as it is", () => {
  const rows = marketsFrom([pair(A, { liquidity: { usd: 500, quote: 0.1 } }), pair(A), pair(B, { quoteToken: { address: "0x5fc5360d0400a0fd4f2af552add042d716f1d168" }, liquidity: { usd: 8_000, quote: 4_000 } })]);
  assert.equal(rows.get(A)?.liquidityUsd, 40_000);
  assert.equal(rows.get(A)?.exitUsd, 20_000);
  assert.equal(rows.get(A)?.change24h, 5);
  assert.equal(rows.get(A)?.pairCreatedAt?.toISOString(), new Date(1793000000000).toISOString());
  assert.equal(rows.get(B)?.exitUsd, 4_000);
  assert.equal(marketsFrom(null).size, 0);
});

test("30 tokens a call; a failed batch is left unread rather than read as empty", async () => {
  const tokens = Array.from({ length: 65 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, "0")}`);
  const calls: string[] = [];
  const fetcher = (async (url: string) => {
    calls.push(url);
    if (calls.length === 2) return { ok: false, json: async () => [] };
    const asked = url.split("/").pop()!.split(",");
    return { ok: true, json: async () => [pair(asked[0])] };
  }) as unknown as typeof fetch;
  const { rows, read } = await readMarkets(tokens, fetcher);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].split("/").pop()!.split(",").length, 30);
  assert.equal(read.size, 35); // batches 1 and 3
  assert.ok(!read.has(tokens[30]));
  assert.equal(rows.size, 2);
});

const HOOK = "000000000000000000000000e5e702641ea86f4ae6cc3cdaed2b886f976be044";
const init = (token: string, hook = HOOK, block = 100) => ({
  topics: ["0xdd466e674ea557f56295e2d0218a125ea4b4f0f6f3307b95f85e6110838d6438", `0x${"ab".repeat(32)}`, pad("0x00"), pad(token as `0x${string}`)] as `0x${string}`[],
  data: `0x${"0".repeat(63)}1${"0".repeat(63)}2${hook}${"0".repeat(64)}` as `0x${string}`,
  blockNumber: `0x${block.toString(16)}` as `0x${string}`,
});

test("only the launchpad's pools count as graduations", () => {
  const g = graduationsFrom([init(A), init(B, "0".repeat(64)), init(B, HOOK, 300)]);
  assert.deepEqual(g, [
    { token: A, poolId: `0x${"ab".repeat(32)}`, block: 100 },
    { token: B, poolId: `0x${"ab".repeat(32)}`, block: 300 },
  ]);
});

test("the scan shrinks a range that matched too many logs, carries on, and stops where a rate limit hits", async () => {
  const asked: [bigint, bigint][] = [];
  let failures = 0;
  const rpc = {
    async request({ params }: { params: [Record<string, unknown>] }) {
      const from = BigInt(params[0].fromBlock as string);
      const to = BigInt(params[0].toBlock as string);
      asked.push([from, to]);
      if (to - from + 1n > 2_000_000n) throw new Error("query returned more than 10000 results");
      if (from >= 9_000_000n) {
        failures++;
        throw Object.assign(new Error("Too Many Requests"), { status: 429 });
      }
      return from === 1n ? [init(A)] : [];
    },
  };
  const { found, scannedTo } = await scanGraduations(rpc, 1n, 20_000_000n);
  assert.deepEqual(found.map((f) => f.token), [A]);
  assert.equal(scannedTo, 9_000_000n);
  assert.equal(failures, 1);
  // After the first range was too big, no range grew past half of it again.
  assert.ok(asked.slice(1).every(([f, t]) => t - f + 1n <= 2_000_000n), JSON.stringify(asked.map(([f, t]) => String(t - f + 1n))));
});
