// The Smart Money index's whole run, from the cron's request to the stored trade: which hosts and databases it opens, and
// the price a trade gets. The chains are stood in for; the index's database is a real Postgres in memory (PGlite) behind
// Neon's HTTP protocol. The addresses are read when the modules load, so they are set first and the modules imported after.
//
//   node --test "test/smrun.test.mjs"

import assert from "node:assert/strict";
import { test } from "node:test";
import { blankPg } from "../../../scripts/test-pg.mjs";
import { decodeFunctionData, encodeFunctionResult, pad, parseAbi, toHex } from "viem";

process.env.SM_DATABASE_URL = "postgresql://user:made-up@sm.smart-money.example/db";
process.env.CHART_DATABASE_URL = "postgresql://user:made-up@chart.token-chart.example/db";
process.env.CRON_SECRET = "made-up-secret";
process.env.ROBINHOOD_RPC_URL = "https://provider.example/robinhood";
process.env.SM_RPC_URL = "https://index.example/robinhood";
process.env.BASE_RPC_URL = "https://base.example/";
delete process.env.ALERT_TELEGRAM_CHAT_ID;
const { V4_INITIALIZE } = await import("../api/_chart.js");
const { TRANSFER, V4_SWAP } = await import("../api/_lib.js");
const { CODE_PROBE } = await import("../api/_smindex.js");
const { default: handler } = await import("../api/sm-index.js");

const PM = "0x8366a39cc670b4001a1121b8f6a443a643e40951";
const ZERO = "0x0000000000000000000000000000000000000000";
const ALICE = "0x00000000000000000000000000000000000000a1";
const TOKEN = "0x00000000000000000000000000000000000000c3";
const POOL = "0x" + "11".repeat(32);
const TX = "0x" + "ab".repeat(32);
const E18 = 10n ** 18n;
const word = (n) => toHex(BigInt.asUintN(256, BigInt(n)), { size: 32 }).slice(2);

// ---- Robinhood Chain, at a block a second. The page to read is an hour old and 500 seconds long, so several rounds come
// within it; Alice buys in its middle.
const NOW = Math.floor(Date.now() / 1000);
const HEAD = 40_000_000n;
const HOUR_AGO = NOW - 3_600;
const timeOf = (block) => HOUR_AGO - Number(HEAD - block);
const CURSOR = HEAD - 2n - 500n;
const BLOCK = CURSOR + 250n;
const log = (address, topics, data, logIndex) => ({ address, topics, data, transactionHash: TX, blockNumber: toHex(BLOCK), logIndex: toHex(logIndex), blockHash: TX, transactionIndex: "0x0", removed: false });
const LOGS = [
  log(PM, [V4_INITIALIZE, POOL, pad(ZERO), pad(TOKEN)], `0x${word(3000)}${word(60)}${word(0)}${word(1)}${word(0)}`, 0),
  log(PM, [V4_SWAP, POOL, pad(ALICE)], `0x${word(-E18)}${word(1000n * E18)}${word(1)}${word(1)}${word(0)}${word(0)}`, 1),
  log(TOKEN, [TRANSFER, pad(PM), pad(ALICE)], `0x${word(1000n * E18)}`, 2),
];
function robinhood(method, [p]) {
  if (method === "eth_blockNumber") return toHex(HEAD);
  if (method === "eth_getBlockByNumber") return { number: p, timestamp: toHex(timeOf(BigInt(p))), transactions: [] };
  if (method === "eth_getLogs") {
    const inside = BLOCK >= BigInt(p.fromBlock) && BLOCK <= BigInt(p.toBlock);
    const wanted = [p.topics[0]].flat();
    return inside ? LOGS.filter((l) => wanted.includes(l.topics[0]) && (!p.address || [p.address].flat().includes(l.address))) : [];
  }
  // The code of the addresses asked for: none has any, so each is a wallet.
  if (method === "eth_call" && p.data.startsWith(CODE_PROBE)) return `0x${"0".repeat(((p.data.length - CODE_PROBE.length) / 64) * 128)}`;
}

// ---- Base: Chainlink's feed in its third phase, a round every 100 seconds up to now, a dollar dearer each time.
const NEWEST = (3n << 64n) + 26_500n;
const roundAt = (id) => {
  const back = Number(NEWEST - id);
  const there = back >= 0 && back < 26_500;
  return [id, there ? BigInt(3_000 - back) * 10n ** 8n : 0n, 0n, there ? BigInt(NOW - 100 * back) : 0n, id];
};
const abi = parseAbi([
  "struct Call { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call[] calls) payable returns (Result[] returnData)",
  "function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)",
  "function getRoundData(uint80) view returns (uint80, int256, uint256, uint256, uint80)",
]);
function feed(data) {
  const { functionName, args } = decodeFunctionData({ abi, data });
  const result = functionName === "aggregate3" ? args[0].map((c) => ({ success: true, returnData: feed(c.callData) })) : roundAt(functionName === "getRoundData" ? args[0] : NEWEST);
  return encodeFunctionResult({ abi, functionName, result });
}

test("a run prices a trade at its own time, and opens no database but its own", async () => {
  // Neon answers every value as text, and the driver reads it: so does this.
  const pg = blankPg();
  await pg.waitReady;
  for (const k of Object.keys(pg.parsers)) pg.parsers[k] = (v) => v;
  for (const k of Object.keys(pg.serializers)) pg.serializers[k] = (v) => String(v);
  const ask = async (on, { query, params }) => {
    const r = await on.query(query, params, { rowMode: "array" });
    return { command: "", rowCount: r.rows.length, rowAsArray: true, fields: r.fields, rows: r.rows };
  };
  const reached = new Map(); // host -> how many requests
  globalThis.fetch = async (url, init) => {
    const { host } = new URL(String(url));
    reached.set(host, (reached.get(host) ?? 0) + 1);
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const sent = new Headers(init?.headers).get("neon-connection-string");
    if (sent) {
      if (!sent.includes("@sm.smart-money.example/")) return json({ message: "another database" }, 400);
      const body = JSON.parse(init.body);
      if (!body.queries) return json(await ask(pg, body));
      return json({ results: await pg.transaction(async (tx) => {
        const out = [];
        for (const q of body.queries) out.push(await ask(tx, q));
        return out;
      }) });
    }
    const chain = { "index.example": robinhood, "base.example": (method, [p]) => (method === "eth_call" ? feed(p.data) : undefined) }[host];
    if (!chain) return json({}, 404); // Robinhood's list of Stock Tokens: none of them trades here
    const { id, method, params = [] } = JSON.parse(init.body);
    const result = chain(method, params);
    return json(result === undefined ? { jsonrpc: "2.0", id, error: { code: -32601, message: `not expected here: ${method}` } } : { jsonrpc: "2.0", id, result });
  };
  await pg.exec(`create table sm_state (name text primary key, value text not null);
    insert into sm_state values ('cursor', '${CURSOR}'), ('start_block', '${CURSOR}'), ('indexed_since', '${HOUR_AGO}')`);

  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(n) { this.code = n; return this; }, json(b) { this.body = b; return this; }, send(b) { this.body = b; return this; }, end(b) { this.body = b ?? this.body; return this; } };
  await handler({ headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } }, res);
  const body = typeof res.body === "string" ? JSON.parse(res.body) : res.body;
  assert.equal(body.ok, true, JSON.stringify(body));
  assert.deepEqual([body.pages, body.trades, body.to], [1, 1, Number(HEAD - 2n)]);

  // The trade is an hour and 252 seconds old: 39 rounds before the newest.
  const [trade] = (await pg.query(`select wallet, usd, time from sm_trades`)).rows;
  assert.equal(trade.wallet, ALICE);
  assert.equal(Number(trade.usd), 2_961, "1 ETH at the round of its own time; the newest says 3,000");
  const state = Object.fromEntries((await pg.query(`select name, value from sm_state`)).rows.map((r) => [r.name, r.value]));
  assert.equal(state.eth_round, String(NEWEST));
  assert.equal(Number((await pg.query(`select count(*) n from sm_eth`)).rows[0].n), 101);

  const hosts = [...reached.keys()];
  assert.ok(!hosts.some((h) => h.includes("token-chart")), `Token Chart's database was opened: ${hosts.join(", ")}`);
  assert.ok(!hosts.includes("provider.example"), "the APIs' provider, which bills every read, isn't used");
  assert.equal(reached.get("base.example"), 2, "the newest round, and one read for those before it");
});
