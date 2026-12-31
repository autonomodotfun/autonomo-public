import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { walletError } from "@/app/mcp/allowance/keys";
import { chainNumber, onRobinhood, walletChain } from "./wallet-chain";

const HEX = "0x1237";

/** A wallet that answers eth_chainId as `say` puts it, on `chain` to begin with. */
function wallet({ chain = 4663, say = (n: number): unknown => `0x${n.toString(16)}`, refuse, staysAfterAdd = false }: { chain?: number; say?: (n: number) => unknown; refuse?: unknown; staysAfterAdd?: boolean } = {}) {
  const asked: string[] = [];
  let on = chain;
  let known = refuse === undefined;
  return {
    asked,
    on: () => on,
    request: async ({ method, params }: { method: string; params?: unknown[] }) => {
      asked.push(method);
      if (method === "eth_chainId") return say(on);
      const p = (params as { chainId: string }[])[0];
      assert.equal(p.chainId, HEX);
      if (method === "wallet_switchEthereumChain") {
        if (!known) throw refuse;
        on = 4663;
      } else {
        known = true;
        if (!staysAfterAdd) on = 4663;
      }
      return null;
    },
  };
}
const SAYS: Record<string, (n: number) => unknown> = {
  "hex, as the standard says": (n) => `0x${n.toString(16)}`,
  "hex in capitals": (n) => `0x${n.toString(16).toUpperCase()}`,
  "a number, as WalletConnect": (n) => n,
  "decimal text": (n) => String(n),
  "a bigint": (n) => BigInt(n),
  "with its namespace": (n) => `eip155:${n}`,
};

test("the network is read however the wallet writes it", () => {
  for (const [name, say] of Object.entries(SAYS)) {
    assert.equal(chainNumber(say(4663)), 4663, name);
    assert.equal(chainNumber(say(1)), 1, name);
  }
  for (const nothing of [undefined, null, "", " ", "0x", "abc", Number.NaN, 0, -1, 1.5, {}, [], [4663], true, "0x1237 "]) {
    assert.equal(chainNumber(nothing), nothing === "0x1237 " ? 4663 : null, String(nothing));
  }
});

test("a wallet already on Robinhood Chain isn't asked anything, however it writes it", async () => {
  for (const [name, say] of Object.entries(SAYS)) {
    const w = wallet({ say });
    await onRobinhood(w);
    assert.deepEqual(w.asked, ["eth_chainId"], name);
  }
});

test("a wallet on another network is moved, however it writes it, and so is one that doesn't say", async () => {
  for (const [name, say] of [...Object.entries(SAYS), ["nothing", () => undefined] as const]) {
    const w = wallet({ chain: 1, say });
    await onRobinhood(w);
    assert.deepEqual([w.on(), w.asked.filter((m) => m !== "eth_chainId")], [4663, ["wallet_switchEthereumChain"]], name);
  }
  const mute = { ...wallet({ chain: 1 }) };
  assert.equal(await walletChain({ request: async () => Promise.reject(new Error("no")) }), null);
  await onRobinhood({ request: (r) => (r.method === "eth_chainId" ? Promise.reject(new Error("no")) : mute.request(r)) });
  assert.equal(mute.on(), 4663);
});

test("a wallet that doesn't know the network gets it, and is asked to move only if it didn't", async () => {
  for (const refuse of [{ code: 4902 }, { code: -32603, data: { originalError: { code: 4902 } } }]) {
    const w = wallet({ chain: 1, refuse });
    await onRobinhood(w);
    assert.deepEqual([w.on(), w.asked.filter((m) => m !== "eth_chainId")], [4663, ["wallet_switchEthereumChain", "wallet_addEthereumChain"]]);
  }
  const still = wallet({ chain: 1, refuse: { code: 4902 }, staysAfterAdd: true });
  await onRobinhood(still);
  assert.deepEqual([still.on(), still.asked.filter((m) => m.startsWith("wallet_switch")).length], [4663, 2]);
});

test("a refusal, and a phone wallet connected without the network, are said plainly", async () => {
  const no = { code: 4001, message: "User rejected the request." };
  await assert.rejects(onRobinhood(wallet({ chain: 1, refuse: no })), (e) => e === no);
  const wc = new Error("Failed to switch to chain 'eip155:4663'. The chain is not approved or the wallet does not support 'wallet_switchEthereumChain' method.");
  await assert.rejects(onRobinhood(wallet({ chain: 1, refuse: wc })), /connected without Robinhood Chain.*connect it again/);
  assert.equal(walletError(no), "Rejected in your wallet.");
  assert.equal(walletError({ code: 5000, message: "User rejected." }), "Rejected in your wallet.");
  assert.equal(walletError({ code: -32000, message: "insufficient funds" }), "insufficient funds");
  assert.equal(walletError(new Error("x")), "x");
  const raw = "The requested account and/or method has not been authorized by the user.";
  for (const e of [{ code: 4100, message: raw }, { code: 4100 }, new Error(raw)]) assert.match(walletError(e), /^Your wallet hasn't let this page use that address\. Disconnect this site/);
  for (const e of [null, undefined, {}, "text", { message: 5 }]) assert.equal(walletError(e), "That didn't work.");
});

test("no page reads eth_chainId by itself: all go through this file", () => {
  const files = readdirSync("src", { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".test.ts") && !f.endsWith("wallet-chain.ts"));
  assert.deepEqual(files.filter((f) => readFileSync(join("src", f), "utf8").includes('"eth_chainId"')), []);
});
