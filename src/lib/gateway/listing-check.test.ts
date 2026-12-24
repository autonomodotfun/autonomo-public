import assert from "node:assert/strict";
import { test } from "node:test";
import { afterTest } from "./listing-check";

const answer = (status: number) => ({ ok: true as const, status, ms: 184, contentType: "application/json", preview: "{}" });

test("an API that answers can be listed", () => {
  assert.deepEqual(afterTest(answer(200), false), { next: "ready", text: "Your API answered in 184 ms" });
  assert.equal(afterTest(answer(204), true).next, "ready");
});

test("a 4xx that isn't a refusal can be listed too, and says which answer it was", () => {
  for (const status of [400, 404, 405, 422, 429]) {
    const after = afterTest(answer(status), false);
    assert.equal(after.next, "ready");
    assert.equal(after.unsure, true);
    assert.match(after.text, new RegExp(String(status)));
  }
});

test("a refused call asks for the key, and says so when the key given was refused", () => {
  for (const status of [401, 403]) {
    assert.equal(afterTest(answer(status), false).next, "key");
    assert.doesNotMatch(afterTest(answer(status), false).text, /this key/);
    assert.match(afterTest(answer(status), true).text, /didn't take this key/);
  }
});

test("an API that fails or can't be reached has to be fixed first", () => {
  assert.equal(afterTest(answer(500), false).next, "fix");
  assert.equal(afterTest(answer(503), true).next, "fix");
  assert.deepEqual(afterTest({ ok: false, error: "Your API couldn't be reached." }, false), { next: "fix", text: "Your API couldn't be reached." });
});
