// Offline tests for the holder price's rules: no network, no database.
// Run: npx tsx --test src/lib/payments/holder-rules.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  averageBalance, dayName, dayOf, dayStart, holderAtomic, holderMinTokens, holderMinUsd, holderVerdict, papaMinTokens, partnerPasses,
  partnerPassText, payerHint, payerOfPayment,
} from "@/lib/payments/holder-rules";

const T = 10n ** 18n; // one whole token

test("a holder pays half, rounded up to the smallest unit", () => {
  assert.equal(holderAtomic(10_000n), 5_000n, "$0.01 in USDG becomes $0.005");
  assert.equal(holderAtomic(15_000n), 7_500n);
  assert.equal(holderAtomic(59n * T), 29n * T + T / 2n, "59 tokens become 29.5");
  assert.equal(holderAtomic(3n), 2n, "an odd amount rounds up");
  assert.equal(holderAtomic(1n), 1n, "never less than one unit");
  assert.throws(() => holderAtomic(0n));
});

test("the minimum is $20 unless HOLDER_PRICE_USD says otherwise, and 0 turns it off", () => {
  assert.equal(holderMinUsd(undefined), 20);
  assert.equal(holderMinUsd(""), 20);
  assert.equal(holderMinUsd("35"), 35);
  assert.equal(holderMinUsd("12.5"), 12.5);
  assert.equal(holderMinUsd("0"), 0);
  assert.equal(holderMinUsd("lots"), 20, "anything that isn't a number keeps the default");
});

test("a wallet that held the same all day averages that", () => {
  // No moves since the day began: the balance now is the balance all day.
  assert.equal(averageBalance(150_000n * T, [], 1_000n, 2_000n, 2_500n), 150_000n * T);
});

test("a balance bought halfway through the day counts for half", () => {
  // 0 until block 1500, then 200,000 tokens; the day is blocks 1000 to 1999.
  assert.equal(averageBalance(200_000n * T, [{ block: 1_500n, delta: 200_000n * T }], 1_000n, 2_000n, 2_500n), 100_000n * T);
});

test("tokens bought after the day ended don't count", () => {
  // Bought today (block 2100): yesterday it held nothing.
  assert.equal(averageBalance(500_000n * T, [{ block: 2_100n, delta: 500_000n * T }], 1_000n, 2_000n, 2_500n), 0n);
});

test("tokens sold after the day ended still count for it", () => {
  // Held 300,000 all of yesterday and sold them today: yesterday's average is still 300,000.
  assert.equal(averageBalance(0n, [{ block: 2_200n, delta: -300_000n * T }], 1_000n, 2_000n, 2_500n), 300_000n * T);
});

test("a balance held for one block is worth one block, not a day", () => {
  // Borrowed a million tokens in block 1500 and gave them back in block 1501.
  const changes = [
    { block: 1_500n, delta: 1_000_000n * T },
    { block: 1_501n, delta: -1_000_000n * T },
  ];
  assert.equal(averageBalance(0n, changes, 1_000n, 2_000n, 2_500n), 1_000n * T, "1,000,000 for 1 block of 1,000");
});

test("moves in the same block add up, and the first block of the day counts the balance after it", () => {
  const changes = [
    { block: 1_000n, delta: 100n * T },
    { block: 1_000n, delta: -40n * T },
    { block: 1_999n, delta: 940n * T },
  ];
  // 60 for blocks 1000-1998 (999 blocks), 1000 for block 1999: (60*999 + 1000) / 1000.
  assert.equal(averageBalance(1_000n * T, changes, 1_000n, 2_000n, 1_999n), (60n * 999n + 1_000n) * T / 1_000n);
});

test("impossible histories are refused rather than averaged", () => {
  // Holds nothing now after receiving 5: it would have held -5 before. A missed transfer looks like this.
  assert.throws(() => averageBalance(0n, [{ block: 1_500n, delta: 5n }], 1_000n, 2_000n, 2_500n), /below zero/);
  assert.throws(() => averageBalance(10n, [{ block: 900n, delta: 5n }], 1_000n, 2_000n, 2_500n), /outside/);
  assert.throws(() => averageBalance(10n, [], 2_000n, 1_000n, 2_500n), /range/);
  assert.throws(() => averageBalance(10n, [], 1_000n, 3_000n, 2_500n), /range/, "the day must be over in the blocks read");
});

test("$20 at the day's price, in whole tokens, rounded up", () => {
  assert.equal(holderMinTokens(20, 0.000136), 147_059);
  assert.equal(holderMinTokens(20, 0.0002), 100_000);
  assert.throws(() => holderMinTokens(20, 0));
  const yes = holderVerdict(150_000, 0.000136, 20);
  assert.equal(yes.qualifies, true);
  assert.equal(yes.minTokens, 147_059);
  assert.ok(Math.abs(yes.averageUsd - 20.4) < 1e-9);
  assert.equal(holderVerdict(147_058, 0.000136, 20).qualifies, false, "one token short");
  assert.equal(holderVerdict(147_059, 0.000136, 20).qualifies, true);
});

test("days are UTC days", () => {
  const at = Date.UTC(2026, 11, 5, 3, 30) / 1000;
  const day = dayOf(at);
  assert.equal(dayName(day), "2026-12-05");
  assert.equal(dayName(day - 1), "2026-12-04");
  assert.equal(dayStart(day), Date.UTC(2026, 11, 5) / 1000);
});

test("the wallet checked is the one that signed the payment", () => {
  const w = "0x92a99FBD386F87277b6009BFF4C56728Ec5f7354";
  assert.equal(payerOfPayment({ payload: { authorization: { from: w } } }), w.toLowerCase(), "EIP-3009: USDG and USDC");
  assert.equal(payerOfPayment({ payload: { permit2Authorization: { from: w } } }), w.toLowerCase(), "Permit2: the token");
  assert.equal(payerOfPayment({ payload: {} }), null);
  assert.equal(payerOfPayment(null), null);
  assert.equal(payerHint(` ${w} `), w.toLowerCase());
  assert.equal(payerHint("0x123"), null);
  assert.equal(payerHint("vitalik.eth"), null);
});

test("PAPA's Partner Pass: 1,000,000 PAPA by default, set or switched off by PAPA_HOLDER_MIN", () => {
  assert.equal(papaMinTokens(undefined), 1_000_000);
  assert.equal(papaMinTokens(""), 1_000_000);
  assert.equal(papaMinTokens("2000000"), 2_000_000);
  assert.equal(papaMinTokens("0"), 0, "0 switches it off");
  assert.equal(papaMinTokens("1e6"), 1_000_000, "anything but whole tokens keeps the default");
  assert.equal(papaMinTokens("-5"), 1_000_000);
});

test("the passes in force follow the switches", () => {
  const saved = { papa: process.env.PAPA_HOLDER_MIN, usd: process.env.HOLDER_PRICE_USD };
  try {
    delete process.env.PAPA_HOLDER_MIN;
    delete process.env.HOLDER_PRICE_USD;
    const [papa, ...rest] = partnerPasses();
    assert.equal(rest.length, 0);
    assert.equal(papa.symbol, "PAPA");
    assert.equal(papa.partner, "Paparazzi");
    assert.equal(papa.address.toLowerCase(), "0x8adb88f79c991d572d82144ae6ca8516df2420fc");
    assert.equal(papa.decimals, 18);
    assert.equal(papa.minTokens, 1_000_000, "0.1% of PAPA's 1,000,000,000 supply");
    assert.equal(partnerPassText(), "1,000,000 PAPA");

    process.env.PAPA_HOLDER_MIN = "0";
    assert.deepEqual(partnerPasses(), [], "PAPA_HOLDER_MIN=0 turns the pass off");
    assert.equal(partnerPassText(), "");

    delete process.env.PAPA_HOLDER_MIN;
    process.env.HOLDER_PRICE_USD = "0";
    assert.deepEqual(partnerPasses(), [], "no pass while the holder price itself is off");
  } finally {
    for (const [k, v] of [["PAPA_HOLDER_MIN", saved.papa], ["HOLDER_PRICE_USD", saved.usd]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
