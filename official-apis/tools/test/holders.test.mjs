// Offline tests for Holders & Bundles' reading of the launch's exemptions (api/holders.js exemptionsOf).
// Run from official-apis/tools: node --test test/

import assert from "node:assert/strict";
import { test } from "node:test";
import { busyCount, exemptionsOf } from "../api/holders.js";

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
