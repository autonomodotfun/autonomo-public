import assert from "node:assert/strict";
import test from "node:test";
import { addUp, ago, apiLight, lastDays, nextStep, type DashboardApi, type Light } from "./earnings";

const NOW = Date.parse("2026-12-06T10:00:00Z");
const week = { status: "active", paid: 0, attempts: 0, failed: 0, lastPaidAt: null };

test("the last 30 days end today, oldest first, with zero rows for days nothing was paid", () => {
  const days = lastDays([{ day: "2026-12-05", usd: "9500", tokens: "0", paid: 1 }, { day: "2026-10-01", usd: "1", tokens: "0", paid: 1 }], NOW);
  assert.equal(days.length, 30);
  assert.equal(days[0].day, "2026-11-07");
  assert.equal(days[29].day, "2026-12-06");
  assert.deepEqual(days[28], { day: "2026-12-05", usd: "9500", tokens: "0", paid: 1 });
  assert.equal(days.filter((d) => d.paid).length, 1);
});

test("days add up exactly, beyond what a float holds", () => {
  const big = "123456789012345678901234";
  assert.deepEqual(addUp([{ day: "a", usd: "1", tokens: big, paid: 2 }, { day: "b", usd: "2", tokens: "1", paid: 3 }]), { usd: "3", tokens: "123456789012345678901235", paid: 5 });
});

test("a paused API is grey whatever its calls, and a failing one is red only when failures are half its attempts", () => {
  assert.equal(apiLight({ ...week, status: "paused", failed: 9, attempts: 9 }, NOW).tone, "grey");
  assert.equal(apiLight({ ...week, failed: 3, attempts: 6, paid: 3 }, NOW).tone, "red");
  assert.equal(apiLight({ ...week, failed: 3, attempts: 7, paid: 4 }, NOW).tone, "green");
  assert.equal(apiLight({ ...week, failed: 2, attempts: 2 }, NOW).tone, "orange");
});

test("an API is green with a paid call this week, quiet with an older one, waiting with none", () => {
  assert.deepEqual(apiLight({ ...week, paid: 1, attempts: 1 }, NOW), { tone: "green", label: "Earning", note: "1 paid call this week." });
  const quiet = apiLight({ ...week, lastPaidAt: new Date(NOW - 9 * 86_400_000) }, NOW);
  assert.equal(quiet.label, "Quiet");
  assert.match(quiet.note, /9 days ago/);
  assert.equal(apiLight(week, NOW).label, "Waiting");
});

test("ago rounds down and never says zero", () => {
  assert.equal(ago(30_000), "just now");
  assert.equal(ago(61_000), "1 minute ago");
  assert.equal(ago(2 * 3_600_000 + 59 * 60_000), "2 hours ago");
  assert.equal(ago(3 * 86_400_000), "3 days ago");
});

const light = (tone: Light["tone"]): Light => ({ tone, label: "", note: "Two failed." });
const api = (over: Partial<DashboardApi>): DashboardApi => ({ slug: "a", name: "A", listing: "listed", light: light("green"), everPaid: true, ...over });

test("the next step: a failing API first, then listing, then a first call, then a bond, then another API", () => {
  const off = { on: false, bonded: false };
  assert.equal(nextStep([api({ listing: "unlisted" }), api({ slug: "b", name: "B", light: light("red") })], off).href, "/dashboard/b");
  assert.equal(nextStep([api({ listing: "rejected" })], off).title, "See why A wasn't listed");
  assert.equal(nextStep([api({ everPaid: false }), api({ slug: "b", listing: "unlisted" })], off).label, "Ask to be listed");
  assert.equal(nextStep([api({ everPaid: false })], off).href, "/dashboard/a#try");
  assert.equal(nextStep([api({})], { on: true, bonded: false }).href, "#bond");
  assert.equal(nextStep([api({})], { on: true, bonded: true }).href, "/dashboard/new");
  assert.equal(nextStep([api({})], off).href, "/dashboard/new");
});

test("a paused API is never the next step, and a pending listing waits", () => {
  assert.equal(nextStep([api({ listing: "unlisted", everPaid: false, light: light("grey") })], { on: false, bonded: false }).href, "/dashboard/new");
  assert.equal(nextStep([api({ listing: "pending" })], { on: false, bonded: false }).href, "/dashboard/new");
});
