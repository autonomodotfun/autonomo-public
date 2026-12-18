// Token Chart's indexer follows the chain through its own RPC (CHART_RPC_URL, or the public one), never the APIs'
// provider (ROBINHOOD_RPC_URL), which bills every read. The addresses are read when the modules load, so they are set
// first and the modules imported after.

import assert from "node:assert/strict";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { decodeFunctionData, encodeFunctionResult, parseAbi, toHex } from "viem";

process.env.ROBINHOOD_RPC_URL = "https://provider.example/robinhood";
process.env.CHART_RPC_URL = "https://index.example/robinhood";
process.env.BASE_RPC_URL = "https://base.example/";
const { runIndex } = await import("../api/_chartindex.js");
const { ensureSchema, resetSchemaFlag, setState } = await import("../api/_chartstore.js");

const LATEST = 100_000n;
const BASE_HEAD = 5_000_000n;
const abi = parseAbi([
  "struct Call { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call[] calls) payable returns (Result[] returnData)",
  "function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)",
]);
function answer(data) {
  const { functionName, args } = decodeFunctionData({ abi, data });
  if (functionName === "aggregate3") return encodeFunctionResult({ abi, functionName, result: args[0].map((c) => ({ success: true, returnData: answer(c.callData) })) });
  const t = BigInt(Math.floor(Date.now() / 1000));
  return encodeFunctionResult({ abi, functionName, result: [1n, 3_000n * 10n ** 8n, t, t, 1n] });
}

test("the indexer reads Robinhood Chain through its own RPC, never the APIs' provider", async () => {
  const hosts = [];
  globalThis.fetch = async (url, init) => {
    const host = new URL(String(url)).host;
    const body = JSON.parse(init.body);
    const one = ({ id, method, params }) => {
      hosts.push(`${host} ${method}`);
      let result;
      if (host === "index.example" && method === "eth_blockNumber") result = toHex(LATEST);
      else if (host === "index.example" && method === "eth_getLogs") result = [];
      else if (host === "base.example" && method === "eth_blockNumber") result = toHex(BASE_HEAD);
      else if (host === "base.example" && method === "eth_call") result = answer(params[0].data);
      else return { jsonrpc: "2.0", id, error: { code: -32601, message: `not expected here: ${method}` } };
      return { jsonrpc: "2.0", id, result };
    };
    return new Response(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)), { status: 200, headers: { "content-type": "application/json" } });
  };

  const pg = new PGlite();
  resetSchemaFlag();
  const db = {
    query: async (text, params = []) => (await pg.query(text, params)).rows,
    tx: (list) => pg.transaction(async (tx) => {
      const out = [];
      for (const [text, params] of list) out.push((await tx.query(text, params ?? [])).rows);
      return out;
    }),
  };
  await ensureSchema(db);
  // ETH's rounds already stored up to Base's newest block, so the run reads nothing older there.
  await db.tx([setState("eth_block", BASE_HEAD), setState("eth_from", Math.floor(Date.now() / 1000) - 4 * 3_600)]);

  const run = await runIndex(db, { budgetMs: 20_000 });
  assert.equal(run.errors, undefined);
  assert.equal(run.to, Number(LATEST - 2n));
  assert.equal(run.pages, 13); // the hour before the first run (36,001 blocks), 3,000 blocks a page
  assert.deepEqual(hosts.filter((h) => h.startsWith("provider.example")), []);
  assert.equal(hosts.filter((h) => h === "index.example eth_getLogs").length, 2 * run.pages, "two searches a page, on the index's RPC");
});
