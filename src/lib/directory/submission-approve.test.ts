// Approving a directory submission: what's checked, what's published, and what's refused. The database is the app's
// local one (PGlite, real migrations); the network is stubbed.
// Run: npx tsx --conditions=react-server --test src/lib/directory/submission-approve.test.ts

import assert from "node:assert/strict";
import { afterEach, before, test } from "node:test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { getDb, schema } from "@/db";
import { readEndpoint } from "./attach-endpoint";
import { mergeSubmission, publishSubmission } from "./publish-submission";
import { checkSubmission, checkWebsite, findDuplicates, pricesIn, readSubmitted, wrongPrices, type CheckDeps } from "./submission-check";
import { blankPg } from "../../../scripts/test-pg.mjs";

const USDC_BASE = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const PAYEE = "0xaf48a5ab32ef96ee7a72ed6ed4534be1bc928c73";

const paid = (amount = "2000", extra: object = {}) => ({
  x402Version: 2,
  resource: { description: "Reads one page." },
  accepts: [{ scheme: "exact", network: "eip155:8453", asset: USDC_BASE, payTo: PAYEE, amount, extra: { name: "USD Coin" } }],
  ...extra,
});
function answer(status: number, header?: object, type = "application/json") {
  const headers = new Headers({ "content-type": type });
  if (header) headers.set("payment-required", Buffer.from(JSON.stringify(header)).toString("base64"));
  return new Response("{}", { status, headers });
}

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

let called: string[] = [];
/** Answers each "METHOD host" with the given response; everything else is a web page. */
function network(routes: Record<string, () => Response>) {
  called = [];
  globalThis.fetch = (async (url: URL | string, init?: RequestInit) => {
    const u = new URL(String(url));
    const key = `${init?.method ?? "GET"} ${u.hostname}`;
    called.push(`${key}${u.pathname}`);
    return routes[key]?.() ?? answer(200, undefined, "text/html");
  }) as typeof fetch;
}
const deps: CheckDeps = {
  read: readEndpoint,
  safe: async (origin) => (origin.includes("inside") ? { ok: false, error: "That address points to a private network, so we can't reach it." } : { ok: true }),
  fetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
};

const TEXT = "Reads a public page and returns its title, image and text.";
type Extra = Partial<typeof schema.submissions.$inferInsert>;
async function submit(name: string, host: string, extra: Extra = {}) {
  const db = await getDb();
  const [s] = await db
    .insert(schema.submissions)
    .values({ name, description: TEXT, category: "service", website: `https://${host}`, endpointUrl: `https://${host}/v1/read?url=https://a.example`, ...extra })
    .returning();
  return s;
}
const form = (s: typeof schema.submissions.$inferSelect, change: object = {}) => ({
  id: s.id,
  description: s.description,
  category: s.category,
  website: s.website,
  endpointUrl: s.endpointUrl ?? "",
  separate: false,
  ...change,
});
const statusOf = async (id: number) => {
  const db = await getDb();
  const [s] = await db.select().from(schema.submissions).where(eq(schema.submissions.id, id));
  return s;
};
const listing = async (slug: string) => {
  const db = await getDb();
  const [p] = await db.select().from(schema.projects).where(eq(schema.projects.slug, slug));
  const endpoints = p ? await db.select().from(schema.endpoints).where(eq(schema.endpoints.projectId, p.id)) : [];
  return { p, endpoints };
};

before(async () => {
  // getDb() hands out whatever sits here: an in-memory database for this file, never ./.pglite or DATABASE_URL.
  (globalThis as unknown as { __db?: unknown }).__db = Promise.resolve(drizzle(blankPg(), { schema }));
  await migrate((await getDb()) as never, { migrationsFolder: "drizzle" });
});

test("approving publishes the listing with the paid address's own price, chain and wallet", async () => {
  network({ "GET one.example.net": () => answer(402, paid()) });
  const s = await submit("Page Reader", "one.example.net", { twitter: "reader" });
  const r = await publishSubmission(form(s, { description: "Reads a page.  Edited by the reviewer.", category: "tooling" }), deps);
  assert.ok(r.ok, !r.ok ? r.error : "");
  assert.equal(r.slug, "page-reader");
  const { p, endpoints } = await listing("page-reader");
  assert.equal(p.description, "Reads a page. Edited by the reviewer.");
  assert.equal(p.category, "tooling");
  assert.equal(p.twitter, "reader");
  assert.equal(p.source, "submission");
  assert.equal(p.host, "one.example.net");
  assert.equal(p.endpointCount, 1);
  assert.equal(Number(p.minPriceUsd), 0.002);
  assert.deepEqual(p.networks, ["base"]);
  assert.equal(endpoints.length, 1);
  assert.equal(endpoints[0].url, "https://one.example.net/v1/read", "the example query isn't stored");
  assert.equal(endpoints[0].payTo, PAYEE);
  const after = await statusOf(s.id);
  assert.equal(after.status, "approved");
  assert.equal(after.projectId, p.id);

  const again = await publishSubmission(form(s), deps);
  assert.equal(again.ok, false, "a second click publishes nothing");
});

test("two clicks at once publish one listing", async () => {
  network({ "GET twice.example.net": () => answer(402, paid()) });
  const s = await submit("Twice", "twice.example.net");
  const results = await Promise.all([publishSubmission(form(s), deps), publishSubmission(form(s), deps)]);
  assert.equal(results.filter((r) => r.ok).length, 1);
  const { p } = await listing("twice");
  assert.ok(p);
  assert.equal((await listing("twice-2")).p, undefined);
});

test("a paid address that can't be read publishes nothing, and clearing it does", async () => {
  network({ "GET down.example.net": () => answer(500) });
  const s = await submit("Down", "down.example.net");
  const r = await publishSubmission(form(s), deps);
  assert.ok(!r.ok);
  assert.match(r.error, /answered 500/);
  assert.equal((await statusOf(s.id)).status, "pending");
  assert.equal((await listing("down")).p, undefined);

  const without = await publishSubmission(form(s, { endpointUrl: "" }), deps);
  assert.ok(without.ok);
  const { p, endpoints } = await listing("down");
  assert.equal(p.endpointCount, 0);
  assert.equal(endpoints.length, 0);
});

test("a listing that may be the same needs a yes before a second one is made", async () => {
  network({ "GET dup.example.net": () => answer(402, paid()) });
  const db = await getDb();
  await db.insert(schema.projects).values({ slug: "already", name: "Already", category: "service", host: "dup.example.net", source: "bazaar:cdp" });
  const s = await submit("Dup", "dup.example.net");
  const r = await publishSubmission(form(s), deps);
  assert.ok(!r.ok);
  assert.match(r.error, /\/projects\/already/);
  assert.equal((await statusOf(s.id)).status, "pending");

  const yes = await publishSubmission(form(s, { separate: true }), deps);
  assert.ok(yes.ok, !yes.ok ? yes.error : "");
  assert.equal((await listing("dup")).p.host, null, "the import keeps its own listing");
});

test("an address another listing already has is never published twice, even when asked to", async () => {
  network({ "GET same.example.net": () => answer(402, paid()) });
  const first = await submit("Same", "same.example.net");
  assert.ok((await publishSubmission(form(first), deps)).ok);
  const second = await submit("Other Name", "same.example.net");
  const r = await publishSubmission(form(second, { separate: true }), deps);
  assert.ok(!r.ok);
  assert.match(r.error, /already listed under \/projects\/same/);
  assert.equal((await listing("other-name")).p, undefined, "the half-made listing is taken down");
  assert.equal((await statusOf(second.id)).status, "pending");
});

test("a duplicate can be settled into the listing that's there, leaving its text alone", async () => {
  network({ "GET merge.example.net": () => answer(402, paid("10000")) });
  const db = await getDb();
  await db.insert(schema.projects).values({ slug: "merge-into", name: "Merge", description: "Kept.", category: "service", host: "merge.example.net", source: "bazaar:cdp" });
  const s = await submit("Merge Again", "merge.example.net");
  const r = await mergeSubmission({ id: s.id, into: "merge-into", endpointUrl: s.endpointUrl! }, deps);
  assert.ok(r.ok, !r.ok ? r.error : "");
  const { p, endpoints } = await listing("merge-into");
  assert.equal(p.description, "Kept.");
  assert.equal(endpoints.length, 1);
  assert.equal(Number(p.minPriceUsd), 0.01);
  assert.equal((await statusOf(s.id)).projectId, p.id);
  assert.equal((await mergeSubmission({ id: s.id, into: "merge-into", endpointUrl: "" }, deps)).ok, false);
});

test("settling into an Autonomo API changes nothing on it", async () => {
  network({ "GET gw.example.net": () => answer(402, paid()) });
  const db = await getDb();
  await db.insert(schema.projects).values({ slug: "our-api", name: "Our API", category: "service", source: "gateway" });
  const s = await submit("Gateway", "gw.example.net");
  const r = await mergeSubmission({ id: s.id, into: "our-api", endpointUrl: s.endpointUrl! }, deps);
  assert.ok(r.ok);
  assert.equal((await listing("our-api")).endpoints.length, 0);
  assert.equal(called.length, 0);
});

test("a paid address that takes POST only, or asks for POST, is added as POST", async () => {
  network({ "GET post.example.net": () => answer(405), "POST post.example.net": () => answer(402, paid()) });
  let r = await readSubmitted("https://post.example.net/chat", deps);
  assert.ok(r.ok);
  assert.equal(r.method, "POST");

  const asks = paid("2000", { extensions: { bazaar: { info: { input: { type: "http", method: "POST" } } } } });
  network({ "GET either.example.net": () => answer(402, asks), "POST either.example.net": () => answer(402, asks) });
  r = await readSubmitted("https://either.example.net/chat", deps);
  assert.ok(r.ok);
  assert.equal(r.method, "POST");

  // A free answer to GET says so; it isn't POSTed to.
  network({ "GET free.example.net": () => answer(200) });
  r = await readSubmitted("https://free.example.net/x", deps);
  assert.ok(!r.ok);
  assert.match(r.error, /answered 200/);
  assert.deepEqual(called, ["GET free.example.net/x"]);
});

test("nothing on a private network is called, and http becomes https", async () => {
  network({ "GET plain.example.net": () => answer(402, paid()) });
  const inside = await readSubmitted("https://inside.example.net/x", deps);
  assert.equal(inside.ok, false);
  assert.equal((await checkWebsite("https://inside.example.net", null, deps)).note?.includes("private network"), true);
  assert.equal(called.length, 0);
  const r = await readSubmitted("http://plain.example.net/x", deps);
  assert.ok(r.ok);
  assert.equal(r.url, "https://plain.example.net/x");
});

test("a 402 with an endless body is given up on", async () => {
  let sent = 0;
  globalThis.fetch = (async () =>
    new Response(
      new ReadableStream({
        pull(c) {
          sent += 64_000;
          c.enqueue(new Uint8Array(64_000).fill(32));
        },
      }),
      { status: 402 },
    )) as typeof fetch;
  const r = await readEndpoint("https://endless.example.net/x");
  assert.equal(r.ok, false);
  assert.ok(sent < 1_000_000, `${sent} bytes read`);
});

test("a website that's raw JSON gives way to their GitHub", async () => {
  network({ "GET api.example.net": () => answer(200), "GET gone.example.net": () => answer(404) });
  const r = await checkWebsite("https://api.example.net", "https://github.com/them/kit", deps);
  assert.equal(r.website, "https://github.com/them/kit");
  assert.match(r.note!, /raw JSON/);
  assert.equal((await checkWebsite("https://api.example.net", null, deps)).website, "https://api.example.net");
  assert.match((await checkWebsite("https://gone.example.net", null, deps)).note!, /404/);
  assert.deepEqual(await checkWebsite("http://page.example.net", null, deps), { website: "https://page.example.net" });
});

test("two APIs by the same people on one GitHub aren't taken for the same one", async () => {
  network({ "GET kit-a.example.net": () => answer(402, paid()), "GET kit-b.example.net": () => answer(402, paid()) });
  const site = { website: "https://github.com/them/toolkit" };
  const a = await submit("Kit receipts", "kit-a.example.net", site);
  assert.ok((await publishSubmission(form(a), deps)).ok);
  const b = await submit("Kit wallets", "kit-b.example.net", site);
  const dup = await findDuplicates(b, null);
  assert.deepEqual(dup.map((d) => [d.slug, d.certain]), [["kit-receipts", false]]);
  assert.ok((await publishSubmission(form(b), deps)).ok, "a shared site alone doesn't hold it up");
});

test("an edit request points at the listing it's about", async () => {
  const db = await getDb();
  await db.insert(schema.projects).values({ slug: "asked-about", name: "Asked", category: "service", source: "bazaar:cdp" });
  const s = await submit("New name", "asked.example.net", { endpointUrl: null, reviewNote: "Edit request for /projects/asked-about" });
  const dup = await findDuplicates(s, null);
  assert.equal(dup[0].slug, "asked-about");
  assert.equal(dup[0].certain, true);
  const none = await submit("Odd", "odd.example.net", { endpointUrl: null, reviewNote: "Edit request for /projects/' or 1=1 --" });
  assert.deepEqual(await findDuplicates(none, null), []);
});

test("the reviewer is told when the text's price isn't the real one", async () => {
  network({ "GET price.example.net": () => answer(402, paid("2000")) });
  const s = await submit("Priced", "price.example.net", { description: "A link preview for $0.005 a call, paid in USDC on Base." });
  const c = await checkSubmission(s, deps);
  assert.ok(c.read?.ok);
  assert.match(c.notes.join(" "), /mentions \$0.005; the paid address asks \$0.002/);

  assert.deepEqual(pricesIn("costs $0.05, 0.05 USDC or 5 cents; 24 hours; 1,000 USDC"), [0.05, 0.05, 0.05, 1000]);
  assert.deepEqual(pricesIn("Reads 100 pages in 3 languages since 2024."), []);
  assert.deepEqual(wrongPrices("5 cents a call", "0.05"), []);
  assert.deepEqual(wrongPrices("$0.06 a call", "0.05"), [0.06]);
});

test("links that aren't https are refused, with the submission left waiting", async () => {
  network({ "GET links.example.net": () => answer(402, paid()) });
  const s = await submit("Links", "links.example.net");
  for (const website of ["http://links.example.net", "javascript:alert(1)", "not a url"]) {
    assert.equal((await publishSubmission(form(s, { website }), deps)).ok, false, website);
  }
  assert.equal((await publishSubmission(form(s, { description: "  " }), deps)).ok, false);
  assert.equal((await statusOf(s.id)).status, "pending");
  assert.equal((await publishSubmission(form(s, { id: Number.NaN }), deps)).ok, false);
});
