// New Launches reads its launches in one search, every launch's trades in one search across their curves (in windows
// of 90,000 blocks), their names and supplies in one multicall, and takes launch times from the logs when the RPC
// sends them. The addresses are read when the modules load, so they are set first and the module imported after.

import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeFunctionData, encodeFunctionResult, erc20Abi, multicall3Abi, pad, parseAbi, toHex } from "viem";

process.env.ROBINHOOD_RPC_URL = "https://provider.example/robinhood";
process.env.BASE_RPC_URL = "https://base.example/";
process.env.TOOLS_API_KEY = "test-key";
const { default: handler } = await import("../api/launches.js");

const FACTORY = "0x7ed598bcef8bd9edd8c97a195c6d13f40801ec7e";
const LAUNCHED = "0x8d4aad4953d0ca700d468f3753aa14432d1b35b43ec6409f051fb6aa43a89607";
const BUY = "0xec36bf571f136799e8dc0b0b8bea4b04d8bd3d43de838aab0d5fc21d4cbfc455";
const SELL = "0x8113d738abdcb6b38357e9d53a54a7157861a09031b453651f0fe7fe151f59df";
const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";
const LATEST = 1_000_000n;
const NOW = Math.floor(Date.now() / 1000);
const E18 = 10n ** 18n;

const address = (n) => `0x${n.toString(16).padStart(40, "0")}`;
const word = (v) => pad(toHex(v)).slice(2);
// Three launches: one 200,000 blocks back (its trades span three windows), one 50,000 back, one 1,000 back.
const LAUNCHES = [
  { token: address(0xa1), curve: address(0xc1), creator: address(0xd1), block: LATEST - 200_000n, name: "Old One", symbol: "OLD" },
  { token: address(0xa2), curve: address(0xc2), creator: address(0xd2), block: LATEST - 50_000n, name: "Middle", symbol: "MID" },
  { token: address(0xa3), curve: address(0xc3), creator: address(0xd3), block: LATEST - 1_000n, name: "New", symbol: "NEW" },
];
const timeOf = (block) => NOW - Number(LATEST - block) / 10;
// Buys: ethIn, tokensOut. Sells: tokensIn, ethOut. Each with two fee words.
const TRADES = [
  { curve: address(0xc1), block: LATEST - 150_000n, kind: BUY, buyer: address(0xb1), a: E18, b: 1_000_000n * E18 },
  { curve: address(0xc1), block: LATEST - 60_000n, kind: SELL, buyer: address(0xb1), a: 500_000n * E18, b: 4n * E18 / 10n },
  { curve: address(0xc2), block: LATEST - 40_000n, kind: BUY, buyer: address(0xb3), a: E18 / 2n, b: 100_000n * E18 },
  { curve: address(0xc1), block: LATEST - 500n, kind: BUY, buyer: address(0xb2), a: 2n * E18, b: 1_000_000n * E18 },
];

const launchLog = (l, stamped) => ({
  address: FACTORY,
  topics: [LAUNCHED, pad(l.token), pad(l.curve), pad(l.creator)],
  data: `0x${word(0n)}${word(0n)}${word(4n * E18)}`, // the third word is the graduation target in ETH
  blockNumber: toHex(l.block),
  blockTimestamp: stamped ? toHex(timeOf(l.block)) : "0x0",
  transactionHash: pad(toHex(l.block)),
  logIndex: "0x0",
});
const tradeLog = (t, i) => ({
  address: t.curve,
  topics: [t.kind, pad(address(0xee)), pad(t.buyer)],
  data: `0x${word(t.a)}${word(t.b)}${word(0n)}${word(0n)}`,
  blockNumber: toHex(t.block),
  transactionHash: pad(toHex(t.block)),
  logIndex: toHex(i),
});

const feed = parseAbi(["function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)", "function decimals() view returns (uint8)"]);

/** A chain that answers the provider and Base, records what was asked, and refuses log searches wider than `maxSpan`. */
function fakeChain({ stamped, maxSpan = Infinity }) {
  const sent = [];
  const answerCall = (target, data) => {
    const launch = LAUNCHES.find((l) => l.token === target.toLowerCase());
    if (launch) {
      const { functionName } = decodeFunctionData({ abi: erc20Abi, data });
      const result = functionName === "totalSupply" ? 1_000_000_000n * E18 : launch[functionName];
      return { success: true, returnData: encodeFunctionResult({ abi: erc20Abi, functionName, result }) };
    }
    const { functionName } = decodeFunctionData({ abi: feed, data });
    const result = functionName === "decimals" ? 8 : [1n, 3_000n * 10n ** 8n, BigInt(NOW), BigInt(NOW), 1n];
    return { success: true, returnData: encodeFunctionResult({ abi: feed, functionName, result }) };
  };
  const one = (host, { id, method, params }) => {
    const ok = (result) => ({ jsonrpc: "2.0", id, result });
    if (method === "eth_blockNumber") return ok(toHex(LATEST));
    if (method === "eth_getLogs") {
      const { address: where, fromBlock, toBlock } = params[0];
      const [from, to] = [BigInt(fromBlock), BigInt(toBlock)];
      const many = Array.isArray(where);
      sent.push({ host, method, many, span: Number(to - from + 1n) });
      if (many && Number(to - from + 1n) > maxSpan) {
        return { jsonrpc: "2.0", id, error: { code: -32602, message: `query spans ${to - from + 1n} blocks, but only ${maxSpan} are allowed for this request` } };
      }
      const inRange = (b) => b >= from && b <= to;
      if (!many && where !== FACTORY) return ok([]);
      if (!many) return ok(LAUNCHES.filter((l) => inRange(l.block)).map((l) => launchLog(l, stamped)));
      const wanted = new Set(where.map((a) => a.toLowerCase()));
      return ok(TRADES.map(tradeLog).filter((t) => wanted.has(t.address) && inRange(BigInt(t.blockNumber))).sort((x, y) => Number(BigInt(x.blockNumber) - BigInt(y.blockNumber))));
    }
    if (method === "eth_call") {
      const call = params[0];
      assert.equal(call.to.toLowerCase(), MULTICALL3, "every eth_call is one multicall");
      const { args } = decodeFunctionData({ abi: multicall3Abi, data: call.data });
      sent.push({ host, method, calls: args[0].length });
      return ok(encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result: args[0].map((c) => answerCall(c.target, c.callData)) }));
    }
    if (method === "eth_getBlockByNumber") {
      sent.push({ host, method });
      const n = BigInt(params[0]);
      return ok({ number: toHex(n), hash: pad(toHex(n)), parentHash: pad("0x0"), timestamp: toHex(timeOf(n)), transactions: [], logsBloom: null, nonce: null });
    }
    return { jsonrpc: "2.0", id, error: { code: -32601, message: `not expected: ${method}` } };
  };
  const fetch = async (url, init) => {
    const host = new URL(String(url)).host;
    const body = JSON.parse(init.body);
    return new Response(JSON.stringify(Array.isArray(body) ? body.map((b) => one(host, b)) : one(host, body)), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { sent, fetch };
}

async function call(limit) {
  const req = { method: "GET", query: { limit: String(limit) }, headers: { "x-api-key": "test-key" } };
  const res = { statusCode: 200, setHeader() {}, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await handler(req, res);
  return res;
}

test("three launches take one launch search a launchpad, one trade search a window and one multicall", async (t) => {
  const chain = fakeChain({ stamped: true });
  t.mock.method(globalThis, "fetch", chain.fetch);
  const res = await call(3);

  assert.equal(res.statusCode, 200);
  const provider = chain.sent.filter((s) => s.host === "provider.example");
  assert.deepEqual(
    provider.filter((s) => s.method === "eth_getLogs").map((s) => [s.many, s.span]),
    [
      [false, 348_001], // the launches: one search over the last ~10 hours on each launchpad
      [false, 348_001],
      [true, 90_000], // every curve's trades since the oldest launch, three windows
      [true, 90_000],
      [true, 20_001],
    ],
  );
  assert.deepEqual(provider.filter((s) => s.method === "eth_call"), [{ host: "provider.example", method: "eth_call", calls: 9 }]);
  assert.equal(provider.filter((s) => s.method === "eth_getBlockByNumber").length, 0, "launch times come from the logs");

  const [newest, middle, oldest] = res.body.launches;
  assert.deepEqual(res.body.launches.map((l) => l.symbol), ["NEW", "MID", "OLD"]);
  assert.equal(res.body.ethUsd, 3_000);
  assert.deepEqual(oldest.trades, { buys: 2, sells: 1, uniqueBuyers: 2, volumeEth: 3.4 });
  assert.equal(oldest.priceEth, 2e-6); // the newest trade: 2 ETH for 1,000,000 tokens
  assert.equal(oldest.priceUsd, 0.006);
  assert.equal(oldest.marketCapUsd, 6_000_000);
  assert.equal(oldest.curveProgress.netEth, 2.6);
  assert.equal(oldest.launchedAt, new Date(timeOf(LAUNCHES[0].block) * 1000).toISOString());
  assert.deepEqual(middle.trades, { buys: 1, sells: 0, uniqueBuyers: 1, volumeEth: 0.5 });
  assert.equal(middle.priceEth, 5e-6);
  assert.deepEqual(newest.trades, { buys: 0, sells: 0, uniqueBuyers: 0, volumeEth: 0 });
  assert.equal(newest.priceEth, null);
});

test("a window the RPC finds too wide is split, and launch times are read from blocks when the logs carry none", async (t) => {
  const chain = fakeChain({ stamped: false, maxSpan: 30_000 });
  t.mock.method(globalThis, "fetch", chain.fetch);
  const res = await call(2);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.launches.map((l) => l.symbol), ["NEW", "MID"]);
  const [newest, middle] = res.body.launches;
  assert.deepEqual(middle.trades, { buys: 1, sells: 0, uniqueBuyers: 1, volumeEth: 0.5 });
  assert.equal(middle.priceEth, 5e-6);
  assert.equal(middle.launchedAt, new Date(timeOf(LAUNCHES[1].block) * 1000).toISOString());
  assert.equal(newest.launchedAt, new Date(timeOf(LAUNCHES[2].block) * 1000).toISOString());
  const reads = chain.sent.filter((s) => s.host === "provider.example");
  assert.equal(reads.filter((s) => s.method === "eth_getBlockByNumber").length, 2);
  assert.ok(reads.filter((s) => s.method === "eth_getLogs" && s.many).length > 1, "the 50,001-block window was read in parts");
});
