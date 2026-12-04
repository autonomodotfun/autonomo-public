// Offline tests for the Risk Checker's words and its liquidity rule (api/_riskscore.js).
// Run from official-apis/tools: node --test test/

import assert from "node:assert/strict";
import { test } from "node:test";
import { liquidityFlag, meaningOf, NOTHING_FOUND } from "../api/_riskscore.js";

test("a score of 0 says what it is: no scam pattern found, not a safety rating", () => {
  assert.match(meaningOf(0, "low"), /^No scam pattern found in the checks that ran\./);
  assert.match(meaningOf(0, "low"), /isn't a safety rating/);
  assert.match(NOTHING_FOUND, /No scam pattern found/);
  assert.doesNotMatch(`${meaningOf(0, "low")} ${NOTHING_FOUND}`, /safe\b(?! ty)|no major red flags/i);
});

test("every level has its own sentence, and a low score never reads as safe", () => {
  assert.match(meaningOf(2, "low"), /Few warning signs.*doesn't make a token safe/);
  assert.match(meaningOf(4, "medium"), /^Several warning signs/);
  assert.match(meaningOf(9, "high"), /^Many or serious warning signs/);
});

test("a pool under $1,000 is a heavy sign, under $10,000 a light one, and deeper says nothing", () => {
  assert.deepEqual(liquidityFlag({ exitUsd: 640.4, quoteSymbol: "ETH" }), { points: 3, text: "Its main pool holds only $640 in ETH to sell into" });
  assert.deepEqual(liquidityFlag({ exitUsd: 6_269, quoteSymbol: "USDG" }), { points: 1, text: "Its main pool holds $6,269 in USDG to sell into" });
  assert.equal(liquidityFlag({ exitUsd: 10_000, quoteSymbol: "ETH" }), null);
  assert.equal(liquidityFlag({ exitUsd: 0 }).points, 3);
  assert.equal(liquidityFlag({ exitUsd: 0 }).text, "Its main pool holds only $0 to sell into");
});

test("a token still on its curve: little ETH in it is a light sign only, since every launch starts at nothing", () => {
  assert.deepEqual(liquidityFlag({ exitUsd: 310, onCurve: true }), { points: 1, text: "Its bonding curve holds only $310 in ETH to sell into" });
  assert.equal(liquidityFlag({ exitUsd: 1_223, onCurve: true }), null);
  assert.equal(liquidityFlag({ exitUsd: 6_000, onCurve: true }), null);
});

test("what couldn't be read isn't judged", () => {
  assert.equal(liquidityFlag({ exitUsd: null }), null);
  assert.equal(liquidityFlag({ exitUsd: undefined }), null);
  assert.equal(liquidityFlag({ exitUsd: NaN }), null);
});
