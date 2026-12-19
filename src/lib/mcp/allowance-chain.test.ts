// A charge as it really goes out (allowance-chain.ts), under the real call and the real watch (allowance-mode.ts),
// against an in-memory database (PGlite) with every migration applied and a stand-in node: a local HTTP server that
// answers what a charge asks of the chain. No network. The API, its price and the alerts are stand-ins.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { decodeFunctionData, encodeErrorResult, encodeFunctionResult, keccak256, pad, parseTransaction, toHex, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { schema, type DB } from "@/db";
import { allowanceDeps } from "./allowance-chain";
import { allowancePayer, CHARGE_META, settlePending, type AllowanceDeps, type GatewayLike } from "./allowance-mode";
import { ALLOWANCE_ABI, heldPrefixOf, parseAgentKey, pendingName, USDG_ADDRESS } from "./allowance-rules";

// getDb() hands out whatever sits here: an in-memory database for this file, never ./.pglite or DATABASE_URL.
const db = drizzle(new PGlite(), { schema }) as unknown as DB;
(globalThis as unknown as { __db?: Promise<DB> }).__db = migrate(db as never, { migrationsFolder: "drizzle" }).then(() => db);

const OWNER = "0x00000000000000000000000000000000000000aa";
const PAYEE = "0x92a99FBD386F87277b6009BFF4C56728Ec5f7354";
const key = parseAgentKey(`${OWNER}.${"11".repeat(32)}`)!;
const operatorKey = generatePrivateKey();
const OPERATOR = privateKeyToAccount(operatorKey).address;

// ---------- The stand-in node

type Mined = { tx: Hex; nonce: number; callId: Hex | null; block: number; ok: boolean };
class RpcError extends Error {
  constructor(message: string, readonly code = -32000, readonly data?: Hex) {
    super(message);
  }
}

/** A chain with one sender, the operator, whose transactions are mined as they are sent, each in its own block. */
function freshChain() {
  const FIRST_BLOCK = 100;
  const FIRST_NONCE = 5;
  const mined: Mined[] = [];
  const block = () => FIRST_BLOCK + mined.length;
  const count = (at = block()) => FIRST_NONCE + mined.filter((m) => m.block <= at).length;
  const charged = (callId: Hex, at = block()) => mined.some((m) => m.ok && m.callId === callId && m.block <= at);
  const callIdOf = (raw: Hex) => decodeFunctionData({ abi: ALLOWANCE_ABI, data: parseTransaction(raw).data! }).args![3] as Hex;
  const mine = (m: Omit<Mined, "block">) => void mined.push({ ...m, block: block() + 1 });
  return {
    mined,
    block,
    count,
    charged,
    /** The charges that reached the node, in order, with what it answered. */
    sends: [] as { tx: Hex; nonce: number; answer: string }[],
    /** Runs once, when the next charge reaches the node and before the node takes it. */
    beforeNextSend: null as ((raw: Hex) => Promise<void> | void) | null,
    /** How many of the next questions about a call id the node can't answer. */
    cannotSay: 0,
    /** Gas estimates come from a node that is behind: it doesn't know a call id was charged. */
    estimatesBehind: false,
    take(raw: Hex): Hex {
      const { nonce = 0 } = parseTransaction(raw);
      const tx = keccak256(raw);
      const next = count();
      if (nonce < next) throw new RpcError(`nonce too low: address ${OPERATOR}, tx: ${nonce} state: ${next}`);
      if (nonce > next) throw new RpcError(`nonce too high: address ${OPERATOR}, tx: ${nonce} state: ${next}`);
      const callId = callIdOf(raw);
      mine({ tx, nonce, callId, ok: !charged(callId) });
      return tx;
    },
    /** Another of the operator's transactions takes the next nonce. */
    takeNonce: () => mine({ tx: keccak256(toHex(`other ${mined.length}`)), nonce: count(), callId: null, ok: true }),
  };
}
let chain = freshChain();

const refused = () => new RpcError("execution reverted", 3, encodeErrorResult({ abi: ALLOWANCE_ABI, errorName: "AlreadyCharged" }));

function readContract(data: Hex, at?: number): Hex {
  const { functionName, args } = decodeFunctionData({ abi: ALLOWANCE_ABI, data });
  const result = (value: unknown) => encodeFunctionResult({ abi: ALLOWANCE_ABI, functionName, result: value } as never);
  switch (functionName) {
    case "allowanceOf": {
      const ends = BigInt(Math.floor(Date.now() / 1000) + 86_400);
      const open = { owner: OWNER, expiry: ends, closed: false, token: USDG_ADDRESS, day: 0n, totalCap: 5_000_000n, spent: 0n, perCallCap: 500_000n, dailyCap: 2_000_000n, daySpent: 0n };
      return result(args[0] === key.id ? open : { ...open, owner: pad("0x", { size: 20 }) });
    }
    case "chargeable":
      return result(500_000n);
    case "isPayee":
      return result(true);
    case "charge":
      if (chain.charged(args[3])) throw refused();
      return result(PAYEE);
    case "charged":
      if (chain.cannotSay > 0) {
        chain.cannotSay--;
        throw new RpcError("header not found");
      }
      return result(chain.charged(args[1], at));
    default:
      throw new RpcError(`not in the stand-in contract: ${functionName}`);
  }
}

async function answer(method: string, params: never[]): Promise<unknown> {
  const blockOf = (tag: unknown) => (typeof tag === "string" && tag.startsWith("0x") ? Number(tag) : undefined);
  switch (method) {
    case "eth_chainId":
      return toHex(4663);
    case "eth_blockNumber":
      return toHex(chain.block());
    case "eth_getBlockByNumber":
      return { number: toHex(chain.block()), hash: pad(toHex(chain.block()), { size: 32 }), timestamp: toHex(Math.floor(Date.now() / 1000)), baseFeePerGas: toHex(100_000_000), gasLimit: toHex(30_000_000), gasUsed: "0x0", transactions: [] };
    case "eth_maxPriorityFeePerGas":
      return "0x0";
    case "eth_getTransactionCount":
      return toHex(chain.count(blockOf(params[1])));
    case "eth_call":
      return readContract((params[0] as { data: Hex }).data, blockOf(params[1]));
    case "eth_estimateGas":
      if (!chain.estimatesBehind && chain.charged(decodeFunctionData({ abi: ALLOWANCE_ABI, data: (params[0] as { data: Hex }).data }).args![3] as Hex)) throw refused();
      return toHex(200_000);
    case "eth_sendRawTransaction": {
      const raw = params[0] as Hex;
      const hook = chain.beforeNextSend;
      chain.beforeNextSend = null;
      await hook?.(raw);
      const sent = { tx: keccak256(raw), nonce: parseTransaction(raw).nonce ?? 0 };
      try {
        const tx = chain.take(raw);
        chain.sends.push({ ...sent, answer: "taken" });
        return tx;
      } catch (e) {
        chain.sends.push({ ...sent, answer: (e as Error).message.split(":")[0] });
        throw e;
      }
    }
    case "eth_getTransactionByHash": {
      const m = chain.mined.find((x) => x.tx === params[0]);
      return m ? { hash: m.tx, nonce: toHex(m.nonce), blockNumber: toHex(m.block), from: OPERATOR, to: PAYEE, value: "0x0", gas: "0x0", input: "0x", type: "0x2" } : null;
    }
    case "eth_getTransactionReceipt": {
      const m = chain.mined.find((x) => x.tx === params[0]);
      const logsBloom = pad("0x", { size: 256 });
      return m ? { transactionHash: m.tx, blockNumber: toHex(m.block), blockHash: pad(toHex(m.block), { size: 32 }), status: m.ok ? "0x1" : "0x0", from: OPERATOR, to: PAYEE, contractAddress: null, cumulativeGasUsed: "0x1", gasUsed: "0x1", effectiveGasPrice: "0x1", logs: [], logsBloom, transactionIndex: "0x0", type: "0x2" } : null;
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
        return { error: { code: e.code ?? -32000, message: String(e.message), ...(e.data ? { data: e.data } : {}) } };
      },
    );
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, ...reply }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  Object.assign(process.env, {
    HOSTED_MCP_ALLOWANCE: "on",
    AGENT_ALLOWANCE_ADDRESS: "0xa0840302E0aAC4d5b357e882c1625D9dE67cbf28",
    AGENT_ALLOWANCE_OPERATOR_KEY: operatorKey,
    AGENT_ALLOWANCE_CALL_SECRET: "s".repeat(32),
    ROBINHOOD_RPC_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  });
});
after(() => server.close());

// ---------- The call, with the real chain code and database

const rows: { settled: boolean; tx: string | null }[] = [];
const alerts: string[] = [];
let callId: Hex | undefined;

beforeEach(async () => {
  chain = freshChain();
  rows.length = 0;
  alerts.length = 0;
  callId = undefined;
  await (await (globalThis as unknown as { __db: Promise<DB> }).__db).delete(schema.deskState);
});

afterEach(() => assert.deepEqual(broken.splice(0), [], "the stand-in node answered everything it was asked"));

function realDeps(): AllowanceDeps {
  const real = allowanceDeps();
  const gateway: GatewayLike = { id: 7, slug: "token-risk", name: "Risk Checker", status: "active", owner: "0xowner", payTo: PAYEE, upstreamUrl: "https://tools.autonomo.fun/v1" };
  return {
    ...real,
    gateway: {
      get: async () => gateway,
      forward: async () => Response.json({ score: "low" }),
      record: async (row) => rows.push({ settled: row.settled, tx: row.tx }),
      settle: async (_wallet, call, tx) => {
        const row = rows[(call.row ?? 0) - 1];
        if (!row || row.settled) return false;
        Object.assign(row, { settled: true, tx });
        return true;
      },
      flush: () => {},
    },
    quote: async () => ({ accepts: [{ scheme: "exact", network: "eip155:4663", asset: USDG_ADDRESS, amount: "30000", payTo: PAYEE }] }),
    alert: async (title) => alerts.push(title),
    known: () => {},
    callId: (f) => (callId = real.callId(f)),
    sleep: async () => {},
  };
}

const call = (deps: AllowanceDeps) => allowancePayer({ key, origin: "https://autonomo.test", deps }).call("token-risk", "/risk/0xabc");

/** The call gave its answer, for one charge, in one transaction; its row is paid and nothing is left on record. */
async function answeredOnce(deps: AllowanceDeps, r: Awaited<ReturnType<typeof call>>) {
  assert.equal(r.isError, undefined, r.content[0].text);
  assert.deepEqual(JSON.parse(r.content[0].text), { score: "low" });
  const charges = chain.mined.filter((m) => m.callId === callId);
  assert.deepEqual(charges.map((m) => m.ok), [true], "one transaction of this call was mined, and it charged");
  assert.deepEqual(r._meta?.[CHARGE_META], { charged: "0.03 USDG", network: "eip155:4663", transaction: charges[0].tx });
  assert.deepEqual(rows, [{ settled: true, tx: charges[0].tx }], "the call's row is paid, by that transaction");
  assert.equal(await deps.state.get(pendingName(OWNER)), null, "nothing pending");
  assert.deepEqual(await deps.state.list(heldPrefixOf(OWNER)), [], "nothing held");
  assert.deepEqual(alerts, []);
}

test("a charge goes out once, with the operator's next nonce", async () => {
  const deps = realDeps();
  await answeredOnce(deps, await call(deps));
  assert.deepEqual(chain.sends.map((s) => [s.nonce, s.answer]), [[5, "taken"]]);
});

// Fix review, FR-03: "nonce too low" says that the charge's nonce is used, not what used it. Before, it was read as
// another charge's doing: the same call id was signed again, that failed, and a charge that had landed was told as
// "Nothing was charged", its record and its answer deleted.

test("a charge that is on chain before the call's own send gets there is answered, and not signed again", async () => {
  // The same signed transaction, from elsewhere: the RPC tried it twice, or someone sent it from the record.
  for (const estimatesBehind of [false, true]) {
    chain = freshChain();
    rows.length = 0;
    const deps = realDeps();
    await (await (globalThis as unknown as { __db: Promise<DB> }).__db).delete(schema.deskState);
    chain.estimatesBehind = estimatesBehind;
    chain.beforeNextSend = (raw) => void chain.take(raw);
    const r = await call(deps);
    assert.deepEqual(chain.sends.map((s) => [s.nonce, s.answer]), [[5, "nonce too low"]], "sent once by the call, and no other transaction signed for it");
    await answeredOnce(deps, r);
  }
});

test("a charge whose nonce another charge took is signed again, once, with the next nonce", async () => {
  const deps = realDeps();
  chain.beforeNextSend = () => chain.takeNonce();
  const r = await call(deps);
  assert.deepEqual(chain.sends.map((s) => [s.nonce, s.answer]), [
    [5, "nonce too low"],
    [6, "taken"],
  ]);
  await answeredOnce(deps, r);
});

test("a charge that loses its nonce twice is given up: nothing charged, nothing left on record", async () => {
  const deps = realDeps();
  chain.beforeNextSend = () => {
    chain.takeNonce();
    chain.beforeNextSend = () => chain.takeNonce();
  };
  const r = await call(deps);
  assert.match(r.content[0].text, /the answer is withheld\. Nothing was charged\./);
  assert.deepEqual(chain.sends.map((s) => [s.nonce, s.answer]), [
    [5, "nonce too low"],
    [6, "nonce too low"],
  ]);
  assert.equal(chain.charged(callId!), false);
  assert.deepEqual(rows, [{ settled: false, tx: null }]);
  assert.equal(await deps.state.get(pendingName(OWNER)), null);
  assert.deepEqual(await deps.state.list(heldPrefixOf(OWNER)), []);
});

test("while the chain can't say what used the nonce, nothing is signed again; the answer comes once it can", async () => {
  const deps = realDeps();
  // Gas estimated by a node that is behind: a second charge would be signed and sent, and only the contract would stop it.
  chain.estimatesBehind = true;
  chain.beforeNextSend = (raw) => {
    chain.take(raw);
    chain.cannotSay = 3;
  };
  const r = await call(deps);
  assert.deepEqual(chain.sends.map((s) => [s.nonce, s.answer]), [[5, "nonce too low"]]);
  await answeredOnce(deps, r);
});

test("if it can't say for as long as the call waits, the answer is held, and given once it can", async () => {
  const deps = realDeps();
  chain.estimatesBehind = true;
  chain.beforeNextSend = (raw) => {
    chain.take(raw);
    chain.cannotSay = 1_000;
  };
  const r = await call(deps);
  assert.match(r.content[0].text, /isn't confirmed yet, so the answer is held/);
  assert.ok(!r.content[0].text.includes("score"));
  assert.ok(await deps.state.get(pendingName(OWNER)), "the charge stays on record");
  assert.deepEqual(rows, [{ settled: false, tx: null }]);

  chain.cannotSay = 0;
  assert.deepEqual(await settlePending(deps), { settled: 1, dropped: 0 });
  assert.deepEqual(rows, [{ settled: true, tx: chain.mined[0].tx }], "marked paid");
  const s = (await allowancePayer({ key, origin: "https://autonomo.test", deps }).status()) as { heldAnswers?: { answer: string }[] };
  assert.deepEqual(s.heldAnswers?.map((h) => JSON.parse(h.answer)), [{ score: "low" }], "the allowance tool gives the answer that was paid for");
  assert.equal(chain.sends.length, 1, "and no other transaction was ever signed for it");
});

test("the watch, passing while a call's charge is on its way, leaves it to the call", async () => {
  const deps = realDeps();
  let seen: unknown;
  chain.beforeNextSend = async () => {
    // The call's own send is on its way: on record, and not with the node yet.
    const onRecord = (await deps.state.get(pendingName(OWNER))) !== null;
    seen = { onRecord, watch: await settlePending(deps), sentByTheWatch: chain.mined.length };
  };
  const r = await call(deps);
  assert.deepEqual(seen, { onRecord: true, watch: { settled: 0, dropped: 0 }, sentByTheWatch: 0 });
  assert.deepEqual(chain.sends.map((s) => [s.nonce, s.answer]), [[5, "taken"]], "only the call sent it");
  await answeredOnce(deps, r);
});

test("a charge whose call was stopped before sending it is sent by the watch, once the call's lock has ended", async () => {
  const deps = realDeps();
  // Stopped between the record and the send: the call never goes on.
  const { charge } = deps.chain;
  const stopped = new Promise<void>((stop) => {
    deps.chain = { ...deps.chain, charge: (id, to, amount, cid, how) => charge(id, to, amount, cid, { ...how, onSigned: (s) => how.onSigned(s).then(stop).then(() => new Promise<void>(() => {})) }) };
  });
  void call(deps);
  await stopped;
  assert.deepEqual(await settlePending(deps), { settled: 0, dropped: 0 });
  assert.equal(chain.mined.length, 0, "not while the call may still run");

  const later = { ...deps, now: () => new Date(Date.now() + 200_000) };
  assert.deepEqual(await settlePending(later), { settled: 0, dropped: 0 }, "sent now, settled at the next run");
  assert.deepEqual(chain.mined.map((m) => [m.callId, m.ok]), [[callId, true]]);
  assert.deepEqual(await settlePending(later), { settled: 1, dropped: 0 });
  assert.deepEqual(rows, [{ settled: true, tx: chain.mined[0].tx }]);
});
