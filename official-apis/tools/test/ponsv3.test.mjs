// Pons V3, the second launchpad: no bonding curve, a Uniswap v4 pool from the first block, another factory, event and fee
// escrow; and launches of either launchpad against USDG or another token. Offline: the values are those of real launches,
// read on Dec 22, 2026.
// Run from official-apis/tools: node --test test/ponsv3.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeFunctionData, encodeFunctionResult, erc20Abi, keccak256, multicall3Abi, pad, parseAbi, toHex } from "viem";
import { blankPg } from "../../../scripts/test-pg.mjs";

process.env.ROBINHOOD_RPC_URL = "https://provider.example/robinhood";
process.env.BASE_RPC_URL = "https://base.example/";
delete process.env.BLOCKSCOUT_KEY;
const lib = await import("../api/_lib.js");
const { FACTORY, FACTORY_V3, HOOK_V3, LAUNCHED, LAUNCHED_V3, launchKey, PLUMBING_V3, poolMoves, quoteInV3Pool, quotePerToken, readLaunch, toEth, USDG, v4PoolId, V4_SWAP } = lib;
const { default: risk } = await import("../api/risk.js");
const { default: price } = await import("../api/price.js");
const { default: launches } = await import("../api/launches.js");
const { bookLaunchesBy } = await import("../api/dev.js");
const { compareLaunch, launchFacts, settled, withCreator } = await import("../api/_insider.js");
const { launchPools } = await import("../api/_chartindex.js");
const { liquidityFlag } = await import("../api/_riskscore.js");
const { infraKind } = await import("../api/holders.js");
const { runLaunches } = await import("../api/_smlaunch.js");
const { ensureSmSchema, getSmState, setSmState } = await import("../api/_smstore.js");

const PM = lib.CHAINS.robinhood.poolManager;
const ETH = `0x${"0".repeat(40)}`;
const E18 = 10n ** 18n;
const a = (n) => `0x${n.toString(16).padStart(40, "0")}`;
const h = (n) => `0x${n.toString(16).padStart(64, "0")}`;
const word = (v) => toHex(v < 0n ? (1n << 256n) + v : v, { size: 32 }).slice(2);
const near = (x, y, by = 1e-6) => assert.ok(Math.abs(x - y) <= Math.abs(y) * by, `${x} is not ${y}`);

// $SHAREHOLDER's launch, against ETH.
const TOKEN = "0x42e4c3f264f6c75c07df2e0cc816eb4feeb69da1";
const DEV = "0xaa5ed4a944796aff256b8e1d20dc01a9d3c3c7e0";
const POOL = "0x9c0024dbfdbe5d3dfcf450fbf4bd7bde0e1e5371d44be56e79d3ec20969e6898";
const record = (over = {}) => ({ token: TOKEN, curve: ETH, deployer: DEV, creatorFeeRecipient: DEV, pairToken: ETH, graduationThreshold: 0n, poolFee: 0, tickSpacing: 200, creatorTaxBps: 0, buybackEnabled: false, phase: 2, sweptQuote: 0n, sweptTokens: 0n, sweptAt: 0n, exists: true, ...over });
const BLOCK = 143_844_405n;
const v3Log = ({ token = TOKEN, creator = DEV, quote = ETH, tick = 202_000n, address = FACTORY_V3, block = BLOCK, tx = h(1) } = {}) => ({
  address, topics: [LAUNCHED_V3, pad(token), pad(creator), pad(quote)], data: `0x${word(0n)}${word(4_558_055n)}${word(tick)}`, blockNumber: toHex(block), blockTimestamp: "0x6b29fcb7", transactionHash: tx, logIndex: "0x9",
});
const v2Log = ({ token, curve, creator, quote = ETH, target, block = BLOCK, tx = h(2) }) => ({
  address: FACTORY, topics: [LAUNCHED, pad(token), pad(curve), pad(creator)], data: `0x${pad(quote).slice(2)}${word(0n)}${word(target)}`, blockNumber: toHex(block), blockTimestamp: "0x6b29fcb7", transactionHash: tx, logIndex: "0x1",
});

// ---------------------------------------------------------------- reading a launch

test("the event's topic is TokenLaunchedInstant's", () => {
  assert.equal(LAUNCHED_V3, keccak256(toHex("TokenLaunchedInstant(address,address,address,uint256,uint256,int24)")));
});

test("a V3 launch has no curve and names its creator in another place; a copy of the event from elsewhere is nothing", () => {
  const l = readLaunch(v3Log());
  assert.deepEqual([l.version, l.token, l.curve, l.creator, l.quote, l.startTick, l.block], [3, TOKEN, null, DEV, ETH, 202_000, BLOCK]);
  assert.equal(readLaunch(v3Log({ tick: -404_000n, quote: USDG })).startTick, -404_000);
  assert.equal(readLaunch(v3Log({ address: a(0x77) })), null, "another contract");
  assert.equal(readLaunch(v3Log({ address: FACTORY })), null, "the first launchpad never emits it");
  assert.equal(readLaunch({ ...v3Log(), address: FACTORY_V3, topics: [LAUNCHED, ...v3Log().topics.slice(1)] }), null);
});

test("a launch of the first launchpad is read as before, with what it launched against", () => {
  const l = readLaunch(v2Log({ token: a(1), curve: a(2), creator: a(3), quote: USDG, target: 7_225_722_000n }));
  assert.deepEqual([l.version, l.token, l.curve, l.creator, l.quote, l.graduation], [2, a(1), a(2), a(3), USDG, 7_225_722_000n]);
});

test("the pool is worked out from the factory's record: the id is the one the launch opened", () => {
  assert.equal(v4PoolId(launchKey(TOKEN, ETH, record(), HOOK_V3)), POOL);
  // Against USDG, on either side of it.
  const [below, above] = ["0x408ba0d1c63c207843e5656b5464bb6ad6ded836", "0xf6595aedfa63d8ec75c8723544dac661136b86a9"];
  assert.equal(v4PoolId(launchKey(below, USDG, record(), HOOK_V3)), "0x0a5bd04792b149b628a7a4ea2a372f11bf5d44f8194e1e9963ab2f493f82311b");
  assert.equal(launchKey(below, USDG, record(), HOOK_V3).currency0, below);
  assert.equal(launchKey(above, USDG, record(), HOOK_V3).currency0, USDG);
});

// ---------------------------------------------------------------- amounts and prices

test("raw amounts become ETH by what they are: ETH, USDG's six decimals, or nothing", () => {
  assert.equal(toEth(ETH, null)(E18), 1);
  assert.equal(toEth(USDG, 2_000)(5_000_000_000n), 2.5);
  assert.equal(toEth(USDG, null), null);
  assert.equal(toEth("0x4a0e65a3eccec6dbe60ae065f2e7bb85fae35eea", 2_000), null, "a Stock Token");
});

test("what a V3 pool holds for sellers: nothing at the opening price, then what buyers put in", () => {
  const sqrtAt = (tick) => BigInt(Math.round(1.0001 ** (tick / 2) * 2 ** 96));
  const at = { liquidity: 41_100_304_256_121_642_060_962n };
  assert.ok(quoteInV3Pool({ ...at, sqrtPriceX96: sqrtAt(202_000), startTick: 202_000, tokenIs0: false }) < 1e6, "just opened");
  // Read from the chain in the evening: DexScreener listed 12.98 ETH in the pool a few minutes later.
  near(quoteInV3Pool({ ...at, sqrtPriceX96: 0xb0beeee7ad6e5947006b11b8efen, startTick: 202_000, tokenIs0: false }) / 1e18, 12.844454, 1e-6);
  // The token as currency0: the price goes the other way.
  const up = quoteInV3Pool({ liquidity: 10n ** 15n, sqrtPriceX96: sqrtAt(-380_000), startTick: -404_000, tokenIs0: true });
  near(up, 1e15 * (1.0001 ** -190_000 - 1.0001 ** -202_000), 1e-6);
  assert.equal(quoteInV3Pool({ liquidity: 10n ** 15n, sqrtPriceX96: sqrtAt(-404_010), startTick: -404_000, tokenIs0: true }), 0, "never below zero");
});

test("a pool's price reads the same whichever side the token is on", () => {
  assert.equal(quotePerToken(2n ** 97n, true), 4);
  assert.equal(quotePerToken(2n ** 97n, false), 0.25);
});

test("a thin V3 pool is judged as a curve is: every launch opens empty", () => {
  assert.deepEqual(liquidityFlag({ exitUsd: 1, quoteSymbol: "ETH", launchPool: true }), { points: 1, text: "Its launch pool holds only $1 in ETH to sell into" });
  assert.equal(liquidityFlag({ exitUsd: 1, quoteSymbol: "ETH" }).points, 3);
  assert.equal(liquidityFlag({ exitUsd: 5_000, quoteSymbol: "ETH", launchPool: true }).points, 1);
});

// ---------------------------------------------------------------- who bought

const [ROUTER, ROUTER2, BUYER, BUYER2] = [0xa0, 0xa1, 0xb1, 0xb2].map(a);
const row = (hash, from, to, value, block = 1) => ({ hash: h(hash), block, time: block, from, to, value });

test("a buyer is who was left with the tokens, not the routers they passed through", () => {
  const moves = poolMoves([row(1, PM, ROUTER, 100n), row(1, ROUTER, ROUTER2, 100n), row(1, ROUTER2, BUYER, 100n)], PM);
  assert.deepEqual(moves.map((m) => [m.wallet, m.raw]), [[BUYER, 100n]]);
  const sale = poolMoves([row(2, BUYER, ROUTER, 40n), row(2, ROUTER, PM, 40n)], PM);
  assert.deepEqual(sale.map((m) => [m.wallet, m.raw]), [[BUYER, -40n]]);
  assert.deepEqual(poolMoves([row(3, BUYER, BUYER2, 5n)], PM), [], "a plain transfer is no trade");
});

test("the launch itself: the supply's trip into the pool buys nothing, the creator's first buy counts", () => {
  const [, hook, locker, executor] = [...PLUMBING_V3];
  const launch = [row(1, ETH, FACTORY_V3, 1000n), row(1, FACTORY_V3, executor, 1000n), row(1, executor, PM, 999n), row(1, executor, locker, 1n), row(1, PM, hook, 130n), row(1, hook, DEV, 130n)];
  assert.deepEqual(poolMoves(launch, PM, PLUMBING_V3).map((m) => [m.wallet, m.raw]), [[DEV, 130n]]);
});

test("Holders and Insider Check read the same rows: the first one kept for the launch's time, then the buys", () => {
  const t = (hash, from, to, value, blockNumber) => ({ hash: h(hash), from, to, value: String(value), blockNumber: String(blockNumber), timeStamp: String(blockNumber) });
  const rows = settled([t(1, ETH, FACTORY_V3, 1000, 10), t(1, FACTORY_V3, PM, 1000, 10), t(2, PM, ROUTER, 7, 12), t(2, ROUTER, BUYER, 7, 12), t(3, BUYER, PM, 7, 13)], PM);
  assert.deepEqual(rows.map((r) => [r.from, r.to, r.value, r.blockNumber]), [[ETH, FACTORY_V3, "1000", "10"], [PM, BUYER, "7", "12"]]);
  for (const x of PLUMBING_V3) assert.equal(infraKind(x, null, true, null), "launch");
  assert.equal(infraKind(HOOK_V3, null, true, null, lib.CHAINS.base), null, "only on Robinhood Chain");
});

test("Insider Check reads a V3 launch transaction: its event, its people, its plumbing", () => {
  const log = (hash, name, parameters) => ({ address: { hash }, decoded: { method_call: `${name}(…)`, parameters } });
  const tx = { hash: h(1), block_number: 1, from: { hash: DEV }, to: { hash: FACTORY_V3, name: "ERC1967Proxy" }, value: "252914426773505977" };
  const logs = [log(FACTORY_V3, "TokenLaunchedInstant", [{ name: "token", value: TOKEN }, { name: "deployer", value: DEV }, { name: "pairToken", value: ETH }])];
  const f = launchFacts(tx, logs);
  assert.deepEqual([f.version, f.token, f.creator, f.curve, f.exempted.length, f.beyond.length], [3, TOKEN, DEV, null, 0, 0]);
  for (const x of PLUMBING_V3) assert.ok(f.standard.includes(x));
  assert.equal(launchFacts(tx, [{ ...logs[0], address: { hash: a(0x77) } }]), null, "a copy of the factory");
});

test("Token Chart reads a V3 token's own pool, and no curve", async () => {
  const key = launchKey(TOKEN, ETH, record(), HOOK_V3);
  const pools = await launchPools(TOKEN, record({ version: 3, key, pool: POOL }));
  assert.deepEqual(pools.map((p) => [p.id, p.venue, p.token, p.quote, p.tokenIs0]), [[POOL, "uniswap-v4", TOKEN, ETH, false]]);
});

// ---------------------------------------------------------------- the APIs, on a made-up chain

const factoryAbi = parseAbi([
  "struct Launch { address token; address curve; address deployer; address creatorFeeRecipient; address pairToken; uint256 graduationThreshold; uint24 poolFee; int24 tickSpacing; uint16 creatorTaxBps; bool buybackEnabled; uint8 phase; uint256 sweptQuote; uint256 sweptTokens; uint64 sweptAt; bool exists; }",
  "function getLaunchedToken(address token) view returns (Launch)",
  "function hookOf(address token) view returns (address)",
  "function getSlot0(bytes32 id) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
  "function getLiquidity(bytes32 id) view returns (uint128)",
  "function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)",
  "function isLauncher(address) view returns (bool)",
  "function beneficiary() view returns (address)",
  "function isBook(address) view returns (bool)",
  "function creator() view returns (address)",
]);
const abi = [...erc20Abi, ...factoryAbi];
const LATEST = BLOCK + 100_000n;
const NOW = Math.floor(Date.now() / 1000);

/** A chain with these logs and these launch records. ETH is $2,000. DexScreener lists nothing. */
function chain({ logs, records = {}, liquidity = 0n, sqrt = 2n ** 96n, codes = {}, unread = [], curveRecords = {}, launchers = {}, books = {} }) {
  const answer = (to, data) => {
    const { functionName, args } = decodeFunctionData({ abi, data });
    const result = {
      name: "Token", symbol: "TKN", totalSupply: 1_000_000_000n * E18, balanceOf: 0n, decimals: to === "0x71041dddad3595f9ced3dccfbe3d1f4b0a16bb70" ? 8 : 18,
      latestRoundData: [1n, 2_000n * 10n ** 8n, BigInt(NOW), BigInt(NOW), 1n], getSlot0: [sqrt, 0, 0, 0], getLiquidity: liquidity, hookOf: HOOK_V3,
      getLaunchedToken: (to === FACTORY_V3 ? records : curveRecords)[args?.[0]?.toLowerCase()] ?? record({ exists: false }),
      // The factories know their own; a made-up launcher answers beneficiary() all the same.
      isLauncher: to === lib.LAUNCHER_FACTORY && Boolean(launchers[args?.[0]?.toLowerCase()]?.real), beneficiary: launchers[to]?.beneficiary ?? ETH,
      isBook: to === lib.BOOK_FACTORY && Boolean(books[args?.[0]?.toLowerCase()]?.real), creator: books[to]?.creator ?? ETH,
    }[functionName];
    return encodeFunctionResult({ abi, functionName, result });
  };
  const one = ({ id, method, params }) => {
    const ok = (result) => ({ jsonrpc: "2.0", id, result });
    if (method === "eth_blockNumber") return ok(toHex(LATEST));
    if (unread.includes(method) || unread.includes(params[0]?.toLowerCase?.())) return { jsonrpc: "2.0", id, error: { code: -32000, message: "unavailable" } };
    if (method === "eth_getTransactionReceipt") {
      const own = logs.filter((l) => l.transactionHash === params[0]).map((l) => ({ ...l, blockHash: h(1), transactionIndex: "0x0", removed: false }));
      return ok({ transactionHash: params[0], blockHash: h(1), blockNumber: own[0].blockNumber, transactionIndex: "0x0", from: DEV, to: PM, status: "0x1", type: "0x2", gasUsed: "0x1", cumulativeGasUsed: "0x1", effectiveGasPrice: "0x1", contractAddress: null, logsBloom: "0x", logs: own });
    }
    if (method === "eth_getCode") return ok(codes[params[0].toLowerCase()] ?? "0x");
    if (method === "eth_getBlockByNumber") return ok({ number: params[0], hash: h(1), parentHash: h(0), timestamp: toHex(NOW - 3_600), transactions: [], logsBloom: null, nonce: null });
    if (method === "eth_getLogs") {
      const f = params[0];
      const where = [f.address].flat().filter(Boolean).map((x) => x.toLowerCase());
      const fits = (l) => (!where.length || where.includes(l.address)) && BigInt(l.blockNumber) >= BigInt(f.fromBlock) && BigInt(l.blockNumber) <= BigInt(f.toBlock) && (f.topics ?? []).every((t, i) => t === null || [t].flat().includes(l.topics[i]));
      return ok(logs.filter(fits));
    }
    if (method === "eth_call") {
      const { to, data } = params[0];
      if (to.toLowerCase() !== "0xca11bde05977b3631167028862be2a173976ca11") return ok(answer(to.toLowerCase(), data));
      const { args } = decodeFunctionData({ abi: multicall3Abi, data });
      return ok(encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result: args[0].map((c) => ({ success: true, returnData: answer(c.target.toLowerCase(), c.callData) })) }));
    }
    return { jsonrpc: "2.0", id, error: { code: -32601, message: `not expected: ${method}` } };
  };
  return async (url, init) => {
    if (String(url).includes("dexscreener")) return Response.json({ pairs: [] });
    if (String(url).includes("launchapi.ponsfamily.com")) return Response.json({ deployers: [NEW_SENDER, "nonsense"] });
    const body = JSON.parse(init.body);
    return Response.json(Array.isArray(body) ? body.map(one) : one(body));
  };
}
async function ask(handler, query) {
  let out;
  const res = { setHeader() {}, status(status) { return { json: (body) => { out = { status, body }; }, send: (body) => { out = { status, body: typeof body === "string" ? JSON.parse(body) : body }; }, end() {} }; } };
  await handler({ method: "GET", headers: {}, query, url: "/" }, res);
  return out;
}
const NEW_SENDER = a(0x5e9d); // a wallet Pons added after the list in the code
let li = 0;
const move = (token, tx, from, to, value, block) => ({ address: token, topics: [lib.TRANSFER, pad(from), pad(to)], data: `0x${word(value)}`, blockNumber: toHex(block), transactionHash: tx, logIndex: toHex(li++) });
const swap = (pool, tx, amount0, amount1, block, sqrt) => ({ address: PM, topics: [V4_SWAP, pool, pad(ROUTER)], data: `0x${word(amount0)}${word(amount1)}${word(sqrt)}${word(0n)}${word(0n)}${word(0n)}`, blockNumber: toHex(block), transactionHash: tx, logIndex: toHex(li++) });
const M = 1_000_000n * E18; // a million tokens: 0.1% of the supply

/** A V3 launch of `token`: the creator takes 13% in the launch, then what `after` adds. */
function v3Story(token, { quote = ETH, tick = 202_000n, after = () => [] } = {}) {
  const pool = v4PoolId(launchKey(token, quote, record(), HOOK_V3));
  const [, hook, , executor] = [...PLUMBING_V3];
  const tokenIs0 = BigInt(token) < BigInt(quote);
  const pay = (paid, got, tx, block, sqrt = 2n ** 96n) => (tokenIs0 ? swap(pool, tx, got, -paid, block, sqrt) : swap(pool, tx, -paid, got, block, sqrt));
  const t0 = h(BigInt(token) * 16n);
  return {
    pool,
    records: { [token]: record({ token, pairToken: quote }) },
    logs: [
      v3Log({ token, quote, tick, tx: t0 }),
      move(token, t0, ETH, FACTORY_V3, 1000n * M, BLOCK), move(token, t0, FACTORY_V3, executor, 1000n * M, BLOCK), move(token, t0, executor, PM, 1000n * M, BLOCK),
      pay(E18 / 4n, 130n * M, t0, BLOCK), move(token, t0, PM, hook, 130n * M, BLOCK), move(token, t0, hook, DEV, 130n * M, BLOCK),
      ...after({ token, pool, pay }),
    ],
  };
}

test("Token Risk on a V3 token runs every launch check, and says what the creator handed out", async (t) => {
  const token = a(0xf1a1);
  const LOCK = a(0x10c);
  const story = v3Story(token, {
    after: ({ pay }) => [
      // 11% to two wallets, 2% to a contract (a time lock): only the wallets count.
      move(token, h(21), DEV, a(0xe1), 60n * M, BLOCK + 500n), move(token, h(22), DEV, a(0xe2), 50n * M, BLOCK + 600n), move(token, h(23), DEV, LOCK, 20n * M, BLOCK + 700n),
      // A buy through a router.
      pay(E18, 10n * M, h(24), BLOCK + 800n, 2n ** 109n), move(token, h(24), PM, ROUTER, 10n * M, BLOCK + 800n), move(token, h(24), ROUTER, BUYER, 10n * M, BLOCK + 800n),
    ],
  });
  t.mock.method(globalThis, "fetch", chain({ ...story, codes: { [LOCK]: "0x6001" }, sqrt: 2n ** 109n, liquidity: 10n ** 22n }));
  const { status, body } = await ask(risk, { token });
  assert.equal(status, 200);
  assert.deepEqual(body.risk.checks, { ran: ["holderConcentration", "creatorHoldings", "creatorSales", "launchBlockBuyers", "holderCount", "creatorTransfers", "botVolume", "sells24h", "liquidity"], notRun: [] });
  assert.deepEqual([body.launch.launchpad, body.launch.curve, body.launch.pool, body.launch.creator], ["Pons V3", null, story.pool, DEV]);
  assert.deepEqual(body.supply.creatorSent, { wallets: 2, percent: 11 });
  assert.ok(body.risk.flags.some((f) => f.text === "The creator sent 11.0% of the supply to 2 other wallets, without selling it"));
  assert.ok(!body.risk.flags.some((f) => /sold at least half/.test(f.text)), "giving isn't selling");
  assert.deepEqual([body.trading.buys, body.trading.sells, body.trading.uniqueBuyers, body.trading.curve], [2, 0, 2, null]);
  assert.equal(body.trading.volumeEth, 1.25);
  assert.equal(body.supply.launchBlockBuyers, 1);
  assert.equal(body.market.priceEth, 2 ** -26);
  assert.equal(body.market.exitLiquidityFrom, "the launch pool, read from the chain", "DexScreener doesn't list it yet");
  assert.equal(body.market.exitLiquidityUsd, Math.round((quoteInV3Pool({ sqrtPriceX96: 2n ** 109n, liquidity: 10n ** 22n, startTick: 202_000, tokenIs0: false }) / 1e18) * 2_000));
});

test("a V3 creator who sells is caught; one who adds liquidity isn't called a seller", async (t) => {
  const seller = a(0xf1a2);
  const sold = v3Story(seller, { after: ({ pay }) => [pay(-E18 / 5n, -100n * M, h(31), BLOCK + 500n), move(seller, h(31), DEV, ROUTER, 100n * M, BLOCK + 500n), move(seller, h(31), ROUTER, a(0xfee), 8n * M, BLOCK + 500n), move(seller, h(31), ROUTER, PM, 92n * M, BLOCK + 500n)] });
  t.mock.method(globalThis, "fetch", chain(sold));
  const one = await ask(risk, { token: seller });
  assert.ok(one.body.risk.flags.some((f) => f.text === "The creator has sold at least half of what they bought"));
  assert.equal(one.body.supply.creatorSent.percent, 0, "a fee taken out of a sale is not a gift");
  const keeper = a(0xf1a3);
  const added = v3Story(keeper, { after: () => [move(keeper, h(41), DEV, PM, 100n * M, BLOCK + 500n)] });
  t.mock.method(globalThis, "fetch", chain(added));
  const two = await ask(risk, { token: keeper });
  assert.ok(!two.body.risk.flags.some((f) => /sold at least half/.test(f.text)));
});

test("a creator can't hide behind a contract that hands tokens out, nor behind another pool", async (t) => {
  const SENDER = a(0x5e4d);
  const spread = a(0xf1c1);
  const one = v3Story(spread, { after: () => [move(spread, h(91), DEV, SENDER, 90n * M, BLOCK + 500n), move(spread, h(91), SENDER, a(0xe1), 50n * M, BLOCK + 500n), move(spread, h(91), SENDER, a(0xe2), 40n * M, BLOCK + 500n)] });
  t.mock.method(globalThis, "fetch", chain({ ...one, codes: { [SENDER]: "0x6001" } }));
  assert.deepEqual((await ask(risk, { token: spread })).body.supply.creatorSent, { wallets: 2, percent: 9 });
  const side = a(0xf1c2);
  const two = v3Story(side, { after: () => [swap(h(0x51de), h(92), 0n - 5n, 5n, BLOCK + 500n, 2n ** 96n), move(side, h(92), DEV, PM, 100n * M, BLOCK + 500n)] });
  t.mock.method(globalThis, "fetch", chain(two));
  const sold = (await ask(risk, { token: side })).body;
  assert.ok(sold.risk.flags.some((f) => /sold at least half/.test(f.text)), "sold in a pool that isn't the launch's");
});

test("what couldn't be read is named, never taken for nothing", async (t) => {
  const token = a(0xf1c3);
  const lost = v3Story(token, { after: () => [move(token, h(93), DEV, PM, 100n * M, BLOCK + 500n)] });
  t.mock.method(globalThis, "fetch", chain({ ...lost, unread: ["eth_getTransactionReceipt"] }));
  const one = (await ask(risk, { token })).body.risk.checks;
  assert.ok(one.notRun.includes("creatorSales") && !one.ran.includes("creatorSales"));
  const other = a(0xf1c4);
  const blind = v3Story(other, { after: () => [move(other, h(94), DEV, a(0xe7), 100n * M, BLOCK + 500n)] });
  t.mock.method(globalThis, "fetch", chain({ ...blind, unread: [a(0xe7)] }));
  const two = (await ask(risk, { token: other })).body;
  assert.ok(two.risk.checks.notRun.includes("creatorTransfers"));
  assert.equal(two.supply.creatorSent, null);
  t.mock.method(globalThis, "fetch", chain({ logs: [], unread: ["eth_call"] }));
  await assert.rejects(lib.curveQuote(a(0xf1c5)), "never read as ETH");
});

test("Token Lookup prices a V3 token from its own pool, in ETH or USDG, and says when it has no dollar price", async (t) => {
  const inEth = a(0xf1a4);
  t.mock.method(globalThis, "fetch", chain(v3Story(inEth, { after: ({ pay }) => [pay(E18, 10n * M, h(51), BLOCK + 10n, 2n ** 109n)] })));
  const one = await ask(price, { token: inEth });
  assert.deepEqual([one.status, one.body.priceEth, one.body.priceUsd, one.body.venue, one.body.lastTrade.side], [200, 2 ** -26, 2_000 * 2 ** -26, "uniswap-v4", "buy"]);
  // Against USDG with the token as currency0: 1 token = 2^-60 raw USDG per raw token, so 1e12 times that in dollars.
  const inUsdg = a(0xf1a5);
  t.mock.method(globalThis, "fetch", chain(v3Story(inUsdg, { quote: USDG, tick: -404_000n, after: ({ pay }) => [pay(-5_000_000n, -10n * M, h(52), BLOCK + 10n, 2n ** 66n)] })));
  const two = await ask(price, { token: inUsdg });
  near(two.body.priceUsd, 2 ** -60 * 1e12, 1e-12);
  assert.equal(two.body.lastTrade.side, "sell");
  const stock = a(0xf1a6);
  t.mock.method(globalThis, "fetch", chain(v3Story(stock, { quote: "0x4a0e65a3eccec6dbe60ae065f2e7bb85fae35eea" })));
  const three = await ask(price, { token: stock });
  assert.deepEqual([three.status, three.body.error], [404, "no_price"]);
});

test("a V3 token nobody has traded has no price: never the last trade of some other token's curve", async (t) => {
  const token = a(0xf1a8);
  const story = v3Story(token);
  const foreign = { address: a(0xc9), topics: [lib.BUY, pad(BUYER), pad(BUYER)], data: `0x${word(E18)}${word(M)}${word(0n)}${word(0n)}`, blockNumber: toHex(BLOCK + 9n), transactionHash: h(71), logIndex: "0x0" };
  t.mock.method(globalThis, "fetch", chain({ ...story, logs: [story.logs[0], foreign] }));
  const { status, body } = await ask(price, { token });
  assert.deepEqual([status, body.message], [404, "No trades in this token's pool yet."]);
});

test("Token Risk counts buys, sales and volume on a pool against USDG, with the token on either side", async (t) => {
  for (const [token, tick] of [[a(0xf1a9), -404_000n], ["0xf6595aedfa63d8ec75c8723544dac661136b86a9", 404_000n]]) {
    // The first buy costs 0.25e18 raw in v3Story, meant for ETH: replaced by 500 USDG.
    const story = v3Story(token, { quote: USDG, tick, after: ({ pay }) => [pay(2_000_000_000n, 10n * M, h(81), BLOCK + 10n), pay(-1_500_000_000n, -5n * M, h(82), BLOCK + 20n)] });
    story.logs = story.logs.filter((l) => !(l.topics[0] === V4_SWAP && BigInt(l.blockNumber) === BLOCK));
    t.mock.method(globalThis, "fetch", chain(story));
    const { body } = await ask(risk, { token });
    assert.deepEqual([body.launch.quote.symbol, body.trading.buys, body.trading.sells, body.trading.volumeEth], ["USDG", 1, 1, 1.75], token);
  }
});

test("a V3 launch whose record can't be read is an error, never a token with no launch", async (t) => {
  const token = a(0xf1a7);
  t.mock.method(console, "error", () => {});
  t.mock.method(globalThis, "fetch", chain({ ...v3Story(token), records: {} }));
  assert.equal((await ask(price, { token })).status, 502);
  assert.equal((await ask(risk, { token })).status, 502);
});

test("New Launches lists both launchpads, newest first, each amount in ETH whatever it launched against", async (t) => {
  const [old, eth3, usdg3] = [a(0xf1b1), a(0xf1b2), a(0xf1b3)];
  const CURVE = a(0xc7);
  const at = (l, block) => ({ ...l, blockNumber: toHex(block) });
  const e = v3Story(eth3, { after: ({ token, pay }) => [pay(E18, 10n * M, h(61), BLOCK + 10n, 2n ** 109n), move(token, h(61), PM, ROUTER, 10n * M, BLOCK + 10n), move(token, h(61), ROUTER, BUYER, 10n * M, BLOCK + 10n)] });
  const u = v3Story(usdg3, { quote: USDG, tick: -404_000n });
  u.logs[0] = at(u.logs[0], BLOCK + 5n);
  const v2 = v2Log({ token: old, curve: CURVE, creator: DEV, quote: USDG, target: 8_000_000_000n, block: BLOCK - 5n });
  const buy = { address: CURVE, topics: [lib.BUY, pad(BUYER), pad(BUYER)], data: `0x${word(2_000_000_000n)}${word(400n * M)}${word(0n)}${word(0n)}`, blockNumber: toHex(BLOCK), transactionHash: h(62), logIndex: "0x0" };
  t.mock.method(globalThis, "fetch", chain({ logs: [v2, buy, ...e.logs, ...u.logs], records: { ...e.records, ...u.records } }));
  const { body } = await ask(launches, { limit: "3", group: "0" });
  // One creator, three launches in half a second, on both launchpads: one entry when they're grouped.
  const grouped = (await ask(launches, { limit: "3" })).body;
  assert.deepEqual([grouped.launches, grouped.bursts.map((b) => [b.creator, b.tokens])], [[], [[DEV, [old, eth3, usdg3]]]]);
  assert.deepEqual(body.launches.map((l) => [l.token, l.launchpad]), [[usdg3, "Pons V3"], [eth3, "Pons V3"], [old, "Pons V2"]]);
  const [, three, two] = body.launches;
  assert.deepEqual([three.curve, three.pool, three.curveProgress, three.quote.symbol], [null, e.pool, null, "ETH"]);
  assert.deepEqual(three.trades, { buys: 2, sells: 0, uniqueBuyers: 2, holdingBuyers: 0, volumeEth: 1.25 });
  assert.equal(three.priceEth, 2 ** -26);
  // 2,000 USDG at $2,000 an ETH is 1 ETH: a quarter of the way to 8,000 USDG.
  assert.deepEqual([two.trades.volumeEth, two.curveProgress.targetEth, two.curveProgress.percent, two.quote.symbol], [1, 4, 25, "USDG"]);
  near(two.priceUsd, 2_000 / 400_000_000, 1e-9);
});

test("a launch sent by Pons's Launch API belongs to the wallet it was made for, on every API", async (t) => {
  const OWNER = a(0x0e9);
  const RECIPIENT = a(0x4ec); // where the owner has since sent the fees: not the creator
  for (const [token, sender] of [[a(0xf1d1), "0xc5ccee2078835f6d1a41147b1f6f589ca90f750a"], [a(0xf1d2), NEW_SENDER]]) {
    const pool = v4PoolId(launchKey(token, ETH, record(), HOOK_V3));
    const registered = (memecoin, creator) => ({ address: HOOK_V3, topics: [lib.POOL_REGISTERED, pool], data: `0x${pad(memecoin).slice(2)}${pad(ETH).slice(2)}${pad(creator).slice(2)}`, blockNumber: toHex(BLOCK), transactionHash: h(1), logIndex: "0x3" });
    const logs = [v3Log({ token, creator: sender }), registered(token, OWNER)];
    const records = { [token]: record({ token, deployer: sender, creatorFeeRecipient: RECIPIENT }) };
    const fetch = chain({ logs, records });
    t.mock.method(globalThis, "fetch", fetch);
    const r = (await ask(risk, { token })).body;
    assert.equal(r.launch.creator, OWNER);
    const found = await lib.findLaunch(token, LATEST);
    assert.deepEqual([found.creator, found.sender], [OWNER, sender]);
  }
  // Who it was made for can't be read: an error, never Pons's wallet as the creator.
  const lost = a(0xf1d3);
  t.mock.method(console, "error", () => {});
  t.mock.method(globalThis, "fetch", chain({ logs: [v3Log({ token: lost, creator: NEW_SENDER })], records: { [lost]: record({ token: lost }) } }));
  assert.equal((await ask(risk, { token: lost })).status, 502);
  const listed = (await ask(launches, { limit: "1" })).body.launches[0];
  assert.deepEqual([listed.token, listed.creator], [lost, null]);
  assert.equal(lib.registeredCreator({ topics: [lib.POOL_REGISTERED, h(1)], data: `0x${pad(a(1)).slice(2)}${pad(ETH).slice(2)}${pad(OWNER).slice(2)}` }, a(2)), null, "another token's pool");
});

test("Insider Check doesn't tie together strangers who launched through Pons's API", () => {
  const SENDER = "0xc5ccee2078835f6d1a41147b1f6f589ca90f750a";
  const log = (hash, name, p) => ({ address: { hash }, decoded: { method_call: `${name}(…)`, parameters: Object.entries(p).map(([k, value]) => ({ name: k, value })) } });
  // The registration is read raw: the explorer may not have decoded it.
  const raw = (hash, memecoin, creator) => ({ address: { hash }, decoded: null, topics: [lib.POOL_REGISTERED, h(2), null, null], data: `0x${pad(memecoin).slice(2)}${pad(ETH).slice(2)}${pad(creator).slice(2)}` });
  const made = (token, owner, extra = []) =>
    launchFacts({ hash: h(1), block_number: 1, from: { hash: SENDER }, to: { hash: FACTORY_V3 }, value: "500000000000000" }, [...(owner ? [raw(HOOK_V3, token, owner)] : []), ...extra, log(FACTORY_V3, "TokenLaunchedInstant", { token, deployer: SENDER, pairToken: ETH })]);
  const [one, two] = [made(a(1), a(0xa11)), made(a(2), a(0xa12))];
  assert.deepEqual([one.creator, one.people], [a(0xa11), [a(0xa11)]]);
  assert.deepEqual(compareLaunch(one, two), { sharedExempted: [], sameDevBuy: false, sameCreator: false }, "the launch fee is everyone's, not a shared first buy");
  assert.equal(compareLaunch(one, made(a(3), a(0xa11))).sameCreator, true);
  assert.equal(made(a(4), a(0xa11), [log(HOOK_V3, "DevBuyExecuted", { poolId: h(2), recipient: a(0xa11), quoteIn: "250000000000000000", tokensOut: "1" })]).devBuyWei, "250000000000000000");
  assert.deepEqual([made(a(5), null).creator, made(a(5), null).people], [null, []], "never Pons's wallet");
  assert.equal(made(a(5), null, [raw(a(0x99), a(5), a(0xbad))]).creator, null, "registered by something that isn't a launch hook");
  const HOOK2 = a(0x400c);
  const named = { address: { hash: FACTORY_V3 }, decoded: null, topics: ["0x85233385d7c2d337976a76494ae7c60c53442ad0843d53bbbcbe028bdc35c851", pad(a(5)), pad(HOOK2), null], data: "0x" };
  assert.equal(made(a(5), null, [named, raw(HOOK2, a(5), a(0xa11))]).creator, a(0xa11), "another hook Pons approved");
});

test("a launch through the relay belongs to the wallet behind it, not to the contract made for it", async (t) => {
  const [token, WALLET, THROWAWAY] = [a(0xf1e1), a(0x0a1), a(0x7a7a)];
  const BLOCK2 = lib.RELAY_START + 5_000_000n;
  assert.ok(BLOCK2 > lib.RELAY_START && BLOCK2 < LATEST + 1_000_000n);
  const [, hook] = [...PLUMBING_V3];
  const relayLog = (over = {}) => ({ address: lib.LAUNCH_RELAY, topics: [lib.RELAYED, pad(WALLET)], data: pad(THROWAWAY), blockNumber: toHex(BLOCK), transactionHash: h(1), logIndex: "0x2", ...over });
  const pool = v4PoolId(launchKey(token, ETH, record(), HOOK_V3));
  const logs = [
    v3Log({ token, creator: THROWAWAY }), relayLog(), move(token, h(1), ETH, FACTORY_V3, 1000n * M, BLOCK), move(token, h(1), FACTORY_V3, PM, 1000n * M, BLOCK),
    swap(pool, h(1), -E18, 200n * M, BLOCK, 2n ** 96n), move(token, h(1), PM, hook, 200n * M, BLOCK), move(token, h(1), hook, THROWAWAY, 200n * M, BLOCK), move(token, h(1), THROWAWAY, WALLET, 200n * M, BLOCK),
  ];
  const records = { [token]: record({ token, deployer: THROWAWAY }) };
  t.mock.method(globalThis, "fetch", chain({ logs, records }));
  const { body } = await ask(risk, { token });
  assert.deepEqual([body.launch.creator, body.launch.through, body.supply.creatorPercent], [WALLET, THROWAWAY, 20]);
  assert.ok(body.risk.flags.some((f) => f.text === "The creator still holds 20.0% of total supply"));
  const other = a(0xf1e2);
  t.mock.method(globalThis, "fetch", chain({ logs: [v3Log({ token: other, creator: THROWAWAY, block: BLOCK + 50n }), relayLog({ blockNumber: toHex(BLOCK + 50n) })], records: { [other]: record({ token: other }) } }));
  // A fresh limit, since New Launches keeps its answers for a while.
  assert.equal((await ask(launches, { limit: "2" })).body.launches[0].creator, WALLET);
  assert.equal(lib.relayedFor([relayLog({ address: a(0x99) })], THROWAWAY), null, "a copy of the event");
  assert.equal(lib.relayedFor([relayLog()], a(0x7b7b)), null, "another launch's");
  const log = (hash, name, p) => ({ address: { hash }, decoded: { method_call: `${name}(…)`, parameters: Object.entries(p).map(([k, value]) => ({ name: k, value })) } });
  const f = launchFacts({ hash: h(1), block_number: 1, from: { hash: WALLET }, to: { hash: lib.LAUNCH_RELAY }, value: "1" }, [{ ...relayLog(), address: { hash: lib.LAUNCH_RELAY }, topics: [...relayLog().topics, null, null] }, log(FACTORY_V3, "TokenLaunchedInstant", { token, deployer: THROWAWAY, pairToken: ETH })]);
  assert.deepEqual([f.creator, f.people], [WALLET, [WALLET]]);
  assert.ok(f.standard.includes(THROWAWAY), "its contract isn't an early buyer");
});

const [OPENER, LAUNCHER, BOOK, FEES, BOT] = [a(0x0b1), a(0x1a1), a(0xb00c), a(0xfee5), a(0xb07)];
const booked = (token, launcher = LAUNCHER, block = BLOCK, tx = h(1)) => ({ address: launcher, topics: [lib.BOOK_LAUNCHED, pad(FEES), pad(token)], data: `0x${word(0n)}${word(0n)}`, blockNumber: toHex(block), transactionHash: tx, logIndex: "0x8" });

test("a launch by the shared launcher belongs to the wallet behind it, itself or through a book it opened", async (t) => {
  const X = lib.BOOK_LAUNCHER;
  for (const [token, launchers, books] of [
    [a(0xf1f1), { [LAUNCHER]: { real: true, beneficiary: OPENER } }, {}],
    [a(0xf1f2), { [LAUNCHER]: { real: true, beneficiary: BOOK } }, { [BOOK]: { real: true, creator: OPENER } }],
    // A contract that only says it is a book: who owns the launch is that contract, whoever it names.
    [a(0xf1f3), { [LAUNCHER]: { real: true, beneficiary: BOOK } }, { [BOOK]: { real: false, creator: OPENER } }],
  ]) {
    // Somebody else's contract copies the event for the same token in the same block, first, and names another wallet.
    const FAKE = a(0xfa4e);
    const logs = [v3Log({ token, creator: X }), booked(token, FAKE), booked(token)];
    t.mock.method(globalThis, "fetch", chain({ logs, records: { [token]: record({ token, deployer: X, creatorFeeRecipient: FEES }) }, launchers: { ...launchers, [FAKE]: { real: false, beneficiary: a(0xbad) } }, books }));
    const { status, body } = await ask(risk, { token });
    const want = books[BOOK]?.real === false ? BOOK : OPENER;
    assert.deepEqual([status, body.launch.creator, body.launch.through], [200, want, X]);
  }
  // Who it was for can't be read: an error, or no creator in New Launches. Never the launcher, never who set it off.
  t.mock.method(console, "error", () => {});
  let block = BLOCK + 60n;
  for (const [token, over, creator = null] of [
    [a(0xf1f4), { launchers: {} }],
    [a(0xf1f5), { launchers: { [LAUNCHER]: { real: true, beneficiary: ETH } } }],
    // Only its pool can't be read: New Launches still knows who it was for, and leaves its trades out.
    [a(0xf1f6), { launchers: { [LAUNCHER]: { real: true, beneficiary: OPENER } }, records: {} }, OPENER],
  ]) {
    const logs = [v3Log({ token, creator: X, block }), booked(token, LAUNCHER, block)];
    t.mock.method(globalThis, "fetch", chain({ logs, records: { [token]: record({ token, deployer: X }) }, ...over }));
    assert.equal((await ask(risk, { token })).status, 502);
    // Each asks for its own number of launches, since New Launches keeps its answers for a while.
    const listed = (await ask(launches, { limit: String(4 + Number(block - BLOCK - 60n)) })).body.launches[0];
    assert.deepEqual([listed.token, listed.creator], [token, creator]);
    if (creator) assert.equal(listed.trades, null);
    block += 1n;
  }
});

test("Dev Wallet finds a wallet's launches by the shared launcher, its own and its books', and nobody else's", async (t) => {
  const [mine, viaBook, never, theirs] = [a(0x1a2), a(0x1a3), a(0x1a4), a(0x1a5)];
  const at = toHex(lib.BOOK_LAUNCHER_START + 10n);
  const made = (launcher, owner) => ({ address: lib.LAUNCHER_FACTORY, topics: [lib.LAUNCHER_MADE, pad(launcher), pad(owner)], data: "0x", blockNumber: at, transactionHash: h(70), logIndex: "0x0" });
  const opened = (book, by) => ({ address: lib.BOOK_FACTORY, topics: [lib.BOOK_MADE, pad(book), pad(by), pad(lib.LAUNCHER_FACTORY)], data: "0x", blockNumber: at, transactionHash: h(71), logIndex: "0x0" });
  const logs = [
    opened(BOOK, OPENER), opened(a(0xb00d), a(0x999)), made(mine, OPENER), made(viaBook, BOOK), made(never, OPENER), made(theirs, a(0xb00d)),
    booked(a(0xe1), mine, BLOCK, h(81)), booked(a(0xe2), viaBook, BLOCK + 5n, h(82)), booked(a(0xe3), theirs, BLOCK, h(83)), booked(a(0xe4), a(0xfa4e), BLOCK, h(84)),
  ];
  t.mock.method(globalThis, "fetch", chain({ logs }));
  const found = await bookLaunchesBy(OPENER, 0n, LATEST);
  assert.deepEqual(found.map((l) => [l.token, l.tx, l.block]), [[a(0xe1), h(81), BLOCK], [a(0xe2), h(82), BLOCK + 5n]]);
  assert.deepEqual(await bookLaunchesBy(a(0x12345), 0n, LATEST), []);
  assert.deepEqual(await bookLaunchesBy(OPENER, 0n, lib.BOOK_LAUNCHER_START - 1n), []);
});

test("Insider Check doesn't tie together strangers whose launches the same bot set off", async () => {
  const log = (hash, name, p) => ({ address: { hash }, decoded: { method_call: `${name}(…)`, parameters: Object.entries(p).map(([k, value]) => ({ name: k, value })) } });
  const facts = (token) => launchFacts({ hash: h(1), block_number: Number(BLOCK), from: { hash: BOT }, to: { hash: LAUNCHER }, value: "0" }, [log(FACTORY_V3, "TokenLaunchedInstant", { token, deployer: lib.BOOK_LAUNCHER, pairToken: ETH })]);
  const [one, two] = [facts(a(1)), facts(a(2))];
  assert.deepEqual([one.creator, one.people], [null, []], "neither the bot nor the launcher");
  assert.equal(compareLaunch(one, two).sameCreator, false);
  const asked = [];
  const full = await withCreator(one, async (l) => (asked.push(l), OPENER));
  assert.deepEqual(asked, [{ version: 3, token: a(1), creator: lib.BOOK_LAUNCHER, block: BLOCK }]);
  assert.deepEqual([full.creator, full.people, full.standard.includes(OPENER), full.standard.includes(lib.BOOK_LAUNCHER)], [OPENER, [OPENER], true, true]);
  assert.equal((await withCreator(one, async () => { throw new Error("unavailable"); })).creator, null);
  assert.equal(compareLaunch(full, await withCreator(two, async () => OPENER)).sameCreator, true);
  assert.equal(compareLaunch(full, await withCreator(two, async () => a(0x0b2))).sameCreator, false);
});

test("a token Pons's Launch API made on the first launchpad belongs to who gets its fees, never to Pons's wallet", async (t) => {
  const SENDER = "0xc5ccee2078835f6d1a41147b1f6f589ca90f750a";
  const [token, CURVE] = [a(0xf1c1), a(0xc8)];
  const log = (hash, name, p) => ({ address: { hash }, decoded: { method_call: `${name}(…)`, parameters: Object.entries(p).map(([k, value]) => ({ name: k, value })) } });
  const f = launchFacts({ hash: h(1), block_number: Number(BLOCK), from: { hash: SENDER }, to: { hash: FACTORY }, value: "1" }, [log(FACTORY, "TokenLaunched", { token, curve: CURVE, deployer: SENDER })]);
  assert.deepEqual([f.version, f.creator, f.people], [2, null, []]);
  const logs = [v2Log({ token, curve: CURVE, creator: SENDER, target: 4n * E18, block: BLOCK + 70n })];
  t.mock.method(globalThis, "fetch", chain({ logs, curveRecords: { [token]: record({ token, curve: CURVE, deployer: SENDER, creatorFeeRecipient: OPENER }) } }));
  assert.equal((await withCreator(f, async (l) => (await lib.launchedFor(l)).creator)).creator, OPENER);
  assert.equal((await ask(launches, { limit: "7" })).body.launches[0].creator, OPENER);
  t.mock.method(globalThis, "fetch", chain({ logs }));
  assert.equal((await ask(launches, { limit: "8" })).body.launches[0].creator, null, "it can't be read");
});

// ---------------------------------------------------------------- Smart Money

test("V3 creators are stored as their launch's own, in ranges with a mark of their own; a failure moves nothing", async () => {
  const pg = blankPg();
  const db = { query: async (q, p) => (await pg.query(q, p)).rows, tx: (list) => pg.transaction(async (x) => { for (const [q, p] of list) await x.query(q, p); }) };
  await ensureSmSchema(db);
  await db.tx([setSmState("start_block", 143_000_000n), setSmState("cursor", 144_000_000n), setSmState("launches_from", 1n), setSmState("launches_to", 144_000_000n)]);
  const asked = [];
  const readV3 = async (x, y) => (asked.push([x, y]), [{ token: a(asked.length), account: DEV, chosen: false, tx: h(1), block: Number(x), time: 1 }]);
  const run = (over = {}) => runLaunches(db, { deadline: Date.now() + 60_000, read: async () => assert.fail("nothing else to read"), readV3, ...over });
  const log = console.error;
  console.error = () => {};
  assert.equal((await run({ readV3: async () => { throw Object.assign(new Error("x"), { shortMessage: "RPC Request failed." }); } })).v3Error, "RPC Request failed.");
  console.error = log;
  assert.equal(await getSmState(db, "launches_v3_to"), null);
  assert.equal((await run()).v3, asked.length);
  assert.equal(asked[0][0], lib.LAUNCHPAD_V3_START, "no V3 launch is older");
  assert.equal(asked.at(-1)[1], 144_000_000n);
  for (let i = 1; i < asked.length; i++) assert.equal(asked[i][0], asked[i - 1][1] + 1n, "no gap, no overlap");
  const n = asked.length;
  await run();
  assert.equal(asked.length, n, "read once");
  const rows = await db.query("select account, chosen from sm_exemptions");
  assert.ok(rows.length === n && rows.every((r) => r.account === DEV && r.chosen === false));
});

test("a token Pons didn't launch has no V3 record: the factory refusing its hook isn't a failed read", async () => {
  // As the factory answers for CASHCAT and every Stock Token: `exists` is false, and hookOf reverts.
  const factory = (exists, hook) => ({
    readContract: async ({ functionName }) => {
      if (functionName === "getLaunchedToken") return { exists, pairToken: `0x${"0".repeat(40)}`, poolFee: 10_000, tickSpacing: 200 };
      if (hook instanceof Error) throw hook;
      return hook;
    },
  });
  const other = "0x00000000000000000000000000000000000c0de1";
  assert.equal(await lib.v3Record(other, { client: factory(false, new Error("reverted 0xcbdb7b30")), fresh: true }), null);
  // One it did launch needs its hook: without it there is no pool to name, so the read fails.
  await assert.rejects(lib.v3Record(other, { client: factory(true, new Error("reverted")), fresh: true }), /reverted/);
});
