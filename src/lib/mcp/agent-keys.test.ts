// The keys and payees the agent keys page asks for (agent-keys.ts), as the server really reads them: an in-memory
// database (PGlite) with every migration applied, and a stand-in node on localhost. No network.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, keccak256, pad, parseAbi, toHex, type Hex } from "viem";
import { schema, type DB } from "@/db";
import { agentKeys, forgetKept, keepFound } from "./agent-keys";
import { ALLOWANCE_ABI, allowanceId } from "./allowance-rules";
import { blankPg } from "../../../scripts/test-pg.mjs";

const db = drizzle(blankPg(), { schema }) as unknown as DB;
const theDb = migrate(db as never, { migrationsFolder: "drizzle" }).then(() => db);
(globalThis as unknown as { __db?: Promise<DB> }).__db = theDb;

const KEYS = "0x1111111111111111111111111111111111111111";
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const [ANN, BEN] = ["0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"] as const;
const [PAID, DROPPED] = ["0x2222222222222222222222222222222222222222", "0x3333333333333333333333333333333333333333"] as const;
const OPENED = parseAbi(["event Opened(bytes32 indexed id, address indexed owner, bytes32 keyHash, address token, uint128 totalCap, uint128 perCallCap, uint128 dailyCap, uint64 expiry)"]);
const START = 1_000_000;
const TIME = 1_798_000_000;

type Log = { block: number; topics: Hex[]; data: Hex };
type Key = { closed: boolean; expiry: number; spent: bigint };
let node = fresh();
function fresh() {
  return { latest: START + 3_000_000, logs: [] as Log[], keys: new Map<string, Key>(), asked: [] as [number, number][], widest: Infinity, blocks: [] as number[] };
}

/** A key opened in `block`, as the contract would say it. */
function open(owner: Hex, n: number, block: number, key: Partial<Key> = {}) {
  const keyHash = keccak256(toHex(n));
  const id = allowanceId(owner, keyHash);
  const expiry = key.expiry ?? TIME + 86_400;
  node.logs.push({
    block,
    topics: encodeEventTopics({ abi: OPENED, eventName: "Opened", args: { id, owner } }) as Hex[],
    data: encodeAbiParameters([{ type: "bytes32" }, { type: "address" }, { type: "uint128" }, { type: "uint128" }, { type: "uint128" }, { type: "uint64" }], [keyHash, USDG, 5_000_000n, 500_000n, 2_000_000n, BigInt(expiry)]),
  });
  node.keys.set(id, { closed: false, spent: 0n, ...key, expiry });
  return id;
}
const payee = (recipient: Hex, from: number, block: number) =>
  node.logs.push({ block, topics: encodeEventTopics({ abi: ALLOWANCE_ABI, eventName: "PayeeSet", args: { recipient } }) as Hex[], data: encodeAbiParameters([{ type: "uint64" }], [BigInt(from)]) });

function answer(method: string, params: never[]): unknown {
  if (method === "eth_chainId") return toHex(4663);
  if (method === "eth_getBlockByNumber") {
    if (node.blocks.length) node.latest = node.blocks.shift()!;
    return { number: toHex(node.latest), timestamp: toHex(TIME), hash: pad("0x1", { size: 32 }), parentHash: pad("0x1", { size: 32 }), transactions: [], gasLimit: "0x1", gasUsed: "0x1" };
  }
  if (method === "eth_call") {
    const { args } = decodeFunctionData({ abi: ALLOWANCE_ABI, data: (params[0] as { data: Hex }).data });
    const k = node.keys.get(String(args?.[0]))!;
    return encodeFunctionResult({
      abi: ALLOWANCE_ABI,
      functionName: "allowanceOf",
      result: { owner: ANN, expiry: BigInt(k.expiry), closed: k.closed, token: USDG, day: 0n, totalCap: 5_000_000n, spent: k.spent, perCallCap: 500_000n, dailyCap: 2_000_000n, daySpent: 0n, payeesAsOf: 7n },
    });
  }
  if (method === "eth_getLogs") {
    const f = params[0] as { fromBlock: Hex; toBlock: Hex; topics: Hex[] };
    const [from, to] = [Number(f.fromBlock), Number(f.toBlock)];
    if (to - from > node.widest) throw new Error("block range exceeds the limit");
    node.asked.push([from, to]);
    return node.logs
      .filter((l) => l.topics[0] === f.topics[0] && l.block >= from && l.block <= to && l.block <= node.latest)
      .map((l, i) => ({ address: KEYS, topics: l.topics, data: l.data, blockNumber: toHex(l.block), blockHash: pad("0x1", { size: 32 }), transactionHash: pad("0x1", { size: 32 }), transactionIndex: "0x0", logIndex: toHex(i), removed: false }));
  }
  throw new Error(`the stand-in node wasn't made for ${method}`);
}

let server: Server;
before(async () => {
  server = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const { id, method, params } = JSON.parse(body);
    let reply: object;
    try {
      reply = { result: answer(method, params ?? []) };
    } catch (e) {
      reply = { error: { code: -32602, message: (e as Error).message } };
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, ...reply }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  Object.assign(process.env, {
    HOSTED_MCP_ALLOWANCE: "on",
    AGENT_ALLOWANCE_ADDRESS: KEYS,
    AGENT_ALLOWANCE_START_BLOCK: String(START),
    AGENT_ALLOWANCE_OPERATOR_KEY: `0x${"1".repeat(64)}`,
    AGENT_ALLOWANCE_CALL_SECRET: "s".repeat(32),
    ROBINHOOD_RPC_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  });
});
after(() => server.close());
beforeEach(async () => {
  node = fresh();
  forgetKept();
  await (await theDb).delete(schema.deskState);
});
const ids = async (owner: Hex, after?: bigint) => (await agentKeys(owner, after))!.keys!.map((k) => k.id);

test("a wallet gets its own open keys, and the payees still listed", async () => {
  const mine = open(ANN, 1, START + 10, { spent: 1_250_000n });
  open(ANN, 2, START + 20, { closed: true });
  open(ANN, 3, START + 30, { expiry: TIME - 1 });
  open(BEN, 4, START + 40);
  payee(PAID, 100, START + 1);
  payee(DROPPED, 100, START + 2);
  payee(DROPPED, 0, START + 3);
  const a = (await agentKeys(ANN))!;
  assert.deepEqual(a.keys!.map((k) => [k.id, k.totalCap, k.spent, k.payeesAsOf]), [[mine, "5000000", "1250000", "7"]]);
  assert.deepEqual(a.payees, [{ address: PAID, from: "100" }]);
  assert.equal((await agentKeys(null))!.keys, null, "no wallet asked for");
});

test("the next server reads only the blocks since, and still knows the old keys", async () => {
  const old = open(ANN, 1, START + 10);
  assert.ok(await keepFound(), "the cron's run");
  const read = node.latest;
  forgetKept();
  node.asked = [];
  node.latest += 5_000;
  const young = open(ANN, 2, node.latest - 1);
  assert.deepEqual(await ids(ANN), [old, young]);
  assert.ok(node.asked.every(([from]) => from > read - 1_000), `asked for ${JSON.stringify(node.asked)}`);
});

test("the last minute isn't kept: a key the node didn't show yet is found the next time", async () => {
  await agentKeys(ANN);
  const late = open(ANN, 1, node.latest - 100);
  forgetKept();
  assert.deepEqual(await ids(ANN), [late]);
  const [row] = await db.select().from(schema.deskState).where(eq(schema.deskState.name, `mcp_allowance_found:${KEYS}`));
  assert.equal(JSON.parse(row.value).block, String(node.latest - 600));
});

test("a key made a moment ago is in the list, also from a node that is a little behind", async () => {
  await agentKeys(ANN);
  const made = node.latest + 20;
  const id = open(ANN, 1, made);
  node.blocks = [made - 5, made - 1, made + 1];
  assert.deepEqual(await ids(ANN, BigInt(made)), [id]);
});

test("a node that refuses long ranges is asked for shorter ones", async () => {
  const id = open(ANN, 1, START + 1_700_000);
  node.widest = 800_000;
  assert.deepEqual(await ids(ANN), [id]);
});
