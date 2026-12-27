import assert from "node:assert/strict";
import { test } from "node:test";
import { dailyLimited, USDG_PICKS } from "./keys";
import { checkLimits, MAX_TOTAL } from "./limits";

// The limits as they are typed, on the Agent keys page and on /connect. What the contract takes: a cap per call no
// higher than the cap per day, and that no higher than the total (AgentKeys.sol, open).

const check = (over: Partial<Parameters<typeof checkLimits>[0]> = {}, one: "call" | "answer" = "answer") =>
  checkLimits({ total: "12", perCall: "0.5", daily: "", days: "30", ...over }, "usdg", MAX_TOTAL.usdg, one);

test("no daily limit unless one is typed: the contract gets a cap per day as high as the total", () => {
  for (const daily of ["", "  "]) {
    const c = check({ daily });
    assert.deepEqual([c.problem, c.limited, c.totalCap, c.dailyCap], [null, false, 12_000_000n, 12_000_000n]);
    assert.equal(dailyLimited({ dailyCap: c.dailyCap!, totalCap: c.totalCap! }), false);
  }
});

test("a daily limit that is typed is kept", () => {
  const c = check({ daily: "3" });
  assert.deepEqual([c.problem, c.limited, c.dailyCap], [null, true, 3_000_000n]);
  assert.equal(dailyLimited({ dailyCap: c.dailyCap!, totalCap: c.totalCap! }), true);
});

test("every size to pick opens with no daily limit, in caps the contract takes", () => {
  for (const p of USDG_PICKS) {
    const c = check({ ...p, daily: "" });
    assert.equal(c.problem, null, p.name);
    assert.ok(c.perCallCap! <= c.dailyCap! && c.dailyCap === c.totalCap, p.name);
  }
});

test("a mistake shows by its own field, and an empty daily limit is never one", () => {
  assert.deepEqual(check({ daily: "0" }).errors, { daily: "Enter an amount, or leave it empty for no limit." });
  assert.deepEqual(check({ daily: "abc" }).errors, { daily: "Enter an amount, or leave it empty for no limit." });
  assert.deepEqual(check({ daily: "0.2" }).errors, { daily: "At least the cap per answer." });
  assert.deepEqual(check({ daily: "13" }).errors, { total: "At least the cap per day." });
  assert.deepEqual(check({ total: "0.3" }).errors, { total: "At least the cap per answer." });
  assert.deepEqual(check({ total: "0.3" }, "call").errors, { total: "At least the cap per call." });
  assert.deepEqual(check({ total: "" }).errors, { total: "Enter an amount, like 5 or 0.5." });
  assert.deepEqual(check({ total: "51" }).errors, { total: "At most 50 USDG for now." });
});
