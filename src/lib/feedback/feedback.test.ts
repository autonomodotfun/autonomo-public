// Feedback on paid calls: the code, the rows, the link and the tool. The database is a real Postgres in memory (PGlite)
// with every migration applied. No network.
// Run: npx tsx --conditions=react-server --import ./scripts/test-setup.mjs --test src/lib/feedback/feedback.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { NextRequest } from "next/server";
import { schema, type DB } from "@/db";
import { cleanWhy, FEEDBACK_HEADER, FEEDBACK_TTL_MS, feedbackEnabled, feedbackLink, MIN_PAYERS, newCode, readCode, summaryOf } from "@/lib/feedback/feedback-rules";
import { feedbackCounts, feedbackForOwner, openFeedback, rateCode, rateLast } from "@/lib/feedback/feedback-store";
import type { AllowancePayer } from "@/lib/mcp/hosted";
import { blankPg } from "../../../scripts/test-pg.mjs";

process.env.FEEDBACK = "on";

// getDb() hands out whatever sits here: an in-memory database for this file.
const pg = drizzle(blankPg(), { schema });
const ready = migrate(pg, { migrationsFolder: "drizzle" }).then(() => pg as unknown as DB);
(globalThis as unknown as { __db?: Promise<DB> }).__db = ready;

let n = 0;
const wallet = () => `0x${(++n).toString(16).padStart(40, "a")}`;
const txHash = () => `0x${(++n).toString(16).padStart(64, "b")}`;
const upper = (hex: string) => hex.toUpperCase().replace("0X", "0x");
async function gateway(db: DB, owner = wallet(), more: Partial<typeof schema.gateways.$inferInsert> = {}) {
  const slug = `api-${++n}`;
  const [project] = await db.insert(schema.projects).values({ slug, name: "API", category: "tooling", source: "test" }).returning();
  const [row] = await db
    .insert(schema.gateways)
    .values({ slug, owner, name: "API", upstreamUrl: "https://example.com", priceUsd: "0.02", projectId: project.id, listing: "listed", ...more })
    .returning();
  return row;
}
/** A paid call that can be rated; its code. */
async function paid(db: DB, gatewayId: number, payer = wallet(), more: { tx?: string; keyId?: string } = {}) {
  const code = newCode();
  await openFeedback(db, { code, gatewayId, payer, tx: txHash(), ...more });
  return code;
}

test("the code: ten easy letters and digits, read back however it was copied", () => {
  const codes = new Set(Array.from({ length: 500 }, newCode));
  assert.equal(codes.size, 500);
  for (const c of codes) assert.match(c, /^[0-9A-HJKMNP-TV-Z]{10}$/);
  assert.equal(readCode("k7q2-m9xd 4t"), "K7Q2M9XD4T");
  assert.equal(readCode("K7Q2M9XDOI"), "K7Q2M9XD01");
  for (const bad of ["", "K7Q2M9XD4", "K7Q2M9XD4TT", "K7Q2M9XD4U", "../../admin", "x".repeat(50), null, 7]) assert.equal(readCode(bad), null);
  assert.equal(feedbackLink("https://autonomo.fun/", "K7Q2M9XD4T"), "https://autonomo.fun/f/K7Q2M9XD4T");
});

test("why: short plain text or nothing", () => {
  assert.equal(cleanWhy("  price\nwas\u0000 an \u202ehour old "), "price was an hour old");
  assert.equal(cleanWhy("é".repeat(400))?.length, 280);
  for (const none of [undefined, null, 3, "", " \n "]) assert.equal(cleanWhy(none), null);
});

test("the public share needs five payers", () => {
  const votes = (yes: number, no: number) => [...Array(yes).fill({ ok: true }), ...Array(no).fill({ ok: false })];
  assert.deepEqual(summaryOf([]), { days: 30, payers: 0, satisfied: 0, share: null });
  assert.equal(summaryOf(votes(MIN_PAYERS - 1, 0)).share, null);
  assert.deepEqual(summaryOf(votes(5, 1)), { days: 30, payers: 6, satisfied: 5, share: 83 });
});

test("a call is rated once, within a day, and only with its code", async () => {
  const db = await ready;
  const g = await gateway(db);
  const code = await paid(db, g.id);
  assert.equal(await rateCode(db, newCode(), { ok: true, why: null }), "unknown");
  assert.equal(await rateCode(db, code, { ok: false, why: "stale" }), "saved");
  assert.equal(await rateCode(db, code, { ok: true, why: null }), "already");
  const late = await paid(db, g.id);
  assert.equal(await rateCode(db, late, { ok: true, why: null }, new Date(Date.now() + FEEDBACK_TTL_MS + 1000)), "expired");
  assert.equal(await rateCode(db, late, { ok: true, why: null }, new Date(Date.now() + FEEDBACK_TTL_MS - 60_000)), "saved");
  // One payment is one call: a second row for it is not made.
  const tx = txHash();
  const first = await paid(db, g.id, wallet(), { tx });
  const second = await paid(db, g.id, wallet(), { tx: upper(tx) });
  assert.equal(await rateCode(db, second, { ok: true, why: null }), "unknown");
  assert.equal(await rateCode(db, first, { ok: true, why: null }), "saved");
});

test("the counts: a payer's latest vote; unrated calls, own and team wallets, hidden APIs and old votes left out", async () => {
  const db = await ready;
  const owner = wallet();
  const g = await gateway(db, owner);
  const other = await gateway(db);
  const team = wallet();
  const rate = async (payer: string, ok: boolean, why: string | null = null, gatewayId = g.id, tx = txHash()) => assert.equal(await rateCode(db, await paid(db, gatewayId, payer, { tx }), { ok, why }), "saved");
  const payers = Array.from({ length: 6 }, wallet);
  const firstTx = txHash();
  await rate(payers[0], false, "holders list was empty", g.id, firstTx);
  await new Promise((r) => setTimeout(r, 5));
  await rate(payers[0], true);
  for (const p of payers.slice(1, 5)) await rate(p, true);
  await rate(payers[5], false, "slow");
  await rate(owner, true);
  await rate(team, true);
  await rate(wallet(), false, null, other.id);
  await paid(db, g.id); // paid, never rated
  const payee = wallet();
  const elsewhere = await gateway(db, wallet(), { payTo: upper(payee) });
  await rate(payee, true, null, elsewhere.id);
  const hidden = await gateway(db, wallet(), { listing: "unlisted" });
  await rate(wallet(), true, null, hidden.id);

  const counts = await feedbackCounts(db, { team: [upper(team)] });
  assert.deepEqual(counts.get(g.slug), { days: 30, payers: 6, satisfied: 5, share: 83 });
  assert.deepEqual(counts.get(other.slug), { days: 30, payers: 1, satisfied: 0, share: null });
  assert.equal(counts.get(elsewhere.slug)?.payers, 0, "the API's payee doesn't count");
  assert.equal(counts.has(hidden.slug), false, "a hidden API's name isn't given away");
  assert.equal((await feedbackCounts(db)).get(g.slug)?.payers, 7, "the team wallet counts only when it isn't named; the owner never does");
  assert.equal((await feedbackCounts(db, { nowMs: Date.now() + 31 * 86_400_000 })).get(g.slug)?.payers, 0);

  // The owner sees the request a rating is about, whatever the case of the hash in the call log, and no unrated call.
  await db.insert(schema.gatewayCalls).values({ gatewayId: g.id, method: "GET", path: "/report/0x1", status: 200, settled: true, tx: upper(firstTx), latencyMs: 5, rail: "usdg" });
  const mine = await feedbackForOwner(db, g.id, 100);
  assert.equal(mine.length, 9);
  const about = mine.find((r) => r.tx === firstTx);
  assert.deepEqual([about?.why, about?.path], ["holders list was empty", "/report/0x1"]);
});

test("the link: opening it with /good or /bad rates the answer; anything else records nothing", async () => {
  const db = await ready;
  const { GET, POST, HEAD } = await import("@/app/f/[...path]/route");
  const open = (path: string, by: typeof GET = GET) => {
    const url = new URL(`https://autonomo.fun/f/${path}`);
    return by(new NextRequest(url), { params: Promise.resolve({ path: url.pathname.split("/").slice(2) }) });
  };
  const g = await gateway(db);
  const code = await paid(db, g.id);

  process.env.FEEDBACK = "off";
  assert.equal(feedbackEnabled(), false);
  assert.equal((await open(`${code}/good`)).status, 503);
  process.env.FEEDBACK = "on";

  const help = await (await open(code)).json();
  assert.deepEqual([help.saved, help.good.endsWith(`/f/${code}/good`), help.bad.endsWith(`/f/${code}/bad?why=wrong`)], [false, true, true]);
  assert.equal(HEAD().status, 204);
  assert.equal((await open(`${code}/maybe`)).status, 404);
  assert.equal((await open("nope/good")).status, 404);
  assert.equal((await open(`${newCode()}/good`)).status, 404);

  const saved = await open(`${code.toLowerCase()}/bad?why=price%20was%20an%20hour%20old`);
  assert.deepEqual([saved.status, (await saved.json()).saved, saved.headers.get("cache-control")], [200, true, "no-store"]);
  assert.equal((await feedbackForOwner(db, g.id))[0].why, "price was an hour old");
  assert.equal((await open(`${code}/good`, POST)).status, 409);

  const counts = await import("@/app/api/v1/feedback/route");
  const count = (query: string) => counts.GET(new NextRequest(`https://autonomo.fun/api/v1/feedback?${query}`));
  const summary = await count(`api=${g.slug}`);
  const body = await summary.json();
  assert.deepEqual([summary.status, body.api, body.payers, body.satisfied, body.share], [200, g.slug, 1, 0, null]);
  assert.equal(JSON.stringify(body).includes("hour old"), false, "what a payer wrote is never public");
  assert.match(summary.headers.get("cache-control") ?? "", /s-maxage=300/);
  // A second read is answered from the kept counts: the database isn't asked again.
  await rateCode(db, await paid(db, g.id), { ok: true, why: null });
  assert.equal((await (await count(`api=${g.slug}&x=1`)).json()).payers, 1);
  const none = await count("api=no-such-api");
  assert.deepEqual([none.status, none.headers.get("cache-control")], [404, "no-store"]);
  assert.equal((await count("api=../x")).status, 400);
});

test("an agent key rates its last paid answer with no code; the payment's own answer is never changed", async () => {
  const db = await ready;
  const { rater, withFeedback } = await import("@/lib/feedback/feedback-mcp");
  const { CHARGE_META } = await import("@/lib/mcp/allowance-mode");
  const [a, b] = [await gateway(db), await gateway(db)];
  const key = { id: `0x${"c1".repeat(32)}`, owner: wallet() };
  const answers: Record<string, object | undefined> = {};
  const inner: AllowancePayer = { call: async () => ({ content: [{ type: "text", text: "{}" }], _meta: { [CHARGE_META]: answers.next } }), status: async () => ({ left: "1" }) };
  const payer = withFeedback(inner, key);
  const rate = rater(key)!;

  assert.equal((await rate({ good: true })).saved, false, "nothing was paid yet");
  answers.next = { charged: null, repeatOf: txHash() };
  await payer.call(a.slug, "/");
  answers.next = { charged: null, pending: "0.02 USDG", transaction: txHash() };
  await payer.call(a.slug, "/");
  assert.equal((await rate({ good: true })).saved, false, "a repeat or a held answer isn't one to rate");

  answers.next = { charged: "0.02 USDG", transaction: txHash() };
  assert.deepEqual(await payer.call(a.slug, "/"), { content: [{ type: "text", text: "{}" }], _meta: { [CHARGE_META]: answers.next } });
  await new Promise((r) => setTimeout(r, 5));
  answers.next = { charged: "0.02 USDG", transaction: txHash() };
  await payer.call(b.slug, "/");
  assert.deepEqual(await payer.status(), { left: "1" });

  // The very last answer was b's; naming a rates a's. Another key has nothing here.
  assert.equal((await rater({ id: `0x${"d2".repeat(32)}` })!({ good: true })).saved, false);
  const last = await rate({ good: false, why: "stale" });
  assert.deepEqual([last.saved, last.message.startsWith(`${b.slug}:`)], [true, true]);
  assert.equal((await rate({ good: true })).saved, false, "once per answer");
  assert.equal((await rate({ good: true, api: a.slug })).saved, true);
  assert.deepEqual((await rateLast(db, key.id, { ok: true, why: null }, "no-such-api")).result, "unknown");

  process.env.FEEDBACK = "off";
  assert.equal(rater(key), null);
  assert.equal(withFeedback(inner, key), inner);
  process.env.FEEDBACK = "on";
});

test("the tool: with a key it takes no code, without one it does; it isn't there while feedback is off", async () => {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
  const { hostedServer } = await import("@/lib/mcp/hosted");
  const { passThrough } = await import("@/lib/mcp/x402-pass");
  const { rater } = await import("@/lib/feedback/feedback-mcp");
  const db = await ready;
  const code = await paid(db, (await gateway(db)).id);
  const connect = async (options: Partial<Parameters<typeof hostedServer>[0]>) => {
    const [mine, theirs] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "1" });
    await Promise.all([hostedServer({ origin: "https://autonomo.fun", ...options }).connect(theirs), client.connect(mine)]);
    return client;
  };
  const toolOf = async (client: Awaited<ReturnType<typeof connect>>) => (await client.listTools()).tools.find((t) => t.name === "rate_answer");
  const inputs = (t: Awaited<ReturnType<typeof toolOf>>) => Object.keys(t?.inputSchema.properties ?? {}).sort();

  assert.equal(await toolOf(await connect({})), undefined);
  const payer: AllowancePayer = { call: async () => ({ content: [] }), status: async () => ({}) };
  assert.deepEqual(inputs(await toolOf(await connect({ allowance: payer, rate: rater({ id: "0x1" }) }))), ["api", "good", "why"]);
  const open = await connect({ rate: rater(null) });
  assert.deepEqual(inputs(await toolOf(open)), ["code", "good", "why"]);
  assert.equal((await open.callTool({ name: "rate_answer", arguments: { good: true, code } })).isError ?? false, false);
  assert.equal((await open.callTool({ name: "rate_answer", arguments: { good: true, code } })).isError, true);

  // A wallet's paid answer over MCP says its code after the answer; an answer with no link is as before.
  const answer = (headers: Record<string, string>) => passThrough({ url: "https://autonomo.fun/x/a/b", payment: { x: 1 }, fetch: async () => new Response("{}", { headers }) });
  const withLink = await answer({ [FEEDBACK_HEADER]: feedbackLink("https://autonomo.fun", code) });
  assert.deepEqual([withLink.content.length, withLink.content[0].text, withLink.content[1].text.includes(code)], [2, "{}", true]);
  assert.equal((await answer({})).content.length, 1);
});
