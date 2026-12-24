// The watch (allowance-watch.ts) as it really runs, against an in-memory database (PGlite) with every migration applied
// and a stand-in node: a local HTTP server that answers what the watch asks of the chain. No network.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, pad, toHex, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { schema, type DB } from "@/db";
import { ALLOWANCE_ABI, FIRST_VERSION, watchBlockName } from "./allowance-rules";
import { watchAllowance } from "./allowance-watch";
import { blankPg } from "../../../scripts/test-pg.mjs";

// getDb() hands out whatever sits here: an in-memory database for this file, never ./.pglite or DATABASE_URL.
const db = drizzle(blankPg(), { schema }) as unknown as DB;
(globalThis as unknown as { __db?: Promise<DB> }).__db = migrate(db as never, { migrationsFolder: "drizzle" }).then(() => db);

const FIRST = FIRST_VERSION.toLowerCase();
/** An AgentKeys: any address but the first version's. */
const KEYS = "0x1111111111111111111111111111111111111111";
const FACTORY = "0x8691b73eBE4064FbAaeF05Ea893cD2e5584b2C37";
const GUARDIAN = "0x0081EcfeeA2aB00f9d36317292CC104064832d29";
const operatorKey = generatePrivateKey();
const OPERATOR = privateKeyToAccount(operatorKey).address;

// ---------- The stand-in node

type Log = { address: string; block: number; topics: Hex[]; data: Hex };
class RpcError extends Error {
  constructor(message: string, readonly code = -32000) {
    super(message);
  }
}

let node = fresh();
function fresh() {
  return {
    latest: 5_000_000,
    logs: [] as Log[],
    /** The ranges of events the watch asked for, with the contract. */
    asked: [] as { address: string; from: number; to: number }[],
    /** Which contracts are paused. */
    paused: new Set<string>(),
    /** Contracts that aren't on this chain: a call to one returns nothing. */
    missing: new Set<string>(),
  };
}

/** A Paused event of `address` in `block`, as the node returns it. */
const pausedLog = (address: string, block: number): Log => ({
  address,
  block,
  topics: encodeEventTopics({ abi: ALLOWANCE_ABI, eventName: "Paused" }) as Hex[],
  data: encodeAbiParameters([{ type: "address" }], [GUARDIAN]),
});

function readContract(to: string, data: Hex): Hex {
  if (node.missing.has(to.toLowerCase())) return "0x";
  const { functionName } = decodeFunctionData({ abi: ALLOWANCE_ABI, data });
  const result = (value: unknown) => encodeFunctionResult({ abi: ALLOWANCE_ABI, functionName, result: value } as never);
  switch (functionName) {
    case "operator":
      return result(OPERATOR);
    case "factory":
      return result(FACTORY);
    case "paused":
      return result(node.paused.has(to.toLowerCase()));
    default:
      throw new RpcError(`not in the stand-in contract: ${functionName}`);
  }
}

async function answer(method: string, params: never[]): Promise<unknown> {
  switch (method) {
    case "eth_chainId":
      return toHex(4663);
    case "eth_blockNumber":
      return toHex(node.latest);
    case "eth_getBalance":
      return toHex(10n ** 18n);
    case "eth_call":
      return readContract((params[0] as { to: string }).to, (params[0] as { data: Hex }).data);
    case "eth_getLogs": {
      const f = params[0] as { address: string; fromBlock: Hex; toBlock: Hex };
      const [from, to] = [Number(f.fromBlock), Number(f.toBlock)];
      node.asked.push({ address: f.address.toLowerCase(), from, to });
      return node.logs
        .filter((l) => l.address.toLowerCase() === f.address.toLowerCase() && l.block >= from && l.block <= to)
        .map((l, i) => ({
          address: l.address,
          topics: l.topics,
          data: l.data,
          blockNumber: toHex(l.block),
          blockHash: pad(toHex(l.block), { size: 32 }),
          transactionHash: pad(toHex(l.block), { size: 32 }),
          transactionIndex: "0x0",
          logIndex: toHex(i),
          removed: false,
        }));
    }
    default:
      throw new RpcError(`the method ${method} does not exist`, -32601);
  }
}

/** What went wrong in the stand-in itself: the code under test would only see one more RPC error. */
const broken: unknown[] = [];
let server: Server;
before(async () => {
  server = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const { id, method, params } = JSON.parse(body);
    const reply = await answer(method, params ?? []).then(
      (result) => ({ result }),
      (e) => {
        if (!(e instanceof RpcError)) broken.push(e);
        return { error: { code: e.code ?? -32000, message: String(e.message) } };
      },
    );
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, ...reply }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  Object.assign(process.env, {
    HOSTED_MCP_ALLOWANCE: "on",
    AGENT_ALLOWANCE_OPERATOR_KEY: operatorKey,
    AGENT_ALLOWANCE_CALL_SECRET: "s".repeat(32),
    ROBINHOOD_RPC_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  });
  delete process.env.BURN_SPLITTER_FACTORY;
});
after(() => server.close());

const { deskState } = schema;
const theDb = () => (globalThis as unknown as { __db: Promise<DB> }).__db;
const place = async (name: string) => (await (await theDb()).select({ value: deskState.value }).from(deskState).where(eq(deskState.name, name)).limit(1))[0]?.value ?? null;
const setPlace = async (name: string, value: string) => void (await (await theDb()).insert(deskState).values({ name, value }));

beforeEach(async () => {
  node = fresh();
  await (await theDb()).delete(deskState);
});
afterEach(() => assert.deepEqual(broken.splice(0), [], "the stand-in node answered everything it was asked"));

/** One run of the watch on `contract`, whose start block is `start`. */
async function run(contract: string, start: number) {
  process.env.AGENT_ALLOWANCE_ADDRESS = contract;
  process.env.AGENT_ALLOWANCE_START_BLOCK = String(start);
  const out = await watchAllowance();
  assert.ok(out, "there is a contract to watch");
  return out;
}

const NOT_PAUSED = /^The first version \(0xa0840302E0aAC4d5b357e882c1625D9dE67cbf28\) isn't paused\. Nothing watches it now/;

test("the first version goes on from where its watch was, under the name it always had", async () => {
  await setPlace("mcp_allowance_watch_block", "4999000");
  const out = await run(FIRST_VERSION, 1_000_000);
  assert.deepEqual([out.from, out.to], ["4999001", "5000000"]);
  assert.deepEqual(node.asked, [{ address: FIRST, from: 4_999_001, to: 5_000_000 }]);
  assert.equal(await place("mcp_allowance_watch_block"), "5000000");
  assert.deepEqual(out.lines, [], "and it says nothing of itself being unpaused: it is the contract in use");
});

test("a switch to AgentKeys starts at its own start block, so its events since its deployment are read", async () => {
  // The first version's watch had read up to a block after AgentKeys was deployed (4,990,000) and paused (4,990,500).
  await setPlace("mcp_allowance_watch_block", "4999000");
  node.logs.push(pausedLog(KEYS, 4_990_500));
  node.paused.add(FIRST);
  const out = await run(KEYS, 4_990_000);
  assert.deepEqual([out.from, out.to], ["4990000", "5000000"], "not from the first version's place, which is later");
  assert.deepEqual(node.asked, [{ address: KEYS, from: 4_990_000, to: 5_000_000 }]);
  assert.deepEqual(out.lines, [`Paused by ${GUARDIAN} (tx ${pad(toHex(4_990_500), { size: 32 })})`]);
  assert.equal(await place(watchBlockName(KEYS)), "5000000", "its place is kept under its own name");
  assert.equal(await place("mcp_allowance_watch_block"), "4999000", "and the first version's place is left as it was");

  // The next run goes on from there.
  node.latest = 5_000_600;
  const next = await run(KEYS, 4_990_000);
  assert.deepEqual([next.from, next.to], ["5000001", "5000600"]);
  assert.deepEqual(next.lines, []);
});

test("back on the first version, its watch goes on from its own place", async () => {
  await setPlace("mcp_allowance_watch_block", "4999000");
  await setPlace(watchBlockName(KEYS), "5000000");
  const out = await run(FIRST_VERSION, 1_000_000);
  assert.deepEqual([out.from, out.to], ["4999001", "5000000"]);
  assert.equal(await place(watchBlockName(KEYS)), "5000000");
});

test("with AgentKeys in use, the watch says so on every run while the first version isn't paused", async () => {
  const first = await run(KEYS, 4_990_000);
  assert.equal(first.lines.length, 1);
  assert.match(first.lines[0], NOT_PAUSED);
  assert.match(first.lines[0], /the operator's key can still charge its open allowances: pause it \(guardian\)\.$/);
  node.latest += 10;
  assert.match((await run(KEYS, 4_990_000)).lines[0], NOT_PAUSED, "again at the next run");

  // Paused: nothing to say.
  node.paused.add(FIRST);
  node.latest += 10;
  assert.deepEqual((await run(KEYS, 4_990_000)).lines, []);
});

test("where the first version isn't on the chain at all, the watch says nothing of it", async () => {
  node.missing.add(FIRST);
  assert.deepEqual((await run(KEYS, 4_990_000)).lines, []);
});
