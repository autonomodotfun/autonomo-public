// Settling on Robinhood Chain (settle-send.ts, and payments.ts around it): payments that arrive together, answers that
// get lost, and whose fault a failure is. The chain is a stand-in that takes signed transactions the way a node does:
// each number once, each payment's authorization once. No network, and nothing is paid.
// Run: npx tsx --conditions=react-server --test src/lib/payments/settle-send.test.ts

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, keccak256, pad, parseAbi, parseTransaction, recoverTransactionAddress, toHex, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

process.env.FACILITATOR_PRIVATE_KEY = generatePrivateKey();
process.env.ROBINHOOD_RPC_URL = "https://rpc.example/v2/secret-key";
const { localFacilitator, USDG } = await import("./payments");
const { CHECK_UNAVAILABLE, PAYMENT_USED, publicFailure, publicRefusal } = await import("./settle-send");
const { TOKEN } = await import("@/lib/constants");

const abi = parseAbi([
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "function balanceOf(address) view returns (uint256)",
  "function authorizationState(address, bytes32) view returns (bool)",
  "function name() view returns (string)",
  "function version() view returns (string)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);

type Taken = { hash: Hex; from: Hex; to: Hex; nonce: number; input: Hex; ok: boolean; logs: object[]; block: number };
type Rpc = { id: number; method: string; params: never[] };

class FakeNode {
  /** How long each request takes, and how long a new transaction stays out of the transaction count. */
  constructor(private o: { delayMs?: number; countLagMs?: number } = {}) {}
  count = 0;
  taken = new Map<string, Taken>();
  used = new Set<string>();
  sends = 0;
  refused = 0;
  /** What the next sends meet, first to last: the node takes it but its answer is lost, never sees it, or refuses it (`took`: says so, though it took it). */
  next: ("lost answer" | "never arrives" | { error: string; took?: boolean })[] = [];
  /** When set, estimating gas fails with this: a revert, or a gas wallet that is empty. */
  estimateError: { code: number; message: string } | null = null;
  /** Whether a transaction already on the chain is refused by its number when it comes again, instead of "already known". */
  forgets = false;
  /** When set, every request ends like this: an HTTP error, or no answer at all. */
  fails: 429 | 500 | "no answer" | null = null;
  private counted: { at: number; count: number }[] = [];

  private mine(raw: Hex, from: Hex) {
    const tx = parseTransaction(raw);
    const { args } = decodeFunctionData({ abi, data: tx.data! });
    const [payer, to, value, , , authorization] = args as unknown as [Hex, Hex, bigint, bigint, bigint, Hex];
    const ok = !this.used.has(authorization);
    this.used.add(authorization);
    const block = 1_000 + this.taken.size;
    const logs = ok
      ? [{ address: tx.to, topics: encodeEventTopics({ abi, eventName: "Transfer", args: { from: payer, to } }), data: encodeAbiParameters([{ type: "uint256" }], [value]), blockNumber: toHex(block), blockHash: pad(toHex(block)), transactionHash: keccak256(raw), transactionIndex: "0x0", logIndex: "0x0", removed: false }]
      : [];
    this.taken.set(keccak256(raw), { hash: keccak256(raw), from, to: tx.to!, nonce: tx.nonce ?? 0, input: tx.data!, ok, logs, block });
    this.count++;
    this.counted.push({ at: Date.now(), count: this.count });
  }

  private async send(raw: Hex) {
    this.sends++;
    const plan = this.next.shift();
    if (plan === "never arrives") throw new TypeError("fetch failed");
    if (typeof plan === "object" && plan.took) this.mine(raw, await recoverTransactionAddress({ serializedTransaction: raw as never }));
    if (typeof plan === "object") return { error: { code: -32000, message: plan.error } };
    const from = await recoverTransactionAddress({ serializedTransaction: raw as never });
    const nonce = parseTransaction(raw).nonce ?? 0;
    if (this.taken.has(keccak256(raw)) && !this.forgets) return { error: { code: -32000, message: "already known" } };
    if (nonce !== this.count) {
      this.refused++;
      return { error: { code: -32000, message: `nonce too ${nonce < this.count ? "low" : "high"}: address ${from}, tx: ${nonce} state: ${this.count}` } };
    }
    this.mine(raw, from);
    if (plan === "lost answer") throw new TypeError("fetch failed");
    return { result: keccak256(raw) };
  }

  private async answer({ method, params }: Rpc): Promise<{ result?: unknown; error?: { code: number; message: string } }> {
    const p = params as unknown[];
    switch (method) {
      case "eth_chainId": return { result: toHex(4663) };
      case "eth_blockNumber": return { result: toHex(1_000 + this.taken.size) };
      case "eth_getBlockByNumber": return { result: { number: toHex(1_000 + this.taken.size), hash: pad("0x1"), baseFeePerGas: toHex(20_000_000), timestamp: toHex(Math.floor(Date.now() / 1000)), gasLimit: toHex(30_000_000), gasUsed: "0x0", transactions: [] } };
      case "eth_maxPriorityFeePerGas": return { result: "0x0" };
      case "eth_getTransactionCount": {
        const seen = this.counted.filter((c) => Date.now() - c.at >= (this.o.countLagMs ?? 0)).at(-1);
        return { result: toHex(seen?.count ?? 0) };
      }
      case "eth_estimateGas": return this.estimateError ? { error: this.estimateError } : { result: toHex(90_000) };
      case "eth_getCode": return { result: String(p[0]).toLowerCase() === "0x5fc5360d0400a0fd4f2af552add042d716f1d168" ? "0x6080" : "0x" };
      case "eth_call": {
        const { functionName, args } = decodeFunctionData({ abi, data: (p[0] as { data: Hex }).data });
        if (functionName === "transferWithAuthorization") return { result: "0x" };
        const result = functionName === "balanceOf" ? 10n ** 12n : functionName === "authorizationState" ? this.used.has((args as readonly string[])[1]) : functionName === "name" ? "Global Dollar" : "1";
        return { result: encodeFunctionResult({ abi, functionName: functionName as "balanceOf", result: result as bigint }) };
      }
      case "eth_getTransactionReceipt": {
        const t = this.taken.get(String(p[0]));
        return { result: t ? { transactionHash: t.hash, transactionIndex: "0x0", blockHash: pad(toHex(t.block)), blockNumber: toHex(t.block), from: t.from, to: t.to, cumulativeGasUsed: "0x1", gasUsed: "0x1", effectiveGasPrice: "0x1", contractAddress: null, logs: t.logs, logsBloom: "0x", status: t.ok ? "0x1" : "0x0", type: "0x2" } : null };
      }
      case "eth_getTransactionByHash": {
        const t = this.taken.get(String(p[0]));
        return { result: t ? { hash: t.hash, from: t.from, to: t.to, nonce: toHex(t.nonce), input: t.input, value: "0x0", gas: "0x1", blockNumber: toHex(t.block), blockHash: pad(toHex(t.block)), transactionIndex: "0x0", type: "0x2", chainId: toHex(4663) } : null };
      }
      case "eth_sendRawTransaction": return this.send(p[0] as Hex);
      default: return { error: { code: -32601, message: `not in this test: ${method}` } };
    }
  }

  fetch = async (_url: unknown, init?: RequestInit) => {
    if (this.fails === "no answer") throw new TypeError("fetch failed");
    if (this.fails) return new Response("no", { status: this.fails });
    const wait = (this.o.delayMs ?? 0) * (0.7 + Math.random() * 0.6);
    if (wait) await new Promise((r) => setTimeout(r, wait / 2));
    const body = JSON.parse(String(init?.body)) as Rpc | Rpc[];
    const one = async (b: Rpc) => ({ jsonrpc: "2.0", id: b.id, ...(await this.answer(b)) });
    const out = Array.isArray(body) ? await Promise.all(body.map(one)) : await one(body);
    if (wait) await new Promise((r) => setTimeout(r, wait / 2));
    return Response.json(out);
  };
}

const payTo = "0xc66181e50aF128ffEe6048E8d4097bDC84776313" as const;
let n = 0;
/** A signed payment of $0.02 from a wallet of its own, as settle() takes it. */
async function payment(value = "20000") {
  const payer = privateKeyToAccount(generatePrivateKey());
  const requirements = { scheme: "exact", network: "eip155:4663", asset: USDG.address, amount: value, payTo, maxTimeoutSeconds: 300, extra: { ...USDG.eip712 } };
  const authorization = { from: payer.address, to: payTo, value, validAfter: "0", validBefore: String(Math.floor(Date.now() / 1000) + 300), nonce: toHex(++n, { size: 32 }) };
  const signature = await payer.signTypedData({
    domain: { ...USDG.eip712, chainId: 4663, verifyingContract: USDG.address },
    types: { TransferWithAuthorization: [{ name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" }] },
    primaryType: "TransferWithAuthorization",
    message: { ...authorization, value: BigInt(value), validAfter: 0n, validBefore: BigInt(authorization.validBefore), nonce: authorization.nonce },
  });
  return [{ x402Version: 2, accepted: requirements, payload: { signature, authorization } }, requirements] as never as Parameters<ReturnType<typeof localFacilitator>["settle"]>;
}

const realFetch = globalThis.fetch;
const realError = console.error;
const logged: string[] = [];
console.error = (...a: unknown[]) => void logged.push(a.map(String).join(" "));
after(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
});

/** A fresh chain, and as many servers as asked, all settling from the same wallet. */
function world(servers = 1, o: ConstructorParameters<typeof FakeNode>[0] = {}) {
  const node = new FakeNode(o);
  globalThis.fetch = node.fetch as typeof fetch;
  logged.length = 0;
  return { node, servers: Array.from({ length: servers }, () => localFacilitator()) };
}

test("payments that arrive together all settle, once each, on one server and on several", async () => {
  for (const [servers, count] of [[1, 12], [3, 18]] as const) {
    const w = world(servers, { delayMs: 10, countLagMs: 100 });
    const payments = await Promise.all(Array.from({ length: count }, () => payment()));
    const out = await Promise.all(payments.map(([p, r], i) => w.servers[i % servers].settle(p, r)));
    assert.deepEqual(out.filter((o) => !o.success), [], `${count} payments on ${servers} server(s)`);
    assert.equal(w.node.taken.size, count, "one transaction each");
    assert.equal(new Set(out.map((o) => o.transaction)).size, count);
    assert.ok(out.every((o) => w.node.taken.get(o.transaction)?.ok), "each answer names its own transaction");
  }
});

test("on one server payments take turns, so none is refused for its number", async () => {
  const w = world(1, { delayMs: 10, countLagMs: 100 });
  const payments = await Promise.all(Array.from({ length: 10 }, () => payment()));
  await Promise.all(payments.map(([p, r]) => w.servers[0].settle(p, r)));
  assert.deepEqual([w.node.sends, w.node.refused], [10, 0]);
});

test("a transaction the node took, whose answer was lost, is found and not sent as a second one", async () => {
  for (const forgets of [false, true]) {
    const w = world();
    w.node.forgets = forgets;
    w.node.next = ["lost answer"];
    const [p, r] = await payment();
    const out = await w.servers[0].settle(p, r);
    assert.equal(out.success, true, String(out.errorReason));
    assert.equal(w.node.taken.size, 1);
    assert.equal(w.node.taken.get(out.transaction)?.ok, true);
  }
});

test("an error after the transaction went through isn't taken for a payment that failed", async () => {
  for (const next of [["lost answer", { error: "too many requests" }], [{ error: "internal error", took: true }]] as FakeNode["next"][]) {
    const w = world();
    w.node.next = next;
    const out = await w.servers[0].settle(...(await payment()));
    assert.equal(out.success, true, String(out.errorReason));
    assert.equal(w.node.taken.size, 1);
  }
});

test("a number ahead of the chain's is given up for the one the node names", async () => {
  const w = world();
  w.node.next = [{ error: "nonce too high: address 0x1, tx: 7 state: 0" }];
  assert.equal((await w.servers[0].settle(...(await payment()))).success, true);
  assert.deepEqual([w.node.sends, w.node.taken.size], [2, 1]);
});

test("a transaction that never reached the node is sent again", async () => {
  const w = world();
  w.node.next = ["never arrives"];
  const [p, r] = await payment();
  assert.equal((await w.servers[0].settle(p, r)).success, true);
  assert.deepEqual([w.node.sends, w.node.taken.size], [2, 1]);
});

test("a gas wallet that is empty, or a node that refuses, is our fault: one short reason, and no RPC address anywhere", async () => {
  const [p, r] = await payment();
  // Both ways a node says it: the second as Robinhood Chain's public RPC did on Dec 25, 2026.
  const empty = world();
  empty.node.estimateError = { code: -32000, message: "gas required exceeds allowance (0)" };
  const out = await empty.servers[0].settle(p, r);
  assert.deepEqual([out.success, out.errorReason, empty.node.sends], [false, "settlement_unavailable", 0]);
  empty.node.estimateError = { code: -32000, message: "insufficient funds for transfer" };
  assert.equal((await empty.servers[0].settle(p, r)).errorReason, "settlement_unavailable");
  const refusing = world();
  refusing.node.next = [{ error: "over the limit, see https://rpc.example/v2/secret-key" }];
  const second = await refusing.servers[0].settle(...(await payment()));
  assert.deepEqual([second.success, second.errorReason, refusing.node.taken.size], [false, "settlement_unavailable", 0]);
  assert.ok(logged.some((l) => l.includes("over the limit")), "the log says why");
  assert.doesNotMatch(JSON.stringify([out, second, logged]), /secret-key|rpc\.example/);
});

test("a payment the token refuses keeps its own reason, and costs no transaction", async () => {
  const w = world();
  for (const [message, reason] of [
    ["execution reverted: FiatTokenV2: authorization is used or canceled", "invalid_exact_evm_nonce_already_used"],
    ["execution reverted: ERC20: transfer amount exceeds balance", "invalid_exact_evm_insufficient_balance"],
    ["execution reverted", "invalid_exact_evm_transaction_failed"],
  ] as const) {
    w.node.estimateError = { code: 3, message };
    const out = await w.servers[0].settle(...(await payment()));
    assert.deepEqual([out.success, out.errorReason], [false, reason]);
  }
  assert.equal(w.node.sends, 0);
});

test("a failure leaves as its short code: the library's text, with whatever it carries, stays here", () => {
  const failure = (errorReason: string, errorMessage?: string) => publicFailure({ success: false, errorReason, errorMessage, transaction: "" });
  assert.deepEqual(failure("invalid_exact_evm_transaction_failed: HTTP request failed. URL: https://rpc.example/v2/k", "x"), { success: false, errorReason: "invalid_exact_evm_transaction_failed", transaction: "" });
  assert.equal(failure("invalid_exact_evm_transaction_failed: settlement_unavailable").errorReason, "settlement_unavailable");
  assert.equal(failure("Nonce provided for the transaction is lower than the current nonce").errorReason, "settlement_failed");
  assert.equal(failure("settlement_pending", "Timed out while waiting").errorReason, "settlement_pending");
  const fine = { success: true, transaction: "0x1" };
  assert.equal(publicFailure(fine), fine);
});

/** A payment in the token through Permit2, with a signature nobody made. */
function permit2Payment() {
  const from = privateKeyToAccount(generatePrivateKey()).address;
  const requirements = { scheme: "exact", network: "eip155:4663", asset: TOKEN.address, amount: "5", payTo, maxTimeoutSeconds: 300, extra: { assetTransferMethod: "permit2" } };
  const permit2Authorization = {
    from, permitted: { token: TOKEN.address, amount: "5" }, spender: "0x402085c248EeA27D92E8b30b2C58ed07f9E20001", nonce: String(++n),
    deadline: String(Math.floor(Date.now() / 1000) + 300), witness: { to: payTo, validAfter: "0" },
  };
  return [{ x402Version: 2, accepted: requirements, payload: { signature: `0x${"11".repeat(64)}1b`, permit2Authorization } }, requirements] as never as Parameters<ReturnType<typeof localFacilitator>["verify"]>;
}

test("a payment that can't be checked leaves one short reason, and no RPC address anywhere", async () => {
  for (const fails of [429, 500, "no answer"] as const) {
    for (const made of [permit2Payment(), await payment()]) {
      for (const step of ["verify", "settle"] as const) {
        const w = world();
        w.node.fails = fails;
        const out = await w.servers[0][step](...made).then(JSON.stringify, (e: Error) => e.message);
        assert.doesNotMatch(out + logged.join(), /rpc\.example|secret-key/, `${step}, ${fails}`);
        assert.match(out, /^(verification|settlement)_unavailable$|"(invalidReason|errorReason)":"[a-z0-9_]+"/);
      }
    }
  }
});

test("a payment is good once: after it settled it is refused when it's checked, before any API is called", async () => {
  const w = world();
  const [p, r] = await payment();
  assert.equal((await w.servers[0].verify(p, r)).isValid, true);
  assert.equal((await w.servers[0].settle(p, r)).success, true);
  const again = await w.servers[0].verify(p, r);
  assert.deepEqual([again.isValid, again.invalidReason], [false, PAYMENT_USED]);
  assert.equal(w.node.taken.size, 1);
  assert.equal((await w.servers[0].verify(...(await payment()))).isValid, true, "the next payment is fine");
});

test("when the chain can't say whether a payment was used, it isn't taken", async () => {
  const w = world();
  const made = await payment();
  const answers = w.node.fetch;
  // Only this one question fails: 0xe94a0102 is authorizationState(address,bytes32).
  globalThis.fetch = (async (u: unknown, i?: RequestInit) => (String(i?.body).includes("0xe94a0102") ? new Response("no", { status: 500 }) : answers(u, i))) as typeof fetch;
  await assert.rejects(w.servers[0].verify(...made), { message: CHECK_UNAVAILABLE });
});

test("a refused payment leaves as its short code", () => {
  const out = publicRefusal({ isValid: false, invalidReason: "permit2_simulation_failed: URL: https://rpc.example/v2/secret-key", invalidMessage: "https://rpc.example/v2/secret-key" });
  assert.deepEqual(out, { isValid: false, invalidReason: "permit2_simulation_failed" });
  assert.equal(publicRefusal({ isValid: false, invalidReason: "HTTP request failed" }).invalidReason, "invalid_payment");
  assert.deepEqual(publicRefusal({ isValid: true }), { isValid: true });
});
