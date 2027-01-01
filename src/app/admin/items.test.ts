// What the review inbox is given to show. The database is the app's local one (PGlite, real migrations).
// Run: npx tsx --conditions=react-server --test src/app/admin/items.test.ts

import assert from "node:assert/strict";
import { before, test } from "node:test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { getDb, schema } from "@/db";
import { waitingItems } from "./items";
import { blankPg } from "../../../scripts/test-pg.mjs";

before(async () => {
  // getDb() hands out whatever sits here: an in-memory database for this file, never ./.pglite or DATABASE_URL.
  (globalThis as unknown as { __db?: unknown }).__db = Promise.resolve(drizzle(blankPg(), { schema }));
  await migrate((await getDb()) as never, { migrationsFolder: "drizzle" });
});

const START = Date.UTC(2027, 0, 1);
/** Sends in numbers `from` to `to`, a minute apart, the last one first so that their ids don't give the order away. */
async function send(from: number, to: number) {
  const rows = Array.from({ length: to - from + 1 }, (_, i) => to - i).map((n) => ({
    name: `Project ${n}`,
    description: "Sent in for a test.",
    category: "service" as const,
    website: `https://p${n}.example`,
    createdAt: new Date(START + n * 60_000),
  }));
  await (await getDb()).insert(schema.submissions).values(rows);
}
const names = async () => {
  const { items, hidden } = await waitingItems();
  return { got: items.map((i) => Number(i.name.split(" ")[1])), hidden };
};
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

test("all of them are there, the longest waiting first, until there are too many", async () => {
  await send(1, 99);
  assert.deepEqual(await names(), { got: range(1, 99), hidden: 0 });
  await send(100, 100);
  assert.deepEqual(await names(), { got: range(1, 100), hidden: 0 });
  await send(101, 200);
  assert.deepEqual(await names(), { got: range(1, 200), hidden: 0 });
});

test("behind a flood, the newest are there as well as the oldest, and the rest are counted", async () => {
  await send(201, 230);
  assert.deepEqual(await names(), { got: [...range(1, 100), ...range(131, 230)], hidden: 30 });
});

test("a decided one makes room for one that was left out", async () => {
  const db = await getDb();
  const { items } = await waitingItems();
  await db.update(schema.submissions).set({ status: "approved" }).where(eq(schema.submissions.id, items[0].id));
  assert.deepEqual(await names(), { got: [...range(2, 101), ...range(131, 230)], hidden: 29 });
});
