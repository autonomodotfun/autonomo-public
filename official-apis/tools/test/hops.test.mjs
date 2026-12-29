// Real transactions of Dec 2026 that were read wrong, kept as fixtures (logs and pool keys). Nothing reads the network.
// Run from the repo root: node --test official-apis/tools/test/hops.test.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeFunctionData, encodeAbiParameters, encodeFunctionResult, parseAbi, parseAbiParameters } from "viem";
import { perWallet, tradesOfTx } from "../api/_smtrades.js";
import { v4Trades } from "../api/_txfacts.js";
import { firstSeconds } from "../api/holders.js";
import { CHAINS, TRANSFER } from "../api/_lib.js";
import { v4Keys } from "../api/_chartindex.js";
import { poolId } from "../api/_depth.js";
import { ETH } from "../api/_pools.js";
import portfolio, { baseListed } from "../api/portfolio.js";
import { quote } from "../api/swap.js";
import { bothSides, inSeveralPools, notPools, otherPools } from "../api/tx.js";

const real = JSON.parse(readFileSync(new URL("./fixtures/v4-hops-dec27.json", import.meta.url), "utf8"));
const PM = "0x8366a39cc670b4001a1121b8f6a443a643e40951";
const WETH = "0x0bd7d308f8e1639fab988df18a8011f41eacad73";
const poolsOf = (t) => new Map(Object.entries(t.pools));
// Every wallet in the recordings is a made-up address.
const A = "a7";
const B = "a2";

test("a token that goes from pool to pool is never read as ETH", () => {
  for (const name of ["index", "pons", "hookr"]) {
    const t = real[name];
    const before = v4Trades(t.logs, PM, WETH);
    const after = v4Trades(t.logs, PM, WETH, { pools: poolsOf(t) });
    const eth = (list) => list.flatMap((x) => [x.gave, x.got]).filter((s) => s.asset === "eth").reduce((s, x) => s + Number(x.amount) / 1e18, 0);
    assert.ok(eth(before) > 700, `${name}: the old reading (${eth(before)} ETH)`);
    assert.ok(eth(after) < 10, `${name}: ${eth(after)} ETH`);
  }
});

test("a token sold through several pools is told apart from one with a single pool", () => {
  const read = (t) => v4Trades(t.logs, PM, WETH, { pools: poolsOf(t) });
  const HOOKR = "0x18e674231a58c239dc7daedcffe15ec3a24cff5c";
  const sold = read(real.hookr).filter((x) => x.gave.asset === HOOKR);
  assert.ok(sold.length > 1 && inSeveralPools(sold).has(HOOKR));
  // Each line then says its own pool's amount: the wallet's whole 3.35M was said beside the ETH that 2.35M of it brought.
  assert.ok(sold.every((x) => x.gave.amount < x.traderAmount || x.kind === "swap"));
  assert.equal(inSeveralPools(read(real.winter)).size, 0);
});

test("a pool that can't be named says unknown, not ETH", () => {
  const sides = v4Trades(real.index.logs, PM, WETH, { pools: new Map() }).flatMap((x) => [x.gave.asset, x.got.asset]);
  assert.ok(sides.includes("unknown") && !sides.includes("eth"));
});

test("each wallet of a grouped buy gets its own trade, also when the pool's hook keeps a part", () => {
  const told = (name) => tradesOfTx(real[name].logs, { pools: poolsOf(real[name]) }).trades.map((r) => [r.wallet?.slice(-2), Number(r.quoteAmount) / 1e18]);
  assert.equal(new Set(told("card").map(([w]) => w)).size, 3);
  assert.deepEqual(told("winter"), [[A, 0.0198], [B, 0.0099]]); // the hook kept 3%
  assert.deepEqual(told("sight"), [[A, 0.0396], [B, 0.01485]]);
});

test("on Base, pools are asked for only when the sender's own transfers don't say both sides of the swap", () => {
  const ME = `0x${"a7".repeat(20)}`;
  const POOL = `0x${"b2".repeat(20)}`;
  const word = (a) => `0x${a.slice(2).padStart(64, "0")}`;
  const moved = (token, from, to, v) => ({ address: token, topics: [TRANSFER, word(from), word(to)], data: `0x${v.toString(16).padStart(64, "0")}` });
  const [T1, T2] = [`0x${"11".repeat(20)}`, `0x${"22".repeat(20)}`];
  const paid = moved(T1, ME, POOL, 5n);
  const got = moved(T2, POOL, ME, 7n);
  assert.equal(bothSides({ from: ME, value: 0n }, [paid, got]), true);
  assert.equal(bothSides({ from: ME, value: 1n }, [got]), true, "paid in ETH");
  assert.equal(bothSides({ from: ME, value: 0n }, [paid]), false, "sold for ETH, or for a token that never reached the sender");
  assert.equal(bothSides({ from: ME, value: 0n }, [got]), false);
  assert.equal(bothSides({ from: POOL.toUpperCase().replace("0X", "0x"), value: 0n }, [paid, got]), true);
  assert.equal(bothSides({ from: ME, value: 0n }, [paid, moved(T1, POOL, ME, 5n)]), false, "back where it started");
});

test("a Base pool is named by Base's own PositionManager, and a name that isn't the pool's is refused", async (t) => {
  const key = { currency0: `0x${"11".repeat(20)}`, currency1: `0x${"22".repeat(20)}`, fee: 3000, tickSpacing: 60, hooks: ETH };
  const id = poolId(key).toLowerCase();
  const asked = [];
  const many = parseAbi([
    "struct Call { address target; bool allowFailure; bytes callData; }",
    "struct Result { bool success; bytes returnData; }",
    "function aggregate3(Call[] calls) payable returns (Result[] returnData)",
  ]);
  const said = encodeAbiParameters(parseAbiParameters("address, address, uint24, int24, address"), Object.values(key));
  t.mock.method(CHAINS.base.client, "call", async ({ data }) => {
    const calls = decodeFunctionData({ abi: many, data }).args[0];
    asked.push(...calls.map((c) => c.target.toLowerCase()));
    return { data: encodeFunctionResult({ abi: many, functionName: "aggregate3", result: calls.map(() => ({ success: true, returnData: said })) }) };
  });
  const other = `0x${"9".repeat(64)}`;
  const found = await v4Keys([id, other], 1n, { chain: CHAINS.base });
  assert.deepEqual([...found.keys()], [id]);
  assert.deepEqual(found.get(id).key, key);
  assert.deepEqual([...new Set(asked)], [CHAINS.base.positionManager]);
  assert.notEqual(CHAINS.base.positionManager, CHAINS.robinhood.positionManager);
});

test("Tx Explainer's row per wallet: what each was left with, after the hook's part", () => {
  const t = real.winter;
  const rows = v4Trades(t.logs, PM, WETH, { pools: poolsOf(t) }).flatMap((x) => perWallet(x, t.logs, PM));
  assert.deepEqual(rows.map((r) => [r.trader?.slice(-2), Math.round(Number(r.traderAmount) / 1e18), Number(r.gave.amount) / 1e18]), [[A, 1_129_470, 0.0198], [B, 560_364, 0.0099]]);
});

test("the parts of a grouped buy add up to what the pool traded", () => {
  const t = real.winter;
  const rows = tradesOfTx(t.logs, { pools: poolsOf(t) }).trades;
  const [pool] = v4Trades(t.logs, PM, WETH, { pools: poolsOf(t) });
  assert.equal(rows.reduce((s, r) => s + r.tokenAmount, 0n), pool.got.amount);
  assert.equal(rows.reduce((s, r) => s + r.quoteAmount, 0n), pool.gave.amount);
});

const USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";
const WALLET = "0x00000000000000000000000000000000000000a1";
const swapFetch = async (url) => {
  const u = new URL(String(url));
  if (!u.pathname.endsWith("/routes")) throw new Error(`unexpected ${u}`);
  const buy = u.searchParams.get("tokenOut") === USDG;
  return Response.json({ code: 0, data: { routeSummary: { amountOut: buy ? "50000000000000000" : "9960000", amountInUsd: "10", amountOutUsd: "9.98" }, routerAddress: "0x6131b5fae19ea4f9d964eac0408e4408b66337b5" } });
};

test("Safe Swap says when it lowered the slippage", async (t) => {
  t.mock.method(globalThis, "fetch", swapFetch);
  const asked = { token_in: "ETH", token_out: USDG, amount_in: "10000000000000000", taker: WALLET, slippage_bps: "9000" };
  const { status, body } = await quote(asked);
  assert.equal(status, 200);
  assert.ok(body.flags.some((f) => f.code === "slippage_capped") && body.slippage_bps < 9_000);
});

test("Safe Swap says why the price impact isn't known: no dollar value, or one that can't be right", async (t) => {
  const asked = { token_in: "ETH", token_out: USDG, amount_in: "10000000000000000", taker: WALLET };
  for (const [amountOutUsd, why] of [["0", /gave no dollar value/], ["14", /above what you pay/]]) {
    t.mock.method(globalThis, "fetch", async (url) => {
      const r = await (await swapFetch(url)).json();
      r.data.routeSummary.amountOutUsd = amountOutUsd;
      return Response.json(r);
    });
    const { body } = await quote(asked);
    assert.equal(body.price_impact_pct, null);
    assert.match(body.flags.find((f) => f.code === "price_impact_unknown").message, why);
  }
});

test("Wallet Portfolio on Base reads the list past its first pages, and says when it stopped", async (t) => {
  const BIG = "0x532f27101965dd16442e59d40670faf5ebb142e4";
  const client = CHAINS.base.client;
  t.mock.method(client, "request", async ({ params }) => {
    const page = Number(params[2]?.pageKey ?? 0);
    const tokenBalances = Array.from({ length: 100 }, (_, i) => ({ contractAddress: `0x${(page * 100 + i + 1).toString(16).padStart(40, "0")}`, tokenBalance: "0x1" }));
    if (page === 4) tokenBalances[7] = { contractAddress: BIG, tokenBalance: "0xde0b6b3a7640000" }; // the 408th
    return { tokenBalances, pageKey: page < 5 ? String(page + 1) : undefined };
  });
  const list = await baseListed(WALLET);
  assert.equal(list.length, 600);
  assert.ok(list.some((b) => b.token === BIG));
  assert.equal(list.more, false);
});

test("prices DexScreener didn't answer for are said, never left out in silence", async (t) => {
  const client = CHAINS.base.client;
  const list = Array.from({ length: 45 }, (_, i) => ({ contractAddress: `0x${(i + 1).toString(16).padStart(40, "0")}`, tokenBalance: "0xde0b6b3a7640000" }));
  t.mock.method(client, "request", async () => ({ tokenBalances: list }));
  t.mock.method(client, "getBalance", async () => 0n);
  t.mock.method(client, "readContract", async ({ functionName }) => (functionName === "decimals" ? 18 : functionName === "balanceOf" ? 0n : functionName === "latestRoundData" ? [1n, 200000000000n, 0n, BigInt(Math.floor(Date.now() / 1000)), 1n] : "TKN"));
  let asked = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (!String(url).includes("dexscreener")) throw new Error(`unexpected ${url}`);
    return asked++ ? new Response("slow down", { status: 429 }) : Response.json([]);
  });
  process.env.BASE_RPC_URL = "http://base.invalid";
  let sent;
  const res = { setHeader: () => res, status: () => res, json: (b) => (sent = b), end: (b) => (sent = JSON.parse(b)), send: (b) => (sent = b) };
  try {
    await portfolio({ method: "GET", headers: {}, query: { wallet: WALLET, chain: "base" } }, res);
  } finally {
    delete process.env.BASE_RPC_URL;
  }
  assert.equal(asked, 2);
  assert.match(sent.coverage, /prices couldn't be read for 15 of them/);
});

test("a token that never opens a pool keeps its window at the mint, however many wallets it was sent to", async (t) => {
  const from = (i) => `0x${(i + 1).toString(16).padStart(64, "0")}`;
  const log = (i) => ({ address: WALLET, topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", from(i), from(i + 1)], data: "0x01", blockNumber: 100n, logIndex: i, transactionHash: `0x${(i + 9).toString(16).padStart(64, "0")}`, blockTimestamp: "0x64" });
  let clock = 1_800_000_000_000;
  t.mock.method(Date, "now", () => (clock += 500)); // every look costs time
  let looked = 0;
  const client = {
    getBlock: async ({ blockNumber }) => ({ timestamp: blockNumber }),
    getLogs: async () => Array.from({ length: 500 }, (_, i) => log(i)),
    request: async () => Array.from({ length: 500 }, (_, i) => log(i)),
    readContract: async () => (looked++, Promise.reject(new Error("not a pool"))),
    getCode: async () => "0x",
  };
  const rows = await firstSeconds(WALLET, { block: 100n, time: 100, latest: 5_000n, tx: "0x1", sender: from(900), mintedTo: null, launch: null }, { ...CHAINS.base, client }).catch((e) => e);
  assert.ok(Array.isArray(rows), String(rows));
  assert.ok(looked < 200, `stopped looking (${looked})`);
});

// Three trades of Dec 28, 2026 that went through a v4 pool and pools outside v4. Every wallet is a made-up address here too.
const mixed = JSON.parse(readFileSync(new URL("./fixtures/v4-other-pools-dec28.json", import.meta.url), "utf8"));
const PM_BASE = "0x498581ff718922c3f8e6a244956af099b2652b2b";
const WETH_BASE = "0x4200000000000000000000000000000000000006";

test("a token sold in a v4 pool and in a Uniswap v3 pool: the v3 part is told apart, with what it brought ($Surplus, Base)", () => {
  const { logs, pools } = mixed.surplus; // the third pool, which only passed the sale on to the others, couldn't be named
  const trades = notPools(v4Trades(logs, PM_BASE, WETH_BASE, { pools: new Map(Object.entries(pools)) }), logs);
  assert.equal(trades.length, 1);
  const [t] = trades;
  assert.deepEqual([t.kind, Math.floor(Number(t.gave.amount) / 1e18), Math.floor(Number(t.traderAmount) / 1e18)], ["sell", 94_114, 146_771]);
  const rest = otherPools(logs, t, trades);
  assert.equal(rest.length, 1);
  assert.equal(rest[0].address, "0xb3f215979c372e76a6d7fdd47a6c78d33faec721");
  assert.equal(rest[0].amount + t.gave.amount, t.traderAmount);
  assert.deepEqual([rest[0].against.asset, (Number(rest[0].against.amount) / 1e18).toFixed(4)], [WETH_BASE, "0.0108"]);
  // The wallet parted with much more, or much less, than the pools took: part of it is someone else's, or went elsewhere.
  assert.deepEqual(otherPools(logs, { ...t, traderAmount: t.traderAmount * 2n }, trades), []);
  assert.deepEqual(otherPools(logs, { ...t, traderAmount: t.traderAmount / 2n }, trades), []);
  // One wallet of a grouped trade isn't given what the others did outside v4.
  assert.equal(otherPools(logs, { ...t, split: true }, trades), null);
});

test("a pool outside v4 that the route went on to is never the trader, and neither is who kept a crumb", () => {
  const { logs } = mixed.routed;
  const before = v4Trades(logs, PM_BASE, WETH_BASE);
  assert.equal(before[0].trader, "0xb4cb800910b228ed3d0834cf79d697127bbb00e5"); // a Uniswap v3 pool
  const [t] = notPools(before, logs);
  assert.deepEqual([t.trader, t.traderAmount, t.kept.length], [null, null, 1]);
  assert.equal(otherPools(logs, t, [t]), null);
});

test("when a pool that can't be read took a part, that part isn't guessed", () => {
  const { logs } = mixed.unread;
  const trades = notPools(v4Trades(logs, PM, WETH), logs);
  assert.deepEqual([trades[0].gave.amount, trades[0].traderAmount], [479_420_754n, 6_000_259_754n]); // $USDG, 6 decimals
  assert.deepEqual(otherPools(logs, trades[0], trades), []);
});

test("a token tax isn't a pool outside v4, and a swap event without the transfers behind it isn't a sale", () => {
  const word = (a) => `0x${a.slice(2).padStart(64, "0")}`;
  const [TOKEN, WHO, TAX, FAKE] = ["11", "a7", "c3", "d4"].map((x) => `0x${x.repeat(20)}`);
  const moved = (from, to, v) => ({ address: TOKEN, topics: [TRANSFER, word(from), word(to)], data: `0x${v.toString(16).padStart(64, "0")}` });
  const sale = { kind: "sell", gave: { asset: TOKEN, amount: 90n }, got: { asset: "eth", amount: 5n }, trader: WHO, traderAmount: 100n, kept: [] };
  assert.equal(otherPools([moved(WHO, PM_BASE, 90n), moved(WHO, TAX, 10n)], sale, [sale]), null);
  // The contract took 10 tokens and says it paid 3 of something, which no transfer shows.
  const event = { address: FAKE, topics: ["0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67", word(WHO), word(WHO)], data: `0x${[10n, 2n ** 256n - 3n, 0n, 0n, 0n].map((v) => v.toString(16).padStart(64, "0")).join("")}` };
  assert.deepEqual(otherPools([moved(WHO, PM_BASE, 90n), moved(WHO, FAKE, 10n), event], sale, [sale]), []);
});
