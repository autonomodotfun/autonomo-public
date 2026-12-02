// Offline tests for Address Profile (api/_profile.js, api/_stocks.js, api/address.js): no network. The addresses and
// codes are real ones read from Robinhood Chain on Dec 2, 2026.
// Run from official-apis/tools: node --test test/

import assert from "node:assert/strict";
import { test } from "node:test";
import { keccak256, toBytes } from "viem";
import handler from "../api/address.js";
import { describe, impostorOf, implementationOf, SLOTS, symbolKey, UNKNOWN } from "../api/_profile.js";
import { parseStockList } from "../api/_stocks.js";

const NOW = 1_796_190_000; // block time, Dec 2, 2026
const stocks = parseStockList({
  assets: [
    { tokenSymbol: "NVDA", tokenName: "NVIDIA • Robinhood Token", deployments: [{ chainId: 4663, contractAddress: "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC" }], currentMultiplier: "1.0", status: "ASSET_STATUS_ACTIVE" },
    { tokenSymbol: "AAPL", tokenName: "Apple • Robinhood Token", deployments: [{ chainId: 4663, contractAddress: "0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9" }], currentMultiplier: "1.00109", status: "ASSET_STATUS_ACTIVE" },
  ],
});
const explorer = (about, extra = {}) => ({ about, counters: { transactions_count: "4", token_transfers_count: "9" }, first: null, last: null, creation: null, delegate: null, implementation: null, ...extra });

test("the storage slots are the standard ones", () => {
  const minusOne = (label) => `0x${(BigInt(keccak256(toBytes(label))) - 1n).toString(16).padStart(64, "0")}`;
  assert.equal(SLOTS.implementation, minusOne("eip1967.proxy.implementation"));
  assert.equal(SLOTS.beacon, minusOne("eip1967.proxy.beacon"));
  assert.equal(SLOTS.admin, minusOne("eip1967.proxy.admin"));
  assert.equal(SLOTS.proxiable, keccak256(toBytes("PROXIABLE")));
  assert.equal(SLOTS.safeGuard, keccak256(toBytes("guard_manager.guard.address")));
  assert.equal(SLOTS.safeFallback, keccak256(toBytes("fallback_manager.handler.address")));
});

test("a fresh wallet is a wallet with no flags", () => {
  const raw = { address: "0xaca275106d527c772c88e2a8c5988dd7b10bc8f9", chain: "robinhood", block: 1, blockTime: NOW, code: "0x", balance: 0n, nonce: 0 };
  const b = describe(raw, { about: null, counters: null, first: null, last: null, creation: null, delegate: null, implementation: null }, { stocks });
  assert.equal(b.kind, "wallet");
  assert.deepEqual(b.flags, []);
  assert.equal(b.contract, null);
  assert.equal(b.activity.transactions, 0);
  assert.equal(b.activity.firstTx, null);
  assert.match(b.summary, /^A wallet \(no code\)\. No transactions yet\./);
});

test("a smart wallet names the contract it delegates to, and an unverified one is flagged", () => {
  const raw = { address: "0x4d356f15a97a2bc6978780f7a105d7806b413be6", chain: "robinhood", block: 1, blockTime: NOW, code: "0xef0100d6cedde84be40893d153be9d467cd6ad37875b28", balance: 956514282301398n, nonce: 1747 };
  const kernel = { address: "0xd6cedde84be40893d153be9d467cd6ad37875b28", name: "Kernel", verified: true };
  const b = describe(raw, explorer({ is_contract: true, proxy_type: "eip7702" }, { delegate: kernel }), { stocks });
  assert.equal(b.kind, "smart_wallet");
  assert.deepEqual(b.delegate, kernel);
  assert.deepEqual(b.flags, []);
  assert.equal(b.proxy, null, "a delegation isn't reported as a proxy");
  assert.equal(b.activity.sent, 1747);
  assert.match(b.summary, /runs the code of Kernel, a verified contract/);

  const shady = describe(raw, explorer({ is_contract: true, proxy_type: "eip7702" }, { delegate: { ...kernel, name: null, verified: false } }), { stocks });
  assert.deepEqual(shady.flags.map((f) => f.code), ["delegate_not_verified"]);
});

test("our payment Safe reads as an official Safe, 2 of 2", () => {
  const raw = {
    address: "0x92a99fbd386f87277b6009bff4c56728ec5f7354", chain: "robinhood", block: 1, blockTime: NOW, code: "0x6080", balance: 0n, nonce: 1,
    codeHash: "0x4e381985ca68b3e5d27b4425fa581c19cf33146d3f887a3cfca96f55528ea46f",
    slots: { implementation: null, beacon: null, admin: null, proxiable: null, first: "0xedd160febbd92e350d4d398fb636302fccd67c7e" },
    tokenReads: { name: null, symbol: null, decimals: null, totalSupply: null, is721: false, is1155: false },
    safe: { version: "1.5.0", threshold: 2, owners: ["0x8e451df31669fa84246529de1e2c601632c1aea2", "0xefaa9bc262cd45a0dc57c844b5cf853d932d5802"], modules: [], moreModules: false, guard: null, fallbackHandler: "0x3efcbb83a4a7afcb4f68d501e2c2203a38be77f4" },
  };
  const b = describe(raw, explorer({ is_contract: true, is_verified: true, name: "SafeProxy" }), { stocks });
  assert.equal(b.safe.threshold, 2);
  assert.equal(b.safe.owners.length, 2);
  assert.equal(b.safe.official, true);
  assert.equal(b.proxy.type, "safe");
  assert.deepEqual(b.labels, [{ name: "Autonomo payment Safe", group: "autonomo", source: "list" }]);
  assert.equal(b.activity.sent, null, "a contract's nonce isn't transactions it sent");
  assert.match(b.summary, /a Safe 1\.5\.0: 2 of 2 owners must sign, no modules/);

  // The same answers from code that isn't Safe's own proxy: shown, but flagged.
  const copy = describe({ ...raw, address: "0x1111111111111111111111111111111111111111", codeHash: "0x" + "ab".repeat(32) }, explorer({ is_contract: true, is_verified: true }), { stocks });
  assert.equal(copy.safe.official, false);
  assert.deepEqual(copy.flags.map((f) => f.code), ["safe_not_official"]);
});

test("the PoolManager gets its label from our list", () => {
  const raw = { address: "0x8366a39cc670b4001a1121b8f6a443a643e40951", chain: "robinhood", block: 1, blockTime: NOW, code: "0x6080", balance: 10n ** 18n, nonce: 1, codeHash: "0x00", slots: {}, tokenReads: { name: null, symbol: null, decimals: null, totalSupply: null, is721: false, is1155: false } };
  const b = describe(raw, explorer({ is_contract: true, is_verified: true, name: "PoolManager" }), { stocks, ethPrice: 2000 });
  assert.deepEqual(b.labels.map((l) => l.name), ["Uniswap v4 PoolManager"]);
  assert.equal(b.token, null);
  assert.equal(b.activity.balance.usd, 2000);
});

test("an impostor NVDA is flagged, the real one is labelled", () => {
  const code = "0x3d3d3d3d363d3d37363d733de12ec4085edb23c512f28409ff5ef7c9dd15c55af43d3d93803e602a57fd5bf3";
  const raw = {
    address: "0xa3284897ad7c8fed700b04f573cf64e4f6c10f2c", chain: "robinhood", block: 1, blockTime: NOW, code, balance: 0n, nonce: 1, codeHash: "0x00", slots: {},
    tokenReads: { name: " NVIDIA Robinhood Token ", symbol: "NVDA", decimals: 18, totalSupply: 999_999_950n * 10n ** 18n, is721: false, is1155: false },
  };
  const b = describe(raw, explorer({ is_contract: true, is_verified: true, name: "NVIDIA Robinhood Token", token: { holders_count: "53954", type: "ERC-20" } }), { stocks });
  assert.deepEqual(b.flags.map((f) => f.code), ["impostor_symbol"]);
  assert.match(b.flags[0].text, /0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec/);
  assert.equal(b.token.name, "NVIDIA Robinhood Token");
  assert.equal(b.token.holders, 53954);
  assert.equal(b.proxy.type, "eip1167_minimal");
  assert.equal(b.proxy.implementation.address, "0x3de12ec4085edb23c512f28409ff5ef7c9dd15c5");

  const real = describe({ ...raw, address: "0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec", code: "0x6080" }, explorer({ is_contract: true, is_verified: true }), { stocks });
  assert.deepEqual(real.flags, []);
  assert.deepEqual(real.labels.map((l) => l.name), ["Robinhood Stock Token NVDA"]);
});

test("symbols are compared as people read them", () => {
  assert.equal(symbolKey(" $nvda "), "NVDA");
  assert.equal(symbolKey("NVDА"), "NVDA", "Cyrillic А");
  assert.equal(symbolKey("ＮＶＤＡ"), "NVDA", "full-width letters");
  assert.deepEqual(impostorOf("usdg", "0x1111111111111111111111111111111111111111", "robinhood", stocks), { name: "USDG", address: "0x5fc5360d0400a0fd4f2af552add042d716f1d168" });
  assert.equal(impostorOf("USDG", "0x5fc5360d0400a0fd4f2af552add042d716f1d168", "robinhood", stocks), null);
  // Stock Tokens live on Robinhood Chain only; on Base other issuers' tokens can share a ticker.
  assert.equal(impostorOf("NVDA", "0x1111111111111111111111111111111111111111", "base", stocks), null);
  assert.equal(impostorOf("AUTONOMO", "0x1111111111111111111111111111111111111111", "base", stocks)?.address, null);
  assert.equal(impostorOf("PEPE", "0x1111111111111111111111111111111111111111", "robinhood", stocks), null);
});

test("proxies are read from the chain first, the explorer second", () => {
  const base = { chain: "robinhood", code: "0x6080", slots: {} };
  assert.equal(implementationOf({ ...base, slots: { beacon: "0xbeac" }, beaconImplementation: "0xb35490d6f9163de4f80d88dc75c3516eb64c5ae2" }).type, "eip1967_beacon");
  assert.equal(implementationOf({ ...base, slots: { implementation: "0x1234" } }).address, "0x1234");
  assert.equal(implementationOf({ ...base, code: "0x363d3d373d3d3d363d73bebebebebebebebebebebebebebebebebebebebe5af43d82803e903d91602b57fd5bf3" }).address, "0xbebebebebebebebebebebebebebebebebebebebe");
  assert.equal(implementationOf(base, { proxy_type: "eip930", implementations: [{ address_hash: "0xABCD" }] }).source, "explorer");
  assert.equal(implementationOf(base, { proxy_type: "eip7702", implementations: [{ address_hash: "0xABCD" }] }), null);
  assert.equal(implementationOf(base, UNKNOWN), null);
  assert.equal(implementationOf({ ...base, code: "0x" }), null, "a wallet is no proxy");
});

test("a contract made minutes ago with no verified source gets both cautions", () => {
  const raw = { address: "0x874665fcbc106d28970343f01c34a958f76d7d1e", chain: "robinhood", block: 1, blockTime: NOW, code: "0x6080", balance: 0n, nonce: 1, codeHash: "0x00", slots: {}, tokenReads: { name: "Loomdesk", symbol: "LOOMDESK", decimals: 18, totalSupply: 10n ** 27n, is721: false, is1155: false } };
  const created = new Date((NOW - 180) * 1000).toISOString();
  const b = describe(raw, explorer({ is_contract: true, is_verified: false, token: { holders_count: "1" } }, { creation: { tx: "0xde16", time: created }, counters: { transactions_count: "0" } }), { stocks, launch: { curve: "0x1" } });
  assert.deepEqual(b.flags.map((f) => f.code), ["contract_not_verified", "created_recently"]);
  assert.match(b.flags[1].text, /3 minutes/);
  assert.deepEqual(b.labels.map((l) => l.name), ["Token launched on the Pons launchpad"]);
  assert.match(b.summary, /1 holder\b/);
});

test("when the explorer doesn't answer, its fields are unknown and the answer still goes out", () => {
  const raw = { address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", chain: "base", block: 1, blockTime: NOW, code: "0x6080", balance: 0n, nonce: 1, codeHash: "0x00", slots: {}, tokenReads: { name: "USD Coin", symbol: "USDC", decimals: 6, totalSupply: 10n ** 15n, is721: false, is1155: false } };
  const all = { about: UNKNOWN, counters: UNKNOWN, first: UNKNOWN, last: UNKNOWN, creation: UNKNOWN, delegate: UNKNOWN, implementation: UNKNOWN };
  const b = describe(raw, all, { stocks });
  assert.equal(b.contract.verified, UNKNOWN);
  assert.equal(b.contract.created, UNKNOWN);
  assert.equal(b.token.holders, UNKNOWN);
  assert.equal(b.activity.transactions, UNKNOWN);
  assert.deepEqual(b.flags, [], "nothing is flagged on a guess");
  assert.match(b.note, /didn't answer/);
  const none = describe(raw, null, { stocks });
  assert.match(none.note, /isn't set up/);
});

test("Robinhood's list: Robinhood Chain entries only, by address and by symbol", () => {
  assert.equal(stocks.byAddress.get("0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec").symbol, "NVDA");
  assert.equal(stocks.bySymbol.get("AAPL").multiplier, 1.00109);
  assert.equal(stocks.bySymbol.get("AAPL").status, "active");
  assert.throws(() => parseStockList({}), /without assets/);
  assert.throws(() => parseStockList({ assets: [{ tokenSymbol: "X", deployments: [{ chainId: 1, contractAddress: "0x" + "1".repeat(40) }] }] }), /empty/);
});

test("a malformed address or chain is refused before any read", async () => {
  const call = async (query) => {
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
    await handler({ query, headers: {} }, res);
    return res;
  };
  assert.equal((await call({ address: "0x123" })).body.error, "bad_address");
  assert.equal((await call({ address: "vitalik.eth" })).code, 400);
  assert.equal((await call({ address: "0x8366a39cc670b4001a1121b8f6a443a643e40951", chain: "solana" })).body.error, "bad_chain");
});
