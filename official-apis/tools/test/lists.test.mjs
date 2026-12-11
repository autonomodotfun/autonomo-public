// Offline tests for reading a whole Blockscout list in pages (api/_lib.js blockscoutList): Blockscout is stubbed.
// Run from official-apis/tools: node --test test/

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

process.env.BLOCKSCOUT_KEY ??= "test-key";
process.env.BLOCKSCOUT_RPS = "1000"; // no waiting between stubbed requests
const { blockscoutList, LIST_MAX, LIST_PAGE } = await import("../api/_lib.js");

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Blockscout with a list of `total` rows (capped at LIST_MAX, as Blockscout's is). Records every request's params. */
function stub(total) {
  const asked = [];
  globalThis.fetch = async (url) => {
    const p = new URL(String(url)).searchParams;
    asked.push(Object.fromEntries([...p].filter(([k]) => k !== "apikey")));
    const all = Math.min(total, LIST_MAX);
    const page = Number(p.get("page") ?? 1);
    const size = Number(p.get("offset") ?? LIST_MAX);
    const rows = Array.from({ length: Math.max(0, Math.min(size, all - (page - 1) * size)) }, (_, i) => ({ hash: `0x${((page - 1) * size + i).toString(16)}` }));
    // An empty page comes back as a message, the way Blockscout's Etherscan-style API answers it.
    const body = rows.length ? { status: "1", message: "OK", result: rows } : { status: "0", message: "No transactions found", result: [] };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
  return asked;
}
const inOrder = (rows, n) => rows.length === n && rows.every((r, i) => r.hash === `0x${i.toString(16)}`);

test("a short list takes one request of one page", async () => {
  const asked = stub(240);
  const rows = await blockscoutList("txlist", { address: "0xabc" });
  assert.ok(inOrder(rows, 240));
  assert.equal(asked.length, 1);
  assert.deepEqual([asked[0].page, asked[0].offset, asked[0].sort, asked[0].action, asked[0].module], ["1", String(LIST_PAGE), "asc", "txlist", "account"]);
});

test("a full list is read in ten pages, the same rows in the same order as one request", async () => {
  const asked = stub(25_000);
  const rows = await blockscoutList("tokentx", { contractaddress: "0xdef", address: "0xabc" });
  assert.ok(inOrder(rows, LIST_MAX));
  assert.deepEqual(asked.map((a) => Number(a.page)), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.ok(asked.every((a) => a.offset === String(LIST_PAGE) && a.contractaddress === "0xdef" && a.address === "0xabc"));
});

test("a list a little over one page: the pages past its end come back empty and add nothing", async () => {
  stub(2_500);
  assert.ok(inOrder(await blockscoutList("txlistinternal", { address: "0xabc" }), 2_500));
  stub(LIST_PAGE);
  assert.ok(inOrder(await blockscoutList("txlistinternal", { address: "0xabc" }), LIST_PAGE));
});

test("a caller that names a page or a page size gets exactly that request", async () => {
  const asked = stub(5_000);
  const rows = await blockscoutList("tokentx", { address: "0xabc", sort: "desc", page: 1, offset: 200 });
  assert.equal(rows.length, 200);
  assert.equal(asked.length, 1);
  assert.deepEqual([asked[0].page, asked[0].offset, asked[0].sort], ["1", "200", "desc"]);
});

test("a page that fails fails the list: a list is never returned with a hole in it", async () => {
  stub(25_000);
  const pages = globalThis.fetch;
  globalThis.fetch = async (url) => (new URL(String(url)).searchParams.get("page") === "7" ? new Response("nope", { status: 400 }) : pages(url));
  await assert.rejects(blockscoutList("txlist", { address: "0xabc" }), /Blockscout answered 400/);
});

test("a page that keeps failing is tried twice, not four times: a slow page gets longer tries instead", async () => {
  stub(25_000);
  const pages = globalThis.fetch;
  let seventh = 0;
  globalThis.fetch = async (url) => (new URL(String(url)).searchParams.get("page") === "7" ? (seventh++, new Response("busy", { status: 503 })) : pages(url));
  await assert.rejects(blockscoutList("txlist", { address: "0xabc" }), /didn't answer/);
  assert.equal(seventh, 2);
});
