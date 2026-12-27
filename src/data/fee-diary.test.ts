import assert from "node:assert/strict";
import test from "node:test";
import { DIARY, FEE_USES, ONGOING, automaticBuybacks } from "./fee-diary";
import { FOMO_BUYS, LAUNCH_BUY, TEAM_BUYBACKS, sumTokens } from "./token-facts";

test("the cards and the lines under the diary end the same way", () => {
  assert.equal(FEE_USES.at(-1)!.id, "team");
  assert.equal(ONGOING.at(-1)!.use, "team");
});

test("every use has at least one line, so no card opens an empty list", () => {
  const seen = new Set([...DIARY, ...ONGOING].map((l) => l.use));
  for (const u of FEE_USES) assert.ok(seen.has(u.id), u.id);
});

test("the diary is newest first, on real days", () => {
  const days = DIARY.map((l) => l.day!);
  assert.deepEqual(days, [...days].sort().reverse());
  for (const d of days) assert.equal(new Date(`${d}T00:00Z`).toISOString().slice(0, 10), d);
});

test("links go to a page of this site, a section of this page, the explorer or an audit report", () => {
  for (const l of [...DIARY, ...ONGOING, automaticBuybacks(2)]) {
    for (const link of [l.link, ...(l.links ?? [])]) if (link) assert.match(link.href, /^(\/|#|https:\/\/kannaudits\.com\/audits\/|https:\/\/[^/]+\/tx\/0x[0-9a-f]{64}$)/);
  }
});

test("the buybacks paid calls make are never passed off as paid by the 2%", () => {
  assert.match(automaticBuybacks(23).text, /23 times .* The calls pay for these, not the 2%\./);
  assert.match(automaticBuybacks(1).text, /1 time since/);
});

test("the buybacks card's share of the supply matches the buys the diary lists", () => {
  const buys = [...TEAM_BUYBACKS.flatMap((b) => b.buys), ...FOMO_BUYS];
  assert.equal(`${((sumTokens(buys) / 1_000_000_000) * 100).toFixed(1)}% of the supply`, FEE_USES.find((u) => u.id === "buybacks")!.fact);
  const linked = DIARY.filter((l) => l.use === "buybacks").flatMap((l) => [l.link, ...(l.links ?? [])]).map((k) => k?.href.split("/tx/")[1]);
  for (const b of buys) assert.ok(linked.includes(b.tx), b.tx);
});

test("the launch buy is listed, and its line says the 2% didn't pay for it", () => {
  const line = DIARY.find((l) => l.use === "buybacks" && l.links?.some((k) => k.href.endsWith(LAUNCH_BUY.tx)));
  assert.match(line!.text, /1\.1% of the supply .* the 2% didn't pay for it\.$/);
  assert.equal((LAUNCH_BUY.tokens / 10_000_000).toFixed(1), "1.1");
});
