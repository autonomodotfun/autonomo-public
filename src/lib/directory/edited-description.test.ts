// A description edited in /admin outlives the next import; one nobody edited is still refreshed. The database is the
// app's local one (PGlite, real migrations); the two catalogs the import reads are stubbed.
// Run: npx tsx --conditions=react-server --test src/lib/directory/edited-description.test.ts

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { getDb, schema } from "@/db";
import { importBazaar } from "./bazaar-import";
import { editListing, parseListingFields } from "./edit-listing";
import { blankPg } from "../../../scripts/test-pg.mjs";

const HOSTS = ["edited", "logo-only", "untouched"];
const realFetch = globalThis.fetch;

/** Runs the import with one paid address per host, each with this text and number of calls. */
async function runImport(text: string, calls: number) {
  const items = HOSTS.map((h) => ({
    resource: `https://${h}.example.net/v1/price`,
    description: `${text} (${h})`,
    accepts: [{ network: "eip155:8453", amount: "2000", payTo: "0xaf48a5ab32ef96ee7a72ed6ed4534be1bc928c73", scheme: "exact" }],
    quality: { l30DaysTotalCalls: calls, l30DaysUniquePayers: 2 },
  }));
  globalThis.fetch = (async (url: URL | string) =>
    Response.json(String(url).includes("coinbase") ? { items, pagination: { total: items.length } } : { items: [], pagination: { total: 0 } })) as typeof fetch;
  await importBazaar({ log: () => {} });
}
const listing = async (host: string) => {
  const [p] = await (await getDb()).select().from(schema.projects).where(eq(schema.projects.host, `${host}.example.net`));
  return p;
};
async function edit(host: string, change: { description?: string; logoUrl?: string }) {
  const p = await listing(host);
  const form = { description: p.description, website: p.website ?? "", docs: "", github: "", twitter: "", logoUrl: "", ...change };
  const parsed = parseListingFields(form);
  assert.ok(parsed.ok);
  assert.ok((await editListing(p.slug, parsed.fields)).ok);
}

before(async () => {
  // getDb() hands out whatever sits here: an in-memory database for this file, never ./.pglite or DATABASE_URL.
  (globalThis as unknown as { __db?: unknown }).__db = Promise.resolve(drizzle(blankPg(), { schema }));
  await migrate((await getDb()) as never, { migrationsFolder: "drizzle" });
  // Imported texts can hold line breaks, which the form turns into spaces: that isn't an edit.
  await runImport("BTC price,\nlive", 10);
});
after(() => {
  globalThis.fetch = realFetch;
});

test("an edited description stays after the next imports, and the numbers are still refreshed", async () => {
  await edit("edited", { description: "Prices, forex rates and insider buys.", logoUrl: "https://edited.example.net/logo.webp" });
  await runImport("BTC price, newer", 20);
  await edit("edited", { description: "Prices, forex rates, insider buys and web search." });
  await runImport("BTC price, newest", 30);
  const p = await listing("edited");
  assert.equal(p.description, "Prices, forex rates, insider buys and web search.");
  assert.equal(p.source, "edited:bazaar:cdp");
  assert.equal(p.calls30d, 30);
});

test("a listing that only got a logo keeps the logo and still gets the import's description", async () => {
  await runImport("ETH price,\nlive", 40);
  await edit("logo-only", { logoUrl: "https://logo-only.example.net/logo.webp" });
  await runImport("ETH price, newer", 50);
  const p = await listing("logo-only");
  assert.equal(p.description, "ETH price, newer (logo-only)");
  assert.equal(p.logoUrl, "https://logo-only.example.net/logo.webp");
  assert.equal(p.source, "bazaar:cdp");
});

test("a listing nobody edited is refreshed as before", async () => {
  await runImport("SOL price", 60);
  const p = await listing("untouched");
  assert.equal(p.description, "SOL price (untouched)");
  assert.equal(p.source, "bazaar:cdp");
});
