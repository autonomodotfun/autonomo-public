import assert from "node:assert/strict";
import { test } from "node:test";
import { questionForApp } from "./ask-in-app";

const [A, B] = [`0x${"a".repeat(40)}`, `0x${"b".repeat(40)}`];
const TX = `0x${"c".repeat(64)}`;

test("a question is given as it is, and a follow-up with the address it is about", () => {
  assert.equal(questionForApp(["What launched today?"], 0), "Use Autonomo: What launched today?");
  assert.equal(questionForApp([`Is ${A} safe?`], 0), `Use Autonomo: Is ${A} safe?`);
  assert.equal(questionForApp([`Is ${A} safe?`, "who holds it?"], 1), `Use Autonomo, about ${A}: who holds it?`);
  assert.equal(questionForApp([`Is ${A} safe?`, `and ${B}?`, "who holds it?"], 2), `Use Autonomo, about ${B}: who holds it?`, "the last one");
  assert.equal(questionForApp([`Explain ${TX}`, "and why?"], 1), "Use Autonomo: and why?", "a transaction isn't an address");
  assert.equal(questionForApp(["What launched today?", "and yesterday?"], 1), "Use Autonomo: and yesterday?");
});
