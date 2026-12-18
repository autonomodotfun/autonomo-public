// The /mcp route itself: batches count toward the rate limit as the calls in them, and a batch that is too long or a
// body that isn't JSON is refused before any tool runs; a browser's GET goes to the guide. In-memory database (PGlite),
// no network: only tools/list.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { schema, type DB } from "@/db";
import { GET, POST } from "./route";

const db = drizzle(new PGlite(), { schema }) as unknown as DB;
(globalThis as unknown as { __db?: Promise<DB> }).__db = migrate(db as never, { migrationsFolder: "drizzle" }).then(() => db);

const list = (id: number) => ({ jsonrpc: "2.0", id, method: "tools/list" });
const post = (body: string, ip: string) =>
  POST(
    new Request("https://autonomo.test/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "x-forwarded-for": ip },
      body,
    }),
  );

test("one message and a short batch are answered", async () => {
  const one = await post(JSON.stringify(list(1)), "198.51.100.1");
  assert.equal(one.status, 200);
  assert.equal((await one.json()).result.tools.length, 9);
  const batch = await post(JSON.stringify([list(1), list(2), list(3)]), "198.51.100.1");
  assert.equal(batch.status, 200);
  assert.equal((await batch.json()).length, 3);
});

test("a browser that opens /mcp is sent to the guide; an MCP client's GET is still refused", async () => {
  const page = GET(new Request("https://autonomo.test/mcp", { headers: { accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" } }));
  assert.equal(page.status, 307);
  assert.equal(page.headers.get("location"), "/docs/mcp-hosted");
  for (const accept of ["text/event-stream", "application/json, text/event-stream", "*/*"]) {
    const res = GET(new Request("https://autonomo.test/mcp", { headers: { accept } }));
    assert.equal(res.status, 405);
    assert.match((await res.json()).error.message, /POST only/);
  }
});

test("a batch of more than 10 is refused, and so is a body that isn't JSON", async () => {
  const long = await post(JSON.stringify(Array.from({ length: 11 }, (_, i) => list(i))), "198.51.100.2");
  assert.equal(long.status, 400);
  assert.match((await long.json()).error.message, /At most 10/);
  const bad = await post("{not json", "198.51.100.2");
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error.code, -32700);
});

test("each message in a batch counts: six batches of 10 reach the limit of 60, the next request is refused", async () => {
  const ten = JSON.stringify(Array.from({ length: 10 }, (_, i) => list(i)));
  for (let i = 0; i < 6; i++) assert.equal((await post(ten, "198.51.100.3")).status, 200, `batch ${i + 1}`);
  const next = await post(JSON.stringify(list(1)), "198.51.100.3");
  assert.equal(next.status, 429);
  assert.equal(next.headers.get("retry-after"), "60");
});
