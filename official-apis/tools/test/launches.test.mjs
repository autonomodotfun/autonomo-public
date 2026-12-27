// New Launches reads its launches in one search, every launch's trades in one search across their curves (in windows
// of 90,000 blocks), their names and supplies in one multicall, their buyers' balances in another, and takes launch
// times from the logs when the RPC sends them. A creator's burst of launches is one entry, unless somebody holds one. The addresses are read when the modules load, so they are set first and the module imported after.

import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeFunctionData, encodeFunctionResult, erc20Abi, multicall3Abi, pad, parseAbi, toHex } from "viem";

process.env.ROBINHOOD_RPC_URL = "https://provider.example/robinhood";
process.env.BASE_RPC_URL = "https://base.example/";
process.env.TOOLS_API_KEY = "test-key";
const { boughtFor, default: handler, leftWith } = await import("../api/launches.js");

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
const LAUNCHES_3 = [
  { token: address(0xa1), curve: address(0xc1), creator: address(0xd1), block: LATEST - 200_000n, name: "Old One", symbol: "OLD" },
  { token: address(0xa2), curve: address(0xc2), creator: address(0xd2), block: LATEST - 50_000n, name: "Middle", symbol: "MID" },
  { token: address(0xa3), curve: address(0xc3), creator: address(0xd3), block: LATEST - 1_000n, name: "New", symbol: "NEW" },
];
const timeOf = (block) => NOW - Number(LATEST - block) / 10;
// Buys: ethIn, tokensOut. Sells: tokensIn, ethOut. Each with two fee words.
const TRADES_4 = [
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

// What buyers hold now, "token|wallet" -> raw. OLD's first buyer sold half of a million on the curve and moved the rest.
const BALANCES = { [`${address(0xa1)}|${address(0xb2)}`]: 1_000_000n * E18, [`${address(0xa2)}|${address(0xb3)}`]: 50_000n * E18 };

/** A chain that answers the provider and Base, records what was asked, and refuses log searches wider than `maxSpan`. */
function fakeChain({ stamped, maxSpan = Infinity, launches: LAUNCHES = LAUNCHES_3, trades: TRADES = TRADES_4, balances = BALANCES }) {
  const sent = [];
  const answerCall = (target, data) => {
    const launch = LAUNCHES.find((l) => l.token === target.toLowerCase());
    if (launch) {
      const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data });
      const result = functionName === "balanceOf" ? (balances[`${launch.token}|${args[0].toLowerCase()}`] ?? 0n) : functionName === "totalSupply" ? 1_000_000_000n * E18 : launch[functionName];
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
      const n = params[0] === "latest" ? LATEST : BigInt(params[0]);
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

async function call(limit, query = {}) {
  const req = { method: "GET", query: { limit: String(limit), ...query }, headers: { "x-api-key": "test-key" } };
  const res = { statusCode: 200, setHeader() {}, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await handler(req, res);
  return res;
}

test("three launches take one launch search a launchpad, one trade and one transfer search a window and two multicalls", async (t) => {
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
      [true, 90_000], // and the transfers of the two tokens somebody bought, for who got them
      [true, 90_000],
      [true, 20_001],
    ],
  );
  // Nine names, symbols and supplies, then the three buyers' balances (in one multicall when the trades arrive at once).
  const calls = provider.filter((s) => s.method === "eth_call").map((s) => s.calls);
  assert.ok(calls.length <= 2 && calls.reduce((a, b) => a + b, 0) === 12, String(calls));
  assert.equal(provider.filter((s) => s.method === "eth_getBlockByNumber").length, 0, "launch times come from the logs");

  const [newest, middle, oldest] = res.body.launches;
  assert.deepEqual(res.body.launches.map((l) => l.symbol), ["NEW", "MID", "OLD"]);
  assert.equal(res.body.ethUsd, 3_000);
  assert.deepEqual(oldest.trades, { buys: 2, sells: 1, uniqueBuyers: 2, holdingBuyers: 1, volumeEth: 3.4 });
  assert.equal(oldest.priceEth, 2e-6); // the newest trade: 2 ETH for 1,000,000 tokens
  assert.equal(oldest.priceUsd, 0.006);
  assert.equal(oldest.marketCapUsd, 6_000_000);
  assert.equal(oldest.curveProgress.netEth, 2.6);
  assert.equal(oldest.launchedAt, new Date(timeOf(LAUNCHES_3[0].block) * 1000).toISOString());
  assert.deepEqual(middle.trades, { buys: 1, sells: 0, uniqueBuyers: 1, holdingBuyers: 1, volumeEth: 0.5 });
  assert.equal(middle.priceEth, 5e-6);
  assert.deepEqual(newest.trades, { buys: 0, sells: 0, uniqueBuyers: 0, holdingBuyers: 0, volumeEth: 0 });
  assert.equal(newest.priceEth, null);
  assert.deepEqual(res.body.bursts, []);
});

test("a window the RPC finds too wide is split, and launch times are read from blocks when the logs carry none", async (t) => {
  const chain = fakeChain({ stamped: false, maxSpan: 30_000 });
  t.mock.method(globalThis, "fetch", chain.fetch);
  const res = await call(2);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.launches.map((l) => l.symbol), ["NEW", "MID"]);
  const [newest, middle] = res.body.launches;
  assert.deepEqual(middle.trades, { buys: 1, sells: 0, uniqueBuyers: 1, holdingBuyers: 1, volumeEth: 0.5 });
  assert.equal(middle.priceEth, 5e-6);
  assert.equal(middle.launchedAt, new Date(timeOf(LAUNCHES_3[1].block) * 1000).toISOString());
  assert.equal(newest.launchedAt, new Date(timeOf(LAUNCHES_3[2].block) * 1000).toISOString());
  const reads = chain.sent.filter((s) => s.host === "provider.example");
  assert.equal(reads.filter((s) => s.method === "eth_getBlockByNumber").length, 2);
  assert.ok(reads.filter((s) => s.method === "eth_getLogs" && s.many).length > 1, "the 50,001-block window was read in parts");
});

// Two spammers launching in turns, 3 tokens each, one minute between a wallet's launches; around them two other launches,
// and the second spammer's older pair, which is no burst. The blocks are 0.1 s apart.
const [SPAM1, SPAM2] = [address(0xe1), address(0xe2)];
const made = (n, creator, block) => ({ token: address(0x1000 + n), curve: address(0x2000 + n), creator, block, name: `T${n}`, symbol: `T${n}` });
const FEED = [
  made(1, address(0xd1), LATEST - 60_000n),
  made(2, SPAM2, LATEST - 50_000n),
  made(3, SPAM2, LATEST - 49_000n),
  made(4, SPAM1, LATEST - 5_000n),
  made(5, SPAM2, LATEST - 4_900n),
  made(6, SPAM1, LATEST - 4_400n),
  made(7, SPAM2, LATEST - 4_300n),
  made(8, SPAM1, LATEST - 3_800n),
  made(9, SPAM2, LATEST - 3_700n),
  made(10, address(0xd2), LATEST - 1_000n),
];
const bought = (n, buyer, wei, tokens = 1_000n) => ({ curve: address(0x2000 + n), block: LATEST - 500n, kind: BUY, buyer, a: wei, b: tokens * E18 });
const HELD = [
  bought(4, SPAM1, E18), // the creator's own buy
  bought(5, address(0xb1), E18 / 100n), // sold or sent away since
  bought(6, address(0xb1), E18 / 100n), // $30, half of it still held
  bought(8, address(0xb1), E18 / 10_000n), // 30 cents
  ...[1n, 2n, 3n].map((k) => bought(10, address(0xb0 + Number(k)), E18)),
];
const HOLDS = Object.fromEntries([
  [4, SPAM1, 1_000n], [6, address(0xb1), 500n], [8, address(0xb1), 1_000n], [10, address(0xb1), 1_000n], [10, address(0xb2), 1_000n], [10, address(0xb3), 499n],
].map(([n, wallet, tokens]) => [`${address(0x1000 + n)}|${wallet}`, tokens * E18]));
const symbols = (res) => res.body.launches.map((l) => l.symbol);
const tokens = (...n) => n.map((x) => address(0x1000 + x));

for (const stamped of [true, false]) {
  test(`a creator's burst takes no place in the list, except a token somebody else holds (${stamped ? "times in the logs" : "times from the blocks"})`, async (t) => {
    t.mock.method(globalThis, "fetch", fakeChain({ stamped, launches: FEED, trades: HELD, balances: HOLDS }).fetch);
    const res = await call(stamped ? 4 : 5);
    assert.deepEqual(symbols(res), stamped ? ["T10", "T6", "T3", "T2"] : ["T10", "T6", "T3", "T2", "T1"]);
    assert.deepEqual(res.body.launches.slice(0, 2).map((l) => l.trades.holdingBuyers), [2, 1]);
    const at = (n) => new Date(timeOf(FEED[n - 1].block) * 1000).toISOString();
    assert.deepEqual(res.body.bursts, [
      { creator: SPAM2, count: 3, firstAt: at(5), lastAt: at(9), possibleBatch: true, listed: [], tokens: tokens(5, 7, 9) },
      { creator: SPAM1, count: 3, firstAt: at(4), lastAt: at(8), possibleBatch: true, listed: tokens(6), tokens: tokens(4, 6, 8) },
    ]);
  });
}

test("?group=0 gives every launch as it came", async (t) => {
  t.mock.method(globalThis, "fetch", fakeChain({ stamped: true, launches: FEED, trades: HELD, balances: HOLDS }).fetch);
  const res = await call(6, { group: "0" });
  assert.deepEqual(symbols(res), ["T10", "T9", "T8", "T7", "T6", "T5"]);
  assert.deepEqual(res.body.launches.map((l) => l.trades.holdingBuyers), [2, 0, 0, 0, 1, 0], "neither the creator nor 30 cents counts");
  assert.equal(res.body.bursts, null);
});

test("?min_holders looks through every launch of the last hours, and refuses what it can't do", async (t) => {
  t.mock.method(globalThis, "fetch", fakeChain({ stamped: true, launches: FEED, trades: HELD, balances: HOLDS }).fetch);
  assert.deepEqual(symbols(await call(1, { min_holders: "2" })), ["T10"]);
  const one = await call(7, { min_holders: "1" });
  assert.deepEqual(symbols(one), ["T10", "T6"]);
  assert.deepEqual(one.body.bursts.map((b) => [b.creator, b.listed]), [[SPAM1, tokens(6)]]);
  assert.deepEqual(symbols(await call(7, { min_holders: "3" })), []);
  for (const min_holders of ["x", "-1", "1.5", "101"]) assert.deepEqual([(await call(7, { min_holders })).statusCode, min_holders], [400, min_holders]);
  assert.equal((await call(7, { min_holders: "3", chain: "base" })).statusCode, 400);
});

test("two bursts apart from each other aren't marked as one batch", async (t) => {
  const apart = FEED.map((l) => (l.creator === SPAM2 ? { ...l, block: l.block - 20_000n } : l));
  t.mock.method(globalThis, "fetch", fakeChain({ stamped: true, launches: apart, trades: [], balances: {} }).fetch);
  const res = await call(8);
  assert.deepEqual(res.body.bursts.map((b) => [b.creator, b.count, b.possibleBatch]), [[SPAM1, 3, false], [SPAM2, 3, false]]);
});

test("a buy through a router is the wallet's that ends with the tokens, never the router's", () => {
  const [TOKEN, CURVE, ROUTER, A, B, HOOK] = [0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6].map(address);
  const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  const moved = (hash, from, to, value) => ({ address: TOKEN, transactionHash: hash, topics: [TRANSFER, pad(from), pad(to)], data: `0x${word(value)}` });
  const nets = leftWith([
    moved("0x1", CURVE, ROUTER, 100n), moved("0x1", ROUTER, A, 99n), moved("0x1", ROUTER, HOOK, 1n), // passed on, less a cut
    moved("0x2", CURVE, B, 50n), // straight to the buyer
    moved("0x3", CURVE, ROUTER, 30n), moved("0x3", ROUTER, A, 30n), moved("0x3", CURVE, ROUTER, 70n), moved("0x3", ROUTER, B, 70n), // for two wallets
    moved("0x4", CURVE, ROUTER, 10n), moved("0x4", ROUTER, CURVE, 10n), // sold straight back
  ]);
  const of = (hash) => nets.get(`${TOKEN}|${hash}`);
  assert.equal(boughtFor(ROUTER, 100n, of("0x1"), CURVE), A);
  assert.equal(boughtFor(B, 50n, of("0x2"), CURVE), B);
  assert.deepEqual([boughtFor(ROUTER, 30n, of("0x3"), CURVE), boughtFor(ROUTER, 70n, of("0x3"), CURVE, new Set([A]))], [A, B]);
  assert.equal(boughtFor(ROUTER, 10n, of("0x4"), CURVE), null, "nobody kept any");
  assert.equal(boughtFor(ROUTER, 10n, undefined, CURVE), ROUTER, "without its transfers the event is all there is");
});
