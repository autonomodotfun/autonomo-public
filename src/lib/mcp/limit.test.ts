// The hosted MCP server's rate limit, against an in-memory database (PGlite) with every migration applied. No network.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { schema, type DB } from "@/db";
import { MCP_PER_MINUTE, mcpOverLimit } from "./limit";

// getDb() hands out whatever sits here: an in-memory database for this file, never ./.pglite or DATABASE_URL.
const db = drizzle(new PGlite(), { schema }) as unknown as DB;
(globalThis as unknown as { __db?: Promise<DB> }).__db = migrate(db as never, { migrationsFolder: "drizzle" }).then(() => db);

const from = (ip: string) => new Headers({ "x-forwarded-for": ip });
const NOW = Date.parse("2026-12-20T12:00:30Z");

test("each address gets 60 requests a minute, then a new minute starts over", async () => {
  for (let i = 0; i < MCP_PER_MINUTE; i++) assert.equal(await mcpOverLimit(from("203.0.113.1"), NOW), false);
  assert.equal(await mcpOverLimit(from("203.0.113.1"), NOW), true);
  assert.equal(await mcpOverLimit(from("203.0.113.2"), NOW), false, "another address isn't affected");
  assert.equal(await mcpOverLimit(from("203.0.113.1"), NOW + 60_000), false);
});
