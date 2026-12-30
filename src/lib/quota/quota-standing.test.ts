// Run: npx tsx --conditions=react-server --import ./scripts/test-setup.mjs --test src/lib/quota/quota-standing.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { standing } from "@/lib/quota/quota-standing";

test("Autonomo's own wallets have no free calls, however their address is written, and nothing is read for them", async (t) => {
  const reads = t.mock.method(globalThis, "fetch", async () => assert.fail("the chain was read"));
  const before = process.env.ARENA_TEAM_WALLETS;
  t.after(() => (before === undefined ? delete process.env.ARENA_TEAM_WALLETS : (process.env.ARENA_TEAM_WALLETS = before)));
  const team = "0x00000000000000000000000000000000000000aa";
  process.env.ARENA_TEAM_WALLETS = team;
  for (const w of [team, `0x${team.slice(2).toUpperCase()}`]) {
    const s = await standing(w);
    assert.deepEqual([s.ok, !s.ok && s.status, !s.ok && s.error], [false, 403, "team_wallet"]);
  }
  assert.equal(reads.mock.callCount(), 0);
});
