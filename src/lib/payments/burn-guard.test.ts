import assert from "node:assert/strict";
import { test } from "node:test";
import {
  blacklistedProblem, floatProblem, frozenProblem, keeperGasProblem, MAX_DEPLOYS_PER_RUN, MIRROR_FLOAT_CAP_USDG, mirrorTotalProblem, planFlushes,
  unreachedProblem, waitingProblem, WEEK_OF_RUNS_GAS,
} from "./burn-guard";

const USDG = 1_000_000n;

test("the mirror runs when our records are level with or ahead of the pot", () => {
  assert.equal(mirrorTotalProblem(0n, 0n), null);
  assert.equal(mirrorTotalProblem(50n * USDG, 50n * USDG), null);
  assert.equal(mirrorTotalProblem(51n * USDG, 50n * USDG), null);
});

test("the mirror stops when the pot's total is above our records, by any amount", () => {
  const stolen = mirrorTotalProblem(50n * USDG, 10n ** 30n);
  assert.match(stolen ?? "", /^Mirror burn stopped/);
  assert.match(stolen ?? "", /Nothing was sent/);
  assert.match(stolen ?? "", /above our records \(50\)/);
  // One atomic unit is enough: rows removed from the records look the same as a total the app never gave.
  assert.notEqual(mirrorTotalProblem(50n * USDG - 1n, 50n * USDG), null);
});

test("the float may sit at its cap, and anything above it is named with the excess", () => {
  assert.equal(MIRROR_FLOAT_CAP_USDG, 100n * USDG);
  assert.equal(floatProblem(0n), null);
  assert.equal(floatProblem(2_052_995n), null);
  assert.equal(floatProblem(100n * USDG), null);
  const over = floatProblem(250n * USDG + 500_000n);
  assert.match(over ?? "", /holds 250\.5 USDG/);
  assert.match(over ?? "", /Withdraw 150\.5 USDG to the owner/);
});

test("a freeze or a blacklist is reported with the address, and silence otherwise", () => {
  assert.equal(frozenProblem(false, "0xabc"), null);
  assert.equal(blacklistedProblem(false, "0xdef"), null);
  assert.match(frozenProblem(true, "0xabc") ?? "", /frozen the BuybackBurner \(0xabc\)/);
  assert.match(blacklistedProblem(true, "0xdef") ?? "", /blacklisted the Base reserve Safe \(0xdef\)/);
});

// ---------------------------------------------------------------- who is flushed, and the keeper's gas (Kann issue 9)

const holding = (name: string, deployed: boolean, usdg: bigint, autonomo = 0n) => ({ name, deployed, usdg, autonomo });

test("a splitter that exists is always flushed; new ones are deployed a few per run, the fullest first", () => {
  const socks = Array.from({ length: 8 }, (_, i) => holding(`sock${i}`, false, 100_000n));
  const real = holding("new creator", false, 4n * USDG);
  const plan = planFlushes([...socks, holding("old1", true, 100_000n), real, holding("old2", true, 1n)]);
  assert.deepEqual(plan.now.slice(0, 2).map((c) => c.name), ["old1", "old2"]);
  assert.equal(plan.now.filter((c) => !c.deployed).length, MAX_DEPLOYS_PER_RUN);
  assert.equal(plan.now[2].name, "new creator", "the one holding the most is deployed first");
  assert.equal(plan.waiting.length, 8 + 1 - MAX_DEPLOYS_PER_RUN);
  assert.ok(plan.waiting.every((c) => c.name.startsWith("sock")));
});

test("with the same USDG, the one holding more of the token goes first, and an allowance of none deploys none", () => {
  const plan = planFlushes([holding("a", false, 0n, 100n), holding("b", false, 0n, 900n), holding("c", false, 0n, 500n)], 2);
  assert.deepEqual(plan.now.map((c) => c.name), ["b", "c"]);
  assert.deepEqual(plan.waiting.map((c) => c.name), ["a"]);
  assert.deepEqual(planFlushes([holding("a", false, 5n)], 0), { now: [], waiting: [holding("a", false, 5n)] });
  assert.deepEqual(planFlushes([]), { now: [], waiting: [] });
});

test("splitters left waiting, and payees the run didn't reach, are each said once in words", () => {
  assert.equal(waitingProblem(0, "Robinhood Chain"), null);
  assert.match(waitingProblem(1, "Base")!, /^1 new splitter is waiting to be deployed on Base/);
  assert.match(waitingProblem(12, "Robinhood Chain")!, /^12 new splitters are waiting .* deploys 5 at a time/);
  assert.equal(unreachedProblem(0), null);
  assert.match(unreachedProblem(3)!, /3 payees not checked/);
});

test("the keeper is flagged while it still holds less than a week of runs at today's gas price", () => {
  const KEEPER = "0x00000000000000000000000000000000000000ee";
  const gasPrice = 20_000_000n; // 0.02 gwei, about Robinhood Chain's
  const week = WEEK_OF_RUNS_GAS * gasPrice;
  assert.equal(keeperGasProblem(week, gasPrice, KEEPER, "Robinhood Chain"), null);
  assert.equal(keeperGasProblem(10n ** 18n, gasPrice, KEEPER, "Robinhood Chain"), null);
  const low = keeperGasProblem(week - 1n, gasPrice, KEEPER, "Base");
  assert.match(low!, /The burn keeper \(0x0+ee\) holds 0\.0009\d+ ETH on Base, less than a week/);
  assert.match(keeperGasProblem(0n, gasPrice, KEEPER, "Base")!, /holds 0 ETH/);
  // Dearer gas raises what a week costs, so the same balance can become too little.
  assert.notEqual(keeperGasProblem(week, gasPrice * 2n, KEEPER, "Base"), null);
});
