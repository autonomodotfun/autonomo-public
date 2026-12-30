// Connecting an app, from its registration to its tokens: the rules, the approval and the stored connections, on an
// in-memory database (PGlite) with every migration applied. No network.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { keccak256, toHex, verifyMessage, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { schema, type DB } from "@/db";
import { allowanceId, type Allowance } from "@/lib/mcp/allowance-rules";
import { approve, disconnect, type ApproveDeps } from "./approve";
import { approveMessage, disconnectMessage, freeMessage } from "./connect-messages";
import { ACCESS_TTL_MS, appOf, bearerOf, checkRequest, clientRedirects, CODE_TTL_MS, connectSwitch, freshProof, fromAnApp, isResource, PROOF_TTL_MS, REFRESH_GRACE_MS, register, sameRedirect } from "./connect-rules";
import { isFreeGrant } from "./free-calls";
import { disconnectAll, grantOf, revokeToken, useCode, useRefresh } from "./connect-store";

process.env.CONNECT = "on";
process.env.CONNECT_SECRET = "test-secret-".repeat(4);
const db = drizzle(new PGlite(), { schema }) as unknown as DB;
const ready = migrate(db as never, { migrationsFolder: "drizzle" });

const ISSUER = "https://autonomo.test";
const CLAUDE = "https://claude.ai/api/mcp/auth_callback";
const CONTRACT = "0xe57658D156d488A48bd7eB79018c80D33a92F1eC";
const NOW = new Date("2026-12-22T10:00:00Z");
const later = (ms: number) => new Date(NOW.getTime() + ms);
const DAY = 86_400_000;

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}
const ask = (over: Record<string, string | undefined> = {}, p = pkce()) => ({
  verifier: p.verifier,
  params: { client_id: register([CLAUDE])!.clientId, redirect_uri: CLAUDE, response_type: "code", state: "st4te", code_challenge: p.challenge, code_challenge_method: "S256", resource: `${ISSUER}/mcp/app`, ...over } as Record<string, unknown>,
});

/** A wallet with one key open on a stand-in chain. */
function world(over: Partial<Allowance> = {}) {
  const wallet = privateKeyToAccount(generatePrivateKey());
  const secret = toHex(randomBytes(32));
  const keyHash = keccak256(secret);
  const id = allowanceId(wallet.address.toLowerCase() as Hex, keyHash);
  const a: Allowance = { owner: wallet.address, expiry: BigInt(NOW.getTime() / 1000 + 30 * 86_400), closed: false, token: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", day: 0n, totalCap: 5_000_000n, spent: 0n, perCallCap: 100_000n, dailyCap: 1_000_000n, daySpent: 0n, ...over };
  const none = { ...a, owner: `0x${"0".repeat(40)}` as Hex };
  const deps: ApproveDeps = { db, contract: CONTRACT, issuer: ISSUER, now: () => NOW, allowanceOf: async (x) => (x === id ? a : none), verify: (p) => verifyMessage(p), standing: null };
  return { wallet, secret, keyHash, id, a, deps };
}
async function connected(w = world()) {
  await ready;
  const q = ask();
  const r = await approve({ request: q.params, owner: w.wallet.address, keyHash: w.keyHash, secret: w.secret }, w.deps);
  assert.ok(r.ok, JSON.stringify(r));
  const back = new URL(r.body.redirect as string);
  const clientId = q.params.client_id as string;
  const swap = (o: object = {}, now = NOW) => useCode(db, { code: back.searchParams.get("code")!, clientId, redirectUri: CLAUDE, verifier: q.verifier, ...o }, now);
  return { w, back, clientId, swap };
}
async function tokens(w = world()) {
  const c = await connected(w);
  const r = await c.swap();
  assert.ok(r.ok);
  return { ...c, tokens: r.tokens };
}

test("the start page is only for someone no app sent", () => {
  assert.equal(fromAnApp({}), false);
  assert.equal(fromAnApp({ utm_source: "x" }), false);
  assert.equal(fromAnApp(ask().params), true);
  // A broken request is refused as before.
  for (const k of ["client_id", "redirect_uri", "response_type", "state"]) assert.equal(fromAnApp({ [k]: "" }), true, k);
});

test("off unless CONNECT=on and the secret is long enough", () => {
  const keep = { ...process.env };
  assert.equal(connectSwitch(), true);
  process.env.CONNECT_SECRET = "short";
  assert.equal(connectSwitch(), false);
  process.env.CONNECT_SECRET = keep.CONNECT_SECRET;
  process.env.CONNECT = "";
  assert.equal(connectSwitch(), false);
  process.env.CONNECT = "on";
});

test("a code is only ever sent to a known app or the user's own computer", () => {
  for (const [uri, name] of [
    [CLAUDE, "Claude"],
    ["https://chatgpt.com/connector_platform_oauth_redirect", "ChatGPT"],
    ["https://chatgpt.com/connector/oauth/abc_123", "ChatGPT"],
    ["https://grok.com/connectors-oauth-exchange-code/", "Grok"],
    ["https://console.x.ai/connectors-oauth-exchange-code/", "Grok"],
    ["https://www.cursor.com/agents/mcp/oauth/callback", "Cursor or Grok Bot"],
    ["https://www.cursor.com/bot/mcp/oauth/callback", "Cursor or Grok Bot"],
    ["cursor://anysphere.cursor-mcp/oauth/callback", "Cursor or Grok Bot"],
    ["http://localhost:33418/callback", "An app on this computer"],
    ["http://127.0.0.1:1/", "An app on this computer"],
  ])
    assert.equal(appOf(uri)?.name, name, uri);
  for (const bad of [
    "https://evil.test/api/mcp/auth_callback",
    "https://claude.ai.evil.test/api/mcp/auth_callback",
    "https://claude.ai/api/mcp/auth_callback/../../evil",
    "https://claude.ai/redirect?to=https://evil.test",
    "https://claude.ai/api/mcp/auth_callback?next=//evil.test",
    "https://user@claude.ai/api/mcp/auth_callback",
    "https://claude.ai:444/api/mcp/auth_callback",
    "http://claude.ai/api/mcp/auth_callback",
    "https://localhost.evil.test/callback",
    "http://localhost.evil.test/callback",
    "http://localhost@evil.test/callback",
    "https://chatgpt.com/connector/oauth/a/b",
    "https://www.cursor.com/other/mcp/oauth/callback",
    "https://x.ai/connectors-oauth-exchange-code/",
    "javascript:alert(1)//claude.ai/api/mcp/auth_callback",
    "cursor://evil/oauth/callback",
    `${CLAUDE}#x`,
    "",
    7,
  ])
    assert.equal(appOf(bad), null, String(bad));
});

test("registering keeps the good addresses, and a client id can't be made up or changed", () => {
  const c = register(["https://evil.test/cb", CLAUDE])!;
  assert.deepEqual(c.redirectUris, [CLAUDE]);
  assert.deepEqual(clientRedirects(c.clientId), [CLAUDE]);
  assert.equal(register(["https://evil.test/cb"]), null);
  assert.equal(register("x"), null);
  const [, sig] = c.clientId.slice(3).split(".");
  const forged = `ac_${Buffer.from(JSON.stringify(["http://localhost:1/x"])).toString("base64url")}.${sig}`;
  for (const bad of [forged, `${c.clientId}x`, c.clientId.slice(0, -1), "ac_", "claude", null]) assert.equal(clientRedirects(bad), null, String(bad));
});

test("the request: another address, a missing PKCE, another server or another flow is refused", () => {
  assert.ok(checkRequest(ask().params, ISSUER).ok);
  assert.ok(checkRequest(ask({ resource: undefined, state: undefined }).params, ISSUER).ok);
  // Refused on the page: nothing is sent to an address that isn't known to be the app's.
  for (const over of [{ client_id: "ac_x.y" }, { redirect_uri: "https://evil.test/cb" }, { redirect_uri: "http://localhost:1/cb" }, { redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect" }]) {
    const r = checkRequest(ask(over).params, ISSUER);
    assert.equal(r.ok, false);
    assert.equal((r as { redirect?: string }).redirect, undefined, JSON.stringify(over));
  }
  for (const [over, error] of [[{ code_challenge: undefined }, "invalid_request"], [{ code_challenge_method: "plain" }, "invalid_request"], [{ resource: "https://autonomo.test/mcp" }, "invalid_target"], [{ response_type: "token" }, "unsupported_response_type"]] as const) {
    const r = checkRequest(ask(over).params, ISSUER) as { ok: false; redirect: string };
    assert.equal(r.ok, false);
    const u = new URL(r.redirect);
    assert.equal(`${u.origin}${u.pathname}`, CLAUDE);
    assert.deepEqual([u.searchParams.get("error"), u.searchParams.get("state"), u.searchParams.get("iss")], [error, "st4te", ISSUER]);
  }
  assert.equal(isResource(`${ISSUER}/mcp/app/`, ISSUER), true);
  assert.equal(isResource("https://evil.test/mcp/app", ISSUER), false);
});

test("the port may change on the user's own computer, nothing else may", () => {
  assert.equal(sameRedirect("http://localhost:1/callback", "http://localhost:2/callback"), true);
  assert.equal(sameRedirect("http://localhost:1/callback", "http://localhost:1/other"), false);
  assert.equal(sameRedirect("http://localhost:1/callback", "http://127.0.0.1:1/callback"), false);
  assert.equal(sameRedirect(CLAUDE, "https://claude.com/api/mcp/auth_callback"), false);
});

test("a new key: its secret approves it, and the app's code becomes tokens for that key only", async () => {
  const { w, back, tokens: t } = await tokens();
  assert.equal(`${back.origin}${back.pathname}`, CLAUDE);
  assert.deepEqual([back.searchParams.get("state"), back.searchParams.get("iss")], ["st4te", ISSUER]);
  assert.equal(t.expires_in, ACCESS_TTL_MS / 1000);
  const grant = await grantOf(db, t.access_token, CONTRACT, NOW);
  assert.deepEqual([grant?.allowanceId, grant?.owner, grant?.app], [w.id, w.wallet.address.toLowerCase(), "Claude"]);
  assert.equal(await grantOf(db, t.access_token, `0x${"1".repeat(40)}`, NOW), null, "another contract: the key isn't there");
  assert.equal(await grantOf(db, t.refresh_token, CONTRACT, NOW), null, "a refresh token isn't an access token");
  assert.equal(await grantOf(db, t.access_token, CONTRACT, later(ACCESS_TTL_MS)), null, "it ends after an hour");
  const row = JSON.stringify(grant);
  for (const s of [w.secret, w.secret.slice(2), t.access_token, t.refresh_token, back.searchParams.get("code")!]) assert.equal(row.includes(s), false, "nothing usable is stored");
});

test("approving is refused without the key's secret or the wallet's own signature", async () => {
  await ready;
  const w = world();
  const other = world();
  const q = ask();
  const base = { request: q.params, owner: w.wallet.address, keyHash: w.keyHash };
  const check = checkRequest(q.params, ISSUER);
  assert.ok(check.ok);
  const issued = NOW.toISOString();
  const text = (o: object = {}) => approveMessage({ app: check.request.app, owner: w.wallet.address, keyHash: w.keyHash, challenge: check.request.challenge, issued, ...o });
  const status = async (body: object, deps = w.deps) => {
    const r = await approve(body as Record<string, unknown>, deps);
    return r.ok ? 200 : r.status;
  };
  assert.equal(await status(base), 401);
  assert.equal(await status({ ...base, secret: other.secret }), 401);
  assert.equal(await status({ ...base, issued, signature: await other.wallet.signMessage({ message: text() }) }), 401, "another wallet's");
  assert.equal(await status({ ...base, issued, signature: await w.wallet.signMessage({ message: text({ challenge: "x".repeat(43) }) }) }), 401, "signed for another request");
  assert.equal(await status({ ...base, issued, signature: await w.wallet.signMessage({ message: text({ app: { name: "ChatGPT", host: "chatgpt.com", local: false } }) }) }), 401, "signed for another app");
  const old = later(-PROOF_TTL_MS - 1).toISOString();
  assert.equal(await status({ ...base, issued: old, signature: await w.wallet.signMessage({ message: text({ issued: old }) }) }), 401, "too old");
  assert.equal(await status({ ...base, issued, signature: await w.wallet.signMessage({ message: text() }) }), 200);
  // The key on chain decides: someone else's, closed, ended, or a chain that can't be read.
  const made = { ...base, secret: w.secret };
  assert.equal(await status({ ...made, owner: other.wallet.address }), 409, "the secret alone doesn't name another owner");
  w.a.closed = true;
  assert.equal(await status(made), 409);
  Object.assign(w.a, { closed: false, expiry: 1n });
  assert.equal(await status(made), 409);
  assert.equal(await status(made, { ...w.deps, allowanceOf: async () => Promise.reject(new Error("rpc")) }), 503);
  assert.equal(await status({ ...made, request: { ...q.params, redirect_uri: "https://evil.test/cb" } }), 400, "the request is checked again");
});

test("a code works once, for five minutes, for its app, address and PKCE verifier", async () => {
  const c = await connected();
  assert.equal((await c.swap({ verifier: pkce().verifier })).ok, false);
  assert.equal((await c.swap({ verifier: undefined })).ok, false);
  assert.equal((await c.swap({ redirectUri: "http://localhost:1/cb" })).ok, false);
  assert.equal((await c.swap({ clientId: register(["http://localhost:1/cb"])!.clientId })).ok, false);
  assert.equal((await c.swap({}, later(CODE_TTL_MS))).ok, false);
  const first = await c.swap();
  assert.ok(first.ok);
  assert.ok(await grantOf(db, first.tokens.access_token, CONTRACT, NOW));
  assert.equal((await c.swap()).ok, false, "a second use");
  assert.equal(await grantOf(db, first.tokens.access_token, CONTRACT, NOW), null, "and it ends the connection the code made");
  const race = await connected();
  const both = await Promise.all([race.swap(), race.swap()]);
  assert.ok(both.filter((r) => r.ok).length <= 1);
});

test("refreshing: new tokens each time, the same answer when it is sent twice, and the end when an old one comes back", async () => {
  const { clientId, tokens: t } = await tokens();
  const at = later(ACCESS_TTL_MS - 1000);
  const swap = (refresh: string, now = at, id = clientId) => useRefresh(db, { refresh, clientId: id }, now);
  assert.equal((await swap(t.refresh_token, at, register(["http://localhost:1/cb"])!.clientId)).ok, false, "another app's");
  const [a, b] = await Promise.all([swap(t.refresh_token), swap(t.refresh_token)]);
  assert.ok(a.ok && b.ok);
  assert.deepEqual([a.tokens.access_token, a.tokens.refresh_token], [b.tokens.access_token, b.tokens.refresh_token]);
  assert.notEqual(a.tokens.refresh_token, t.refresh_token);
  assert.ok(await grantOf(db, t.access_token, CONTRACT, at), "a call already on its way still works");
  assert.ok(await grantOf(db, a.tokens.access_token, CONTRACT, at));
  const next = await swap(a.tokens.refresh_token, later(ACCESS_TTL_MS * 2));
  assert.ok(next.ok);
  assert.equal((await swap(a.tokens.refresh_token, later(ACCESS_TTL_MS * 2 + REFRESH_GRACE_MS + 1))).ok, false, "an old one, too late");
  assert.equal(await grantOf(db, next.tokens.access_token, CONTRACT, later(ACCESS_TTL_MS * 2)), null, "ends the connection");
  assert.equal((await swap(next.tokens.refresh_token, later(ACCESS_TTL_MS * 2))).ok, false);
});

test("a thief who refreshes twice before the app does is caught when the app comes back", async () => {
  const { clientId, tokens: t } = await tokens();
  const swap = (refresh: string, now: Date) => useRefresh(db, { refresh, clientId }, now);
  const one = await swap(t.refresh_token, later(1_000));
  assert.ok(one.ok);
  const two = await swap(one.tokens.refresh_token, later(2_000));
  assert.ok(two.ok);
  assert.ok(await grantOf(db, two.tokens.access_token, CONTRACT, later(3_000)));
  assert.equal((await swap(t.refresh_token, later(ACCESS_TTL_MS))).ok, false, "the app's own token is two behind");
  assert.equal(await grantOf(db, two.tokens.access_token, CONTRACT, later(3_000)), null, "so the thief's connection is over");
  assert.equal((await swap(two.tokens.refresh_token, later(ACCESS_TTL_MS))).ok, false);
});

test("a refresh token that isn't ours, or another connection's number on one, ends nothing", async () => {
  const { clientId, tokens: t } = await tokens();
  const other = await tokens();
  const [grant, part, mark] = t.refresh_token.slice(4).split(".");
  const [otherGrant] = other.tokens.refresh_token.slice(4).split(".");
  assert.notEqual(grant, otherGrant);
  const made = randomBytes(32).toString("base64url");
  for (const bad of [`art_${grant}.${made}.${mark}`, `art_${grant}.${part}.${made}`, `art_${otherGrant}.${part}.${mark}`, `art_${grant}.${part}`, `art_${made}`, `art_0.${part}.${mark}`, ""])
    assert.equal((await useRefresh(db, { refresh: bad, clientId }, later(1_000))).ok, false, bad);
  assert.ok(await grantOf(db, t.access_token, CONTRACT, later(1_000)));
  assert.ok(await grantOf(db, other.tokens.access_token, CONTRACT, later(1_000)));
  assert.ok((await useRefresh(db, { refresh: t.refresh_token, clientId }, later(2_000))).ok, "and the real one still works");
});

test("an app that follows OAuth 2.1 leaves the address out of its token request", async () => {
  const c = await connected();
  assert.equal((await c.swap({ redirectUri: null, verifier: pkce().verifier })).ok, false, "PKCE still decides");
  assert.ok((await c.swap({ redirectUri: null })).ok);
});

test("no token outlives the key", async () => {
  const { clientId, tokens: t } = await tokens(world({ expiry: BigInt(NOW.getTime() / 1000 + 600) }));
  assert.equal(t.expires_in, 600);
  assert.equal(await grantOf(db, t.access_token, CONTRACT, later(600_000)), null);
  assert.equal((await useRefresh(db, { refresh: t.refresh_token, clientId }, later(600_000))).ok, false);
  const month = await tokens();
  assert.equal((await useRefresh(db, { refresh: month.tokens.refresh_token, clientId: month.clientId }, later(30 * DAY))).ok, false);
});

test("the app can end its own connection, and the wallet can end them all", async () => {
  const one = await tokens();
  await revokeToken(db, one.tokens.refresh_token, register(["http://localhost:1/cb"])!.clientId, NOW);
  assert.ok(await grantOf(db, one.tokens.access_token, CONTRACT, NOW), "another app can't");
  await revokeToken(db, one.tokens.refresh_token, one.clientId, NOW);
  assert.equal(await grantOf(db, one.tokens.access_token, CONTRACT, NOW), null);

  const w = world();
  const [a, b, bystander] = [await tokens(w), await tokens(w), await tokens()];
  const waiting = await connected(w);
  const owner = w.wallet.address;
  const issued = NOW.toISOString();
  const message = disconnectMessage({ owner, issued });
  assert.equal((await disconnect({ owner, issued, signature: await bystander.w.wallet.signMessage({ message }) }, w.deps)).ok, false);
  assert.equal((await disconnect({ owner, issued: later(-PROOF_TTL_MS - 1).toISOString(), signature: await w.wallet.signMessage({ message }) }, w.deps)).ok, false);
  assert.deepEqual(await disconnect({ owner, issued, signature: await w.wallet.signMessage({ message }) }, w.deps), { ok: true, body: { disconnected: 2 } });
  for (const x of [a, b]) {
    assert.equal(await grantOf(db, x.tokens.access_token, CONTRACT, NOW), null);
    assert.equal((await useRefresh(db, { refresh: x.tokens.refresh_token, clientId: x.clientId }, NOW)).ok, false);
  }
  assert.equal((await waiting.swap()).ok, false, "a code not used yet is over too");
  assert.ok(await grantOf(db, bystander.tokens.access_token, CONTRACT, NOW));
  assert.equal(await disconnectAll(db, owner, NOW), 0);
});

test("small readers: the bearer token and a signature's time", () => {
  const t = `aat_${"a".repeat(43)}`;
  assert.equal(bearerOf(`Bearer ${t}`), t);
  assert.equal(bearerOf(`bearer ${t} `), t);
  for (const bad of [null, t, `Bearer art_${"a".repeat(43)}`, `Bearer ${t}x`, `Bearer 0x${"a".repeat(40)}.${"b".repeat(64)}`]) assert.equal(bearerOf(bad), null);
  const at = NOW.getTime();
  assert.equal(freshProof(NOW.toISOString(), at), true);
  assert.equal(freshProof(later(120_000).toISOString(), at), false, "from the future");
  assert.equal(freshProof("today", at), false);
});

// ---------- a holder's free calls ----------

const holding = (calls: number): NonNullable<ApproveDeps["standing"]> => async () => ({ ok: true, calls, averageTokens: 1_200_000, measuredDay: "2026-12-21", minTokens: 164_000 });

async function free(over: Partial<ApproveDeps> = {}, change: (body: Record<string, unknown>) => Record<string, unknown> = (b) => b) {
  await ready;
  const w = world();
  const q = ask();
  const check = checkRequest(q.params, ISSUER);
  assert.ok(check.ok);
  const issued = NOW.toISOString();
  const signature = await w.wallet.signMessage({ message: freeMessage({ app: check.request.app, owner: w.wallet.address, challenge: check.request.challenge, issued }) });
  const noChain = async () => assert.fail("no key is read: there is none");
  const r = await approve(change({ request: q.params, free: true, owner: w.wallet.address, issued, signature }), { ...w.deps, allowanceOf: noChain, standing: holding(10), ...over });
  return { r, w, q };
}

test("free calls: one signature connects the wallet, with no key, for 180 days, and ends like any connection", async () => {
  const { r, w, q } = await free();
  assert.ok(r.ok, JSON.stringify(r));
  const back = new URL(r.body.redirect as string);
  assert.equal(back.origin + back.pathname, CLAUDE);
  const got = await useCode(db, { code: back.searchParams.get("code")!, clientId: q.params.client_id as string, redirectUri: CLAUDE, verifier: q.verifier }, NOW);
  assert.ok(got.ok);
  const grant = await grantOf(db, got.tokens.access_token, CONTRACT, NOW);
  assert.ok(grant && isFreeGrant(grant));
  assert.deepEqual([grant.allowanceId, grant.keyHash, grant.owner], [`holder:${w.wallet.address.toLowerCase()}`, "", w.wallet.address.toLowerCase()]);
  assert.equal(grant.endsAt.getTime(), NOW.getTime() + 180 * DAY);
  assert.equal(await disconnectAll(db, w.wallet.address, NOW), 1);
  assert.equal(await grantOf(db, got.tokens.access_token, CONTRACT, NOW), null);
});

test("free calls: refused without the wallet's own fresh signature of this very message, without calls, and while they are off", async () => {
  const status = async (over: Partial<ApproveDeps>, change?: (b: Record<string, unknown>) => Record<string, unknown>) => {
    const { r } = await free(over, change);
    return r.ok ? 200 : r.status;
  };
  assert.equal(await status({}), 200);
  assert.equal(await status({ standing: null }), 404);
  assert.equal(await status({ standing: holding(0) }), 403);
  assert.equal(await status({ standing: async () => ({ ok: false, status: 503, error: "unavailable", message: "later" }) }), 503);
  assert.equal(await status({ standing: async () => ({ ok: false, status: 403, error: "team_wallet", message: "no" }) }), 403);
  assert.equal(await status({}, (b) => ({ ...b, signature: undefined })), 401);
  assert.equal(await status({}, (b) => ({ ...b, owner: `0x${"b".repeat(40)}` })), 401, "another wallet");
  assert.equal(await status({}, (b) => ({ ...b, owner: "x" })), 400);
  assert.equal(await status({}, (b) => ({ ...b, request: ask().params })), 401, "another request");
  assert.equal(await status({ now: () => later(PROOF_TTL_MS + 1) }), 401, "too old");
  // "free" is only the word true: anything else is a key's approval, which this isn't.
  assert.equal(await status({}, (b) => ({ ...b, free: "true" })), 400);
  // The signature made for a key, or for disconnecting, connects nothing.
  const w = world();
  const q = ask();
  const check = checkRequest(q.params, ISSUER);
  assert.ok(check.ok);
  const issued = NOW.toISOString();
  for (const message of [
    approveMessage({ app: check.request.app, owner: w.wallet.address, keyHash: w.keyHash, challenge: check.request.challenge, issued }),
    disconnectMessage({ owner: w.wallet.address, issued }),
  ]) {
    const signature = await w.wallet.signMessage({ message });
    const r = await approve({ request: q.params, free: true, owner: w.wallet.address, issued, signature }, { ...w.deps, standing: holding(10) });
    assert.equal(r.ok ? 200 : r.status, 401);
  }
  // And the other way round: a free signature never lets an app use a key.
  const signature = await w.wallet.signMessage({ message: freeMessage({ app: check.request.app, owner: w.wallet.address, challenge: check.request.challenge, issued }) });
  const key = await approve({ request: q.params, owner: w.wallet.address, keyHash: w.keyHash, issued, signature }, { ...w.deps, standing: holding(10) });
  assert.equal(key.ok ? 200 : key.status, 401);
});
