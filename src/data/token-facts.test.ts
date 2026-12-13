import assert from "node:assert/strict";
import test from "node:test";
import { CREATOR_BURNS, CREATOR_TO_PRIZES, DEV_TO_VESTING, FOMO_BUYS, LAUNCH_BUY, TEAM_BUYBACKS, sumEth, sumTokens } from "./token-facts";

const isTx = (tx: string) => /^0x[0-9a-f]{64}$/.test(tx);

test("the creator wallet burned all of its launch buy but one million", () => {
  assert.equal(CREATOR_BURNS.length, 8);
  assert.equal(sumTokens(CREATOR_BURNS), 10_415_793.81);
  assert.equal(sumTokens([LAUNCH_BUY]) - sumTokens(CREATOR_BURNS), 1_000_000);
});

test("the fomo team account bought about 0.5% of the supply in five buys", () => {
  assert.equal(FOMO_BUYS.length, 5);
  assert.equal(sumTokens(FOMO_BUYS), 5_109_917.76);
});

test("the first buyback: four buys for 0.762847 ETH, 10,000,999 of them sent to the vesting contract", () => {
  const first = TEAM_BUYBACKS.find((b) => b.id === "first-buyback")!;
  assert.equal(first.buys.length, 4);
  assert.equal(sumTokens(first.buys), 10_044_517.33);
  assert.equal(sumEth(first.buys), 0.762847);
  assert.equal(sumTokens(DEV_TO_VESTING), 10_000_999);
});

test("the second buyback: one buy of 10,023,364.29 for 1.587929 ETH, 10,000,000 of them sent to the Arena prize wallet", () => {
  const second = TEAM_BUYBACKS.find((b) => b.id === "second-buyback")!;
  assert.equal(sumTokens(second.buys), 10_023_364.29);
  assert.equal(sumEth(second.buys), 1.587929);
  assert.equal(sumTokens(CREATOR_TO_PRIZES), 10_000_000);
});

test("buybacks are newest first, and every row has a full transaction hash in time order", () => {
  const firstAt = TEAM_BUYBACKS.map((b) => b.buys[0].at);
  assert.deepEqual(firstAt, [...firstAt].sort().reverse());
  const moves = [LAUNCH_BUY, ...CREATOR_BURNS, ...FOMO_BUYS, ...DEV_TO_VESTING, ...CREATOR_TO_PRIZES, ...TEAM_BUYBACKS.flatMap((b) => b.buys)];
  for (const m of moves) assert.ok(isTx(m.tx), m.tx);
  for (const list of [CREATOR_BURNS, FOMO_BUYS, DEV_TO_VESTING, ...TEAM_BUYBACKS.map((b) => b.buys)]) {
    const at = list.map((m) => m.at);
    assert.deepEqual(at, [...at].sort());
  }
});
