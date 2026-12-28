// The limits that keep a flood from doing work for each request (flood-limits.ts). No network, no database.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isTooBusy, minuteBudget, nameCheck, TooBusy } from "./flood-limits";

const START = Date.parse("2026-12-28T12:00:00Z");

test("a budget holds for its minute and starts over with the next", () => {
  let now = START;
  const b = minuteBudget(2, () => now);
  assert.deepEqual([b.take(), b.spent(), b.take(), b.spent(), b.take()], [true, false, true, true, false]);
  now += 60_000;
  assert.equal(b.spent(), false);
  assert.equal(b.take(), true);
});

test("a name that can't be one is refused at once, and the list isn't read for it", async () => {
  let reads = 0;
  const names = nameCheck(async () => (reads++, []));
  for (const bad of ["", "Token-Report", "a b", "../x", "x%00", "-a", "é", "a".repeat(101)]) assert.equal(await names.mayExist(bad), false, bad);
  assert.equal(await names.mayExist("token-report"), true);
  assert.equal(reads, 0);
});

test("a flood of made-up names is checked against the list, read once; real names still pass", async () => {
  let now = START;
  let reads = 0;
  const all = ["token-report"];
  const names = nameCheck(async () => (reads++, [...all]), { free: 3, listMs: 30_000, now: () => now });
  let lookups = 0;
  for (let i = 0; i < 1000; i++) {
    if (!(await names.mayExist(`made-up-${i}`))) continue;
    lookups++;
    names.missed();
  }
  assert.equal(lookups, 3);
  assert.equal(reads, 1);
  assert.equal(await names.mayExist("token-report"), true);

  // Listed during the flood: found once the list is read again.
  all.push("brand-new");
  assert.equal(await names.mayExist("brand-new"), false);
  now += 30_000;
  assert.equal(await names.mayExist("brand-new"), true);
  // The next minute asks for each name again, as in ordinary times.
  now += 30_000;
  assert.equal(await names.mayExist("listed-a-second-ago"), true);
});

test("a list that can't be read refuses nobody", async () => {
  const names = nameCheck(async () => Promise.reject(new Error("down")), { free: 0, now: () => START });
  assert.equal(await names.mayExist("token-report"), true);
});

test("TooBusy is recognised", () => {
  assert.equal(isTooBusy(new TooBusy("searches")), true);
  assert.equal(isTooBusy(new Error("searches")), false);
});
