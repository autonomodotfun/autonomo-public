// Who may run the review checks, and what they answer. The database is the app's local one (PGlite, real migrations).
// Run: npx tsx --conditions=react-server --test src/app/admin/check/route.test.ts

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { migrate } from "drizzle-orm/pglite/migrator";
import { NextRequest } from "next/server";
import { getDb, schema } from "@/db";
import type { CheckLine } from "@/lib/admin/review";
import { GET } from "./route";

const realFetch = globalThis.fetch;
const password = process.env.ADMIN_PASSWORD;
before(async () => {
  const migrations = resolve("drizzle");
  process.chdir(mkdtempSync(join(tmpdir(), "admin-check-test-")));
  process.env.ADMIN_PASSWORD = "for-this-test";
  // No network: nothing answers.
  globalThis.fetch = async () => {
    throw new Error("no network in this test");
  };
  await migrate((await getDb()) as never, { migrationsFolder: migrations });
});
after(() => {
  globalThis.fetch = realFetch;
  if (password === undefined) delete process.env.ADMIN_PASSWORD;
  else process.env.ADMIN_PASSWORD = password;
});

const signedIn = { authorization: `Basic ${btoa("admin:for-this-test")}`, "x-autonomo-admin": "1" };
const ask = (query: string, headers: Record<string, string> = signedIn) => GET(new NextRequest(`http://localhost:3000/admin/check?${query}`, { headers }));

test("without the password nothing is checked", async () => {
  const { authorization, ...rest } = signedIn;
  assert.ok(authorization);
  assert.equal((await ask("kind=api&id=1", rest)).status, 401);
  assert.equal((await ask("kind=api&id=1", { ...rest, authorization: `Basic ${btoa("admin:wrong")}` })).status, 401);
});

test("a page elsewhere can't make a signed-in browser run the checks", async () => {
  assert.equal((await ask("kind=api&id=1", { authorization: signedIn.authorization })).status, 400);
});

test("only something that's there, and waiting, is checked", async () => {
  for (const query of ["kind=api&id=999", "kind=submission&id=999", "kind=payout&id=999", "kind=other&id=1", "kind=api&id=-1", "kind=api&id=1.5", "kind=api&id=x", "kind=api", ""]) {
    assert.equal((await ask(query)).status, 404, query);
  }
  const db = await getDb();
  const [decided] = await db
    .insert(schema.submissions)
    .values({ name: "Decided", description: "Already decided on.", category: "service", website: "https://decided.example", status: "approved" })
    .returning();
  assert.equal((await ask(`kind=submission&id=${decided.id}`)).status, 404);
});

test("every check of a submission answers, one JSON line each, also when its site can't be reached", async () => {
  const db = await getDb();
  const [s] = await db
    .insert(schema.submissions)
    .values({ name: "Waiting", description: "A site about x402 payments and the tools around them.", category: "service", website: "https://waiting.example" })
    .returning();
  const res = await ask(`kind=submission&id=${s.id}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  const lines = (await res.text()).trim().split("\n").map((l) => JSON.parse(l) as CheckLine);
  assert.deepEqual(lines.flatMap((l) => ("check" in l ? [l.check.id] : [])).sort(), ["duplicate", "endpoint", "text", "website"]);
  const facts = lines.find((l) => "facts" in l);
  assert.ok(facts && "facts" in facts && facts.facts.read === null);
  assert.ok(!lines.some((l) => "draft" in l), "no draft is made unless it's asked for");
});
