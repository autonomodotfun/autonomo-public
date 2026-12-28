// The hosted MCP server's rate limit and allowance mode's per-key lock, against an in-memory database (PGlite) with
// every migration applied. No network.
import assert from "node:assert/strict";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { schema, type DB } from "@/db";
import { allowanceDeps } from "./allowance-chain";
import { MCP_KEYED_PER_ADDRESS, MCP_PER_MINUTE, mcpOverLimit, noteKnownKey } from "./limit";
import { blankPg } from "../../../scripts/test-pg.mjs";

// getDb() hands out whatever sits here: an in-memory database for this file, never ./.pglite or DATABASE_URL.
const db = drizzle(blankPg(), { schema }) as unknown as DB;
(globalThis as unknown as { __db?: Promise<DB> }).__db = migrate(db as never, { migrationsFolder: "drizzle" }).then(() => db);

const from = (ip: string) => new Headers({ "x-forwarded-for": ip });
const NOW = Date.parse("2026-12-20T12:00:30Z");

async function overAfter(n: number, call: () => Promise<boolean>) {
  let over = false;
  for (let i = 0; i < n; i++) over = await call();
  return over;
}

test("each address gets 60 requests a minute, then a new minute starts over", async () => {
  assert.equal(await overAfter(MCP_PER_MINUTE, () => mcpOverLimit(from("203.0.113.1"), NOW)), false);
  assert.equal(await mcpOverLimit(from("203.0.113.1"), NOW), true);
  assert.equal(await mcpOverLimit(from("203.0.113.2"), NOW), false, "another address isn't affected");
  assert.equal(await mcpOverLimit(from("203.0.113.1"), NOW + 60_000), false);
});

test("with an agent key: 60 a minute per key, many keys can share one address, made-up keys can't flood", async () => {
  const ip = from("198.51.100.7");
  assert.equal(await overAfter(MCP_PER_MINUTE, () => mcpOverLimit(ip, NOW, "0xkey1")), false);
  assert.equal(await mcpOverLimit(ip, NOW, "0xkey1"), true);
  assert.equal(await mcpOverLimit(ip, NOW, "0xkey2"), false, "a provider's address carries other developers' keys");
  // Every request with a new key, from one address: stopped at the per-address cap for keyed requests.
  let i = 0;
  const stoppedAt = await (async () => {
    for (; i < MCP_KEYED_PER_ADDRESS + 5; i++) if (await mcpOverLimit(ip, NOW, `0xmade-up-${i}`)) return i;
    return null;
  })();
  assert.equal(stoppedAt, MCP_KEYED_PER_ADDRESS - 62, "62 keyed requests were already counted on this address");
  // A key known to open a real allowance isn't held back by made-up keys from the same address, only by its own limit.
  noteKnownKey("0xreal", NOW);
  assert.equal(await mcpOverLimit(ip, NOW, "0xreal"), false);
  assert.equal(await overAfter(MCP_PER_MINUTE - 1, () => mcpOverLimit(ip, NOW, "0xreal")), false);
  assert.equal(await mcpOverLimit(ip, NOW, "0xreal"), true);
});

test("a batch counts as the calls in it", async () => {
  const ip = from("192.0.2.44");
  assert.equal(await mcpOverLimit(ip, NOW, undefined, 50), false);
  assert.equal(await mcpOverLimit(ip, NOW, undefined, 10), false, "60 so far: at the limit, not past it");
  assert.equal(await mcpOverLimit(ip, NOW, undefined, 1), true);
  assert.equal(await mcpOverLimit(from("192.0.2.45"), NOW, undefined, 61), true, "one batch can't pass the limit alone");
});

test("an address past its limit is refused without another write, and only for that minute", async () => {
  const ip = from("203.0.113.77");
  await overAfter(MCP_PER_MINUTE + 1, () => mcpOverLimit(ip, NOW));
  const written = async () => (await db.select().from(schema.routerHits)).find((r) => r.key === "mcp:203.0.113.77")?.n;
  const before = await written();
  assert.equal(await overAfter(20, () => mcpOverLimit(ip, NOW)), true);
  assert.equal(await written(), before);
  assert.equal(await mcpOverLimit(ip, NOW + 60_000), false);
});

test("while the database can't be reached: 60 a minute per address all the same, and nothing with a key", async () => {
  const holder = globalThis as unknown as { __db?: Promise<DB> };
  const real = holder.__db;
  const quiet = console.error;
  console.error = () => {};
  holder.__db = Promise.reject(new Error("down"));
  holder.__db.catch(() => {});
  try {
    const ip = from("203.0.113.88");
    assert.equal(await overAfter(MCP_PER_MINUTE, () => mcpOverLimit(ip, NOW)), false);
    assert.equal(await mcpOverLimit(ip, NOW), true);
    assert.equal(await mcpOverLimit(from("203.0.113.89"), NOW), false, "another address isn't affected");
    assert.equal(await mcpOverLimit(ip, NOW, "0xkey-while-down"), true);
  } finally {
    holder.__db = real;
    console.error = quiet;
  }
});

test("the per-wallet lock: one holder at a time, released by its holder, taken over once it has ended", async () => {
  const { state } = allowanceDeps();
  const now = new Date(NOW);
  const until = new Date(NOW + 90_000);
  assert.equal(await state.acquire("mcp_allowance_lock:0xa", until, now), true);
  assert.equal(await state.acquire("mcp_allowance_lock:0xa", new Date(NOW + 95_000), new Date(NOW + 5_000)), false);
  assert.equal(await state.acquire("mcp_allowance_lock:0xb", until, now), true, "another wallet has its own lock");
  // A release with the wrong end time (someone else's lock) leaves it.
  await state.release("mcp_allowance_lock:0xa", new Date(NOW + 1));
  assert.equal(await state.acquire("mcp_allowance_lock:0xa", until, now), false);
  await state.release("mcp_allowance_lock:0xa", until);
  assert.equal(await state.acquire("mcp_allowance_lock:0xa", until, now), true);
  // A call that died never released it: after its end, the next call takes it over.
  assert.equal(await state.acquire("mcp_allowance_lock:0xa", new Date(NOW + 200_000), new Date(NOW + 91_000)), true);
});

test("a wallet's owed charge: set, read and removed", async () => {
  const { state } = allowanceDeps();
  assert.equal(await state.get("mcp_allowance_owed:0xa"), null);
  await state.set("mcp_allowance_owed:0xa", '{"amount":"30000"}');
  assert.equal(await state.get("mcp_allowance_owed:0xa"), '{"amount":"30000"}');
  await state.remove("mcp_allowance_owed:0xa");
  assert.equal(await state.get("mcp_allowance_owed:0xa"), null);
});
