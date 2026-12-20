// What the free uptime check sends to an API's own server.
// Run: npx tsx --conditions=react-server --test src/lib/gateway/gateway.test.ts

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { encryptSecret, upstreamTimeoutMs, uptimeHeaders } from "@/lib/gateway/gateway";
import { OFFICIAL_OWNER } from "@/lib/directory/track-record";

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

test("only the official Insider Check and Kestrel wait longer for their upstream; every other API keeps 25 seconds", () => {
  const creator = "0x00000000000000000000000000000000000000c1";
  const treasury = "0xb98bc88b879ef457f8f59a3459ade38b1f1f43b9";
  assert.equal(upstreamTimeoutMs({ owner: OFFICIAL_OWNER, slug: "insider-check", payTo: null }), 55_000);
  assert.equal(upstreamTimeoutMs({ owner: OFFICIAL_OWNER, slug: "holders-bundles", payTo: null }), 25_000);
  // A creator's API under the same slug gets no more than any other.
  assert.equal(upstreamTimeoutMs({ owner: creator, slug: "insider-check", payTo: null }), 25_000);
  // Kestrel is known by its paid address and the wallet it pays, whoever signs in for it.
  assert.equal(upstreamTimeoutMs({ owner: creator, slug: "kestrel", payTo: treasury }), 50_000);
  assert.equal(upstreamTimeoutMs({ owner: treasury, slug: "kestrel", payTo: null }), 50_000);
  assert.equal(upstreamTimeoutMs({ owner: creator, slug: "kestrel", payTo: null }), 25_000);
  assert.equal(upstreamTimeoutMs({ owner: creator, slug: "kestrel", payTo: creator }), 25_000);
  assert.equal(upstreamTimeoutMs({ owner: creator, slug: "other-api", payTo: treasury }), 25_000);
  assert.equal(upstreamTimeoutMs({ owner: OFFICIAL_OWNER, slug: "kestrel", payTo: treasury }), 25_000);
});
