// What the dashboard's row says about a creator's bond.
// Run: npx tsx --conditions=react-server --test src/app/dashboard/bond-words.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { bondWords } from "./bond-words";

const NOW = Date.parse("2026-12-22T12:00:00Z") / 1000;
const DAY = 86_400;
const none = { amount: "0", pendingWithdraw: "0", withdrawReadyAt: 0, bonded: false, hiddenUntil: null, openSlashId: 0 };
const bonded = { ...none, amount: "500", bonded: true };
type Given = Parameters<typeof bondWords>[0];
/** Three APIs paid at `mine`, unless said otherwise. `hidden` holds the day the badge comes back for the first ones. */
const words = ({ mine = none, hidden = [], n = 3, ...over }: Partial<Given> & { hidden?: number[]; n?: number }) =>
  bondWords({ mine, earlier: [], apis: Array.from({ length: n }, (_, i) => ({ bonded: mine.bonded, hiddenUntil: hidden[i] ?? null })), now: NOW, ...over });

test("no bond, enough, and not enough", () => {
  assert.deepEqual(words({}), { badge: false, words: "None yet", warn: false });
  assert.deepEqual(words({ mine: bonded }), { badge: true, words: "", warn: false });
  assert.equal(words({ mine: { ...none, amount: "400" } }).words, "Not enough locked");
});

test("a slash that can still run comes before everything, on an earlier wallet too", () => {
  const open = { badge: false, words: "A slash is open", warn: true };
  assert.deepEqual(words({ mine: { ...bonded, openSlashId: 4 } }), open);
  assert.deepEqual(words({ mine: bonded, earlier: [{ ...none, amount: "9", openSlashId: 4 }] }), open);
});

test("a slash that ran hides the badge, on every API or on the ones that carry it", () => {
  assert.equal(words({ mine: { ...none, amount: "400", hiddenUntil: NOW + 13 * DAY } }).words, "Badge hidden until Jan 4");
  assert.deepEqual(words({ mine: bonded, hidden: [NOW + 13 * DAY] }), { badge: true, words: "on 2 of 3 APIs", warn: false });
  assert.deepEqual(words({ mine: bonded, n: 2, hidden: [NOW + 20 * DAY, NOW + 13 * DAY] }), { badge: false, words: "Badge hidden until Jan 4", warn: false });
});

test("APIs that pay different wallets: the badge counts for the ones whose own wallet is bonded", () => {
  const apis = [false, true, true].map((b) => ({ bonded: b, hiddenUntil: null }));
  assert.deepEqual(words({ mine: none, apis }), { badge: true, words: "on 2 of 3 APIs", warn: false });
  assert.deepEqual(words({ mine: bonded, apis: [{ bonded: true, hiddenUntil: NOW + 13 * DAY }, { bonded: false, hiddenUntil: null }] }).words, "Badge hidden until Jan 4");
});

test("money on its way out, from this wallet or an earlier one", () => {
  const leaving = { ...none, amount: "400", pendingWithdraw: "400" };
  assert.equal(words({ mine: { ...leaving, withdrawReadyAt: NOW + 13 * DAY } }).words, "Withdrawal ready Jan 4");
  assert.equal(words({ mine: { ...leaving, withdrawReadyAt: NOW - 1 } }).words, "Withdrawal ready");
  assert.equal(words({ earlier: [{ ...leaving, withdrawReadyAt: NOW - 1 }] }).words, "Withdrawal ready");
  assert.equal(words({ earlier: [{ ...none, amount: "400" }] }).words, "On an earlier wallet");
});
