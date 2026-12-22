// A read a page can't do without: a build gets a fallback and a retry, a running site keeps throwing.
// Run: npx tsx --conditions=react-server --test src/lib/prerender.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { orFallbackAtBuild } from "@/lib/prerender";

const BUILD = "phase-production-build";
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
  for (const phase of ["phase-production-server", "phase-development-server", undefined]) {
    let retried = 0;
    await assert.rejects(orFallbackAtBuild(fails, "unread", "a read", { phase, retry: async () => void retried++ }), /429/);
    assert.equal(retried, 0, String(phase));
  }
});
