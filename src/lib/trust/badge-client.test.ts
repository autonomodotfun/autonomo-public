// The Verified and Bonded badges read the public RPC, never the APIs' paid provider, and reads asked for together go
// out as one Multicall3 call. No network: fetch is answered here.
// Run: npx tsx --conditions=react-server --test src/lib/trust/badge-client.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, erc20Abi, getAddress, multicall3Abi, toHex, type Hex } from "viem";

// The provider's address is read when the modules load, so it is set first and the modules imported after.
process.env.ROBINHOOD_RPC_URL = "https://provider.example/robinhood";
const { badgeClient } = await import("@/lib/trust/badge-client");
const { readBondState, readSlashes } = await import("@/lib/trust/bond");
const { bondAbi } = await import("@/lib/trust/bond-rules");
const { TOKEN } = await import("@/lib/constants");

const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";
const BOND = getAddress("0xd76cbd6f38649aa13ac1817c8451a655f2e90e51");
const WALLETS = ["0x1111111111111111111111111111111111111111", "0x2222222222222222222222222222222222222222", "0x3333333333333333333333333333333333333333"];
const EMPTY = getAddress("0x4444444444444444444444444444444444444444"); // its balance read fails

type Sent = { host: string; method: string; to?: string; calls: number };

/** Answers JSON-RPC like the chain would: aggregate3 calls one by one, each from the bond or the token. */
function fakeChain(sent: Sent[]) {
  const one = (target: string, data: Hex) => {
    if (target.toLowerCase() === BOND.toLowerCase()) {
      const { functionName, args } = decodeFunctionData({ abi: bondAbi, data });
      const n = BigInt(WALLETS.indexOf(String(args?.[0]).toLowerCase()) + 1);
      if (functionName === "bonds") return { success: true, returnData: encodeFunctionResult({ abi: bondAbi, functionName, result: [n * 10n ** 24n, 0n, 0n] }) };
      if (functionName === "nextSlashAt") return { success: true, returnData: encodeFunctionResult({ abi: bondAbi, functionName, result: 0n }) };
      if (functionName === "activeSlashOf") return { success: true, returnData: encodeFunctionResult({ abi: bondAbi, functionName, result: n === 2n ? 7n : 0n }) };
    }
    if (target.toLowerCase() === TOKEN.address.toLowerCase()) {
      const { args } = decodeFunctionData({ abi: erc20Abi, data });
      if (getAddress(String(args?.[0])) === EMPTY) return { success: false, returnData: "0x" as Hex };
      return { success: true, returnData: encodeFunctionResult({ abi: erc20Abi, functionName: "balanceOf", result: 5n * 10n ** 23n }) };
    }
    throw new Error(`not expected: ${target}`);
  };
  return async (url: string | URL | Request, init?: RequestInit) => {
    const host = new URL(String(url)).host;
    const body = JSON.parse(String(init?.body));
    const answer = ({ id, method, params }: { id: number; method: string; params: [{ to?: string; data?: Hex }] }) => {
      const call = params?.[0];
      if (method !== "eth_call" || call?.to?.toLowerCase() !== MULTICALL3) {
        sent.push({ host, method, to: call?.to, calls: 1 });
        return { jsonrpc: "2.0", id, error: { code: -32601, message: `not expected: ${method}` } };
      }
      const { args } = decodeFunctionData({ abi: multicall3Abi, data: call.data! });
      const calls = args[0] as readonly { target: string; callData: Hex }[];
      sent.push({ host, method, to: call.to.toLowerCase(), calls: calls.length });
      return { jsonrpc: "2.0", id, result: encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result: calls.map((c) => one(c.target, c.callData)) }) };
    };
    return new Response(JSON.stringify(Array.isArray(body) ? body.map(answer) : answer(body)), { status: 200, headers: { "content-type": "application/json" } });
  };
}

test("every wallet's bond is read in one call to the public RPC", async (t) => {
  const sent: Sent[] = [];
  t.mock.method(globalThis, "fetch", fakeChain(sent));
  const states = await Promise.all(WALLETS.map((w) => readBondState(BOND, w)));

  assert.deepEqual(sent, [{ host: new URL(TOKEN.rpcUrl).host, method: "eth_call", to: MULTICALL3, calls: 9 }]);
  assert.deepEqual(
    states.map((s) => [s.amount, s.openSlashId]),
    [
      [10n ** 24n, 0n],
      [2n * 10n ** 24n, 7n],
      [3n * 10n ** 24n, 0n],
    ],
  );
});

test("balances go in the same call, and one that fails only fails its own read", async (t) => {
  const sent: Sent[] = [];
  t.mock.method(globalThis, "fetch", fakeChain(sent));
  const balanceOf = (owner: string) => badgeClient.readContract({ address: TOKEN.address as Hex, abi: erc20Abi, functionName: "balanceOf", args: [owner as Hex] });
  const [bond, ...balances] = await Promise.allSettled([readBondState(BOND, WALLETS[0]), balanceOf(WALLETS[0]), balanceOf(EMPTY), balanceOf(WALLETS[2])]);

  assert.equal(sent.length, 1);
  assert.equal(sent[0].calls, 6);
  assert.ok(sent.every((s) => s.host !== "provider.example"));
  assert.equal(bond.status, "fulfilled");
  assert.deepEqual(
    balances.map((b) => b.status),
    ["fulfilled", "rejected", "fulfilled"],
  );
});

test("the slash list is searched once, then only the new blocks, and a refused search goes on where it stopped", async (t) => {
  const START = 1_000_000n;
  let [latest, refuseAfter, searches, nextSlashId] = [START + 11_999_999n, 5, 0, 1n];
  const asked: [bigint, bigint][] = [];
  const proposedAt = latest - 10n; // among the blocks that are searched again
  const topics = encodeEventTopics({ abi: bondAbi, eventName: "SlashProposed", args: { id: 1n, provider: WALLETS[0] as Hex, payer: WALLETS[1] as Hex } });
  const log = {
    address: BOND,
    topics,
    data: encodeAbiParameters([{ type: "uint256" }, { type: "bytes32" }, { type: "uint256" }], [5n, `0x${"0".repeat(64)}`, 9n]),
    blockNumber: toHex(proposedAt),
    blockHash: `0x${"a".repeat(64)}`,
    transactionHash: `0x${"b".repeat(64)}`,
    transactionIndex: "0x0",
    logIndex: "0x0",
    removed: false,
  };
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    const { id, method, params } = JSON.parse(String(init?.body));
    const reply = (body: object) => new Response(JSON.stringify({ jsonrpc: "2.0", id, ...body }), { headers: { "content-type": "application/json" } });
    if (method === "eth_call") {
      const { args } = decodeFunctionData({ abi: multicall3Abi, data: params[0].data });
      const calls = args![0] as readonly { callData: Hex }[];
      assert.deepEqual(calls.map((c) => decodeFunctionData({ abi: bondAbi, data: c.callData }).functionName), ["nextSlashId"]);
      const returnData = encodeFunctionResult({ abi: bondAbi, functionName: "nextSlashId", result: nextSlashId });
      return reply({ result: encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result: [{ success: true, returnData }] }) });
    }
    if (method === "eth_blockNumber") return reply({ result: toHex(latest) });
    if (method === "eth_getBlockByNumber") return reply({ result: { number: params[0], timestamp: "0x64", transactions: [] } });
    assert.equal(method, "eth_getLogs");
    if (searches >= refuseAfter) return reply({ error: { code: -32602, message: "no" } });
    searches++;
    const [from, to] = [BigInt(params[0].fromBlock), BigInt(params[0].toBlock)];
    if (!asked.some(([f]) => f === from)) asked.push([from, to]);
    return reply({ result: params[0].topics[0] === topics[0] && from <= proposedAt && proposedAt <= to ? [log] : [] });
  });
  const again = (from: bigint) => from - 1_000n;

  // Never a slash: nothing to search.
  assert.deepEqual(await readSlashes(BOND, String(START)), []);
  assert.equal(searches, 0);
  nextSlashId = 2n;

  // Refused in the second stretch: the first one isn't searched again, but for its last thousand blocks.
  await assert.rejects(readSlashes(BOND, String(START)));
  assert.deepEqual(asked.splice(0).map(([from]) => from - START), [0n, 5_000_000n]);
  refuseAfter = Infinity;
  const first = await readSlashes(BOND, String(START));
  assert.deepEqual(asked.splice(0).map(([from]) => from - START), [again(5_000_000n), again(10_000_000n)]);

  // Five minutes later: one short stretch, and the slash in it is counted once.
  searches = 0;
  latest += 2_500n;
  const second = await readSlashes(BOND, String(START));
  assert.deepEqual(asked, [[again(START + 12_000_000n), latest]]);
  assert.equal(searches, 4);
  assert.deepEqual(first.map((s) => [s.id, s.amount, s.proposedAt]), [[1, "5", 100]]);
  assert.deepEqual(second, first);
});
