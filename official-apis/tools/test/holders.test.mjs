// Offline tests for Holders & Bundles' reading of the launch's exemptions (api/holders.js exemptionsOf).
// Run from official-apis/tools: node --test test/

import assert from "node:assert/strict";
import { test } from "node:test";
import { boughtFrom, busyCount, exemptionsOf, sellersOf } from "../api/holders.js";

const CURVE = "0x00000000000000000000000000000000000000c7";
const POOL = "0x00000000000000000000000000000000000000f1";
const W1 = "0x00000000000000000000000000000000000000a1";
const W2 = "0x00000000000000000000000000000000000000a2";
const IDLE = "0x00000000000000000000000000000000000000a3";
const VAULT = "0x00000000000000000000000000000000000000b1";
const UNKNOWN = "0x00000000000000000000000000000000000000b2";
const STRANGER = "0x00000000000000000000000000000000000000e1";
const LAUNCH_TX = "0x" + "11".repeat(32);
const SUPPLY = 1000n;
const pct = (raw) => Number((BigInt(raw) * 1_000_000n) / SUPPLY) / 10_000;
const row = (from, to, value, hash = "0x" + "22".repeat(32)) => ({ from, to, value: String(value), hash, timeStamp: "1" });

const facts = {
  tx: LAUNCH_TX,
  beyond: [W1, W2, IDLE, VAULT, UNKNOWN].map((address) => ({ address, event: "SnipeTaxExempted" })),
  undecodedLogs: 0,
};
const kinds = new Map([
  [W1, { kind: "wallet" }],
  [W2, { kind: "smart_wallet" }],
  [IDLE, { kind: "wallet" }],
  [VAULT, { kind: "contract" }],
  [UNKNOWN, null],
]);
const venues = new Set([CURVE, POOL]);

test("exempted wallets that bought count, from the curve or the pool; contracts and unread accounts are apart", () => {
  const early = [
    row(CURVE, W1, 50),
    row(CURVE, W1, 10),
    row(POOL, W2, 30),
    row(CURVE, STRANGER, 400), // not exempted
    row(W1, STRANGER, 5), // a transfer out isn't a buy
    row(CURVE, VAULT, 100), // a contract: listed, never counted
  ];
  const balances = new Map([
    [W1, 0n],
    [W2, 30n],
    [IDLE, 0n],
  ]);
  const x = exemptionsOf(facts, kinds, early, { venues, balances, pct });
  assert.deepEqual(
    x.wallets.map((w) => [w.address, w.kind, w.boughtPercent, w.holdsPercent]),
    [
      [W1, "wallet", 6, 0],
      [W2, "smart_wallet", 3, 3],
      [IDLE, "wallet", 0, 0],
    ],
  );
  assert.deepEqual(x.contracts, [VAULT]);
  assert.deepEqual(x.unread, [UNKNOWN]);
  assert.equal(x.boughtPercent, 9);
  assert.equal(x.holdPercent, 3);
  assert.equal(x.used, 2, "the idle wallet never bought or held: chosen, not used");
  assert.equal(x.launchTx, LAUNCH_TX);
});

test("the launch transaction's own buy isn't an exempted wallet buying, and an unread balance stays unknown", () => {
  const early = [row(CURVE, W1, 70, LAUNCH_TX)];
  const x = exemptionsOf(facts, kinds, early, { venues, balances: new Map(), pct });
  assert.equal(x.wallets[0].boughtPercent, 0);
  assert.equal(x.wallets[0].holdsPercent, null);
  assert.equal(x.used, 0);
  assert.equal(x.holdPercent, 0);
});

test("a launch that exempted only its plumbing gives an empty block", () => {
  const x = exemptionsOf({ tx: LAUNCH_TX, beyond: [], undecodedLogs: 2 }, new Map(), [row(CURVE, W1, 10)], { venues, pct });
  assert.deepEqual([x.wallets, x.contracts, x.unread, x.used, x.undecodedLogs], [[], [], [], 0, 2]);
});

test("how busy a funder is: the higher of what it sent and the explorer's transactions and token transfers", () => {
  // A wallet that mostly moves tokens sends few transactions of its own: its token transfers make it a service.
  assert.equal(busyCount(120, { transactions_count: "300", token_transfers_count: "48210" }), 48210);
  assert.equal(busyCount(9000, { transactions_count: "8800", token_transfers_count: "12" }), 9000);
  assert.equal(busyCount(40, { transactions_count: "6100", token_transfers_count: null }), 6100);
  // Counters not read, or unreadable: the sent count alone, as before.
  assert.equal(busyCount(4200, null), 4200);
  assert.equal(busyCount(4200, { transactions_count: "n/a" }), 4200);
  assert.equal(busyCount(0), 0);
});

// ---------------------------------------------------------------- snipers of tokens from other launchers

const NOBODY = `0x${"0".repeat(40)}`;
const POOL_MANAGER = "0x8366a39cc670b4001a1121b8f6a443a643e40951";
const [LAUNCHER, V3POOL, V3POOL2, ROUTER, ANN, BOB, A_VAULT] = [1, 2, 3, 4, 5, 6, 7].map((n) => `0x${String(n).padStart(40, "a")}`);
const move = (hash, from, to, value, at = 100) => ({ hash, from, to, value: String(value), timeStamp: String(at), blockNumber: String(at) });
const buys = (rows, sellers) => boughtFrom(rows, new Set(sellers)).slice(1).map((b) => [b.hash, b.from, b.to, Number(b.value)]);

test("the launcher handing the whole supply to a pool isn't a sniper: only what leaves the pool is a buy (CASHCAT, WALLET)", () => {
  const launch = [move("0x1", NOBODY, LAUNCHER, 1000), move("0x1", LAUNCHER, V3POOL, 1000)];
  assert.deepEqual(buys(launch, [V3POOL]), []);
  // A buy bundled in the launch transaction did come out of the pool.
  assert.deepEqual(buys([...launch, move("0x1", V3POOL, ANN, 14)], [V3POOL]), [["0x1", V3POOL, ANN, 14]]);
  // WALLET, five seconds in: one buy through a router, one straight from the pool.
  const later = [...launch, move("0x2", V3POOL, ROUTER, 20, 105), move("0x2", ROUTER, BOB, 20, 105), move("0x3", V3POOL, ANN, 18, 105)];
  assert.deepEqual(buys(later, [V3POOL]), [["0x2", V3POOL, BOB, 20], ["0x3", V3POOL, ANN, 18]]);
  // Whatever order the explorer lists a transaction's transfers in.
  assert.deepEqual(buys([...launch, move("0x2", ROUTER, BOB, 20, 105), move("0x2", V3POOL, ROUTER, 20, 105)], [V3POOL]), [["0x2", V3POOL, BOB, 20]]);
  // The first transfer stays in front: it gives the launch's time.
  assert.deepEqual(boughtFrom(launch, new Set([V3POOL])), [launch[0]]);
});

test("what never came out of a pool isn't bought: a vault's share, arbitrage, a plain transfer, a round trip", () => {
  const launch = [move("0x1", NOBODY, LAUNCHER, 1000), move("0x1", LAUNCHER, A_VAULT, 100), move("0x1", LAUNCHER, V3POOL, 900), move("0x1", V3POOL, ANN, 10)];
  assert.deepEqual(buys(launch, [V3POOL]), [["0x1", V3POOL, ANN, 10]], "the vault got its share from the launcher");
  const head = move("0x1", NOBODY, LAUNCHER, 1000);
  assert.deepEqual(buys([head, move("0x2", V3POOL, ROUTER, 50), move("0x2", ROUTER, V3POOL2, 50)], [V3POOL, V3POOL2]), []);
  assert.deepEqual(buys([head, move("0x2", ANN, BOB, 50)], [V3POOL]), []);
  assert.deepEqual(buys([head, move("0x2", V3POOL, ANN, 50), move("0x2", ANN, V3POOL, 50)], [V3POOL]), []);
  assert.deepEqual(buys([head, move("0x2", V3POOL, ROUTER, 50), move("0x2", ROUTER, NOBODY, 50)], [V3POOL]), [], "burned");
  // What one pool sends another isn't on offer to ANN: of her 110, the pools sold her 10.
  assert.deepEqual(buys([head, move("0x2", V3POOL, V3POOL2, 50), move("0x2", V3POOL, ANN, 10), move("0x2", BOB, ANN, 100)], [V3POOL, V3POOL2]), [["0x2", V3POOL, ANN, 10]]);
  // ANN already held 100 and got 50 more from the pool, plus 100 from BOB: only the pool's 50 are bought.
  assert.deepEqual(buys([head, move("0x2", V3POOL, ANN, 50), move("0x2", BOB, ANN, 100)], [V3POOL]), [["0x2", V3POOL, ANN, 50]]);
});

test("where a token was sold first: its pools and a contract named as a curve, never the first recipient as such", async () => {
  const names = { [LAUNCHER]: "TokenFactory", [A_VAULT]: "BondingCurve" };
  const asked = [];
  const read = { poolManager: POOL_MANAGER, isPool: async (a) => a === V3POOL, nameOf: async (a) => { asked.push(a); return names[a] ?? null; } };
  const mint = move("0x1", NOBODY, LAUNCHER, 1000);
  assert.deepEqual([...(await sellersOf([mint, move("0x1", LAUNCHER, V3POOL, 1000), move("0x2", V3POOL, ANN, 20)], read))], [V3POOL]);
  assert.ok(!asked.includes(ANN), "a small recipient's name isn't read");
  assert.deepEqual([...(await sellersOf([mint, move("0x1", LAUNCHER, POOL_MANAGER, 1000)], read))], [POOL_MANAGER]);
  assert.deepEqual([...(await sellersOf([move("0x1", NOBODY, A_VAULT, 1000), move("0x2", A_VAULT, ANN, 20)], read))], [A_VAULT]);
  // A wallet that minted its own token, or a treasury (a Stock Token): nothing was sold in those seconds.
  assert.equal((await sellersOf([move("0x1", NOBODY, BOB, 1000), move("0x2", BOB, ANN, 1000)], read)).size, 0);
});
