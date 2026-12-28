import assert from "node:assert/strict";
import { test } from "node:test";
import { stuckOn } from "./page-change";

const home = "https://autonomo.fun/";
const token = "https://autonomo.fun/token";
const base = { from: home, to: token, at: token, placeholder: false, typed: false };

test("a page that arrived is left alone", () => {
  assert.equal(stuckOn(base), null);
});

test("a placeholder that stays is loaded again, at the address it stands for", () => {
  assert.equal(stuckOn({ ...base, placeholder: true }), token);
  assert.equal(stuckOn({ ...base, placeholder: true, at: home }), token);
  // Something typed in the header or the footer doesn't make the placeholder worth keeping.
  assert.equal(stuckOn({ ...base, placeholder: true, typed: true }), token);
});

test("a click that did nothing goes to the page it asked for", () => {
  assert.equal(stuckOn({ ...base, at: home }), token);
});

test("a link that led somewhere else, or to a part of this page, is over", () => {
  assert.equal(stuckOn({ ...base, to: `${home}dashboard/new`, at: `${home}dashboard` }), null);
  assert.equal(stuckOn({ ...base, to: `${home}#apis`, at: home }), null);
  assert.equal(stuckOn({ ...base, to: home, at: home }), null);
});

test("what someone typed on the page they are still on is kept", () => {
  assert.equal(stuckOn({ ...base, at: home, typed: true }), null);
});
