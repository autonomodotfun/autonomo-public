// Connecting an app over HTTP, as the app does it: discovery, registration, the 401 that shows the Connect button, the
// code, the tokens and the calls. In-memory database (PGlite); the chain and the gateway are a stand-in fetch.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { beforeEach, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { decodeFunctionData, encodeFunctionResult, keccak256, toHex, type Hex } from "viem";
import { schema, type DB } from "@/db";
import { ALLOWANCE_ABI } from "@/lib/mcp/allowance-rules";
import { addGrant, useCode } from "@/lib/connect/connect-store";
import { register } from "@/lib/connect/connect-rules";
import { freeGrantId } from "@/lib/connect/free-calls";
import { MCP_PER_MINUTE } from "@/lib/mcp/limit";
import * as resourceMeta from "../../.well-known/oauth-protected-resource/mcp/app/route";
import * as serverMeta from "../../.well-known/oauth-authorization-server/route";
import * as approveRoute from "../../oauth/approve/route";
import * as registerRoute from "../../oauth/register/route";
import * as revokeRoute from "../../oauth/revoke/route";
import * as tokenRoute from "../../oauth/token/route";
import { GET, POST } from "./route";

const db = drizzle(new PGlite(), { schema }) as unknown as DB;
(globalThis as unknown as { __db?: Promise<DB> }).__db = migrate(db as never, { migrationsFolder: "drizzle" }).then(() => db);

const ON = {
  CONNECT: "on",
  CONNECT_SECRET: "c".repeat(40),
  CONNECT_ISSUER: "https://autonomo.test",
  HOSTED_MCP_ALLOWANCE: "on",
  AGENT_ALLOWANCE_ADDRESS: "0xe57658D156d488A48bd7eB79018c80D33a92F1eC",
  AGENT_ALLOWANCE_OPERATOR_KEY: `0x${"1".repeat(64)}`,
  AGENT_ALLOWANCE_CALL_SECRET: "s".repeat(40),
};
const CLAUDE = "https://claude.ai/api/mcp/auth_callback";
const OWNER = `0x${"a".repeat(40)}` as Hex;
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
type Fields = { expiry: bigint; closed: boolean; spent: bigint };
let chain: Fields;
let down = false;
beforeEach(() => {
  Object.assign(process.env, ON);
  chain = { expiry: BigInt(Math.floor(Date.now() / 1000) + 86_400), closed: false, spent: 0n };
  down = false;
});

globalThis.fetch = (async (_url: string | URL, init?: RequestInit) => {
  if (down) throw new Error("no network");
  const asked = JSON.parse(String(init?.body ?? "{}")) as { id: number; method: string; params: [{ data: Hex }] };
  if (asked.method !== "eth_call") return new Response("{}", { status: 500 });
  const { functionName } = decodeFunctionData({ abi: ALLOWANCE_ABI, data: asked.params[0].data });
  if (functionName === "chargeable") return Response.json({ jsonrpc: "2.0", id: asked.id, result: encodeFunctionResult({ abi: ALLOWANCE_ABI, functionName, result: 100_000n }) });
  assert.equal(functionName, "allowanceOf", "only the key is read in these tests");
  const result = encodeFunctionResult({
    abi: ALLOWANCE_ABI,
    functionName: "allowanceOf",
    result: { owner: OWNER, token: USDG, day: 0n, totalCap: 5_000_000n, perCallCap: 100_000n, dailyCap: 1_000_000n, daySpent: 0n, payeesAsOf: 1n, ...chain } as never,
  });
  return Response.json({ jsonrpc: "2.0", id: asked.id, result });
}) as typeof fetch;

let ip = 0;
const call = (body: unknown, authorization?: string, from = `203.0.113.${++ip}`) =>
  POST(new Request("https://autonomo.test/mcp/app", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "x-forwarded-for": from, ...(authorization ? { authorization } : {}) }, body: JSON.stringify(body) }));
const tool = (name: string, args: object = {}, id = 1) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
const PAID = tool("token_risk", { token: `0x${"c".repeat(40)}` });
const post = (route: { POST(r: Request): Promise<Response> }, body: unknown, form = false) =>
  route.POST(new Request("https://autonomo.test/x", { method: "POST", headers: { "content-type": form ? "application/x-www-form-urlencoded" : "application/json" }, body: form ? new URLSearchParams(body as Record<string, string>).toString() : JSON.stringify(body) }));

async function connect() {
  const reg = await post(registerRoute, { client_name: "whatever it says", redirect_uris: [CLAUDE] });
  assert.equal(reg.status, 201);
  const { client_id } = await reg.json();
  const verifier = randomBytes(32).toString("base64url");
  const request = { client_id, redirect_uri: CLAUDE, response_type: "code", state: "s", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", resource: "https://autonomo.test/mcp/app" };
  const secret = toHex(randomBytes(32));
  const ok = await post(approveRoute, { request, owner: OWNER, keyHash: keccak256(secret), secret });
  const body = await ok.json();
  assert.equal(ok.status, 200, JSON.stringify(body));
  const code = new URL(body.redirect).searchParams.get("code")!;
  const got = await post(tokenRoute, { grant_type: "authorization_code", code, client_id, redirect_uri: CLAUDE, code_verifier: verifier, resource: "https://autonomo.test/mcp/app" }, true);
  assert.equal(got.status, 200);
  assert.equal(got.headers.get("cache-control"), "no-store");
  return { client_id, ...((await got.json()) as { access_token: string; refresh_token: string }) };
}

test("without connecting: the tools are listed and the free ones answer; none talks of price lists or wallet keys", async () => {
  const init = await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
  assert.equal(init.status, 200);
  const hello = (await init.json()).result;
  const { tools } = (await (await call({ jsonrpc: "2.0", id: 1, method: "tools/list" })).json()).result as { tools: { name: string; description: string; _meta: { securitySchemes: { type: string }[] } }[] };
  assert.equal(tools.length, 9);
  assert.equal(tools.some((t) => t.name === "how_to_pay"), false);
  assert.equal(/price list|x402 client|how_to_pay|private key/i.test(hello.instructions + JSON.stringify(tools)), false);
  assert.deepEqual(tools.filter((t) => t._meta.securitySchemes[0].type === "noauth").map((t) => t.name).sort(), ["find_apis", "get_price"]);
});

test("a paid tool answers 401 with where to sign in, for each app's way of reading it", async () => {
  for (const body of [PAID, tool("allowance"), [tool("find_apis"), PAID], tool("not_a_tool")]) {
    const res = await call(body);
    assert.equal(res.status, 401);
    assert.match(res.headers.get("www-authenticate")!, /^Bearer .*resource_metadata="https:\/\/autonomo\.test\/\.well-known\/oauth-protected-resource\/mcp\/app"/);
    const { result } = await res.json();
    assert.equal(result.isError, true);
    assert.equal(result._meta["mcp/www_authenticate"][0], res.headers.get("www-authenticate"));
  }
});

test("ChatGPT's own calls get the sign-in in the tool's answer, not as a 401; a token that isn't good is a 401 for it too", async () => {
  const marked = { ...PAID, params: { ...PAID.params, _meta: { "openai/session": "v1/abc", "openai/userAgent": "ChatGPT" } } };
  const res = await call(marked);
  assert.equal(res.status, 200);
  const { id, result } = await res.json();
  assert.deepEqual([id, result.isError], [PAID.id, true]);
  assert.match(result._meta["mcp/www_authenticate"][0], /^Bearer error="[^"]+", error_description="[^"]+", resource_metadata="https:\/\/autonomo\.test\//);
  assert.equal((await call(marked, `Bearer aat_${"7".repeat(43)}`)).status, 401, "so it uses its refresh token");
  // Another app's own fields change nothing: Claude starts only on a 401.
  assert.equal((await call({ ...PAID, params: { ...PAID.params, _meta: { progressToken: 1, "claude/x": "y" } } })).status, 401);
  assert.equal((await call([marked, PAID])).status, 401, "a batch has no single answer to put it in");
  const c = await connect();
  chain.closed = true;
  const over = await call(marked, `Bearer ${c.access_token}`);
  assert.equal(over.status, 200);
  assert.match(JSON.stringify(await over.json()), /closed or has ended/);
});

test("an app finds its way from the 401: resource, server, registration", async () => {
  const resource = await resourceMeta.GET().json();
  assert.equal(resource.resource, "https://autonomo.test/mcp/app");
  const server = await serverMeta.GET().json();
  assert.equal(server.issuer, resource.authorization_servers[0]);
  assert.deepEqual(server.code_challenge_methods_supported, ["S256"]);
  assert.equal(server.authorization_response_iss_parameter_supported, true);
  const bad = await post(registerRoute, { redirect_uris: ["https://evil.test/cb"] });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, "invalid_redirect_uri");
});

test("connected: the call goes through to the payer, and refresh and revoke work", async () => {
  const c = await connect();
  const status = await call(tool("allowance"), `Bearer ${c.access_token}`);
  assert.equal(status.status, 200);
  assert.match(JSON.stringify(await status.json()), /totalCap|5 USDG|closed|limit/i);
  assert.equal((await call(PAID, `Bearer ${c.access_token}`)).status, 200, "it reaches the payer, which has no gateway here");
  const again = await post(tokenRoute, { grant_type: "refresh_token", refresh_token: c.refresh_token, client_id: c.client_id }, true);
  assert.equal(again.status, 200);
  const next = await again.json();
  assert.equal((await post(revokeRoute, { token: next.refresh_token, client_id: c.client_id }, true)).status, 200);
  assert.equal((await call(tool("allowance"), `Bearer ${next.access_token}`)).status, 401);
  const dead = await post(tokenRoute, { grant_type: "refresh_token", refresh_token: next.refresh_token, client_id: c.client_id }, true);
  assert.deepEqual([dead.status, (await dead.json()).error], [400, "invalid_grant"]);
});

test("a budget closed or used up asks to connect again; a chain that can't be read doesn't", async () => {
  for (const over of [{ closed: true }, { spent: 5_000_000n }]) {
    const c = await connect();
    Object.assign(chain, over);
    assert.equal((await call(tool("allowance"), `Bearer ${c.access_token}`)).status, 200, "what happened to it can still be read");
    // The last report the budget paid for can still be shared: that is free.
    assert.equal((await call(tool("share_report"), `Bearer ${c.access_token}`)).status, 200);
    assert.equal((await call(PAID, `Bearer ${c.access_token}`)).status, 401);
    assert.equal((await call(tool("find_apis"), `Bearer ${c.access_token}`)).status, 401, "that connection is over");
    Object.assign(chain, { closed: false, spent: 0n });
  }
  const c = await connect();
  down = true;
  assert.equal((await call(PAID, `Bearer ${c.access_token}`)).status, 200);
  down = false;
  assert.equal((await call(tool("allowance"), `Bearer ${c.access_token}`)).status, 200, "still connected");
});

test("an agent key or a made-up token isn't taken here, even for free tools, and is never repeated", async () => {
  for (const bad of [`Bearer ${OWNER}.${"7".repeat(64)}`, `Bearer aat_${"7".repeat(43)}`, "Basic 7777777777"]) {
    const res = await call(tool("find_apis"), bad);
    assert.equal(res.status, 401);
    assert.equal((await res.text()).includes("7777777"), false);
  }
});

test("a provider's address, shared by its users, isn't held to one person's limit; a connection is", async () => {
  const from = "198.51.100.77";
  for (let i = 0; i <= MCP_PER_MINUTE; i++) assert.notEqual((await call(PAID, undefined, from)).status, 429);
  const c = await connect();
  let last = 0;
  for (let i = 0; i <= MCP_PER_MINUTE; i++) last = (await call(tool("nope"), `Bearer ${c.access_token}`, from)).status;
  assert.equal(last, 429);
});

const FREE_ON = { CONNECT_FREE_CALLS: "on", HOLDER_QUOTA: "on", SESSION_SECRET: "q".repeat(40) };
/** A connection to a wallet's free calls alone, as /oauth/approve makes it once it has the signature. */
async function connectFree() {
  const verifier = randomBytes(32).toString("base64url");
  const { clientId } = register([CLAUDE])!;
  const db = await (globalThis as unknown as { __db: Promise<DB> }).__db;
  const code = await addGrant(db, { contract: ON.AGENT_ALLOWANCE_ADDRESS, allowanceId: freeGrantId(OWNER), owner: OWNER, keyHash: "", app: "Claude", clientId, redirectUri: CLAUDE, challenge: createHash("sha256").update(verifier).digest("base64url"), endsAt: new Date(Date.now() + 86_400_000) });
  const got = await useCode(db, { code, clientId, redirectUri: CLAUDE, verifier });
  assert.ok(got.ok);
  return `Bearer ${got.tokens.access_token}`;
}

// What a wallet held is read through Next's data cache, which isn't there in a test: here it always "can't be read".
test("free calls only: a call reaches them, reads no key and pays nothing; switched off, the app is asked to connect again", async () => {
  Object.assign(process.env, FREE_ON);
  const who = await connectFree();
  down = true; // Any read of a key would fail loudly.
  const res = await call(PAID, who);
  assert.equal(res.status, 200);
  assert.match(JSON.stringify(await res.json()), /can't be read right now.*pick a budget/);
  const { tools } = (await (await call({ jsonrpc: "2.0", id: 1, method: "tools/list" }, who)).json()).result as { tools: { name: string; description: string }[] };
  assert.match(tools.find((t) => t.name === "allowance")!.description, /holder calls/);
  assert.match(tools.find((t) => t.name === "token_report")!.description, /holder calls/);
  assert.match(JSON.stringify(await (await call(tool("allowance"), who)).json()), /None. Holder calls only/);
  process.env.CONNECT_FREE_CALLS = "";
  const off = await call(PAID, who);
  assert.equal(off.status, 401);
  assert.match(off.headers.get("www-authenticate")!, /switched off/);
  process.env.CONNECT_FREE_CALLS = "on";
  assert.equal((await call(PAID, who)).status, 200, "it wasn't ended: switched on again, it works");
  // Without connecting, the app is told of both ways.
  assert.match((await call(PAID)).headers.get("www-authenticate")!, /holder calls or your budget/);
  process.env.CONNECT_FREE_CALLS = "";
  assert.match((await call(PAID)).headers.get("www-authenticate")!, /is paid from your budget/);
});

test("with free calls on: a used-up budget keeps the connection for them, a closed one still ends it", async () => {
  Object.assign(process.env, FREE_ON);
  const c = await connect();
  chain.spent = 5_000_000n;
  assert.equal((await call(PAID, `Bearer ${c.access_token}`)).status, 200);
  chain.closed = true;
  assert.equal((await call(PAID, `Bearer ${c.access_token}`)).status, 401);
  assert.equal((await call(tool("find_apis"), `Bearer ${c.access_token}`)).status, 401);
  process.env.CONNECT_FREE_CALLS = "";
});

test("switched off, every address answers 404", async () => {
  process.env.CONNECT = "";
  const statuses = [resourceMeta.GET(), serverMeta.GET(), await call(PAID), await post(registerRoute, { redirect_uris: [CLAUDE] }), await post(tokenRoute, {}, true), await post(revokeRoute, {}, true), await post(approveRoute, {}), GET(new Request("https://autonomo.test/mcp/app", { headers: { accept: "text/html" } }))].map((r) => r.status);
  assert.deepEqual(statuses, Array(8).fill(404));
  Object.assign(process.env, ON, { HOSTED_MCP_ALLOWANCE: "off" });
  assert.equal((await call(PAID)).status, 404);
});

test("a browser is sent to the guide", () => {
  Object.assign(process.env, ON);
  assert.equal(GET(new Request("https://autonomo.test/mcp/app", { headers: { accept: "text/html" } })).status, 307);
  assert.equal(GET(new Request("https://autonomo.test/mcp/app", { headers: { accept: "text/event-stream" } })).status, 405);
});
