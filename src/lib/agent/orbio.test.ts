import assert from "node:assert/strict";
import { test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { ORBIO_GATEWAY, orbioClient, orbioErrorCode, orbioModel } from "./orbio";

test("our model names map to Orbio's ids", () => {
  assert.equal(orbioModel("claude-opus-5-5"), "anthropic/claude-opus-5.5");
  assert.equal(orbioModel("claude-haiku-5-5"), "anthropic/claude-haiku-5.5");
  assert.equal(orbioModel("claude-sonnet-5-5"), "anthropic/claude-sonnet-5.5");
  assert.equal(orbioModel("anthropic/claude-sonnet-5.5"), "anthropic/claude-sonnet-5.5");
});

test("the Orbio client sends its token as Bearer, never our Anthropic key", async () => {
  const before = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = "sk-ant-should-not-leave";
  try {
    const client = orbioClient("sk-orbio-test", 5_000);
    assert.equal(client.baseURL, ORBIO_GATEWAY);
    assert.equal(client.apiKey, null);
    assert.equal(client.authToken, "sk-orbio-test");
  } finally {
    if (before === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = before;
  }
});

test("Orbio's refusal code is read from its error body", () => {
  const e = Anthropic.APIError.generate(402, { error: { message: "empty", type: "insufficient_quota", code: "insufficient_quota" } }, "empty", new Headers());
  assert.equal(orbioErrorCode(e), "insufficient_quota");
  assert.equal(orbioErrorCode(new Error("x")), null);
});
