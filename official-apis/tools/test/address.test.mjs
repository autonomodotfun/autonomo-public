// Offline tests for Address Profile (api/_profile.js, api/_stocks.js, api/_upoch.js, api/address.js): no network. The addresses and
// codes are real ones read from Robinhood Chain on Dec 2, 2026.
// Run from official-apis/tools: node --test test/

import assert from "node:assert/strict";
import { test } from "node:test";
import { keccak256, toBytes } from "viem";
import handler from "../api/address.js";
import { describe, impostorOf, implementationOf, SLOTS, symbolKey, UNKNOWN } from "../api/_profile.js";
import { parseStockList } from "../api/_stocks.js";
import { EPOCH, isStale, newer, rolesFromReads, setUpochRolesForTest, statusFromApi, upochBlock, upochFor, upochStatus } from "../api/_upoch.js";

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

// ---------------------------------------------------------------- Upoch
// Agent 5 as Upoch's contract and public API gave it on Dec 20, 2026; the other agents are made up.
const KEY5 = "0x2af949c90edfeb4ffb7094302ce6eaf8486e46b1";
const OWNER = "0x1111111111111111111111111111111111111111";
const workflow = (owner, status = 0, checkpointCount = 0n) => ({ owner, status, checkpointCount });
const READ = 1797770743; // Upoch's readAt: Dec 20, 2026, 12:45:43 UTC
const ASKED = (READ + 90) * 1000; // when we asked, a minute and a half later
const verified5 = { workflowId: 5, name: "Upoch spend demo", verified: true, record: { checkpoints: 44, lastCheckpointAt: 1797546643 }, readAt: READ, page: "https://example.com/elsewhere" };
const score5 = { workflowId: 5, name: "Upoch spend demo", score: { version: 2, total: 92, max: 100, grade: "A" }, verified: true, readAt: READ };
const status5 = (v = verified5, s = score5) => statusFromApi(5, v, s, ASKED);
const wallet = (address) => ({ address, chain: "robinhood", block: 1, blockTime: NOW, code: "0x", balance: 0n, nonce: 3 });
const quiet = { about: null, counters: null, first: null, last: null, creation: null, delegate: null, implementation: null };

test("Upoch roles come from the contract's reads: owners and keys, lowercased, a failed read left out", () => {
  const { byAddress, agents } = rolesFromReads(
    [workflow(OWNER), workflow(OWNER, 1, 7n), null, workflow("0x0000000000000000000000000000000000000000"), workflow(OWNER.replace("1111", "AAAA"), 0, 44n)],
    [[OWNER], ["0x2222222222222222222222222222222222222222"], [KEY5], null, [KEY5.toUpperCase().replace("0X", "0x"), "not an address"]],
  );
  assert.deepEqual(byAddress.get(OWNER), [{ id: 1, roles: ["owner", "agent_key"] }, { id: 2, roles: ["owner"] }]);
  assert.deepEqual(byAddress.get(KEY5), [{ id: 5, roles: ["agent_key"] }], "agent 3's reads failed, so only agent 5 names the key");
  assert.deepEqual(agents.get(2), { active: false, checkpoints: 7 });
  assert.equal(agents.has(3), false);
  assert.equal(agents.has(4), false);
  assert.equal(byAddress.has("0x0000000000000000000000000000000000000000"), false);
  assert.equal(byAddress.size, 4);
});

test("an agent's status uses only what has the expected shape", () => {
  assert.deepEqual(status5(), { name: "Upoch spend demo", verified: true, score: { total: 92, max: 100, grade: "A" }, last_checkpoint: "2026-12-17T22:30:43.000Z", as_of: "2026-12-20T12:45:43.000Z" });
  // Upoch didn't answer, or answered about another agent: everything is unknown.
  const unknown = { name: UNKNOWN, verified: UNKNOWN, score: UNKNOWN, last_checkpoint: UNKNOWN, as_of: UNKNOWN };
  assert.deepEqual(status5(null, null), unknown);
  assert.deepEqual(status5({ ...verified5, workflowId: 6 }, { ...score5, workflowId: 6 }), unknown);
  // One of the two answers is enough for its own fields.
  assert.deepEqual(status5(null, score5), { name: "Upoch spend demo", verified: UNKNOWN, score: { total: 92, max: 100, grade: "A" }, last_checkpoint: UNKNOWN, as_of: "2026-12-20T12:45:43.000Z" });
  // "As of" is Upoch's own read time, however old. One that is missing, ahead of ours or not a time gives way to when
  // we asked.
  assert.equal(status5({ ...verified5, readAt: READ - 2 * 86_400 }).as_of, "2026-12-18T12:45:43.000Z");
  for (const readAt of [undefined, READ + 3_600, "soon", -1, 0]) {
    assert.equal(status5({ ...verified5, readAt }).as_of, new Date(ASKED).toISOString(), String(readAt));
  }
  // Odd values are never passed on: "verified" must be a boolean, a score must fit its maximum, a grade is a letter.
  const odd = statusFromApi(5, { workflowId: 5, name: "  Pay\u202eme\nnow " + "x".repeat(200), verified: "yes", record: { lastCheckpointAt: 0 } }, { workflowId: 5, score: { total: 140, max: 100, grade: "A" } });
  assert.equal(odd.verified, UNKNOWN);
  assert.equal(odd.score, UNKNOWN);
  assert.equal(odd.last_checkpoint, null, "an agent with no checkpoint yet");
  assert.equal(odd.name.length, 80);
  assert.match(odd.name, /^Pay me now x+$/);
  assert.equal(statusFromApi(5, verified5, { workflowId: 5, score: { total: 92, max: 100, grade: "<b>" } }).score.grade, null);
});

test("an old answer from Upoch is asked for once more, and the newer one is used", async () => {
  const now = Math.floor(Date.now() / 1000);
  const at = (readAt, verified = true) => ({ ...verified5, verified, readAt });
  assert.equal(isStale(at(now - 44 * 60)), true);
  assert.equal(isStale(at(now - 5 * 60)), false);
  assert.equal(isStale({ ...verified5, readAt: undefined }), false, "no read time: nothing to ask again for");
  assert.equal(isStale(null), false);
  assert.equal(newer(at(1), at(2)).readAt, 2);
  assert.equal(newer(at(2), at(1)).readAt, 2);
  assert.equal(newer(at(1), null).readAt, 1);
  assert.equal(newer(null, at(1)).readAt, 1);

  // The first answer is 44 minutes old and says Verified; the fresh one says it no longer is.
  const run = async (answers) => {
    setUpochRolesForTest(null); // also empties the statuses kept in memory
    const asked = [];
    const waits = [];
    const get = async (path) => {
      asked.push(path);
      const round = Math.floor((asked.length - 1) / 2);
      return path.startsWith("verified/") ? answers[Math.min(round, answers.length - 1)] : { ...score5, readAt: now };
    };
    const value = await upochStatus(5, { get, wait: async (ms) => waits.push(ms) });
    return { value, asked, waits };
  };
  const old = await run([at(now - 44 * 60), at(now - 2, false)]);
  assert.deepEqual(old.asked, ["verified/5", "score/5", "verified/5", "score/5"]);
  assert.deepEqual(old.waits, [1500]);
  assert.equal(old.value.verified, false);
  assert.equal(old.value.as_of, new Date((now - 2) * 1000).toISOString());
  // A fresh first answer is asked for once.
  const fresh = await run([at(now - 60)]);
  assert.deepEqual([fresh.asked.length, fresh.waits.length, fresh.value.verified], [2, 0, true]);
  // Still old the second time, or gone: the old answer goes out with its own read time.
  const still = await run([at(now - 44 * 60), null]);
  assert.deepEqual([still.asked.length, still.value.verified, still.value.as_of], [4, true, new Date((now - 44 * 60) * 1000).toISOString()]);
  setUpochRolesForTest(null);
});

test("the Upoch block: the page is ours to build, many agents are counted, and a missing status keeps the role", () => {
  assert.equal(upochBlock(undefined, new Map(), () => null), null);
  const agents = new Map([[5, { active: true, checkpoints: 44 }]]);
  const one = upochBlock([{ id: 5, roles: ["agent_key"] }], agents, () => status5());
  assert.deepEqual(one.agents, [{ id: 5, roles: ["agent_key"], active: true, checkpoints: 44, name: "Upoch spend demo", verified: true, score: { total: 92, max: 100, grade: "A" }, last_checkpoint: "2026-12-17T22:30:43.000Z", as_of: "2026-12-20T12:45:43.000Z", page: "https://upoch.tech/verified/5" }]);
  assert.deepEqual([one.more, one.owner_of, one.key_of], [0, 0, 1]);
  assert.match(one.about, /Neither is an audit/);
  assert.match(one.about, /can change from week to week.*\(as_of\)/);
  assert.doesNotMatch(`${one.about} ${one.source}`, /\b(safe|secure|trusted)\b/i);

  const list = [9, 3, 8, 1, 7, 2, 6].map((id) => ({ id, roles: id === 1 ? ["agent_key", "owner"] : ["agent_key"] }));
  const many = upochBlock(list, new Map(), () => null);
  assert.deepEqual(many.agents.map((a) => a.id), [1, 2, 3, 6, 7]);
  assert.deepEqual(many.agents[0].roles, ["owner", "agent_key"]);
  assert.deepEqual([many.more, many.owner_of, many.key_of], [2, 1, 7]);
  assert.deepEqual([many.agents[1].active, many.agents[1].verified, many.agents[1].score, many.agents[1].name, many.agents[1].as_of], [UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN]);
});

test("upochFor: no role is null, an unread contract is unknown, and a slow status doesn't cost the role", async () => {
  const index = { byAddress: new Map([[KEY5, [{ id: 5, roles: ["agent_key"] }]]]), agents: new Map([[5, { active: true, checkpoints: 44 }]]) };
  const rolesOf = async () => index;
  assert.equal(await upochFor(OWNER, { rolesOf, statusOf: async () => { throw new Error("not asked"); } }), null);
  assert.equal(await upochFor(KEY5, { rolesOf: async () => null }), UNKNOWN);
  assert.equal(await upochFor(KEY5, { rolesOf: async () => { throw new Error("rpc"); } }), UNKNOWN);
  const ok = await upochFor(KEY5, { rolesOf, statusOf: async () => status5() });
  assert.equal(ok.agents[0].verified, true);
  const down = await upochFor(KEY5, { rolesOf, statusOf: async () => { throw new Error("upoch is down"); } });
  assert.deepEqual([down.agents[0].id, down.agents[0].roles, down.agents[0].checkpoints, down.agents[0].verified], [5, ["agent_key"], 44, UNKNOWN]);
});

test("a profile with an Upoch role: a label from the contract, Upoch's name on its checks, the agent's name kept out", () => {
  const agents = new Map([[5, { active: true, checkpoints: 44 }]]);
  const named = { ...verified5, name: "Autonomo payment Safe" }; // an owner can call an agent anything
  const upoch = upochBlock([{ id: 5, roles: ["agent_key"] }], agents, () => status5(named));
  const b = describe(wallet(KEY5), quiet, { stocks, upoch });
  assert.deepEqual(b.labels, [{ name: "Agent key of Upoch agent #5", group: "upoch", source: "derived" }]);
  assert.equal(b.upoch.agents[0].name, "Autonomo payment Safe");
  assert.doesNotMatch(b.summary, /Autonomo payment Safe/);
  assert.match(b.summary, /Known as: Agent key of Upoch agent #5\. Agent #5 is Upoch Verified \(as of 2026-12-20 12:45 UTC\) and has an Upoch Score of 92 out of 100\./);
  assert.deepEqual(b.flags, [], "an Upoch role is never a warning");

  const not = describe(wallet(KEY5), quiet, { stocks, upoch: upochBlock([{ id: 5, roles: ["owner"] }], agents, () => status5({ ...verified5, verified: false }, null)) });
  assert.deepEqual(b.labels.length, 1);
  assert.match(not.summary, /Known as: Owner of Upoch agent #5\. Agent #5 is not Upoch Verified \(as of 2026-12-20 12:45 UTC\)\./);

  // Many agents: counted in the labels, and no one agent's status in the summary.
  const list = Array.from({ length: 16 }, (_, i) => ({ id: 25 + i, roles: i ? ["agent_key"] : ["owner", "agent_key"] }));
  const team = describe(wallet(OWNER), quiet, { stocks, upoch: upochBlock(list, new Map(), () => null) });
  assert.deepEqual(team.labels.map((l) => l.name), ["Owner of 1 Upoch agent", "Agent key of 16 Upoch agents"]);
  assert.doesNotMatch(team.summary, /Upoch Verified|Upoch Score/);

  // No role, the contract unread, or Base: no label, nothing in the summary.
  for (const [value, chain] of [[null, "robinhood"], [UNKNOWN, "robinhood"], [null, "base"]]) {
    const plain = describe({ ...wallet(OWNER), chain }, quiet, { stocks, upoch: value });
    assert.equal(plain.upoch, value);
    assert.deepEqual(plain.labels, []);
    assert.doesNotMatch(plain.summary, /Upoch/);
  }
  assert.equal(describe(wallet(OWNER), quiet, { stocks }).upoch, null, "left out, the block is null");
});

test("Upoch's contract gets its label from our list", () => {
  const raw = { address: EPOCH, chain: "robinhood", block: 1, blockTime: NOW, code: "0x6080", balance: 0n, nonce: 1, codeHash: "0x00", slots: {}, tokenReads: { name: null, symbol: null, decimals: null, totalSupply: null, is721: false, is1155: false } };
  const b = describe(raw, explorer({ is_contract: true, is_verified: true, name: "Epoch" }), { stocks });
  assert.deepEqual(b.labels, [{ name: "Upoch checkpoint registry", group: "registry", source: "list" }]);
});
