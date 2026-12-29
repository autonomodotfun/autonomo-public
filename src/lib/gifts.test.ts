import assert from "node:assert/strict";
import { test } from "node:test";
import { OPENS_AT } from "@/components/holiday/stage";
import { GIFT_HOUR, GIFT_TIMES, giftNow, giftsAt, giftSlugs, openGiftSlugs, type GiftApi } from "@/lib/gifts";

const slugs = ["one", "two", "three", "four", "five"];
const api = (slug: string): GiftApi => ({ slug, name: slug, line: "", price: "$0.01", tokens: null, usage: "", page: `/projects/${slug}`, example: null, official: true });
const at = (iso: string) => Date.parse(iso);

test("one gift opens at 3 pm UTC each day, from 24 to 28 December", () => {
  const states = (iso: string) => giftsAt(at(iso), api, slugs, "").gifts.map((g) => g.state);
  assert.deepEqual(states("2026-12-24T14:59:59Z"), ["locked", "locked", "locked", "locked", "locked"]);
  assert.deepEqual(states("2026-12-24T15:00:00Z"), ["open", "locked", "locked", "locked", "locked"]);
  assert.deepEqual(states("2026-12-26T14:59:59Z"), ["open", "open", "locked", "locked", "locked"]);
  assert.deepEqual(states("2026-12-26T15:00:00Z"), ["open", "open", "open", "locked", "locked"]);
  assert.deepEqual(states("2026-12-28T15:00:00Z"), ["open", "open", "open", "open", "open"]);
});

test("the time visitors read is the time the gifts open", () => {
  assert.equal(OPENS_AT, `${GIFT_HOUR - 12} pm UTC`);
});

test("a locked gift never says, or even looks up, what is inside", () => {
  const asked: string[] = [];
  const now = at("2026-12-25T16:00:00Z");
  const text = JSON.stringify(giftsAt(now, (s) => (asked.push(s), api(s)), slugs, ""));
  assert.deepEqual(asked, ["one", "two"]);
  for (const hidden of ["three", "four", "five"]) assert.ok(!text.includes(hidden));
  assert.deepEqual([...openGiftSlugs(now, slugs)], ["one", "two"]);
});

test("a gift whose API isn't set or listed yet is still being wrapped", () => {
  const now = at("2026-12-25T16:00:00Z");
  assert.equal(giftsAt(now, () => null, slugs, "").gifts[0].state, "wrapping");
  assert.equal(giftsAt(now, api, giftSlugs(""), "").gifts[1].state, "wrapping");
});

test("the gold gift lands on 30 December, ready to open once it has a note", () => {
  const gold = (iso: string, note: string) => giftsAt(at(iso), api, slugs, note).gold;
  assert.deepEqual(gold("2026-12-30T14:59:59Z", "hi"), { state: "hidden" });
  assert.deepEqual(gold("2026-12-30T15:00:00Z", ""), { state: "wrapping" });
  assert.deepEqual(gold("2026-12-30T15:00:00Z", "hi"), { state: "open", note: "hi" });
  assert.deepEqual(giftsAt(at("2026-12-30T15:00:00Z"), api, slugs, "hi", { href: "/page", text: "Go" }).gold, { state: "open", note: "hi", link: { href: "/page", text: "Go" } });
  assert.deepEqual(giftsAt(at("2026-12-30T14:59:59Z"), api, slugs, "hi", { href: "/page", text: "Go" }).gold, { state: "hidden" });
});

test("slugs are read in order, with gaps kept, and the preview time never counts in production", () => {
  assert.deepEqual(giftSlugs(" One, ,three"), ["one", "", "three", "", ""]);
  assert.equal(giftNow("2026-12-26T16:00:00Z", false), GIFT_TIMES[2] + 3600_000);
  assert.ok(Math.abs(giftNow("2030-01-01T00:00:00Z", true) - Date.now()) < 5000);
});
