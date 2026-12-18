// The Verified and Bonded badges read the public RPC, never the APIs' paid provider, and reads asked for together go
// out as one Multicall3 call. No network: fetch is answered here.
// Run: npx tsx --conditions=react-server --test src/lib/trust/badge-client.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeFunctionData, encodeFunctionResult, erc20Abi, getAddress, multicall3Abi, type Hex } from "viem";

// The provider's address is read when the modules load, so it is set first and the modules imported after.
process.env.ROBINHOOD_RPC_URL = "https://provider.example/robinhood";
const { badgeClient } = await import("@/lib/trust/badge-client");
const { readBondState } = await import("@/lib/trust/bond");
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
