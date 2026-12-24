// The numbers the daily burn run carries over, on the app's local database (PGlite, real migrations). No chain.
// Run: npx tsx --conditions=react-server --test src/lib/payments/burn-state.test.ts

import assert from "node:assert/strict";
import { before, test } from "node:test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { getDb, schema } from "@/db";
import { burnStateOf, deleteGatewayKeepingBaseTotal, hasBasePayments, paidOnBase, setBurnState } from "@/lib/payments/burn-state";
import { blankPg } from "../../../scripts/test-pg.mjs";

const { gateways, gatewayCalls } = schema;
let n = 0;

before(async () => {
  // getDb() hands out whatever sits here: an in-memory database for this file, never ./.pglite or DATABASE_URL.
  (globalThis as unknown as { __db?: unknown }).__db = Promise.resolve(drizzle(blankPg(), { schema }));
  await migrate((await getDb()) as never, { migrationsFolder: "drizzle" });
});

/** An API with some paid calls. Each call is [rail, amount in the token's smallest unit, settled]. */
async function apiWith(calls: [rail: string, amount: string, settled: boolean][]) {
  const db = await getDb();
  const slug = `api-${++n}`;
  const [g] = await db.insert(gateways).values({ slug, owner: "0x00000000000000000000000000000000000000a1", name: slug, upstreamUrl: "https://api.example", priceUsd: "0.01" }).returning();
  if (calls.length > 0) {
    await db.insert(gatewayCalls).values(
      calls.map(([rail, amount, settled]) => ({ gatewayId: g.id, method: "GET", path: "/", status: settled ? 200 : 502, latencyMs: 100, rail, amount, settled, payer: "0x00000000000000000000000000000000000000b2" })),
    );
  }
  return g;
}

test("the Base total counts settled Base payments only", async () => {
  await apiWith([
    ["usdc_base", "10000", true],
    ["usdc_base", "25000", true],
    ["usdc_base", "99999", false], // the API failed it, so nobody was charged
    ["usdg", "70000", true], // paid on Robinhood Chain
    ["autonomo", "5000000000000000000", true],
  ]);
  assert.equal(await paidOnBase(), 35_000n);
});

test("deleting an API keeps its Base payments in the total, so the mirror burn doesn't see its records drop", async () => {
  const before = await paidOnBase();
  const doomed = await apiWith([
    ["usdc_base", "40000", true],
    ["usdc_base", "60000", true],
    ["usdc_base", "12345", false],
    ["usdg", "70000", true],
  ]);
  assert.equal(await paidOnBase(), before + 100_000n);
  assert.equal(await hasBasePayments(doomed.id), true);

  await deleteGatewayKeepingBaseTotal(doomed.id);

  const db = await getDb();
  assert.equal((await db.select().from(gateways).where(eq(gateways.id, doomed.id))).length, 0, "the API is gone");
  assert.equal((await db.select().from(gatewayCalls).where(eq(gatewayCalls.gatewayId, doomed.id))).length, 0, "and its call rows with it");
  assert.equal(await burnStateOf("base_paid_removed"), 100_000n, "only what settled on Base was carried over");
  assert.equal(await paidOnBase(), before + 100_000n, "the total is where it was");
});

test("a second deleted API adds to what was carried, and payments made afterwards still count on top", async () => {
  const before = await paidOnBase();
  const second = await apiWith([["usdc_base", "7000", true]]);
  await deleteGatewayKeepingBaseTotal(second.id);
  assert.equal(await burnStateOf("base_paid_removed"), 107_000n);
  await apiWith([["usdc_base", "3000", true]]);
  assert.equal(await paidOnBase(), before + 10_000n);
});

test("an API with no Base payments is deleted without carrying anything", async () => {
  const carried = await burnStateOf("base_paid_removed");
  const plain = await apiWith([["usdg", "70000", true]]);
  const empty = await apiWith([]);
  assert.equal(await hasBasePayments(plain.id), false);
  await deleteGatewayKeepingBaseTotal(plain.id);
  await deleteGatewayKeepingBaseTotal(empty.id);
  assert.equal(await burnStateOf("base_paid_removed"), carried);
  const db = await getDb();
  assert.equal((await db.select().from(gateways).where(eq(gateways.id, plain.id))).length, 0);
});

test("the place the receipts were read up to is kept, replaced by a later one, and missing until first saved", async () => {
  assert.equal(await burnStateOf("receipts_scanned_to"), null);
  await setBurnState("receipts_scanned_to", 126_000_000n);
  assert.equal(await burnStateOf("receipts_scanned_to"), 126_000_000n);
  await setBurnState("receipts_scanned_to", 126_830_000n);
  assert.equal(await burnStateOf("receipts_scanned_to"), 126_830_000n);
});
