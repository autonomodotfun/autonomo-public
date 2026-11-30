// What the free uptime check sends to an API's own server.
// Run: npx tsx --conditions=react-server --test src/lib/gateway/gateway.test.ts

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { encryptSecret, uptimeHeaders } from "@/lib/gateway/gateway";

beforeEach(() => {
  // A made-up value for the test, at least the 32 characters the app asks for.
  process.env.GATEWAY_SECRET_KEY = "test-only-key-for-the-uptime-check-0123456789";
});

test("the uptime check carries the API's saved key, as a paid call does", () => {
  const headers = uptimeHeaders({ upstreamAuthHeader: "x-api-key", upstreamAuthSecret: encryptSecret("the-key") });
  assert.deepEqual(headers, { "user-agent": "autonomo-uptime/1", "x-api-key": "the-key" });
});

test("an API with no saved key is checked without one", () => {
  assert.deepEqual(uptimeHeaders({ upstreamAuthHeader: null, upstreamAuthSecret: null }), { "user-agent": "autonomo-uptime/1" });
  assert.deepEqual(uptimeHeaders({ upstreamAuthHeader: "x-api-key", upstreamAuthSecret: null }), { "user-agent": "autonomo-uptime/1" });
});

test("a key that can't be read is left out, and the check still goes", () => {
  const sealed = encryptSecret("the-key");
  process.env.GATEWAY_SECRET_KEY = "another-test-only-key-of-enough-length-98765";
  assert.deepEqual(uptimeHeaders({ upstreamAuthHeader: "x-api-key", upstreamAuthSecret: sealed }), { "user-agent": "autonomo-uptime/1" });
  assert.deepEqual(uptimeHeaders({ upstreamAuthHeader: "x-api-key", upstreamAuthSecret: "not-a-sealed-value" }), { "user-agent": "autonomo-uptime/1" });
});

test("without the app's secret key set, no saved key is sent", () => {
  const sealed = encryptSecret("the-key");
  delete process.env.GATEWAY_SECRET_KEY;
  assert.deepEqual(uptimeHeaders({ upstreamAuthHeader: "x-api-key", upstreamAuthSecret: sealed }), { "user-agent": "autonomo-uptime/1" });
});
