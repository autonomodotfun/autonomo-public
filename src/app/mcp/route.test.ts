// The /mcp route itself: batches count toward the rate limit as the calls in them, and a batch that is too long or a
// body that isn't JSON is refused before any tool runs; a browser's GET goes to the guide. In-memory database (PGlite),
// no network: only tools/list.
import assert from "node:assert/strict";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { schema, type DB } from "@/db";
import { GET, POST } from "./route";
import { blankPg } from "../../../scripts/test-pg.mjs";

const db = drizzle(blankPg(), { schema }) as unknown as DB;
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

test("a header that isn't an agent key gets told so, and the header is never repeated", async () => {
  const env = { HOSTED_MCP_ALLOWANCE: "on", AGENT_ALLOWANCE_ADDRESS: "0xe57658D156d488A48bd7eB79018c80D33a92F1eC", AGENT_ALLOWANCE_OPERATOR_KEY: `0x${"1".repeat(64)}`, AGENT_ALLOWANCE_CALL_SECRET: "s".repeat(40) };
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  const realFetch = globalThis.fetch;
  Object.assign(process.env, env);
  const list402 = { x402Version: 2, resource: { url: "https://autonomo.test/x/token-risk" }, accepts: [{ scheme: "exact", network: "eip155:4663", asset: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", amount: "20000", payTo: `0x${"9".repeat(40)}`, maxTimeoutSeconds: 60 }] };
  globalThis.fetch = (async () => new Response("{}", { status: 402, headers: { "payment-required": Buffer.from(JSON.stringify(list402)).toString("base64") } })) as typeof fetch;
  const call = async (authorization?: string) => {
    const res = await POST(
      new Request("https://autonomo.test/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "x-forwarded-for": "198.51.100.9", ...(authorization === undefined ? {} : { authorization }) },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "token_risk", arguments: { token: `0x${"c".repeat(40)}` } } }),
      }),
    );
    return res.text();
  };
  try {
    assert.match(await call(), /spending limit at https:\/\/autonomo\.test\/mcp\/allowance/);
    const cut = `Bearer 0x${"a".repeat(40)}.${"7".repeat(63)}`;
    const answer = await call(cut);
    assert.match(answer, /isn't an Autonomo agent key/);
    assert.equal(answer.includes("7".repeat(20)), false, "the header isn't repeated");
    process.env.HOSTED_MCP_ALLOWANCE = "off";
    assert.equal(/agent key/.test(await call(cut)), false, "keys off: the header is ignored, as before");
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});
