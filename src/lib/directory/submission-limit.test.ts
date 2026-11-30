// The listing form's daily ceiling, on the app's local database (PGlite, real migrations).
// Run: npx tsx --conditions=react-server --test src/lib/directory/submission-limit.test.ts

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { before, test } from "node:test";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/pglite/migrator";
import { getDb, schema } from "@/db";
import { submissionsOpen } from "@/lib/directory/submission-limit";

const row = (i: number) => ({ name: `Project ${i}`, description: "A project that takes x402 payments.", category: "service" as const, website: "https://example.com" });

before(async () => {
  const migrations = resolve("drizzle");
  process.chdir(mkdtempSync(join(tmpdir(), "submission-limit-test-")));
  await migrate((await getDb()) as never, { migrationsFolder: migrations });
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
