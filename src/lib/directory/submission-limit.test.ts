// The listing form's daily ceiling, on the app's local database (PGlite, real migrations).
// Run: npx tsx --conditions=react-server --test src/lib/directory/submission-limit.test.ts

import assert from "node:assert/strict";
import { before, test } from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { getDb, schema } from "@/db";
import { submissionsOpen, takeVisitorSubmission } from "@/lib/directory/submission-limit";
import { blankPg } from "../../../scripts/test-pg.mjs";

const row = (i: number) => ({ name: `Project ${i}`, description: "A project that takes x402 payments.", category: "service" as const, website: "https://example.com" });

before(async () => {
  // getDb() hands out whatever sits here: an in-memory database for this file, never ./.pglite or DATABASE_URL.
  (globalThis as unknown as { __db?: unknown }).__db = Promise.resolve(drizzle(blankPg(), { schema }));
  await migrate((await getDb()) as never, { migrationsFolder: "drizzle" });
  process.env.SUBMISSIONS_DAILY = "3";
});

test("the form takes requests up to the day's ceiling, then stops, and opens again as the day moves on", async () => {
  const db = await getDb();
  const now = Date.now();
  // Yesterday's requests don't count.
  await db.insert(schema.submissions).values([row(0), row(1), row(2), row(3)].map((r) => ({ ...r, createdAt: new Date(now - 25 * 3600_000) })));

  for (let i = 0; i < 3; i++) {
    assert.equal(await submissionsOpen(now), true, `request ${i + 1}`);
    await db.insert(schema.submissions).values(row(10 + i));
  }
  assert.equal(await submissionsOpen(now), false);

  // Once the ceiling is reached it isn't counted again for a minute, even if the list is cleared meanwhile.
  await db.execute(sql`delete from submissions`);
  assert.equal(await submissionsOpen(now + 30_000), false);
  assert.equal(await submissionsOpen(now + 61_000), true);
});

test("one visitor gets a few requests a day, and that leaves everyone else's untouched", async () => {
  process.env.SESSION_SECRET = "test-only-secret-for-the-listing-form";
  process.env.SUBMISSIONS_VISITOR_DAILY = "2";
  const day = Date.UTC(2026, 10, 30, 12);

  assert.equal(await takeVisitorSubmission("203.0.113.7", day), true);
  assert.equal(await takeVisitorSubmission("203.0.113.7", day), true);
  assert.equal(await takeVisitorSubmission("203.0.113.7", day), false);
  assert.equal(await takeVisitorSubmission("203.0.113.7", day), false, "and it stays used up");

  assert.equal(await takeVisitorSubmission("203.0.113.8", day), true, "another visitor has their own");
  assert.equal(await takeVisitorSubmission("203.0.113.7", day + 24 * 3600_000), true, "and the next day starts again");

  // The address itself is never stored: the counter's key carries a keyed hash of it.
  const db = await getDb();
  const rows = await db.select().from(schema.agentLimits);
  assert.equal(rows.length, 3);
  for (const r of rows) assert.ok(r.key.startsWith("submit:") && !r.key.includes("203.0.113"), r.key);
});

test("without the secret that keys visitor ids, only the ceiling for everyone applies", async () => {
  delete process.env.SESSION_SECRET;
  process.env.SUBMISSIONS_VISITOR_DAILY = "1";
  const db = await getDb();
  const before = (await db.select().from(schema.agentLimits)).length;
  for (let i = 0; i < 3; i++) assert.equal(await takeVisitorSubmission("203.0.113.9"), true);
  assert.equal((await db.select().from(schema.agentLimits)).length, before, "and nothing is written");
});
