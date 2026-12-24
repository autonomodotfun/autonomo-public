// Who the daily burn run looks at (Kann audit, issue 9). The database here is a real Postgres running in memory
// (PGlite) with every migration applied, so the SQL is the SQL production runs. No network.

import assert from "node:assert/strict";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { schema, type DB } from "@/db";
import { everPaid, FLUSH_LOOKBACK_DAYS, flushTargets } from "./burn-targets";
import { blankPg } from "../../../scripts/test-pg.mjs";

const DAY = 86_400_000;
const wallet = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const CREATOR = wallet(0xc1);
const SAFE = wallet(0x5afe);
const QUIET = wallet(0xc2); // paid long ago, nothing since
const UNPAID = wallet(0xc3); // paid calls that never settled
const SOCK = wallet(0x50c); // launched an API, never had a paid call
const OLD_SAFE = wallet(0x01d);
const NEW_SAFE = wallet(0x2e3);
const MOVER = wallet(0xc4);
const SOCK_SAFE = wallet(0x50d);

let database: Promise<DB> | undefined;
function testDb() {
  database ??= (async () => {
    const db = drizzle(blankPg(), { schema }) as unknown as DB;
    await migrate(db as never, { migrationsFolder: "drizzle" });
    const { gateways, gatewayCalls, walletSwitches } = schema;
    const api = async (slug: string, owner: string, payTo: string | null = null) => {
      const [g] = await db.insert(gateways).values({ slug, owner, payTo, name: slug, upstreamUrl: "https://api.example", priceUsd: "0.005" }).returning({ id: gateways.id });
      return g.id;
    };
    const call = (gatewayId: number, settled: boolean, daysAgo: number) =>
      db.insert(gatewayCalls).values({ gatewayId, method: "GET", path: "/", status: 200, latencyMs: 1, settled, createdAt: new Date(Date.now() - daysAgo * DAY) });

    await call(await api("paid-yesterday", CREATOR, SAFE), true, 1);
    await call(await api("paid-long-ago", QUIET), true, 40);
    await call(await api("never-settled", UNPAID), false, 1);
    await api("sock", SOCK);
    // An API whose payout wallet moved last week; its last settled call was before that.
    await call(await api("moved", MOVER, NEW_SAFE), true, 20);
    await db.insert(walletSwitches).values({ fromOwner: OLD_SAFE, toOwner: NEW_SAFE, slugs: ["moved"], kind: "pay_to", createdAt: new Date(Date.now() - 2 * DAY) });
    // A wallet switch on an API nobody ever paid: setting a Safe is all it takes to make this row.
    await db.insert(walletSwitches).values({ fromOwner: SOCK, toOwner: SOCK_SAFE, slugs: ["sock"], kind: "pay_to_safe_signed", createdAt: new Date(Date.now() - 1 * DAY) });
    return db;
  })();
  return database;
}

const lower = (list: string[]) => list.map((a) => a.toLowerCase()).sort();

test("the daily run looks at wallets whose APIs had a settled paid call lately, and at both sides of a recent switch", async () => {
  const targets = lower(await flushTargets(await testDb()));
  assert.deepEqual(targets, lower([SAFE, OLD_SAFE, NEW_SAFE]));
});

test("an API that only exists, or whose paid calls never settled, is not a reason to look", async () => {
  const targets = lower(await flushTargets(await testDb()));
  for (const nobody of [SOCK, SOCK_SAFE, UNPAID]) assert.ok(!targets.includes(nobody));
  // The wallet that signs in isn't looked at when the API pays a Safe.
  assert.ok(!targets.includes(CREATOR));
});

test("a wallet paid before the window is left alone by the daily run, and comes back with a longer one", async () => {
  const db = await testDb();
  assert.ok(FLUSH_LOOKBACK_DAYS < 40);
  assert.ok(!lower(await flushTargets(db)).includes(QUIET));
  assert.ok(lower(await flushTargets(db, 60)).includes(QUIET));
  assert.deepEqual(lower(await flushTargets(db, 0)), []);
});

test("burn receipts are read for every wallet ever paid, and still for none that never was", async () => {
  const ever = lower(await everPaid(await testDb()));
  assert.deepEqual(ever, lower([SAFE, QUIET, OLD_SAFE, NEW_SAFE]));
});
