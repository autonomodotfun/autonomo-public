import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { freshConnection, openConnection, orbioAccount, requestConnection, safeBack, sealConnection, subOf, type OrbioConnection } from "./orbio-connect";

const realFetch = globalThis.fetch;
const env = { ...process.env };

beforeEach(() => {
  process.env.SESSION_SECRET = "a-test-session-secret-that-is-long-enough";
  process.env.ORBIO_CLIENT_ID = "orbio_app_test";
  process.env.ORBIO_CLIENT_SECRET = "test-secret";
});

afterEach(() => {
  globalThis.fetch = realFetch;
  process.env = { ...env };
});

const HOUR = 3600_000;
const connection = (exp: number): OrbioConnection => ({ at: "orbio_at_old", rt: "orbio_rt_old", exp, sub: "user_1" });

/** A fetch that answers every request with `body` and `status`, and remembers what was sent. */
function answer(status: number, body: unknown) {
  const sent: { url: string; init?: RequestInit }[] = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), init });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return sent;
}

test("the connection cookie opens to what was sealed, and to nothing once changed or without the secret", () => {
  const c = connection(Date.now() + HOUR);
  const sealed = sealConnection(c);
  assert.ok(!sealed.includes("orbio_at_old"), "the token isn't readable in the cookie");
  assert.deepEqual(openConnection(sealed), c);

  const raw = Buffer.from(sealed, "base64url");
  raw[raw.length - 1] ^= 1;
  assert.equal(openConnection(raw.toString("base64url")), null);
  assert.equal(openConnection("not-a-cookie"), null);
  assert.equal(openConnection(undefined), null);

  delete process.env.SESSION_SECRET;
  assert.equal(openConnection(sealed), null);
});

test("sign-in only ever comes back to a Playground address", () => {
  assert.equal(safeBack("/playground"), "/playground");
  assert.equal(safeBack("/playground?mode=research"), "/playground?mode=research");
  for (const bad of [null, "", "//evil.example", "https://evil.example/playground", "/playground/../admin", "/playground?x=<b>", "/admin"]) {
    assert.equal(safeBack(bad), "/playground", String(bad));
  }
});

test("the Orbio account id is read from the id_token", () => {
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  assert.equal(subOf(`${part({ alg: "RS256" })}.${part({ sub: "user_42" })}.sig`), "user_42");
  assert.equal(subOf(`${part({ alg: "RS256" })}.${part({ sub: "" })}.sig`), null);
  assert.equal(subOf("garbage"), null);
  assert.equal(subOf(undefined), null);
});

test("a token with time left is used as it is", async () => {
  const sent = answer(500, {});
  const c = connection(Date.now() + HOUR);
  assert.deepEqual(await freshConnection(c), { connection: c, changed: false });
  assert.equal(sent.length, 0);
});

test("a token close to expiring is refreshed with the client's credentials", async () => {
  const sent = answer(200, { access_token: "orbio_at_new", refresh_token: "orbio_rt_new", expires_in: 3600 });
  const now = Date.now();
  const { connection: next, changed } = await freshConnection(connection(now + 60_000), now);
  assert.equal(changed, true);
  assert.deepEqual(next, { at: "orbio_at_new", rt: "orbio_rt_new", exp: now + HOUR, sub: "user_1" });

  assert.equal(sent[0].url, "https://www.orbio.so/api/oauth/token");
  const headers = new Headers(sent[0].init?.headers);
  assert.equal(headers.get("authorization"), `Basic ${Buffer.from("orbio_app_test:test-secret").toString("base64")}`);
  const body = new URLSearchParams(String(sent[0].init?.body));
  assert.equal(body.get("grant_type"), "refresh_token");
  assert.equal(body.get("refresh_token"), "orbio_rt_old");
});

test("a refused refresh ends the connection; a network failure keeps it while the token still works", async () => {
  answer(400, { error: "invalid_grant" });
  assert.deepEqual(await freshConnection(connection(Date.now() + 60_000)), { connection: null, changed: true });

  globalThis.fetch = (async () => {
    throw new TypeError("fetch failed");
  }) as typeof fetch;
  const live = connection(Date.now() + 60_000);
  assert.deepEqual(await freshConnection(live), { connection: live, changed: false });
  assert.deepEqual(await freshConnection(connection(Date.now() - 1)), { connection: null, changed: false });
});

test("the balance and app fee come from Orbio's key endpoint, and a refused token means signed out", async () => {
  const sent = answer(200, { object: "key", balance: { currency: "USD", available: "12.34" }, app: { client_id: "orbio_app_test", fee_bps: 500 } });
  assert.deepEqual(await orbioAccount("orbio_at_x"), { ok: true, balanceUsd: 12.34, feePercent: 5 });
  assert.equal(new Headers(sent[0].init?.headers).get("authorization"), "Bearer orbio_at_x");

  answer(200, { object: "key" });
  assert.deepEqual(await orbioAccount("orbio_at_x"), { ok: true, balanceUsd: null, feePercent: null });
  answer(401, { error: { code: "invalid_api_key" } });
  assert.deepEqual(await orbioAccount("orbio_at_x"), { ok: false, signedOut: true });
  answer(503, {});
  assert.deepEqual(await orbioAccount("orbio_at_x"), { ok: false, signedOut: false });
});

test("a request has no connection when Sign in with Orbio isn't set up", async () => {
  const sealed = sealConnection(connection(Date.now() + HOUR));
  assert.deepEqual((await requestConnection(sealed)).connection?.sub, "user_1");
  delete process.env.ORBIO_CLIENT_SECRET;
  assert.deepEqual(await requestConnection(sealed), { connection: null, cookie: null });
});

test("a connection that ended is cleared from the response", async () => {
  answer(400, { error: "invalid_grant" });
  const { connection: c, cookie } = await requestConnection(sealConnection(connection(Date.now() + 60_000)));
  assert.equal(c, null);
  assert.equal(cookie?.name, "autonomo_orbio");
  assert.equal(cookie?.value, "");
  assert.equal(cookie?.maxAge, 0);
});
