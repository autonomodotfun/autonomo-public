// Offline tests for Payment Check (api/payment.js): which payees count as an Autonomo splitter.
// A splitter is only the address one of Autonomo's factories derives for a wallet, never an address that says it is
// one. The first test is the proof of concept from the Kann audit (issue 7), turned around to assert the fix.
// The handler runs unmodified; both chains are stubbed through fetch.
// Run from official-apis/tools: node --test test/payment.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeFunctionData, encodeAbiParameters, encodeFunctionResult, keccak256, multicall3Abi, padHex, toFunctionSelector } from "viem";

process.env.BASE_RPC_URL = "https://base.test"; // read when the API is imported, below
delete process.env.TOOLS_API_KEY;

const USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";
const V2 = "0x8691b73ebe4064fbaaef05ea893cd2e5584b2c37";
const V1 = "0x70a76f1e4bb8e8ffa2a8451beb93c1900c45bbd8";
const BASE_FACTORY = "0xd15fe8df1074de6b65fbdb888ced73531c2100d6";
const FACTORIES = { robinhood: [V2, V1], base: [BASE_FACTORY] };

const SELLER = "0x5e11e05e11e05e11e05e11e05e11e05e11e05e11";
const ATTACKER = "0xa77ac0e0a77ac0e0a77ac0e0a77ac0e0a77ac0e0";
const RELAYER = "0x5e1a7e005e1a7e005e1a7e005e1a7e005e1a7e00"; // submits like a facilitator
const FAKE = "0xfa4efa4efa4efa4efa4efa4efa4efa4efa4efa4e"; // the attacker's contract: not from a factory
const CREATOR = "0xc4ea70c4ea70c4ea70c4ea70c4ea70c4ea70c4ea";
const OLD_CREATOR = "0x01dc4ea7001dc4ea7001dc4ea7001dc4ea7001dc";
const LATE_CREATOR = "0x1a7ec4ea701a7ec4ea701a7ec4ea701a7ec4ea70";
const BASE_CREATOR = "0xba5ec4ea70ba5ec4ea70ba5ec4ea70ba5ec4ea70";
const UNLUCKY = "0x0bad0bad0bad0bad0bad0bad0bad0bad0bad0bad";
const PAYER = "0x4011e5704011e5704011e5704011e5704011e570";

const sel = (sig) => toFunctionSelector(sig);
const word = (types, values) => encodeAbiParameters(types, values);
/** What a factory derives for a wallet. Made up here, but fixed for a factory and a wallet, as CREATE2 is. */
const derive = (factory, wallet) => `0x${keccak256(`${factory}${wallet.slice(2)}`).slice(-40)}`;

const code = new Map(); // "chain:address" -> what a deployed contract answers to recipient()
const deploy = (chain, address, recipient) => code.set(`${chain}:${address}`, recipient);
const called = []; // every address an eth_call reached
const down = new Set(); // factories that can't be read right now

const AUTHORIZED = `${sel("transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,uint8,bytes32,bytes32)")}${"00".repeat(288)}`;
const txs = new Map();
let n = 0;
/** A settled x402 payment: `from` signed, the relayer submitted. Returns its hash. */
function paid(chain, token, from, to, amount) {
  const hash = `0x${(++n).toString(16).padStart(64, "0")}`;
  txs.set(`${chain}:${hash}`, { token, log: [from, to, amount] });
  return hash;
}

class Revert extends Error {}

/** One contract read, as the chain would answer it. "0x" is an address with no code, or a function it doesn't have. */
function call(chain, to, data) {
  called.push(to);
  if (to === USDG || to === USDC) {
    const label = to === USDG ? "USDG" : "USDC";
    if (data.startsWith(sel("decimals()"))) return word([{ type: "uint8" }], [6]);
    if (data.startsWith(sel("symbol()"))) return word([{ type: "string" }], [label]);
    if (data.startsWith(sel("name()"))) return word([{ type: "string" }], [label]);
  }
  if (FACTORIES[chain].includes(to) && data.startsWith(sel("splitterOf(address)"))) {
    if (down.has(to)) throw new Revert("factory unreachable");
    return word([{ type: "address" }], [derive(to, `0x${data.slice(-40)}`)]);
  }
  const recipient = code.get(`${chain}:${to}`);
  if (recipient && data.startsWith(sel("recipient()"))) return word([{ type: "address" }], [recipient]);
  return "0x";
}

function rpc(chain, { method, params }) {
  const hex = (v) => `0x${BigInt(v).toString(16)}`;
  const blockHash = `0x${"cc".repeat(32)}`;
  if (method === "eth_blockNumber") return hex(1_000_100);
  if (method === "eth_chainId") return hex(chain === "base" ? 8453 : 4663);
  if (method === "eth_getBlockByNumber") return { number: params[0], hash: blockHash, parentHash: blockHash, timestamp: hex(1_796_083_200), transactions: [], gasLimit: "0x1", gasUsed: "0x1", baseFeePerGas: "0x1", difficulty: "0x0", logsBloom: `0x${"00".repeat(256)}`, miner: RELAYER, nonce: "0x0000000000000000", sha3Uncles: blockHash, size: "0x1", stateRoot: blockHash, receiptsRoot: blockHash, transactionsRoot: blockHash, extraData: "0x", uncles: [] };
  const t = txs.get(`${chain}:${params?.[0]}`);
  if (method === "eth_getTransactionByHash") return t ? { hash: params[0], blockHash, blockNumber: hex(1_000_000), from: RELAYER, to: t.token, input: AUTHORIZED, gas: "0x30000", gasPrice: "0x1", nonce: "0x0", value: "0x0", type: "0x0", transactionIndex: "0x0", v: "0x1b", r: blockHash, s: blockHash, chainId: hex(chain === "base" ? 8453 : 4663) } : null;
  if (method === "eth_getTransactionReceipt") {
    if (!t) return null;
    const [from, to, amount] = t.log;
    const log = { address: t.token, topics: [TRANSFER, padHex(from, { size: 32 }), padHex(to, { size: 32 })], data: padHex(hex(amount), { size: 32 }), blockHash, blockNumber: hex(1_000_000), logIndex: "0x0", transactionHash: params[0], transactionIndex: "0x0", removed: false };
    return { transactionHash: params[0], transactionIndex: "0x0", blockHash, blockNumber: hex(1_000_000), from: RELAYER, to: t.token, cumulativeGasUsed: "0x1", gasUsed: "0x1", effectiveGasPrice: "0x1", contractAddress: null, logs: [log], logsBloom: `0x${"00".repeat(256)}`, status: "0x1", type: "0x0" };
  }
  if (method === "eth_call") {
    const to = params[0].to.toLowerCase();
    const data = params[0].data ?? params[0].input;
    // Base's reads arrive bundled in one Multicall3 call (see _lib.js), each allowed to fail on its own.
    if (to !== MULTICALL3) return call(chain, to, data);
    const { args } = decodeFunctionData({ abi: multicall3Abi, data });
    const results = args[0].map((c) => {
      try {
        return { success: true, returnData: call(chain, c.target.toLowerCase(), c.callData) };
      } catch {
        return { success: false, returnData: "0x" };
      }
    });
    return encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result: results });
  }
  throw new Error(`unstubbed ${method}`);
}

globalThis.fetch = async (url, init) => {
  const chain = String(url).includes("base.test") ? "base" : "robinhood";
  const body = JSON.parse(init.body);
  const answer = (r) => {
    try {
      return { jsonrpc: "2.0", id: r.id, result: rpc(chain, r) };
    } catch (e) {
      if (!(e instanceof Revert)) throw e;
      return { jsonrpc: "2.0", id: r.id, error: { code: -32000, message: e.message } }; // an error viem doesn't retry
    }
  };
  return new Response(JSON.stringify(Array.isArray(body) ? body.map(answer) : answer(body)), { headers: { "content-type": "application/json" } });
};

const { default: handler } = await import("../api/payment.js");

async function ask(hash, query = {}, chain = "robinhood") {
  let out;
  const res = { setHeader() {}, status(s) { return { json: (b) => (out = { status: s, body: b }) }; } };
  await handler({ headers: {}, query: { hash, chain, ...query } }, res);
  return out;
}

test("Kann issue 7: a contract that names the seller as its recipient doesn't forge a receipt, and a new creator's splitter is recognised before it is deployed", async () => {
  // The attacker deploys a contract that answers recipient() = the seller, pays it 100 USDG with its own signed
  // authorization from a second wallet, and hands the seller the hash.
  deploy("robinhood", FAKE, SELLER);
  const forgedHash = paid("robinhood", USDG, ATTACKER, FAKE, 100_000_000n);
  const forged = await ask(forgedHash, { to: SELLER, amount: "100", asset: "usdg" });
  assert.equal(forged.status, 200);
  assert.equal(forged.body.check.matches, false);
  assert.equal(forged.body.payments[0].to, FAKE);
  assert.equal(forged.body.payments[0].splitter, null, "the attacker's contract is not called a splitter");
  assert.ok(!("claims" in forged.body.payments[0]), "what a payee says about itself stays out of the answer");
  assert.ok(forged.body.check.reasons.includes("No payment to the address you asked for"));
  assert.ok(forged.body.check.reasons.some((r) => r.startsWith(`${FAKE} was paid and names that address as its recipient, but it isn't an Autonomo splitter`)));
  assert.match(forged.body.summary, /^Settled: .* to 0xfa4e[0-9a-f]+; .*It does not match what you asked for: /);
  assert.doesNotMatch(forged.body.summary, /burn splitter/);
  // The answer came from the factories, both of them.
  assert.ok(called.includes(V2) && called.includes(V1));

  // The other side: an honest 1 USDG payment into a new creator's real splitter, which has no code yet.
  const real = derive(V2, CREATOR);
  const honestHash = paid("robinhood", USDG, PAYER, real, 1_000_000n);
  const first = await ask(honestHash, { to: CREATOR, amount: "1", asset: "usdg" });
  assert.equal(first.body.check.matches, true, "recognised on the first ask, before the splitter exists");
  assert.deepEqual(first.body.payments[0].splitter, { recipient: CREATOR, burnPercent: 5 });
  assert.match(first.body.summary, /^Settled: .* burn splitter for 0xc4ea.*It matches what you asked for\.$/);

  // The keeper deploys the splitter; the same running instance still says yes.
  deploy("robinhood", real, CREATOR);
  const again = await ask(honestHash, { to: CREATOR, amount: "1", asset: "usdg" });
  assert.equal(again.body.check.matches, true);
});

test("with nothing asked, a payee is only named a splitter when a factory derives it for the wallet it reports", async () => {
  const forged = await ask(paid("robinhood", USDG, ATTACKER, FAKE, 5_000_000n));
  assert.equal(forged.body.payments[0].splitter, null);
  assert.equal(forged.body.check, undefined);
  assert.doesNotMatch(forged.body.summary, /burn splitter/);

  // The splitter the older factory derives is one too: older APIs are still paid through it.
  const old = derive(V1, OLD_CREATOR);
  deploy("robinhood", old, OLD_CREATOR);
  const viaOld = await ask(paid("robinhood", USDG, PAYER, old, 2_000_000n));
  assert.deepEqual(viaOld.body.payments[0].splitter, { recipient: OLD_CREATOR, burnPercent: 5 });
  assert.match(viaOld.body.summary, /a burn splitter for 0x01dc.*5% is burned/);
});

test("a splitter that wasn't deployed on the first ask is named once it is: a 'no' is never kept", async () => {
  const splitter = derive(V2, LATE_CREATOR);
  const hash = paid("robinhood", USDG, PAYER, splitter, 3_000_000n);
  // Nothing asked and no code at the address: nothing says whose splitter this would be.
  assert.equal((await ask(hash)).body.payments[0].splitter, null);
  deploy("robinhood", splitter, LATE_CREATOR);
  assert.deepEqual((await ask(hash)).body.payments[0].splitter, { recipient: LATE_CREATOR, burnPercent: 5 });
});

test("a payment straight to the address asked for still matches, and one to someone else's splitter doesn't", async () => {
  const direct = await ask(paid("robinhood", USDG, PAYER, SELLER, 250_000n), { to: SELLER, amount: "0.25" });
  assert.equal(direct.body.check.matches, true);
  assert.equal(direct.body.payments[0].splitter, null);

  // Asking by the splitter's own address matches too, and still names the wallet behind it.
  const splitter = derive(V2, CREATOR);
  const byAddress = await ask(paid("robinhood", USDG, PAYER, splitter, 250_000n), { to: splitter });
  assert.equal(byAddress.body.check.matches, true);
  assert.equal(byAddress.body.payments[0].splitter.recipient, CREATOR);

  const wrong = await ask(paid("robinhood", USDG, PAYER, splitter, 250_000n), { to: SELLER });
  assert.equal(wrong.body.check.matches, false);
  assert.deepEqual(wrong.body.check.reasons, ["No payment to the address you asked for"]);
  assert.equal(wrong.body.payments[0].splitter.recipient, CREATOR, "it is a real splitter, just not the seller's");
});

test("on Base, a USDC payment to the splitter Base's factory derives matches, and a look-alike doesn't", async () => {
  const splitter = derive(BASE_FACTORY, BASE_CREATOR);
  const honest = await ask(paid("base", USDC, PAYER, splitter, 10_000n), { to: BASE_CREATOR, amount: "0.01", asset: "usdc" }, "base");
  assert.equal(honest.status, 200);
  assert.equal(honest.body.check.matches, true);
  assert.deepEqual(honest.body.payments[0].splitter, { recipient: BASE_CREATOR, burnPercent: 5 });
  assert.match(honest.body.summary, /a splitter for 0xba5e.*5% goes to Autonomo's reserve.*It matches what you asked for\.$/);
  assert.ok(called.includes(BASE_FACTORY));

  deploy("base", FAKE, BASE_CREATOR);
  const forged = await ask(paid("base", USDC, ATTACKER, FAKE, 10_000n), { to: BASE_CREATOR, amount: "0.01", asset: "usdc" }, "base");
  assert.equal(forged.body.check.matches, false);
  assert.equal(forged.body.payments[0].splitter, null);

  // An address Robinhood Chain's factory derives means nothing on Base.
  const elsewhere = await ask(paid("base", USDC, PAYER, derive(V2, BASE_CREATOR), 10_000n), { to: BASE_CREATOR }, "base");
  assert.equal(elsewhere.body.check.matches, false);
});

test("a factory that can't be read is an error, not a 'no', and the next ask answers", async () => {
  const hash = paid("robinhood", USDG, PAYER, derive(V2, UNLUCKY), 1_000_000n);
  const mute = console.error;
  console.error = () => {};
  down.add(V2);
  const failed = await ask(hash, { to: UNLUCKY });
  down.delete(V2);
  console.error = mute;
  assert.equal(failed.status, 502);
  assert.equal(failed.body.error, "upstream_error");
  assert.equal((await ask(hash, { to: UNLUCKY })).body.check.matches, true);
});
