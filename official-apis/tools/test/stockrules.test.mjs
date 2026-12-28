// Offline tests for Robinhood's Stock Tokens and their copies (api/_stockrules.js), and what Safe Swap makes of them. Every address is made up.
// Run from official-apis/tools: node --test test/stockrules.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { copyOf, stockFlags, stockState } from "../api/_stockrules.js";
import { assessToken, verdictOf } from "../api/swap.js";

const REAL = "0x00000000000000000000000000000000000057a1";
const COPY = "0x00000000000000000000000000000000000057a2";
const stock = { address: REAL, symbol: "NVDA", name: "NVIDIA", status: "active" };
const stocks = { byAddress: new Map([[REAL, stock]]), bySymbol: new Map([["NVDA", stock]]) };

test("a copy that says Robinhood is blocked, a shared ticker only warned about, the real one neither", () => {
  const of = (name, symbol = "NVDA", address = COPY) => copyOf({ address, symbol, name }, stocks);
  assert.deepEqual([of("NVIDIA Robinhood Token").level, of("NVIDIA • Robinhood Token").code], ["block", "stock_copy"]);
  assert.equal(of("NVIDIA R\u043ebinh\u043e\u043ed Token").level, "block", "with Cyrillic letters");
  assert.deepEqual([of("Nice Vegan Dog Ape").level, of("Nice Vegan Dog Ape").code], ["caution", "same_symbol"]);
  assert.equal(of("NVIDIA", "NVDA", REAL), null);
  assert.equal(of("Robinhood Fan Club", "FAN"), null);
  assert.equal(copyOf({ address: COPY, symbol: "NVDA", name: "NVIDIA Robinhood Token" }, null), null, "without Robinhood's list nothing is called a copy");
});

const gap = (over = {}) => ({ status: 200, body: { state: "live", gap_pct: 0.3, reference: { priceUsd: 141, updatedAt: "2026-12-24T18:04:57.000Z" }, pool: { priceUsd: 141.4, exitLiquidityUsd: 90_000 }, ...over } });
const codes = (flags) => flags.map((f) => `${f.level}:${f.code}`);

test("a Stock Token is judged by its price, how old that is, and the money to sell into", () => {
  const of = (over, s = stock) => codes(stockFlags(gap(over), s));
  assert.deepEqual(of({}), []);
  assert.deepEqual(of({ state: "reference_stale" }), ["caution:reference_stale"]);
  assert.match(stockFlags(gap({ state: "reference_stale" }), stock)[0].message, /from 2026-12-24 18:04 UTC/);
  // With no price to compare to, that alone is a caution in Safe Swap; another single caution isn't.
  assert.deepEqual([{ state: "reference_stale" }, { state: "trading_halt" }].map((over) => verdictOf(stockFlags(gap(over), stock))), ["caution", "ok"]);
  assert.deepEqual([of({ state: "oracle_paused", gap_pct: null }), of({ state: "trading_halt" })], [["block:oracle_paused"], ["caution:trading_halt"]]);
  assert.deepEqual([of({ gap_pct: 2.5 }), of({ gap_pct: 11 }), of({ gap_pct: -4 }), of({ gap_pct: -12 })], [["caution:above_share_price"], ["block:above_share_price"], [], ["caution:below_share_price"]]);
  assert.deepEqual(of({ pool: { exitLiquidityUsd: 400 } }), ["caution:thin_liquidity"]);
  assert.deepEqual(codes(stockFlags({ status: 503 }, stock)), ["caution:reference_unread"]);
});

test("a share price that can't be read is said, and never throws", async () => {
  const down = await stockState(stock, { gapOf: async () => { throw new Error("no"); } });
  assert.deepEqual([codes(down.flags), down.report], [["caution:reference_unread"], null]);
  // Its time limit doesn't keep the process open, and on Node 22 the file ended before it was up.
  const open = setTimeout(() => {}, 5_000);
  const slow = await stockState(stock, { gapOf: () => new Promise(() => {}), ms: 5 });
  clearTimeout(open);
  assert.deepEqual(codes(slow.flags), ["caution:reference_unread"]);
  assert.equal((await stockState(stock, { gapOf: async () => gap() })).report.reference_usd, 141);
});

test("Safe Swap's holder rules leave a real Stock Token alone, and hold for its copy", () => {
  const reports = (address, name) => ({
    holders: { status: 200, body: { token: { address, name, symbol: "NVDA", holders: 30 }, summary: { largestWalletPercent: 33, top10WalletsPercent: 60, linkedGroupsPercent: 20, snipersStillHoldPercent: 20, unknownContractsPercent: 50 } } },
    dev: { status: 404, body: { error: "creator_not_found" } },
    risk: { status: 200, body: { risk: { level: "low", score: 0, flags: [] }, launch: { launchedAt: null } } },
  });
  assert.deepEqual(assessToken(reports(REAL, "NVIDIA"), Date.now(), stocks).flags, []);
  const copy = assessToken(reports(COPY, "NVIDIA Robinhood Token"), Date.now(), stocks).flags;
  assert.equal(copy[0].code, "stock_copy");
  assert.equal(verdictOf(copy), "block");
  assert.ok(codes(assessToken(reports(REAL, "NVIDIA"), Date.now()).flags).includes("block:whale"), "without the list, the usual rules");
});
