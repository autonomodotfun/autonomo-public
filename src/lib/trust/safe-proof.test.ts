import assert from "node:assert/strict";
import { test } from "node:test";
import { concat, createPublicClient, encodeAbiParameters, encodeErrorResult, hashMessage, hashTypedData, http, keccak256, parseAbi, toHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { packSafeSignatures, safeAccepts, safeMessageJson, safeMessageTypedData, safeSignatures, safeSigner } from "./safe-proof";

// A Safe has to sign before it can be named as a payout wallet (Kann audit, issue 6). These tests cover what its
// signers sign, which signatures count, and how the Safe's own answer is read. The chain is stubbed through fetch.

const SAFE = "0x92a99fbd386f87277b6009bff4c56728ec5f7354";
const CHAIN = 4663;
const MESSAGE = "Autonomo: pay my APIs to this Safe\n\nSafe: 0x92a9…";
// Throwaway keys, used nowhere else.
const keys = [1, 2, 3, 4].map((n) => privateKeyToAccount(toHex(n, { size: 32 })));
const [a, b, c, stranger] = keys;
const owners = [a, b, c].map((k) => k.address.toLowerCase());
const sign = (k: (typeof keys)[number], message = MESSAGE, safe = SAFE, chain = CHAIN) => k.signTypedData(safeMessageTypedData(safe, chain, message));

test("what a signer signs is Safe's own message hash for the text", () => {
  // The two type hashes are the constants in Safe's contracts (Safe.sol, CompatibilityFallbackHandler.sol).
  const DOMAIN_TYPEHASH = "0x47e79534a245952e8b16893a336b85a3d9ea9fa8c573f3d803afb92a79469218";
  const SAFE_MSG_TYPEHASH = "0x60b3cbf8b4a223d68d641b3b6ddf9a298e7f33710cf3d3a9d1146b5a6150fbca";
  assert.equal(keccak256(toHex("EIP712Domain(uint256 chainId,address verifyingContract)")), DOMAIN_TYPEHASH);
  assert.equal(keccak256(toHex("SafeMessage(bytes message)")), SAFE_MSG_TYPEHASH);
  // getMessageHashForSafe(safe, abi.encode(hash of the text)), written out as the contract does it.
  const domain = keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }, { type: "address" }], [DOMAIN_TYPEHASH, BigInt(CHAIN), SAFE]));
  const inner = keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }], [SAFE_MSG_TYPEHASH, keccak256(hashMessage(MESSAGE))]));
  const expected = keccak256(concat(["0x1901", domain, inner]));
  assert.equal(hashTypedData(safeMessageTypedData(SAFE, CHAIN, MESSAGE)), expected);
});

test("the JSON a wallet is given describes the same thing", async () => {
  const json = JSON.parse(safeMessageJson(SAFE, CHAIN, MESSAGE));
  assert.equal(json.primaryType, "SafeMessage");
  assert.deepEqual(json.domain, { chainId: CHAIN, verifyingContract: SAFE });
  assert.deepEqual(json.types.EIP712Domain, [{ name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" }]);
  assert.equal(json.message.message, hashMessage(MESSAGE));
  assert.equal(await safeSigner(SAFE, CHAIN, MESSAGE, await sign(a)), a.address.toLowerCase());
});

test("signatures come back one per signer, lowest address first", async () => {
  const got = await safeSignatures(SAFE, CHAIN, MESSAGE, [await sign(c), await sign(a), await sign(b)], owners);
  const order = [...owners].sort((x, y) => (BigInt(x) < BigInt(y) ? -1 : 1));
  assert.deepEqual(got.map((s) => s.signer), order);
  assert.equal(packSafeSignatures(got, 2), concat(got.slice(0, 2).map((s) => s.signature)));
  assert.equal(packSafeSignatures(got, 2).length, 2 + 2 * 130);
});

test("a signature doesn't count twice, from a stranger, for another message, another Safe or another chain", async () => {
  const once = await sign(a);
  assert.equal((await safeSignatures(SAFE, CHAIN, MESSAGE, [once, once, await sign(a)], owners)).length, 1);
  assert.deepEqual(await safeSignatures(SAFE, CHAIN, MESSAGE, [await sign(stranger)], owners), []);
  assert.deepEqual(await safeSignatures(SAFE, CHAIN, MESSAGE, [await sign(a, "Another message")], owners), []);
  assert.deepEqual(await safeSignatures(SAFE, CHAIN, MESSAGE, [await sign(a, MESSAGE, "0x000000000000000000000000000000000000dead")], owners), []);
  assert.deepEqual(await safeSignatures(SAFE, CHAIN, MESSAGE, [await sign(a, MESSAGE, SAFE, 8453)], owners), []);
  // A signature by the sign-in wallet over the plain text is not a Safe signer's signature.
  assert.deepEqual(await safeSignatures(SAFE, CHAIN, MESSAGE, [await a.signMessage({ message: MESSAGE })], owners), []);
  assert.deepEqual(await safeSignatures(SAFE, CHAIN, MESSAGE, ["0x1234", "not hex", ""], owners), []);
});

test("a signature ending in 0 or 1 is rewritten to end in 27 or 28, which a Safe reads as a plain signature", async () => {
  const usual = await sign(a);
  const v = parseInt(usual.slice(-2), 16);
  assert.ok(v === 27 || v === 28);
  const short = `${usual.slice(0, -2)}0${v - 27}` as Hex;
  const [got] = await safeSignatures(SAFE, CHAIN, MESSAGE, [short], owners);
  assert.equal(got.signer, a.address.toLowerCase());
  assert.equal(got.signature, usual);
});

// ---------------------------------------------------------------- the Safe's own answer

const erc1271 = parseAbi(["function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)", "error Error(string)"]);
type Reply = { result: Hex } | { error: { code: number; message: string; data?: Hex } } | { down: true };

/** A client whose chain answers every call with `reply`, and the calls it was sent. */
function chain(reply: Reply) {
  const calls: { to: string; data: string }[] = [];
  const fetchFn = (async (_url: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body));
    if ("down" in reply) return new Response("bad gateway", { status: 502 });
    calls.push(body.params[0]);
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, ...reply }), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { client: createPublicClient({ transport: http("https://rpc.test", { fetchFn, retryCount: 0 }) }), calls };
}

test("the Safe is asked about the hash of the text, and its yes is the ERC-1271 value", async () => {
  const yes = chain({ result: encodeAbiParameters([{ type: "bytes4" }], ["0x1626ba7e"]) });
  const packed = packSafeSignatures(await safeSignatures(SAFE, CHAIN, MESSAGE, [await sign(a), await sign(b)], owners), 2);
  assert.equal(await safeAccepts(yes.client, SAFE, MESSAGE, packed), true);
  assert.equal(yes.calls[0].to.toLowerCase(), SAFE);
  assert.ok(yes.calls[0].data.startsWith("0x1626ba7e"), "isValidSignature(bytes32,bytes)");
  assert.ok(yes.calls[0].data.includes(hashMessage(MESSAGE).slice(2)));
  assert.ok(yes.calls[0].data.includes(packed.slice(2)));

  const other = chain({ result: encodeAbiParameters([{ type: "bytes4" }], ["0xffffffff"]) });
  assert.equal(await safeAccepts(other.client, SAFE, MESSAGE, packed), false);
});

test("a Safe that refuses the call says no; an address with nothing to answer is told apart; a chain that is down is an error", async () => {
  const refused = chain({ error: { code: 3, message: "execution reverted: GS026", data: encodeErrorResult({ abi: erc1271, errorName: "Error", args: ["GS026"] }) } });
  assert.equal(await safeAccepts(refused.client, SAFE, MESSAGE, "0x"), false);

  const silent = chain({ result: "0x" });
  assert.equal(await safeAccepts(silent.client, SAFE, MESSAGE, "0x"), null);

  const down = chain({ down: true });
  await assert.rejects(safeAccepts(down.client, SAFE, MESSAGE, "0x"));
});
