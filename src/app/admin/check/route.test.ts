// Who may run the review checks, and what they answer. The database is the app's local one (PGlite, real migrations).
// Run: npx tsx --conditions=react-server --test src/app/admin/check/route.test.ts

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { NextRequest } from "next/server";
import { getDb, schema } from "@/db";
import type { BatchLine } from "@/lib/admin/review";
import { POST } from "./route";
import { blankPg } from "../../../../scripts/test-pg.mjs";

const realFetch = globalThis.fetch;
const password = process.env.ADMIN_PASSWORD;
before(async () => {
  // getDb() hands out whatever sits here: an in-memory database for this file, never ./.pglite or DATABASE_URL.
  (globalThis as unknown as { __db?: unknown }).__db = Promise.resolve(drizzle(blankPg(), { schema }));
  process.env.ADMIN_PASSWORD = "for-this-test";
  // No network: nothing answers.
  globalThis.fetch = async () => {
    throw new Error("no network in this test");
  };
  await migrate((await getDb()) as never, { migrationsFolder: "drizzle" });
});
after(() => {
  globalThis.fetch = realFetch;
  if (password === undefined) delete process.env.ADMIN_PASSWORD;
  else process.env.ADMIN_PASSWORD = password;
});

const signedIn = { authorization: `Basic ${btoa("admin:for-this-test")}`, "x-autonomo-admin": "1" };
const ask = (body: unknown, headers: Record<string, string> = signedIn) =>
  POST(new NextRequest("http://localhost:3000/admin/check", { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }));
const linesOf = async (res: Response) => (await res.text()).trim().split("\n").map((l) => JSON.parse(l) as BatchLine);
const one = { items: [{ kind: "api", id: 1 }] };

test("without the password nothing is checked", async () => {
  const { authorization, ...rest } = signedIn;
  assert.ok(authorization);
  assert.equal((await ask(one, rest)).status, 401);
  assert.equal((await ask(one, { ...rest, authorization: `Basic ${btoa("admin:wrong")}` })).status, 401);
});

test("a page elsewhere can't make a signed-in browser run the checks", async () => {
  assert.equal((await ask(one, { authorization: signedIn.authorization })).status, 400);
});

test("a body that names nothing to check is refused", async () => {
  const bad = ["", "not json", "null", {}, { items: [] }, { items: "api" }, { items: [null] }];
  for (const body of bad) assert.equal((await ask(body)).status, 400, JSON.stringify(body));
  for (const item of [{ kind: "other", id: 1 }, { kind: "api", id: -1 }, { kind: "api", id: 1.5 }, { kind: "api", id: "1" }, { kind: "api", id: 2 ** 40 }, { kind: "api" }]) {
    assert.equal((await ask({ items: [...one.items, item] })).status, 400, JSON.stringify(item));
  }
  assert.equal((await ask({ items: Array.from({ length: 41 }, (_, i) => ({ kind: "api", id: i + 1 })) })).status, 400);
});

test("what isn't there, or isn't waiting any more, is said to be gone", async () => {
  const db = await getDb();
  const [decided] = await db
    .insert(schema.submissions)
    .values({ name: "Decided", description: "Already decided on.", category: "service", website: "https://decided.example", status: "approved" })
    .returning();
  const items = [{ kind: "api", id: 999 }, { kind: "payout", id: 999 }, { kind: "submission", id: decided.id }];
  const lines = await linesOf(await ask({ items }));
  assert.deepEqual(
    lines.sort((a, b) => a.key.localeCompare(b.key)),
    [{ key: "api-999", done: true, gone: true }, { key: "payout-999", done: true, gone: true }, { key: `submission-${decided.id}`, done: true, gone: true }],
  );
});

test("one request checks several, each with all its checks, also when their sites can't be reached", async () => {
  const db = await getDb();
  const made = await db
    .insert(schema.submissions)
    .values(Array.from({ length: 9 }, (_, i) => ({ name: `Waiting ${i}`, description: "A site about x402 payments and the tools around them.", category: "service" as const, website: `https://waiting${i}.example` })))
    .returning();
  const res = await ask({ items: made.map((s) => ({ kind: "submission", id: s.id })) });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  const lines = await linesOf(res);
  for (const s of made) {
    const own = lines.filter((l) => l.key === `submission-${s.id}`);
    assert.deepEqual(own.flatMap((l) => ("check" in l ? [l.check.id] : [])).sort(), ["duplicate", "endpoint", "text", "website"]);
    const facts = own.find((l) => "facts" in l);
    assert.ok(facts && "facts" in facts && facts.facts.read === null);
    assert.ok(!own.some((l) => "draft" in l), "no draft is made unless it's asked for");
    assert.deepEqual(own.at(-1), { key: `submission-${s.id}`, done: true }, "the last line says there's nothing more");
  }
});

// The firewall allows 30 requests a minute per address under /admin. On Dec 3, 2026 a page that loaded its menu ahead
// and checked each thing in a request of its own used them up in 12 seconds.
test("nothing under /admin is loaded ahead", () => {
  const dir = new URL("..", import.meta.url).pathname;
  const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".tsx"));
  assert.ok(files.length > 10);
  for (const file of files) {
    const text = readFileSync(join(dir, file), "utf8");
    if (file !== "link.tsx") assert.doesNotMatch(text, /import (?:\w+|\w+, \{[^}]*\}) from "next\/link"/, `${file} should use ./link`);
    for (const form of text.match(/<Form\b[^>]*>/g) ?? []) assert.match(form, /prefetch=\{false\}/, file);
  }
  assert.match(readFileSync(join(dir, "link.tsx"), "utf8"), /prefetch=\{false\}/);
});
