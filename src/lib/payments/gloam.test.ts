// A Gloam cash-out lands in the API's splitter before the call. These tests run the real gateway code (gloam.ts) on
// the app's local database (PGlite, real migrations); only the chain is stubbed, through fetch.
// Run: npx tsx --conditions=react-server --test src/lib/payments/gloam.test.ts

import assert from "node:assert/strict";
import { before, test } from "node:test";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { encodeAbiParameters, keccak256, padHex, toHex, type Hex } from "viem";
import { getDb, schema } from "@/db";
import type { Gateway } from "@/db/schema";
import { OFFICIAL_OWNER } from "@/lib/directory/track-record";
import { GLOAM_USDG, GLOAM_VAULT } from "@/lib/payments/gloam-check";
import * as gloam from "@/lib/payments/gloam";
import { blankPg } from "../../../scripts/test-pg.mjs";

const SPLITTER = "0x5b1170005b1170005b1170005b1170005b117000"; // the API's splitter
const TRANSFER = keccak256(toHex("Transfer(address,address,uint256)"));
const UNSHIELDED = keccak256(toHex("Unshielded(bytes32,address,address,uint256)"));
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** The cash-outs "on chain", by transaction: what was cashed out, what arrived, and when it landed (unix seconds). */
const cashouts = new Map<string, { gross: bigint; received: bigint; at: number }>();

function rpc(method: string, params: unknown[]) {
  const hex = (n: bigint | number) => toHex(BigInt(n));
  const hash = `0x${"dd".repeat(32)}`;
  if (method === "eth_call") return encodeAbiParameters([{ type: "uint16" }], [25]); // the vault's fee, 25 bps
  if (method === "eth_getBlockByNumber") {
    // Each cash-out sits in its own block, numbered by when it landed.
    const at = parseInt(String(params[0]), 16);
    return { number: params[0], hash, parentHash: hash, timestamp: hex(at), transactions: [], gasLimit: "0x1", gasUsed: "0x1", baseFeePerGas: "0x1", difficulty: "0x0", logsBloom: `0x${"00".repeat(256)}`, miner: GLOAM_VAULT, nonce: "0x0000000000000000", sha3Uncles: hash, size: "0x1", stateRoot: hash, receiptsRoot: hash, transactionsRoot: hash, extraData: "0x", uncles: [] };
  }
  if (method === "eth_getTransactionReceipt") {
    const tx = String(params[0]).toLowerCase();
    const c = cashouts.get(tx);
    if (!c) return null;
    const base = { blockHash: hash, blockNumber: hex(c.at), transactionHash: tx, transactionIndex: "0x0", removed: false };
    const logs = [
      { ...base, logIndex: "0x0", address: GLOAM_VAULT, topics: [UNSHIELDED, hash, padHex(GLOAM_USDG as Hex, { size: 32 }), padHex(SPLITTER, { size: 32 })], data: padHex(hex(c.gross), { size: 32 }) },
      { ...base, logIndex: "0x1", address: GLOAM_USDG, topics: [TRANSFER, padHex(GLOAM_VAULT as Hex, { size: 32 }), padHex(SPLITTER, { size: 32 })], data: padHex(hex(c.received), { size: 32 }) },
    ];
    return { ...base, from: GLOAM_VAULT, to: GLOAM_VAULT, cumulativeGasUsed: "0x1", gasUsed: "0x1", effectiveGasPrice: "0x1", contractAddress: null, logs, logsBloom: `0x${"00".repeat(256)}`, status: "0x1", type: "0x0" };
  }
  throw new Error(`unstubbed ${method}`);
}

let api: Gateway;
let n = 0;

/** A fresh request to the API: its own path, so each test has its own quote. */
function call() {
  const path = `/answer/${++n}`;
  const request = new Request(`https://autonomo.fun/x/api${path}`, { headers: { "x-forwarded-for": `198.51.100.${n}` } });
  return { gateway: api, request, path };
}

/**
 * Lets `ms` pass for one payment, on the real clock: its quote was issued that much longer ago, and its cash-out
 * landed that much longer ago. Faking the clock itself leaves timers behind that keep the run from ending.
 */
async function later(payment: { txHash: Hex; quoteId: string }, ms: number) {
  const db = await getDb();
  await db.update(schema.gloamQuotes).set({ issuedAt: sql`${schema.gloamQuotes.issuedAt} - make_interval(secs => ${ms / 1000})` }).where(eq(schema.gloamQuotes.id, payment.quoteId));
  cashouts.get(payment.txHash)!.at -= ms / 1000;
}

async function issuedAt(quoteId: string) {
  const db = await getDb();
  const [q] = await db.select({ at: schema.gloamQuotes.issuedAt }).from(schema.gloamQuotes).where(eq(schema.gloamQuotes.id, quoteId));
  return Math.floor(q.at.getTime() / 1000);
}

/** The 402's Gloam option for a call, and a cash-out of exactly that amount landing 30 seconds later. */
async function quoteAndPay(c: ReturnType<typeof call>) {
  const accept = await gloam.issueGloamQuote({ ...c, payTo: SPLITTER, price: 10_000n });
  assert.ok(accept);
  const txHash = `0x${n.toString(16).padStart(64, "c")}` as Hex;
  cashouts.set(txHash, { gross: BigInt(accept.amount), received: 10_001n, at: Math.floor(Date.now() / 1000) + 30 });
  return { txHash, quoteId: accept.extra.quoteId };
}

before(async () => {
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    const one = (r: { id: number; method: string; params: unknown[] }) => ({ jsonrpc: "2.0", id: r.id, result: rpc(r.method, r.params) });
    return Response.json(Array.isArray(body) ? body.map(one) : one(body));
  }) as typeof fetch;
  // getDb() hands out whatever sits here: an in-memory database for this file, never ./.pglite or DATABASE_URL.
  (globalThis as unknown as { __db?: unknown }).__db = Promise.resolve(drizzle(blankPg(), { schema }));
  const db = await getDb();
  await migrate(db as never, { migrationsFolder: "drizzle" });
  [api] = await db.insert(schema.gateways).values({ slug: "api", owner: OFFICIAL_OWNER, name: "API", upstreamUrl: "https://api.example", priceUsd: "0.01" }).returning();
});

test("a payment whose call failed can retry the same request for 7 days, long after its quote expired", async () => {
  const c = call();
  const payment = await quoteAndPay(c);

  // The cash-out is in the splitter before the API is called. The API answers 503: the payment is released, and kept.
  await later(payment, MINUTE);
  const first = await gloam.redeemGloamPayment({ ...c, payment });
  assert.equal(first.ok, true);
  assert.equal(first.ok && first.retryUntil, (await issuedAt(payment.quoteId)) + gloam.RETRY_AFTER_FAILURE_S);
  await gloam.finishGloamPayment(payment, false);

  // Five minutes later, still inside the quote: accepted, and the API fails again.
  await later(payment, 5 * MINUTE);
  assert.equal((await gloam.redeemGloamPayment({ ...c, payment })).ok, true);
  await gloam.finishGloamPayment(payment, false);

  // Past the quote's 15 minutes, where the same transaction used to be refused for good.
  await later(payment, 10 * MINUTE);
  assert.equal((await gloam.redeemGloamPayment({ ...c, payment })).ok, true);
  await gloam.finishGloamPayment(payment, false);

  // Six days later the API is back: the agent gets the answer it paid for, once.
  await later(payment, 6 * DAY);
  assert.equal((await gloam.redeemGloamPayment({ ...c, payment })).ok, true);
  await gloam.finishGloamPayment(payment, true);
  const again = await gloam.redeemGloamPayment({ ...c, payment });
  assert.equal(!again.ok && again.error, "payment_used");
});

test("after 7 days a failed call's payment can't be used any more", async () => {
  const c = call();
  const payment = await quoteAndPay(c);
  await later(payment, MINUTE);
  assert.equal((await gloam.redeemGloamPayment({ ...c, payment })).ok, true);
  await gloam.finishGloamPayment(payment, false);

  await later(payment, 7 * DAY - 2 * MINUTE);
  assert.equal((await gloam.redeemGloamPayment({ ...c, payment })).ok, true, "a minute before the 7 days are over");
  await gloam.finishGloamPayment(payment, false);

  await later(payment, 2 * MINUTE);
  const late = await gloam.redeemGloamPayment({ ...c, payment });
  assert.equal(!late.ok && late.error, "retry_expired");
  assert.equal(!late.ok && late.status, 402);
});

test("a payment first sent after its quote expired is still refused: the longer time is only for a failed call", async () => {
  const c = call();
  const payment = await quoteAndPay(c);
  await later(payment, 15 * MINUTE + 1000);
  const late = await gloam.redeemGloamPayment({ ...c, payment });
  assert.equal(!late.ok && late.error, "quote_expired");

  // The next clean-up closes the expired quote. The late payment still can't be used.
  await gloam.closeExpiredQuotes();
  const closed = await gloam.redeemGloamPayment({ ...c, payment });
  assert.equal(!closed.ok && closed.error, "quote_closed");
});

test("a held payment only retries the request it paid for, and survives its quote being closed", async () => {
  const c = call();
  const payment = await quoteAndPay(c);
  await later(payment, MINUTE);
  assert.equal((await gloam.redeemGloamPayment({ ...c, payment })).ok, true);
  await gloam.finishGloamPayment(payment, false);

  // An hour later the clean-up closes every quote past its 15 minutes, this one included.
  await later(payment, 60 * MINUTE);
  await gloam.closeExpiredQuotes();
  const other = call();
  await gloam.issueGloamQuote({ ...other, payTo: SPLITTER, price: 10_000n });
  const elsewhere = await gloam.redeemGloamPayment({ ...other, payment });
  assert.equal(!elsewhere.ok && elsewhere.error, "quote_mismatch");
  assert.equal((await gloam.redeemGloamPayment({ ...c, payment })).ok, true);
  await gloam.finishGloamPayment(payment, true);
});

test("two retries at once can't both run the call", async () => {
  const c = call();
  const payment = await quoteAndPay(c);
  await later(payment, MINUTE);
  assert.equal((await gloam.redeemGloamPayment({ ...c, payment })).ok, true);
  // The first call is still running: its lock holds.
  const second = await gloam.redeemGloamPayment({ ...c, payment });
  assert.equal(!second.ok && second.error, "payment_in_use");
  await gloam.finishGloamPayment(payment, true);
});

/** How many quotes are on file, open or not. */
async function quotesOnFile() {
  const db = await getDb();
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.gloamQuotes);
  return n;
}

test("a flood of unpaid 402s from many addresses stops at the ceiling, and writes nothing after it", async () => {
  const db = await getDb();
  await gloam.closeExpiredQuotes();
  const [{ open }] = await db.select({ open: sql<number>`count(*)::int` }).from(schema.gloamQuotes).where(eq(schema.gloamQuotes.open, true));

  // Every quote comes from its own address, so the limit per visitor never applies.
  const flood = Array.from({ length: gloam.MAX_OPEN_QUOTES - open }, (_, i) => ({
    id: `flood-${i}`,
    gatewayId: api.id,
    method: "GET",
    path: `/flood/${i}`,
    payTo: SPLITTER,
    gross: String(50_000_000 + i),
    price: "10000",
    requester: `flood-${i}`,
  }));
  for (let i = 0; i < flood.length; i += 200) await db.insert(schema.gloamQuotes).values(flood.slice(i, i + 200));

  const before = await quotesOnFile();
  assert.equal(await gloam.issueGloamQuote({ ...call(), payTo: SPLITTER, price: 10_000n }), null, "the 402 goes out without the Gloam option");
  assert.equal(await gloam.issueGloamQuote({ ...call(), payTo: SPLITTER, price: 10_000n }), null);
  assert.equal(await quotesOnFile(), before, "no quote was written");

  // The flood's quotes run out after 15 minutes like any other, and the option is back.
  await db.update(schema.gloamQuotes).set({ issuedAt: sql`now() - interval '16 minutes'` }).where(sql`${schema.gloamQuotes.id} like 'flood-%'`);
  await gloam.closeExpiredQuotes();
  assert.ok(await gloam.issueGloamQuote({ ...call(), payTo: SPLITTER, price: 10_000n }));
});

test("one visitor still holds 20 open quotes at most", async () => {
  const request = new Request("https://autonomo.fun/x/api/same", { headers: { "x-forwarded-for": "203.0.113.7" } });
  const ask = () => gloam.issueGloamQuote({ gateway: api, request, path: "/same", payTo: SPLITTER, price: 10_000n });
  for (let i = 0; i < 20; i++) assert.ok(await ask(), `quote ${i + 1}`);
  assert.equal(await ask(), null);
});

test("the 402 offers Gloam on official APIs only, but any API that took a payment still lets it retry", () => {
  const official = { acceptUsdg: true, owner: OFFICIAL_OWNER };
  const creators = { acceptUsdg: true, owner: "0x00000000000000000000000000000000000c0de0" };
  assert.equal(gloam.gloamOfferedFor(official), true);
  assert.equal(gloam.gloamOfferedFor(creators), false);
  assert.equal(gloam.gloamEnabledFor(creators), true, "a payment made before the offer narrowed can still be used");
  assert.equal(gloam.gloamOfferedFor({ ...official, acceptUsdg: false }), false);

  process.env.GLOAM_CASHOUT = "off";
  assert.equal(gloam.gloamOfferedFor(official), false);
  assert.equal(gloam.gloamEnabledFor(creators), false);
  delete process.env.GLOAM_CASHOUT;
});
