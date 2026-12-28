// Offline tests for Insider Check (api/_insider.js): rows are given as the explorer returns them.
// Run from official-apis/tools: node --test test/insider.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAINS, FACTORY, FEE_ESCROWS } from "../api/_lib.js";
import { bundlesOf, compareLaunch, earlyBuys, launchFacts, insiderCheck, sinksOf, syncedWith, twinScore, verdictOf } from "../api/_insider.js";

const a = (n) => `0x${n.toString(16).padStart(40, "0")}`;
const TOKEN = a(0x70), CURVE = a(0xc7), LAUNCHER = a(0x1a), DEV = a(0xd1), POOL = CHAINS.robinhood.poolManager;
const W = [1, 2, 3, 4, 5, 6].map((i) => a(0xa0 + i));
const ETH = 10n ** 18n;
const SUPPLY = 1_000_000_000n * ETH;

const log = (address, name, values) => ({ address: { hash: address }, decoded: { method_call: `${name}(...)`, parameters: Object.entries(values).map(([n, value]) => ({ name: n, value })) } });
const launchLogs = ({ exempt = [], token = TOKEN, curve = CURVE, dev = DEV } = {}) => [
  log(curve, "SnipeTaxExempted", { account: dev }),
  log(curve, "SnipeTaxExempted", { account: LAUNCHER }),
  ...exempt.map((w) => log(curve, "SnipeTaxExempted", { account: w })),
  log(FACTORY, "TokenLaunched", { token, curve, deployer: dev, pairToken: a(0) }),
  log(LAUNCHER, "Launched", { token, curve, recipient: dev, launcher: dev }),
];
const launchTx = ({ hash = "0xlaunch", value = "22500000000000000", from = DEV, block = 1000 } = {}) => ({ hash, block_number: block, timestamp: "2026-12-13T05:23:20Z", from: { hash: from }, to: { hash: LAUNCHER, name: "PonsV2LaunchAndBuy" }, value });
const transfer = (from, to, tokens, block, hash) => ({ from, to, value: (BigInt(tokens) * ETH).toString(), blockNumber: String(block), timeStamp: String(1_800_000_000 + block), hash });

// ---------------------------------------------------------------- the launch

test("a launch's own plumbing is set apart from the wallets it exempted", () => {
  const f = launchFacts(launchTx(), launchLogs({ exempt: [W[0], W[1]] }));
  assert.equal(f.creator, DEV);
  assert.equal(f.curve, CURVE);
  assert.equal(f.launcher, LAUNCHER);
  assert.deepEqual(f.beyond.map((e) => e.address), [W[0], W[1]]);
  assert.equal(f.exempted.length, 4, "the creator and the launcher are exempted too, as in every launch");
  assert.equal(f.devBuyWei, "22500000000000000");
});

test("an ordinary launch exempts nobody beyond itself", () => {
  assert.deepEqual(launchFacts(launchTx(), launchLogs()).beyond, []);
});

test("a transaction that launched nothing on the launchpad isn't a launch", () => {
  assert.equal(launchFacts(launchTx(), [log(CURVE, "SnipeTaxExempted", { account: W[0] })]), null);
  const elsewhere = [log(a(0x99), "TokenLaunched", { token: TOKEN, curve: CURVE, deployer: DEV })];
  assert.equal(launchFacts(launchTx(), elsewhere), null, "the event must come from the launchpad's factory");
});

test("a launch through a proxy names its real owner, and the proxy stays plumbing", () => {
  const proxy = LAUNCHER, owner = a(0xfe), receiver = a(0x35);
  const logs = [
    log(CURVE, "SnipeTaxExempted", { account: proxy }),
    log(FACTORY, "TokenLaunched", { token: TOKEN, curve: CURVE, deployer: proxy }),
    log(proxy, "AgentLaunched", { agentId: "7", token: TOKEN, owner, receiver }),
  ];
  const f = launchFacts(launchTx({ from: owner }), logs);
  assert.equal(f.creator, owner, "the proxy is the launcher, not the creator");
  assert.ok(f.people.includes(receiver));
  assert.deepEqual(f.beyond, []);
});

test("logs the explorer couldn't decode are counted, so a missing exemption isn't read as none", () => {
  const f = launchFacts(launchTx(), [...launchLogs(), { address: { hash: CURVE }, decoded: null }]);
  assert.equal(f.undecodedLogs, 1);
});

// ---------------------------------------------------------------- early buys and bundles

test("early buys leave out the launch's own transaction, its plumbing and anything past the window", () => {
  const rows = [
    transfer(a(0), CURVE, 1_000_000_000, 1000, "0xlaunch"),
    transfer(CURVE, DEV, 11_000_000, 1000, "0xlaunch"),
    transfer(CURVE, W[0], 5_000_000, 1006, "0xb1"),
    transfer(POOL, W[1], 4_000_000, 1007, "0xb2"),
    transfer(W[0], W[2], 1_000_000, 1008, "0xmove"),
    transfer(CURVE, W[3], 9_000_000, 1400, "0xlate"),
  ];
  const { firstBlock, buys } = earlyBuys(rows, { curve: CURVE, poolManager: POOL, launchTx: "0xlaunch", standard: [DEV, LAUNCHER, CURVE] });
  assert.equal(firstBlock, 1000);
  assert.deepEqual(buys.map((b) => b.tx), ["0xb1", "0xb2"]);
});

test("what the launch transaction itself hands out is never a buy, whoever receives it", () => {
  const vault = a(0x77); // not part of the launch's plumbing
  const rows = [transfer(a(0), CURVE, 1_000_000_000, 1000, "0xlaunch"), transfer(CURVE, vault, 50_000_000, 1000, "0xlaunch"), transfer(CURVE, W[0], 5_000_000, 1001, "0xb1")];
  const { buys } = earlyBuys(rows, { curve: CURVE, poolManager: POOL, launchTx: "0xlaunch", standard: [DEV, LAUNCHER, CURVE] });
  assert.deepEqual(buys.map((b) => b.wallet), [W[0]]);
});

test("three wallets in one block are a bundle; two aren't, unless one was exempted", () => {
  const buys = [
    ...[0, 1, 2].map((i) => ({ block: 1006, wallet: W[i], raw: 5n * ETH, tx: `0xa${i}`, at: 1 })),
    ...[3, 4].map((i) => ({ block: 1007, wallet: W[i], raw: 5n * ETH, tx: `0xb${i}`, at: 2 })),
  ];
  const plain = bundlesOf(buys, new Map(), { firstBlock: 1000 });
  assert.deepEqual(plain.map((b) => [b.block, b.walletCount, b.isBundle]), [[1006, 3, true]]);
  const withExempt = bundlesOf(buys, new Map(), { firstBlock: 1000, exempted: new Set([W[3]]) });
  const second = withExempt.find((b) => b.block === 1007);
  assert.equal(second.isBundle, false, "listed because of the exemption, not called a bundle");
  assert.equal(second.exemptedCount, 1);
});

test("positions are only called consecutive when every transaction was read and they follow each other", () => {
  const buys = [0, 1, 2].map((i) => ({ block: 1006, wallet: W[i], raw: ETH, tx: `0xa${i}`, at: 1 }));
  const d = (positions) => new Map(positions.map((p, i) => [`0xa${i}`, { position: p, gasPrice: "20000000", wei: "1" }]));
  assert.equal(bundlesOf(buys, d([4, 5, 6]))[0].consecutivePositions, true);
  assert.equal(bundlesOf(buys, d([4, 5, 9]))[0].consecutivePositions, false);
  const partial = bundlesOf(buys, new Map([["0xa0", { position: 4, gasPrice: "1", wei: "1" }]]))[0];
  assert.equal(partial.read, false);
  assert.equal(partial.consecutivePositions, false, "not claimed from part of the block");
});

test("one wallet buying twice in a block is one wallet", () => {
  const buys = [0, 0, 1].map((i, n) => ({ block: 1006, wallet: W[i], raw: ETH, tx: `0xa${n}`, at: 1 }));
  assert.deepEqual(bundlesOf(buys), []);
});

// ---------------------------------------------------------------- cash-out

const out = (to, e, at = 100) => ({ to, wei: BigInt(Math.round(e * 1e6)) * 10n ** 12n, at });

test("a wallet paid by several watched wallets is a cash-out; one paid by a single buyer isn't", () => {
  const SINK = a(0x51), OTHER = a(0x52);
  const flows = new Map([[DEV, [out(SINK, 1)]], [W[0], [out(SINK, 0.2, 130)]], [W[1], [out(OTHER, 0.3)]]]);
  const sinks = sinksOf(flows, { creators: [DEV] });
  assert.deepEqual(sinks.map((s) => s.address), [SINK]);
  assert.equal(sinks[0].senderCount, 2);
  assert.equal(sinks[0].insiders, 1);
  assert.equal(sinks[0].outsiders, 1);
  assert.equal(sinks[0].spanSeconds, 30);
});

test("the creator's own larger transfer is listed alone, a token amount isn't", () => {
  const big_ = a(0x53), small = a(0x54);
  const sinks = sinksOf(new Map([[DEV, [out(big_, 0.5), out(small, 0.005)]]]), { creators: [DEV] });
  assert.deepEqual(sinks.map((s) => s.address), [big_]);
});

test("payments between watched wallets, to ignored addresses and to burn addresses are never a cash-out", () => {
  const flows = new Map([[DEV, [out(W[0], 1), out(CURVE, 1), out(a(0), 1)]], [W[0], [out(DEV, 1), out(CURVE, 1)]]]);
  assert.deepEqual(sinksOf(flows, { creators: [DEV], ignore: [CURVE] }), []);
});

// ---------------------------------------------------------------- other launches

test("two launches are compared on the wallets both exempted and on the first buy, to the wei", () => {
  const mine = launchFacts(launchTx(), launchLogs({ exempt: [W[0], W[1]] }));
  const dev2 = a(0xd2), token2 = a(0x71), curve2 = a(0xc8);
  const other = launchFacts(launchTx({ hash: "0xl2", from: dev2 }), launchLogs({ exempt: [W[1], W[2]], token: token2, curve: curve2, dev: dev2 }));
  assert.deepEqual(compareLaunch(mine, other), { sharedExempted: [W[1]], sameDevBuy: true, sameCreator: false });
  const off = launchFacts(launchTx({ hash: "0xl3", from: dev2, value: "22500000000000001" }), launchLogs({ token: token2, curve: curve2, dev: dev2 }));
  assert.equal(compareLaunch(mine, off).sameDevBuy, false, "one wei apart isn't the same buy");
  const none = launchFacts(launchTx({ value: "0" }), launchLogs());
  assert.equal(compareLaunch(none, launchFacts(launchTx({ hash: "0xl4", value: "0", from: dev2 }), launchLogs({ dev: dev2 }))).sameDevBuy, false, "no buy at all isn't a shared buy");
});

// ---------------------------------------------------------------- twins

test("a wallet paid within the window of several of the creator's claims is counted once per claim", () => {
  const X = a(0xe1), Y = a(0xe2);
  const others = [{ to: X, at: 1030 }, { to: X, at: 1040 }, { to: Y, at: 1500 }, { to: X, at: 5010 }, { to: DEV, at: 1000 }];
  const hits = syncedWith([1000, 5000], others, 180, DEV);
  assert.equal(hits.get(X), 2, "twice in one window is still one match for that claim");
  assert.equal(hits.get(Y), undefined);
  assert.equal(hits.get(DEV), undefined);
});

test("one coincidence never makes a twin: it takes two kinds of evidence", () => {
  assert.equal(twinScore({ claimSync: 1 }).veryProbable, false);
  assert.equal(twinScore({ claimSync: 6 }).veryProbable, false, "claims alone, however many");
  assert.equal(twinScore({ claimSync: 2, sweepSync: 2 }).veryProbable, true);
  assert.equal(twinScore({ claimSync: 3, sameResidual: true }).veryProbable, true);
  assert.equal(twinScore({ claimSync: 1, sweepSync: 1 }).veryProbable, false);
});

// ---------------------------------------------------------------- the verdict

test("an exempted wallet that bought is proof; one that never bought is only a lead", () => {
  const bought = verdictOf({ exemptedWallets: [{ address: W[0], boughtPercent: 1.2, holdsPercent: 0 }] });
  assert.equal(bought.control, "proven");
  const idle = verdictOf({ exemptedWallets: [{ address: W[0], boughtPercent: 0, holdsPercent: 0 }] });
  assert.equal(idle.control, "possible");
  assert.equal(idle.reasons[0].code, "exempted_wallets_idle");
  const inLaunch = verdictOf({ exemptedWallets: [{ address: W[0], boughtPercent: 0, boughtInLaunchTxPercent: 3, holdsPercent: 0 }] });
  assert.deepEqual([inLaunch.control, inLaunch.reasons[0].code], ["proven", "exempted_wallets"], "bought for it in the launch itself, and sold since");
  assert.match(inLaunch.reasons[0].text, /bought 3\.00%/);
});

test("wallets buying in one block with no exemption are a lead, never a link on their own", () => {
  const v = verdictOf({ bundles: [{ block: 5, walletCount: 4, exemptedCount: 0, isBundle: true, consecutivePositions: true, sameGasPrice: true, boughtPercent: 8, holdsPercent: 0 }] });
  assert.equal(v.control, "possible");
});

test("buyers sharing a wallet are tied to each other, not to the launcher, unless the creator pays it too", () => {
  const among = verdictOf({ sinks: [{ address: a(0x51), senderCount: 2, insiders: 0, outsiders: 2, eth: 0.65 }] });
  assert.equal(among.control, "possible");
  assert.equal(among.reasons[0].code, "buyers_share_a_wallet");
  const withCreator = verdictOf({ sinks: [{ address: a(0x51), senderCount: 2, insiders: 1, outsiders: 1, eth: 0.65 }] });
  assert.equal(withCreator.control, "probable");
  const alone = verdictOf({ sinks: [{ address: a(0x51), senderCount: 1, insiders: 1, outsiders: 0, eth: 21 }] });
  assert.equal(alone.control, "none_found", "a creator paying a wallet alone hides nothing");
});

test("other launches: shared exemptions are proof, a shared first buy or cash-out probable", () => {
  assert.equal(verdictOf({ others: [{ token: a(1), sharedExempted: [W[0]], sameDevBuy: true, sameCreator: false, via: "bought_together" }] }).serial, "proven");
  assert.equal(verdictOf({ others: [{ token: a(1), sharedExempted: [], sameDevBuy: true, sameCreator: false, via: "cash_out" }] }).serial, "probable");
  assert.equal(verdictOf({ twins: [{ wallet: a(2), veryProbable: true }] }).serial, "probable");
  assert.equal(verdictOf({ twins: [{ wallet: a(2), veryProbable: false }] }).serial, "none_found");
  const clean = verdictOf({});
  assert.deepEqual([clean.control, clean.serial, clean.reasons.length], ["none_found", "none_found", 0]);
});

// ---------------------------------------------------------------- the whole check, on a made-up explorer

function fakeExplorer() {
  const TOKEN2 = a(0x71), CURVE2 = a(0xc8), DEV2 = a(0xd2);
  const exempt = [W[0], W[1], W[2]];
  const txs = {
    "0xlaunch": launchTx(),
    "0xl2": launchTx({ hash: "0xl2", from: DEV2, block: 900 }),
    ...Object.fromEntries(exempt.map((w, i) => [`0xb${i}`, { hash: `0xb${i}`, position: 4 + i, gas_price: "20000000", value: "10000000000000000", from: { hash: w } }])),
  };
  const logs = { "0xlaunch": launchLogs({ exempt }), "0xl2": launchLogs({ exempt: [W[0], W[1]], token: TOKEN2, curve: CURVE2, dev: DEV2 }) };
  const transfers = [transfer(a(0), CURVE, 1_000_000_000, 1000, "0xlaunch"), transfer(CURVE, DEV, 11_000_000, 1000, "0xlaunch"), ...exempt.map((w, i) => transfer(CURVE, w, 10_000_000, 1006, `0xb${i}`))];
  const calls = [];
  const io = {
    about: async (x) => (calls.push("about"), x === TOKEN ? { creation_transaction_hash: "0xlaunch" } : x === CURVE2 ? { creation_transaction_hash: "0xl2" } : { coin_balance: "0" }),
    tx: async (h) => txs[h] ?? null,
    logs: async (h) => logs[h] ?? [],
    token: async () => ({ total_supply: SUPPLY.toString(), symbol: "TEST" }),
    counters: async () => ({ transactions_count: "12", token_transfers_count: "20" }),
    name: async () => null,
    transfers: async () => transfers,
    walletTokens: async () => [],
    balance: async () => 0n,
    // Each exempted wallet also bought the other token: ETH to its curve.
    sent: async (w) => (exempt.includes(w) ? [{ from: w, to: CURVE2, value: "5000000000000000", timeStamp: "1800000900", hash: `0xo${w.slice(-2)}`, blockNumber: "900" }] : []),
    internal: async () => [],
  };
  const kindsOf = async (list) => new Map(list.map((x) => [x, { kind: x === CURVE2 ? "contract" : "wallet" }]));
  return { io, kindsOf, TOKEN2 };
}

test("end to end: exempted wallets that bought together, and another launch that exempted the same ones", async () => {
  const { io, kindsOf, TOKEN2 } = fakeExplorer();
  const { status, body } = await insiderCheck(TOKEN, { io, kindsOf });
  assert.equal(status, 200);
  assert.equal(body.exemptions.wallets.length, 3);
  assert.ok(body.exemptions.wallets.every((w) => w.boughtPercent === 1 && w.holdsPercent === 0), "each bought 1% and holds none now");
  assert.equal(body.bundles.list.length, 1);
  assert.deepEqual([body.bundles.list[0].walletCount, body.bundles.list[0].exemptedCount, body.bundles.list[0].consecutivePositions], [3, 3, true]);
  assert.deepEqual(body.cashOut.sinks, [], "the other token's curve is a venue, never a collecting wallet");
  assert.equal(body.otherLaunches.length, 1);
  assert.equal(body.otherLaunches[0].token, TOKEN2);
  assert.equal(body.otherLaunches[0].sharedExempted.length, 2);
  assert.equal(body.otherLaunches[0].sameDevBuy, true);
  assert.deepEqual([body.verdict.control, body.verdict.serial], ["proven", "proven"]);
  assert.deepEqual(body.checks.incomplete, []);
  assert.equal(body.twins, null, "twins are only read with depth=full");
});

test("end to end: a token the wallets merely bought together isn't called another launch of the operator", async () => {
  const { io, kindsOf, TOKEN2 } = fakeExplorer();
  // The other launch exempted nobody, has another creator and another first buy.
  const DEV3 = a(0xd3);
  const plain = { ...io, tx: async (h) => (h === "0xl2" ? launchTx({ hash: "0xl2", from: DEV3, value: "1000000000000000" }) : io.tx(h)), logs: async (h) => (h === "0xl2" ? launchLogs({ token: TOKEN2, curve: a(0xc8), dev: DEV3 }) : io.logs(h)) };
  const { body } = await insiderCheck(TOKEN, { io: plain, kindsOf });
  assert.deepEqual(body.otherLaunches, []);
  assert.deepEqual(body.cashOut.alsoBoughtTogether.map((x) => x.token), [TOKEN2]);
  assert.deepEqual([body.verdict.control, body.verdict.serial], ["proven", "none_found"]);
});

test("end to end: a token with no launch on the launchpad is a 404, and a passed deadline is named, not hidden", async () => {
  const { io, kindsOf } = fakeExplorer();
  assert.equal((await insiderCheck(a(0x99), { io: { ...io, about: async () => ({}) }, kindsOf })).status, 404);
  assert.equal((await insiderCheck(TOKEN, { io: { ...io, logs: async () => [] }, kindsOf })).status, 404);
  const late = await insiderCheck(TOKEN, { io, kindsOf, deadline: Date.now() - 1 });
  assert.equal(late.status, 200);
  assert.ok(late.body.checks.incomplete.includes("cashOut"));
  assert.equal(late.body.exemptions.wallets.length, 3, "what the launch transaction says is always read");
});

test("end to end: wallets that send the token to one wallet are a lead, unless that wallet is a busy one", async () => {
  const { io, kindsOf } = fakeExplorer();
  const [ONE, EXCHANGE] = [a(0x5a), a(0x5b)];
  const senders = [1, 2, 3, 4, 5].map((n) => a(0xe0 + n));
  const moved = [ONE, EXCHANGE].flatMap((to, k) => senders.map((from, i) => transfer(from, to, 2_000_000, 2000 + i, `0xg${k}${i}`)));
  const given = { ...io, transfers: async (...x) => [...(await io.transfers(...x)), ...moved], counters: async (w) => (w === EXCHANGE ? { transactions_count: "90000", token_transfers_count: "4" } : io.counters(w)) };
  const { body } = await insiderCheck(TOKEN, { io: given, kindsOf });
  assert.deepEqual(body.gathered.map((g) => [g.address, g.senders, g.percent]), [[ONE, 5, 1]]);
  assert.equal(body.verdict.reasons.find((r) => r.code === "tokens_gathered").strength, "possible");
  const unread = await insiderCheck(TOKEN, { io: given, kindsOf: async (list) => (list.includes(ONE) ? Promise.reject(new Error("no")) : kindsOf(list)) });
  assert.deepEqual([unread.body.gathered, unread.body.checks.incomplete.includes("gathered")], [[], true]);
});

test("end to end: the creator's other launches are counted, and a search that takes too long is named", async () => {
  const { io, kindsOf } = fakeExplorer();
  const found = await insiderCheck(TOKEN, { io: { ...io, launchesBy: async () => [{ token: TOKEN }, { token: a(0x81) }, { token: a(0x82) }] }, kindsOf });
  assert.match(found.body.verdict.reasons.find((r) => r.code === "launches_same_creator").text, /launched 2 other tokens/);
  const slow = await insiderCheck(TOKEN, { io: { ...io, launchesBy: () => new Promise(() => {}) }, kindsOf, deadline: Date.now() + 300 });
  assert.equal(slow.status, 200);
  assert.deepEqual(slow.body.checks.incomplete, ["otherLaunches.creator"]);
});

test("the fee escrows are the launchpads', as the Dev Wallet Tracker reads them", () => {
  assert.deepEqual(FEE_ESCROWS, ["0xd3afeb2a57f70ef218aa82451c51b2fb0416ac9e", "0xbb7cfc31ce0f041d8c63c6a21d8c1076e29ee95c"]);
});
