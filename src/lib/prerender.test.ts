// Reads while the site is being built: none can use up a page's time, and one a page can't do without gets a fallback
// and a retry. A running site waits for its reads and keeps throwing.
// Run: npx tsx --conditions=react-server --test src/lib/prerender.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { limitedAtBuild, orFallbackAtBuild } from "@/lib/prerender";

const BUILD = "phase-production-build";
const NOT_BUILDING = ["phase-production-server", "phase-development-server", undefined];
const after = <T>(ms: number, end: () => T) => new Promise<T>((resolve, reject) => setTimeout(() => { try { resolve(end()); } catch (e) { reject(e); } }, ms));
const never = () => new Promise<number>(() => {});
const fails = async (): Promise<number> => {
  throw new Error("HTTP request failed. Status: 429");
};

test("a read that works is returned as it is, and nothing is retried", async () => {
  let retried = 0;
  const retry = async () => void retried++;
  assert.equal(await orFallbackAtBuild(async () => 7, "unread", "a read", { phase: BUILD, retry }), 7);
  assert.equal(await orFallbackAtBuild(async () => null, "unread", "a read", { phase: BUILD, retry }), null);
  assert.equal(retried, 0);
});

test("while the site is built, a failed read gives the fallback and asks for a rebuild soon", async () => {
  let retried = 0;
  const said: unknown[][] = [];
  const error = console.error;
  console.error = (...a: unknown[]) => void said.push(a);
  try {
    assert.equal(await orFallbackAtBuild(fails, "unread", "bond settings", { phase: BUILD, retry: async () => void retried++ }), "unread");
  } finally {
    console.error = error;
  }
  assert.equal(retried, 1);
  assert.match(String(said[0]?.[0]), /bond settings failed during the build/);
});

test("on a running site or in development the error is thrown, so the page that is there stays", async () => {
  for (const phase of NOT_BUILDING) {
    let retried = 0;
    await assert.rejects(orFallbackAtBuild(fails, "unread", "a read", { phase, retry: async () => void retried++ }), /429/);
    assert.equal(retried, 0, String(phase));
  }
});

test("while the site is built, a read that doesn't answer in time counts as failed", async () => {
  await assert.rejects(limitedAtBuild(never, { phase: BUILD, ms: 20 }), /no answer in 0\.02 seconds/);
});

test("a read that answers in time is returned, or fails with its own error, and leaves no timer behind", async () => {
  const timers = () => process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;
  const before = timers();
  assert.equal(await limitedAtBuild(async () => 7, { phase: BUILD, ms: 60_000 }), 7);
  await assert.rejects(limitedAtBuild(fails, { phase: BUILD, ms: 60_000 }), /429/);
  assert.equal(timers(), before);
});

test("a read that fails after its time was up is no longer an error", async () => {
  // An error nobody waits for any more would fail this test.
  await assert.rejects(limitedAtBuild(() => after(30, () => { throw new Error("too late"); }), { phase: BUILD, ms: 10 }), /no answer/);
  await after(40, () => {});
});

test("on a running site or in development a read gets the time it needs", async () => {
  for (const phase of NOT_BUILDING) assert.equal(await limitedAtBuild(() => after(30, () => 7), { phase, ms: 5 }), 7, String(phase));
});

test("a read a page can't do without gets its fallback when it doesn't answer", async (t) => {
  t.mock.method(console, "error", () => {});
  let retried = 0;
  assert.equal(await orFallbackAtBuild(never, "unread", "bond settings", { phase: BUILD, retry: async () => void retried++, ms: 20 }), "unread");
  assert.equal(retried, 1);
});
