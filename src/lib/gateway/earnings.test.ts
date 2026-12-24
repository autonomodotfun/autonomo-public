// The dashboard's numbers: the totals, a line per API, and the query behind them. The database here is a real Postgres
// running in memory (PGlite) with every migration applied, so the SQL is the SQL production runs. No network.
// Run: npx tsx --conditions=react-server --test src/lib/gateway/earnings.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { schema, type DB } from "@/db";
import { addUp, apiLine, byNeed, NO_EARNINGS, type ApiEarnings, type Sum } from "@/lib/gateway/earnings";
import { ownerEarnings } from "@/lib/gateway/gateway";
import { fmtDollars, fmtTokens } from "@/lib/gateway/gateway-format";
import { blankPg } from "../../../scripts/test-pg.mjs";

const sum = (over: Partial<Sum> = {}): Sum => ({ usd: "0", tokens: "0", paid: 0, ...over });
const earned = (over: Partial<ApiEarnings> = {}): ApiEarnings => ({ ...NO_EARNINGS, ...over });
const api = (over: Partial<Parameters<typeof apiLine>[0]> = {}) => ({ slug: "a", status: "active", listing: "listed", ...over });

test("sums add up exactly, beyond what a float holds", () => {
  const big = "123456789012345678901234";
  assert.deepEqual(addUp([sum({ usd: "1", tokens: big, paid: 2 }), sum({ usd: "2", tokens: "1", paid: 3 })]), { usd: "3", tokens: "123456789012345678901235", paid: 5 });
  assert.deepEqual(addUp([]), sum());
});

test("dollars read as people write them, and a small amount never reads as nothing", () => {
  const shown = { "0": "$0", "1": "$0.000001", "9500": "$0.0095", "86400": "$0.086", "99600": "$0.10", "300000": "$0.30", "4010000": "$4.01", "1234567890": "$1,234.57", "1172839530000": "$1,172,840" };
  for (const [atomic, text] of Object.entries(shown)) assert.equal(fmtDollars(atomic), text);
});

test("tokens are whole ones, rounded down, and a fraction only under one", () => {
  const shown = { "0": "0", "4545999999999999999999": "4,545", "1000000000000000000": "1", "47500000000000000": "0.0475" };
  for (const [atomic, text] of Object.entries(shown)) assert.equal(fmtTokens(atomic), text);
});

test("a paused API is grey whatever its calls, and a failing one is red only when failures are half its attempts", () => {
  assert.equal(apiLine(api({ status: "paused" }), earned({ failed: 9, attempts: 9 })).tone, "grey");
  assert.equal(apiLine(api(), earned({ failed: 3, attempts: 6, week: sum({ paid: 3 }) })).tone, "red");
  assert.equal(apiLine(api(), earned({ failed: 3, attempts: 7, week: sum({ paid: 4 }) })).tone, "green");
  assert.equal(apiLine(api(), earned({ failed: 2, attempts: 2 })).tone, "orange");
});

test("the words say what the light means", () => {
  const says = (e: Partial<ApiEarnings>, over = {}) => apiLine(api(over), earned(e)).says;
  assert.equal(says({ week: sum({ paid: 1 }), all: sum({ paid: 1 }) }), "1 paid call this week");
  assert.equal(says({ week: sum({ paid: 1234 }), all: sum({ paid: 5000 }) }), "1,234 paid calls this week");
  assert.equal(says({ all: sum({ paid: 5 }) }), "No paid calls this week");
  assert.equal(says({}), "No paid calls yet");
  assert.equal(says({ failed: 6, attempts: 9 }), "6 of 9 calls failed this week");
  assert.equal(says({}, { status: "paused" }), "Paused");
  assert.equal(says({}, { listing: "pending" }), "No paid calls yet · waiting for review");
});

test("one thing to do: a failing API first, then the directory, then a first paid call", () => {
  const paid = { week: sum({ paid: 1 }), all: sum({ paid: 1 }) };
  const ask = (e: Partial<ApiEarnings>, over = {}) => apiLine(api(over), earned(e)).ask;
  assert.deepEqual(ask({ failed: 3, attempts: 3 }, { listing: "unlisted" }), { label: "Check it", href: "/dashboard/a" });
  assert.deepEqual(ask(paid, { listing: "rejected" }), { label: "See why it wasn't listed", href: "/dashboard/a" });
  assert.deepEqual(ask({}, { listing: "unlisted" }), { label: "Show it in the directory", href: "/dashboard/a" });
  assert.deepEqual(ask({}), { label: "See what an agent sees", href: "/dashboard/a#try" });
  assert.equal(ask(paid), null);
});

test("a paused API asks for nothing, and one waiting for review waits", () => {
  assert.equal(apiLine(api({ status: "paused", listing: "unlisted" }), earned()).ask, null);
  assert.equal(apiLine(api({ listing: "pending" }), earned()).ask, null);
});

test("failing first, then the most dollars, then the most calls, then the quiet, then the paused", () => {
  const row = (name: string, tone: "green" | "orange" | "red" | "grey", week: Partial<Sum> = {}) => ({ name, tone, week: sum(week) });
  const rows = [
    row("paused", "grey"),
    row("quiet", "orange"),
    row("tokens, 9 calls", "green", { tokens: "5", paid: 9 }),
    row("$2", "green", { usd: "2000000", paid: 1 }),
    row("tokens, 12 calls", "green", { tokens: "5", paid: 12 }),
    row("$30", "green", { usd: "30000000", paid: 1 }),
    row("failing", "red"),
  ];
  assert.deepEqual(rows.sort(byNeed).map((r) => r.name), ["failing", "$30", "$2", "tokens, 12 calls", "tokens, 9 calls", "quiet", "paused"]);
});

test("today and the week are UTC days, counted the same way for the money, the calls and the failures", async () => {
  const db = drizzle(blankPg(), { schema }) as unknown as DB;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  const owner = `0x${"a".repeat(40)}`;
  const own = (slug: string, by: string) =>
    db.insert(schema.gateways).values({ owner: by, name: slug, slug, description: "", upstreamUrl: "https://api.example.com", priceUsd: "0.01" }).returning({ id: schema.gateways.id });
  const [[busy], [idle], [other]] = [await own("busy", owner), await own("idle", owner), await own("other", `0x${"b".repeat(40)}`)];

  const midnight = new Date().setUTCHours(0, 0, 0, 0);
  const day = 86_400_000;
  const call = (gatewayId: number, at: number, over: Partial<typeof schema.gatewayCalls.$inferInsert> = {}) =>
    db.insert(schema.gatewayCalls).values({ gatewayId, method: "GET", path: "/", status: 200, latencyMs: 5, rail: "usdg", asset: "usdg", amount: "10000", burnBps: 500, settled: true, createdAt: new Date(at), ...over });
  await call(busy.id, midnight); // today, on its first instant
  await call(busy.id, midnight - 1); // yesterday, on its last
  await call(busy.id, midnight - 6 * day, { rail: "usdc_base" }); // the week's first instant
  await call(busy.id, midnight - 6 * day - 1); // just before the week, though less than 7 days ago
  await call(busy.id, midnight - 3 * day, { rail: "autonomo", amount: "2000000000000000000001" });
  await call(busy.id, midnight, { status: 502, settled: false, rail: null, asset: null, amount: null, burnBps: 0 });
  await call(busy.id, midnight - 6 * day - 1, { status: 502, settled: false });
  await call(busy.id, midnight, { status: 402, settled: false });
  await call(other.id, midnight);

  const got = await ownerEarnings(db, owner);
  assert.deepEqual([...got.keys()], [busy.id]);
  assert.equal(got.get(idle.id), undefined);
  assert.deepEqual(got.get(busy.id), {
    today: { usd: "9500", tokens: "0", paid: 1 },
    // Dollars on both chains, and the token's share rounded as the splitter contract rounds it.
    week: { usd: "28500", tokens: "1900000000000000000001", paid: 4 },
    all: { usd: "38000", tokens: "1900000000000000000001", paid: 5 },
    // The refused call (402) isn't an attempt, and the failure from before the week isn't counted in it.
    attempts: 5,
    failed: 1,
  });
});
