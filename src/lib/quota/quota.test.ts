// The holder quota: its rules, its rows, and a call through the gateway's quota step with a stand-in API. The database
// here is a real Postgres running in memory (PGlite) with every migration applied, so the SQL is the SQL production runs.
// No network.
// Run: npx tsx --conditions=react-server --test src/lib/quota/quota.test.ts

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { schema, type DB } from "@/db";
import type { Gateway } from "@/db/schema";
import { averageBalance } from "@/lib/payments/holder-rules";
import {
  issuePass,
  QUOTA_HEADER,
  QUOTA_LEFT_HEADER,
  quotaCallsFor,
  quotaCallsOf,
  starterCalls,
  quotaEnabled,
  quotaExpiry,
  quotaLeftText,
  quotaMaxCallAtomic,
  quotaMessage,
  quotaPoolAtomic,
  quotaPriceAtomic,
  quotaWeight,
  readPass,
  quotaAgentsEnabled,
  freshIssued,
  linkMessage,
  unlinkMessage,
} from "@/lib/quota/quota-rules";
import { agentsOf, holdersOf, linkAgent, quotaSummary, quotaUsed, returnQuotaCall, takeQuotaCall, unlinkAgent } from "@/lib/quota/quota-store";
import { quotaCovers, tryQuotaCall } from "@/lib/quota/quota-gateway";
import { lastSettleDay, settleQuota, type QuotaChain } from "@/lib/quota/quota-settle";
import { blankPg } from "../../../scripts/test-pg.mjs";

const KEY = "k".repeat(40);
process.env.SESSION_SECRET = KEY;
process.env.HOLDER_QUOTA = "on";
process.env.HOLDER_QUOTA_AGENTS = "on";

let database: Promise<DB> | undefined;
/** One in-memory Postgres for the whole file, migrated the way `npm run db:migrate` does it. */
function testDb() {
  database ??= (async () => {
    const db = drizzle(blankPg(), { schema });
    await migrate(db, { migrationsFolder: "drizzle" });
    return db as unknown as DB;
  })();
  return database;
}

// Every test uses its own wallets, APIs and days, so they can share the one database.
let n = 0;
const wallet = () => `0x${(++n).toString(16).padStart(40, "a")}`;
const OFFICIAL = "0x0870df267e76ce27f81ea43273e152d0faefaa7a";

async function gateway(db: DB, over: Partial<typeof schema.gateways.$inferInsert> = {}): Promise<Gateway> {
  const [row] = await db
    .insert(schema.gateways)
    .values({ slug: `api-${++n}`, owner: OFFICIAL, name: "Test API", upstreamUrl: "https://example.com", priceUsd: "0.01", ...over })
    .returning();
  return row;
}

// ---------- the rules ----------

test("the tier comes from the day average: just under and just over each threshold", () => {
  assert.equal(quotaCallsFor(0), 0);
  assert.equal(quotaCallsFor(999_999.99), 0);
  assert.equal(quotaCallsFor(1_000_000), 10);
  assert.equal(quotaCallsFor(4_999_999.99), 10);
  assert.equal(quotaCallsFor(5_000_000), 50);
  assert.equal(quotaCallsFor(80_000_000), 50);
  assert.equal(quotaCallsFor(Number.NaN), 0);
});

test("a wallet that bought today has no quota until tomorrow", () => {
  // Yesterday is blocks [1000, 2000). The wallet held nothing, then bought 2M tokens today, at block 2500.
  const bought = 2_000_000n * 10n ** 18n;
  const yesterday = averageBalance(bought, [{ block: 2500n, delta: bought }], 1000n, 2000n, 3000n);
  assert.equal(yesterday, 0n);
  assert.equal(quotaCallsFor(Number(yesterday / 10n ** 18n)), 0);
  // Held all of yesterday: the quota today.
  const held = averageBalance(bought, [], 1000n, 2000n, 3000n);
  assert.equal(quotaCallsFor(Number(held / 10n ** 18n)), 10);
});

test("the quota is on only when switched on and there is a key to sign passes", () => {
  assert.equal(quotaEnabled("on", KEY), true);
  assert.equal(quotaEnabled(" ON ", KEY), true);
  assert.equal(quotaEnabled("off", KEY), false);
  assert.equal(quotaEnabled("1", KEY), false);
  assert.equal(quotaEnabled("", KEY), false);
  assert.equal(quotaEnabled("on", "short"), false);
  assert.equal(quotaEnabled("on", ""), false);
});

test("the message to sign names the wallet in lower case and the UTC day", () => {
  assert.equal(quotaMessage("0xABCDEF0000000000000000000000000000000001", "2026-12-08"), "Autonomo quota · 0xabcdef0000000000000000000000000000000001 · 2026-12-08");
  assert.equal(quotaExpiry("2026-12-08"), "2026-12-09T00:00:00.000Z");
  assert.equal(quotaExpiry("2026-12-31"), "2027-01-01T00:00:00.000Z");
});

test("a call counts at the API's holder price, and the day's pool and the dearest call have defaults", () => {
  assert.equal(quotaPriceAtomic("0.01"), 5_000n);
  assert.equal(quotaPriceAtomic("0.005"), 2_500n);
  assert.equal(quotaPriceAtomic("0.010000"), 5_000n);
  assert.equal(quotaPriceAtomic(0.2), 100_000n);
  assert.equal(quotaPriceAtomic("0.000001"), 1n, "rounded up, never zero");
  assert.equal(quotaPoolAtomic(""), 63_000_000n);
  assert.equal(quotaPoolAtomic("5"), 5_000_000n);
  assert.equal(quotaPoolAtomic("-5"), 63_000_000n, "nonsense falls back to the default");
  assert.equal(quotaMaxCallAtomic(""), 100_000n);
  assert.equal(quotaLeftText(7, 10), "7/10");
  assert.equal(quotaLeftText(-1, 10), "0/10");
});

test("a call counts as one per two full cents of its holder price, and at least one", () => {
  const weightAt = (listUsd: string) => quotaWeight(quotaPriceAtomic(listUsd));
  // The official APIs' prices: $0.01 to $0.03 a call, $0.005 to $0.015 at the holder price.
  assert.equal(weightAt("0.01"), 1);
  assert.equal(weightAt("0.02"), 1);
  assert.equal(weightAt("0.03"), 1);
  // The Token Report: $0.20, $0.10 at the holder price.
  assert.equal(weightAt("0.20"), 5);
  assert.equal(weightAt("0.08"), 2);
  assert.equal(weightAt("0.04"), 1);
  assert.equal(weightAt("0.079"), 1, "only full steps of two cents count");
  assert.equal(weightAt("0.000001"), 1);
});

test("only official APIs, not the Arena's calls, and none dearer than the ceiling", () => {
  const max = quotaMaxCallAtomic("");
  assert.equal(quotaCovers({ slug: "token-price" }, true, quotaPriceAtomic("0.01"), max), true);
  assert.equal(quotaCovers({ slug: "someones-api" }, false, quotaPriceAtomic("0.01"), max), false);
  assert.equal(quotaCovers({ slug: "arena-pack" }, true, quotaPriceAtomic("0.01"), max), false);
  assert.equal(quotaCovers({ slug: "arena-trade" }, true, quotaPriceAtomic("0.01"), max), false);
  // A $0.20 report is $0.10 at the holder price: the dearest call covered.
  assert.equal(quotaCovers({ slug: "token-report" }, true, quotaPriceAtomic("0.20"), max), true);
  assert.equal(quotaCovers({ slug: "token-report" }, true, quotaPriceAtomic("0.22"), max), false, "$0.11 at the holder price is above the ceiling");
});

test("a pass works on its own day only, and only as we signed it", () => {
  const w = wallet();
  const pass = issuePass({ wallet: w.toUpperCase().replace("0X", "0x"), day: "2026-12-08", calls: 10 }, KEY)!;
  assert.deepEqual(readPass(pass, "2026-12-08", KEY), { wallet: w, day: "2026-12-08", calls: 10 });
  assert.equal(readPass(pass, "2026-12-09", KEY), null, "expired at midnight UTC");
  assert.equal(readPass(pass, "2026-12-07", KEY), null);
  assert.equal(readPass(pass, "2026-12-08", "z".repeat(40)), null, "another key");
  assert.equal(readPass(pass, "2026-12-08", "short"), null, "no key, no pass");
  assert.equal(issuePass({ wallet: w, day: "2026-12-08", calls: 10 }, "short"), null);

  const [payload, mac] = pass.split(".");
  const more = Buffer.from(JSON.stringify({ w, d: "2026-12-08", c: 50 })).toString("base64url");
  assert.equal(readPass(`${more}.${mac}`, "2026-12-08", KEY), null, "more calls than signed");
  assert.equal(readPass(`${payload}.${mac.slice(0, -1)}x`, "2026-12-08", KEY), null);
  assert.equal(readPass(`${payload}.${mac}.x`, "2026-12-08", KEY), null);
  assert.equal(readPass(payload, "2026-12-08", KEY), null);
  assert.equal(readPass("", "2026-12-08", KEY), null);
  assert.equal(readPass(null, "2026-12-08", KEY), null);

  // A sign-in cookie is signed with the session key itself: it is never a pass.
  const cookiePayload = Buffer.from(JSON.stringify({ w, d: "2026-12-08", c: 10, exp: 9e9 })).toString("base64url");
  const cookie = `${cookiePayload}.${createHmac("sha256", KEY).update(cookiePayload).digest("base64url")}`;
  assert.equal(readPass(cookie, "2026-12-08", KEY), null);

  for (const calls of [0, 1.5, 1_001]) {
    assert.equal(readPass(issuePass({ wallet: w, day: "2026-12-08", calls }, KEY), "2026-12-08", KEY), null, `${calls} calls`);
  }
});

// ---------- the rows ----------

test("10 calls are taken, the 11th is refused, and the next day starts again", async () => {
  const db = await testDb();
  const g = await gateway(db);
  const holder = wallet();
  const take = (day: string) =>
    takeQuotaCall(db, { gatewayId: g.id, holder, caller: holder, day, priceAtomic: 5_000n, weight: 1, calls: 10, poolAtomic: 20_000_000n });
  for (let i = 1; i <= 10; i++) {
    const t = await take("2026-11-01");
    assert.equal(t.ok, true);
    assert.equal(t.used, i);
  }
  assert.deepEqual(await take("2026-11-01"), { ok: false, reason: "used", used: 10 });
  assert.equal(await quotaUsed(db, holder, "2026-11-01"), 10);
  const next = await take("2026-11-02");
  assert.equal(next.ok, true);
  assert.equal(next.used, 1);
});

test("starter calls: from 1 to 9 a day, for a wallet's own tokens at the holder price's minimum, never less than its tier", () => {
  for (const [raw, n] of [[undefined, 0], ["", 0], ["0", 0], ["3", 3], [" 3 ", 3], ["9", 9], ["10", 0], ["-1", 0], ["2.5", 0], ["on", 0]] as const) assert.equal(starterCalls(raw), n, String(raw));
  const at = (averageTokens: number, minTokens = 164_000) => quotaCallsOf({ averageTokens, minTokens }, 3);
  assert.deepEqual([at(163_999), at(164_000), at(999_999), at(1_000_000), at(5_000_000)], [0, 3, 3, 10, 50]);
  assert.equal(quotaCallsOf({ averageTokens: 500_000, minTokens: 164_000 }, 0), 0, "off");
  // A token price so low that $20 is more than the first tier: the tier still counts.
  assert.equal(at(1_000_000, 2_000_000), 10);
  for (const min of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(at(500_000, min), 0, `minimum ${min}`);
  assert.equal(at(Number.NaN), 0);
});

test("a call that counts for more than a day's calls: once in 7 days, beside the day's calls", async () => {
  const db = await testDb();
  const [g, report] = [await gateway(db), await gateway(db)];
  const holder = wallet();
  const take = (day: string, weight: number, over: object = {}) =>
    takeQuotaCall(db, { gatewayId: weight > 1 ? report.id : g.id, holder, caller: holder, day, priceAtomic: weight > 1 ? 100_000n : 5_000n, weight, calls: 3, weekly: true, poolAtomic: 63_000_000n, ...over });
  assert.equal((await take("2026-10-01", 1)).ok, true);
  assert.deepEqual(await take("2026-10-01", 5, { weekly: false }), { ok: false, reason: "too-few-left", used: 1 }, "only while there are starter calls");
  const big = await take("2026-10-01", 5);
  assert.deepEqual([big.ok, big.used], [true, 1], "the report leaves the day's calls as they were");
  assert.deepEqual(await take("2026-10-01", 5), { ok: false, reason: "weekly-used", used: 1 });
  assert.equal((await take("2026-10-01", 1)).used, 2);
  assert.equal((await take("2026-10-01", 1)).used, 3);
  assert.deepEqual(await take("2026-10-01", 1), { ok: false, reason: "used", used: 3 });
  assert.equal(await quotaUsed(db, holder, "2026-10-01", 3), 3);
  assert.equal(await quotaUsed(db, holder, "2026-10-01"), 8, "all of it, at its weight");
  assert.deepEqual(await take("2026-10-07", 5), { ok: false, reason: "weekly-used", used: 0 });
  const next = await take("2026-10-08", 5);
  assert.equal(next.ok, true);
  // One the API failed is given back, and can be asked again.
  if (next.ok) await returnQuotaCall(db, next.id);
  assert.deepEqual(await take("2026-10-08", 5, { poolAtomic: 90_000n }), { ok: false, reason: "daily-limit", used: 0 }, "the pool counts it");
  assert.equal((await take("2026-10-08", 5)).ok, true);
  // For a wallet with 10 a day the same report is five of them, as ever.
  const more = wallet();
  const five = () => takeQuotaCall(db, { gatewayId: report.id, holder: more, caller: more, day: "2026-10-08", priceAtomic: 100_000n, weight: 5, calls: 10, weekly: true, poolAtomic: 63_000_000n });
  assert.deepEqual([(await five()).used, (await five()).used, await five()], [5, 10, { ok: false, reason: "used", used: 10 }]);
});

test("the day's pool stops every holder's calls once it is spent", async () => {
  const db = await testDb();
  const g = await gateway(db);
  const [a, b] = [wallet(), wallet()];
  const take = (holder: string) =>
    takeQuotaCall(db, { gatewayId: g.id, holder, caller: holder, day: "2026-11-03", priceAtomic: 5_000n, weight: 1, calls: 10, poolAtomic: 12_000n });
  assert.equal((await take(a)).ok, true);
  assert.equal((await take(b)).ok, true);
  // 10,000 spent: one more at 5,000 would pass 12,000.
  assert.deepEqual(await take(a), { ok: false, reason: "daily-limit", used: 1 });
  assert.deepEqual(await take(b), { ok: false, reason: "daily-limit", used: 1 });
});

test("a call given back doesn't count", async () => {
  const db = await testDb();
  const g = await gateway(db);
  const holder = wallet();
  const t = await takeQuotaCall(db, { gatewayId: g.id, holder, caller: holder, day: "2026-11-04", priceAtomic: 5_000n, weight: 1, calls: 1, poolAtomic: 20_000_000n });
  assert.equal(t.ok, true);
  if (t.ok) await returnQuotaCall(db, t.id);
  assert.equal(await quotaUsed(db, holder, "2026-11-04"), 0);
  const again = await takeQuotaCall(db, { gatewayId: g.id, holder, caller: holder, day: "2026-11-04", priceAtomic: 5_000n, weight: 1, calls: 1, poolAtomic: 20_000_000n });
  assert.equal(again.ok, true);
});

test("a dearer call takes as many calls as it counts for, if that many are left", async () => {
  const db = await testDb();
  const g = await gateway(db);
  const [pro, other] = [wallet(), wallet()];
  const report = (holder: string) =>
    takeQuotaCall(db, { gatewayId: g.id, holder, caller: holder, day: "2026-11-06", priceAtomic: 100_000n, weight: 5, calls: 10, poolAtomic: 20_000_000n });
  const plain = (holder: string) =>
    takeQuotaCall(db, { gatewayId: g.id, holder, caller: holder, day: "2026-11-06", priceAtomic: 5_000n, weight: 1, calls: 10, poolAtomic: 20_000_000n });
  const first = await report(pro);
  assert.equal(first.ok && first.used, 5);
  const second = await report(pro);
  assert.equal(second.ok && second.used, 10);
  assert.deepEqual(await plain(pro), { ok: false, reason: "used", used: 10 });
  // Six ordinary calls first: four left, too few for a report, still enough for four ordinary calls.
  for (let i = 0; i < 6; i++) assert.equal((await plain(other)).ok, true);
  assert.deepEqual(await report(other), { ok: false, reason: "too-few-left", used: 6 });
  assert.equal((await plain(other)).ok, true);
  assert.equal(await quotaUsed(db, other, "2026-11-06"), 7);
  await assert.rejects(
    takeQuotaCall(db, { gatewayId: g.id, holder: other, caller: other, day: "2026-11-06", priceAtomic: 5_000n, weight: 0, calls: 10, poolAtomic: 20_000_000n }),
  );
});

// PGlite runs one statement at a time, so this holds here with or without the holder's lock: the test after it checks that
// the lock is there. On a Postgres with many connections, only the lock makes it hold.
test("calls sent together stop at the quota", async () => {
  const db = await testDb();
  const g = await gateway(db);
  const holder = wallet();
  const results = await Promise.all(
    Array.from({ length: 25 }, () =>
      takeQuotaCall(db, { gatewayId: g.id, holder, caller: holder, day: "2026-11-05", priceAtomic: 5_000n, weight: 1, calls: 10, poolAtomic: 20_000_000n }),
    ),
  );
  assert.equal(results.filter((r) => r.ok).length, 10);
  assert.equal(await quotaUsed(db, holder, "2026-11-05"), 10);
});

test("a count first takes its holder's lock, in the same transaction, on the live database as on the local one", async () => {
  const db = await testDb();
  const g = await gateway(db);
  const holder = wallet();
  const written = (q: unknown) => new PgDialect().sqlToQuery(q as never);
  const take = (on: unknown, who: string) => takeQuotaCall(on as DB, { gatewayId: g.id, holder: who, caller: who, day: "2026-11-06", priceAtomic: 5_000n, weight: 1, calls: 1, poolAtomic: 20_000_000n });
  const check = (sent: ReturnType<typeof written>[], who: string) => {
    assert.equal(sent.length, 3);
    assert.match(sent[0].sql, /set_config\('lock_timeout'/);
    assert.match(sent[1].sql, /pg_advisory_xact_lock/);
    assert.deepEqual(sent[1].params, [`quota_count:${who.toLowerCase()}`], "the holder's own, however the address is written");
    assert.match(sent[2].sql, /insert into quota_calls/);
  };

  // Neon: one batch, which it runs as one transaction, and the count's answer is read from it.
  const batches: ReturnType<typeof written>[][] = [];
  const neon = { execute: (q: unknown) => written(q), batch: async (all: ReturnType<typeof written>[]) => (batches.push(all), [{ rows: [] }, { rows: [] }, { rows: [{ id: 7, used: 0, linked: true, spent: "0" }] }]) };
  assert.deepEqual(await take(neon, holder.toUpperCase().replace("0X", "0x")), { ok: true, id: 7, used: 1 });
  assert.equal(batches.length, 1);
  check(batches[0], holder);

  // The local one: a transaction, with nothing outside it.
  const inside: ReturnType<typeof written>[] = [];
  const local = {
    transaction: (run: (tx: unknown) => Promise<unknown>) =>
      (db as unknown as { transaction(f: (tx: DB) => Promise<unknown>): Promise<unknown> }).transaction((tx) => run({ execute: (q: never) => (inside.push(written(q)), tx.execute(q)) })),
  };
  assert.deepEqual([(await take(local, holder)).ok, (await take(local, holder)).ok], [true, false]);
  check(inside.slice(0, 3), holder);
  assert.equal(inside.length, 6);
});

// ---------- a call through the gateway's quota step ----------

const NOON = (day: string) => Date.parse(`${day}T12:00:00Z`);

function harness(db: DB, opts: { status?: number; team?: string[]; day?: string } = {}) {
  const calls: string[] = [];
  let now = NOON(opts.day ?? "2026-11-10");
  return {
    calls,
    setDay: (day: string) => (now = NOON(day)),
    deps: {
      db: async () => db,
      forward: async (_g: Gateway, _r: Request, path: string) => {
        calls.push(path);
        return Response.json({ ok: opts.status === undefined }, { status: opts.status ?? 200 });
      },
      official: (g: Gateway) => g.owner === OFFICIAL,
      team: () => new Set(opts.team ?? []),
      now: () => now,
    },
  };
}

const request = (headers: Record<string, string> = {}) => new Request("https://autonomo.fun/x/api/v1/price", { headers });
const passFor = (holder: string, day: string, calls = 10) => issuePass({ wallet: holder, day, calls }, KEY)!;

test("10 calls are served without a payment, then the 11th goes on to the 402", async () => {
  const db = await testDb();
  const g = await gateway(db);
  const holder = wallet();
  const h = harness(db);
  const pass = passFor(holder, "2026-11-10");
  for (let i = 1; i <= 10; i++) {
    const r = await tryQuotaCall(request({ [QUOTA_HEADER]: pass }), g, "/v1/price", h.deps);
    assert.equal(r.kind, "served");
    if (r.kind === "served") {
      assert.equal(r.response.status, 200);
      assert.equal(r.response.headers.get(QUOTA_LEFT_HEADER), `${10 - i}/10`);
    }
  }
  assert.equal(h.calls.length, 10);
  const eleventh = await tryQuotaCall(request({ [QUOTA_HEADER]: pass }), g, "/v1/price", h.deps);
  assert.deepEqual(eleventh, { kind: "refused", wallet: holder, left: "0/10", reason: "used" });
  assert.equal(h.calls.length, 10, "the API isn't called for a refused call");

  // Midnight UTC: yesterday's pass stops working, and today's starts from 10 again.
  h.setDay("2026-11-11");
  assert.deepEqual(await tryQuotaCall(request({ [QUOTA_HEADER]: pass }), g, "/v1/price", h.deps), { kind: "none" });
  const fresh = await tryQuotaCall(request({ [QUOTA_HEADER]: passFor(holder, "2026-11-11") }), g, "/v1/price", h.deps);
  assert.equal(fresh.kind === "served" && fresh.response.headers.get(QUOTA_LEFT_HEADER), "9/10");
});

test("a call the API fails uses nothing and costs the pool nothing", async () => {
  const db = await testDb();
  const g = await gateway(db);
  const holder = wallet();
  const h = harness(db, { status: 502, day: "2026-11-12" });
  const r = await tryQuotaCall(request({ [QUOTA_HEADER]: passFor(holder, "2026-11-12") }), g, "/v1/price", h.deps);
  assert.equal(r.kind, "served");
  if (r.kind === "served") {
    assert.equal(r.response.status, 502, "the API's own answer goes back");
    assert.equal(r.response.headers.get(QUOTA_LEFT_HEADER), "10/10");
  }
  assert.equal(await quotaUsed(db, holder, "2026-11-12"), 0);

  // One that counts for more than the day's calls was never taken off them, so nothing is added back either.
  const report = await gateway(db, { priceUsd: "0.20" });
  const ask = () => tryQuotaCall(request({ [QUOTA_HEADER]: issuePass({ wallet: holder, day: "2026-11-12", calls: 3 }, KEY)! }), report, "/v1/price", h.deps);
  const off = await ask();
  assert.equal(off.kind === "refused" && off.reason, "too-few-left", "only while there are starter calls");
  process.env.HOLDER_QUOTA_STARTER_CALLS = "3";
  const big = await ask().finally(() => delete process.env.HOLDER_QUOTA_STARTER_CALLS);
  assert.equal(big.kind === "served" && big.response.headers.get(QUOTA_LEFT_HEADER), "3/3");
  assert.equal(await quotaUsed(db, holder, "2026-11-12"), 0);
});

test("the call that would pass the day's pool goes on to the 402", async () => {
  const db = await testDb();
  const g = await gateway(db);
  const [a, b] = [wallet(), wallet()];
  const h = harness(db, { day: "2026-11-13" });
  const before = process.env.HOLDER_QUOTA_POOL_USD;
  process.env.HOLDER_QUOTA_POOL_USD = "0.01"; // two calls at $0.005
  try {
    for (const w of [a, b]) {
      const r = await tryQuotaCall(request({ [QUOTA_HEADER]: passFor(w, "2026-11-13") }), g, "/", h.deps);
      assert.equal(r.kind, "served");
    }
    const third = await tryQuotaCall(request({ [QUOTA_HEADER]: passFor(a, "2026-11-13") }), g, "/", h.deps);
    assert.deepEqual(third, { kind: "refused", wallet: a, left: "9/10", reason: "daily-limit" });
  } finally {
    if (before === undefined) delete process.env.HOLDER_QUOTA_POOL_USD;
    else process.env.HOLDER_QUOTA_POOL_USD = before;
  }
});

test("a bad or expired pass gives the same answer as no pass", async () => {
  const db = await testDb();
  const g = await gateway(db);
  const holder = wallet();
  const h = harness(db, { day: "2026-11-14" });
  const none = { kind: "none" };
  for (const value of ["", "nonsense", passFor(holder, "2026-11-13"), issuePass({ wallet: holder, day: "2026-11-14", calls: 10 }, "z".repeat(40))!]) {
    assert.deepEqual(await tryQuotaCall(request({ [QUOTA_HEADER]: value }), g, "/", h.deps), none, value);
  }
  assert.deepEqual(await tryQuotaCall(request(), g, "/", h.deps), none);
  assert.equal(h.calls.length, 0);
});

test("a call that carries a payment is paid, a team wallet has no quota, and the switch turns it all off", async () => {
  const db = await testDb();
  const g = await gateway(db);
  const [holder, team] = [wallet(), wallet()];
  const h = harness(db, { day: "2026-11-15", team: [team] });
  const pass = passFor(holder, "2026-11-15");
  assert.deepEqual(await tryQuotaCall(request({ [QUOTA_HEADER]: pass, "payment-signature": "abc" }), g, "/", h.deps), { kind: "none" });
  assert.deepEqual(await tryQuotaCall(request({ [QUOTA_HEADER]: pass, "x-payment": "abc" }), g, "/", h.deps), { kind: "none" });
  assert.deepEqual(await tryQuotaCall(request({ [QUOTA_HEADER]: passFor(team, "2026-11-15") }), g, "/", h.deps), { kind: "none" });
  process.env.HOLDER_QUOTA = "off";
  try {
    assert.deepEqual(await tryQuotaCall(request({ [QUOTA_HEADER]: pass }), g, "/", h.deps), { kind: "none" });
  } finally {
    process.env.HOLDER_QUOTA = "on";
  }
  assert.equal(h.calls.length, 0);
});

test("an API the quota doesn't cover goes on to the 402 and uses nothing", async () => {
  const db = await testDb();
  const holder = wallet();
  const h = harness(db, { day: "2026-11-16" });
  const pass = passFor(holder, "2026-11-16");
  const creators = await gateway(db, { owner: wallet() });
  const dearer = await gateway(db, { priceUsd: "0.30" });
  const arena = await gateway(db, { slug: "arena-pack" });
  for (const g of [creators, dearer, arena]) {
    assert.deepEqual(await tryQuotaCall(request({ [QUOTA_HEADER]: pass }), g, "/", h.deps), { kind: "refused", wallet: holder, left: "10/10", reason: "not-covered" });
  }
  assert.equal(h.calls.length, 0);
  assert.equal(await quotaUsed(db, holder, "2026-11-16"), 0);
});

test("a Token Report counts as 5 calls: two a day at 1M, ten at 5M", async () => {
  const db = await testDb();
  const report = await gateway(db, { slug: "token-report", priceUsd: "0.20" });
  const plain = await gateway(db);
  const [pro, whale, busy] = [wallet(), wallet(), wallet()];
  const h = harness(db, { day: "2026-11-17" });
  const call = async (g: Gateway, holder: string, calls: number) => tryQuotaCall(request({ [QUOTA_HEADER]: passFor(holder, "2026-11-17", calls) }), g, "/", h.deps);

  for (const left of ["5/10", "0/10"]) {
    const r = await call(report, pro, 10);
    assert.equal(r.kind === "served" && r.response.headers.get(QUOTA_LEFT_HEADER), left);
  }
  assert.deepEqual(await call(report, pro, 10), { kind: "refused", wallet: pro, left: "0/10", reason: "used" });

  for (let i = 1; i <= 10; i++) {
    const r = await call(report, whale, 50);
    assert.equal(r.kind === "served" && r.response.headers.get(QUOTA_LEFT_HEADER), `${50 - i * 5}/50`);
  }
  assert.deepEqual(await call(report, whale, 50), { kind: "refused", wallet: whale, left: "0/50", reason: "used" });

  // An ordinary call first leaves nine: one report (four left), then not enough for another, which goes on to the 402.
  assert.equal((await call(plain, busy, 10)).kind, "served");
  const r = await call(report, busy, 10);
  assert.equal(r.kind === "served" && r.response.headers.get(QUOTA_LEFT_HEADER), "4/10");
  assert.deepEqual(await call(report, busy, 10), { kind: "refused", wallet: busy, left: "4/10", reason: "too-few-left" });
  assert.equal(await quotaUsed(db, busy, "2026-11-17"), 6);
});

test("a Token Report the API fails gives all 5 calls back", async () => {
  const db = await testDb();
  const report = await gateway(db, { priceUsd: "0.20" });
  const holder = wallet();
  const h = harness(db, { status: 503, day: "2026-11-18" });
  const r = await tryQuotaCall(request({ [QUOTA_HEADER]: passFor(holder, "2026-11-18") }), report, "/", h.deps);
  assert.equal(r.kind === "served" && r.response.headers.get(QUOTA_LEFT_HEADER), "10/10");
  assert.equal(await quotaUsed(db, holder, "2026-11-18"), 0);
});

// ---------- linked agents ----------

const at = (iso: string) => new Date(iso);

test("the link messages name the holder, the agent and the time signed; only a recent time is taken", () => {
  const h = "0xABCDEF0000000000000000000000000000000001";
  const a = "0xABCDEF0000000000000000000000000000000002";
  assert.equal(
    linkMessage(h, a, "2026-12-08T12:00:00.000Z"),
    "Autonomo quota link · 0xabcdef0000000000000000000000000000000001 · 0xabcdef0000000000000000000000000000000002 · 2026-12-08T12:00:00.000Z",
  );
  assert.match(unlinkMessage(h, a, "2026-12-08T12:00:00.000Z"), /^Autonomo quota unlink · 0xabcdef/);
  const now = Date.parse("2026-12-08T12:00:00Z");
  assert.equal(freshIssued("2026-12-08T11:55:00.000Z", now)?.toISOString(), "2026-12-08T11:55:00.000Z");
  assert.equal(freshIssued("2026-12-08T12:00:30Z", now)?.toISOString(), "2026-12-08T12:00:30.000Z", "a clock a little ahead is fine");
  assert.equal(freshIssued("2026-12-08T11:49:00.000Z", now), null, "older than ten minutes");
  assert.equal(freshIssued("2026-12-08T12:05:00.000Z", now), null, "too far ahead");
  assert.equal(freshIssued("2026-12-08 12:00:00", now), null);
  assert.equal(freshIssued(1765195200000, now), null);
  assert.equal(freshIssued(undefined, now), null);
});

test("an agent's pass names the holder and the agent; a pass naming the holder as its own agent isn't valid", () => {
  const [holder, agent] = [wallet(), wallet()];
  const pass = issuePass({ wallet: holder, agent, day: "2026-12-08", calls: 10 }, KEY)!;
  assert.deepEqual(readPass(pass, "2026-12-08", KEY), { wallet: holder, agent, day: "2026-12-08", calls: 10 });
  assert.deepEqual(readPass(passFor(holder, "2026-12-08"), "2026-12-08", KEY), { wallet: holder, day: "2026-12-08", calls: 10 });
  const payload = Buffer.from(JSON.stringify({ w: holder, a: holder, d: "2026-12-08", c: 10 })).toString("base64url");
  const mac = createHmac("sha256", createHmac("sha256", KEY).update("autonomo-quota-pass-v1").digest()).update(payload).digest("base64url");
  assert.equal(readPass(`${payload}.${mac}`, "2026-12-08", KEY), null);
});

test("a holder links up to 3 agents; a fourth is refused until one is unlinked", async () => {
  const db = await testDb();
  const holder = wallet();
  const agents = [wallet(), wallet(), wallet(), wallet()];
  for (const a of agents.slice(0, 3)) assert.equal(await linkAgent(db, holder, a, at("2026-11-20T10:00:00Z")), "linked");
  assert.equal(await linkAgent(db, holder, agents[0], at("2026-11-20T10:01:00Z")), "already");
  assert.equal(await linkAgent(db, holder, agents[3], at("2026-11-20T10:02:00Z")), "too-many");
  assert.deepEqual((await agentsOf(db, holder)).map((x) => x.agent), agents.slice(0, 3));
  assert.equal(await unlinkAgent(db, holder, agents[1], at("2026-11-20T10:03:00Z")), true);
  assert.equal(await linkAgent(db, holder, agents[3], at("2026-11-20T10:04:00Z")), "linked");
  assert.deepEqual((await agentsOf(db, holder)).map((x) => x.agent), [agents[0], agents[2], agents[3]]);
  assert.deepEqual(await holdersOf(db, agents[1]), []);
  assert.deepEqual(await holdersOf(db, agents[3]), [holder]);
});

test("an old signature sent again can't undo a newer one", async () => {
  const db = await testDb();
  const [holder, agent] = [wallet(), wallet()];
  assert.equal(await linkAgent(db, holder, agent, at("2026-11-21T10:00:00Z")), "linked");
  assert.equal(await unlinkAgent(db, holder, agent, at("2026-11-21T09:59:00Z")), false, "an unlink signed before the link");
  assert.equal(await unlinkAgent(db, holder, agent, at("2026-11-21T10:05:00Z")), true);
  assert.equal(await unlinkAgent(db, holder, agent, at("2026-11-21T10:06:00Z")), false, "not linked any more");
  assert.equal(await linkAgent(db, holder, agent, at("2026-11-21T10:00:00Z")), "stale", "the first link, sent again");
  assert.deepEqual(await holdersOf(db, agent), []);
  assert.equal(await linkAgent(db, holder, agent, at("2026-11-21T10:07:00Z")), "linked");
  assert.deepEqual(await holdersOf(db, agent), [holder]);
});

const agentPass = (holder: string, agent: string, day: string, calls = 10) => issuePass({ wallet: holder, agent, day, calls }, KEY)!;

test("linked agents share the holder's calls, and an unlink applies at once to the pass they hold", async () => {
  const db = await testDb();
  const g = await gateway(db);
  const [holder, a1, a2] = [wallet(), wallet(), wallet()];
  await linkAgent(db, holder, a1, at("2026-11-22T08:00:00Z"));
  await linkAgent(db, holder, a2, at("2026-11-22T08:00:00Z"));
  const h = harness(db, { day: "2026-11-22" });
  const call = (pass: string) => tryQuotaCall(request({ [QUOTA_HEADER]: pass }), g, "/", h.deps);
  for (let i = 0; i < 4; i++) assert.equal((await call(agentPass(holder, a1, "2026-11-22"))).kind, "served");
  for (let i = 0; i < 3; i++) assert.equal((await call(agentPass(holder, a2, "2026-11-22"))).kind, "served");
  const own = await call(passFor(holder, "2026-11-22"));
  assert.equal(own.kind === "served" && own.response.headers.get(QUOTA_LEFT_HEADER), "2/10");
  assert.equal(await quotaUsed(db, holder, "2026-11-22"), 8);
  assert.equal(await quotaUsed(db, a1, "2026-11-22"), 0, "an agent has no count of its own");

  await unlinkAgent(db, holder, a2, at("2026-11-22T09:00:00Z"));
  assert.deepEqual(await call(agentPass(holder, a2, "2026-11-22")), { kind: "none" }, "the same answer as no pass");
  await call(agentPass(holder, a1, "2026-11-22"));
  await call(agentPass(holder, a1, "2026-11-22"));
  // Used up: the agent goes on to the 402 at its own prices, since it is the one that pays.
  assert.deepEqual(await call(agentPass(holder, a1, "2026-11-22")), { kind: "refused", wallet: a1, left: "0/10", reason: "used" });
});

test("linking has its own switch: while it is off, an agent's pass isn't served, and the holder's own still is", async () => {
  const db = await testDb();
  const g = await gateway(db);
  const [holder, agent] = [wallet(), wallet()];
  await linkAgent(db, holder, agent, at("2026-11-27T08:00:00Z"));
  const h = harness(db, { day: "2026-11-27" });
  const call = (pass: string) => tryQuotaCall(request({ [QUOTA_HEADER]: pass }), g, "/", h.deps);
  try {
    for (const raw of ["", "off", "1", undefined]) {
      if (raw === undefined) delete process.env.HOLDER_QUOTA_AGENTS;
      else process.env.HOLDER_QUOTA_AGENTS = raw;
      assert.equal(quotaAgentsEnabled(), false, `HOLDER_QUOTA_AGENTS=${raw}`);
      assert.deepEqual(await call(agentPass(holder, agent, "2026-11-27")), { kind: "none" });
    }
    assert.equal((await call(passFor(holder, "2026-11-27"))).kind, "served");
    // Linking on, the quota off: still off.
    process.env.HOLDER_QUOTA_AGENTS = "on";
    process.env.HOLDER_QUOTA = "off";
    assert.equal(quotaAgentsEnabled(), false);
    process.env.HOLDER_QUOTA = "on";
    assert.equal(quotaAgentsEnabled(), true);
    assert.equal((await call(agentPass(holder, agent, "2026-11-27"))).kind, "served");
  } finally {
    process.env.HOLDER_QUOTA = "on";
    process.env.HOLDER_QUOTA_AGENTS = "on";
  }
  assert.equal(h.calls.length, 2);
});

test("a pass for a team wallet as agent, or for an agent never linked, isn't served", async () => {
  const db = await testDb();
  const g = await gateway(db);
  const [holder, teamAgent, stranger] = [wallet(), wallet(), wallet()];
  await linkAgent(db, holder, teamAgent, at("2026-11-23T08:00:00Z"));
  const h = harness(db, { day: "2026-11-23", team: [teamAgent] });
  assert.deepEqual(await tryQuotaCall(request({ [QUOTA_HEADER]: agentPass(holder, teamAgent, "2026-11-23") }), g, "/", h.deps), { kind: "none" });
  assert.deepEqual(await tryQuotaCall(request({ [QUOTA_HEADER]: agentPass(holder, stranger, "2026-11-23") }), g, "/", h.deps), { kind: "none" });
  assert.equal(h.calls.length, 0);
});

// ---------- the float that pays for quota calls ----------

test("quota calls stop when the float, less what it owes, can't pay for one more", async () => {
  const db = await testDb();
  const g = await gateway(db, { priceUsd: "0.02" }); // $0.01 at the holder price: 10,000 units
  const holder = wallet();
  const take = (day: string, float: bigint) =>
    takeQuotaCall(db, { gatewayId: g.id, holder, caller: holder, day, priceAtomic: 10_000n, weight: 1, calls: 50, poolAtomic: 20_000_000n, floatAtomic: float });
  // The float pays for every holder's calls, so this test's days are far from the others'. Yesterday: 3 calls, not paid yet. The float holds 50,000: room for 2 more today, not 3.
  for (let i = 0; i < 3; i++) assert.equal((await take("2027-03-01", 1_000_000n)).ok, true);
  assert.equal((await take("2027-03-02", 50_000n)).ok, true);
  assert.equal((await take("2027-03-02", 50_000n)).ok, true);
  assert.deepEqual(await take("2027-03-02", 50_000n), { ok: false, reason: "daily-limit", used: 2 });
  // Yesterday's settlement is paid: what it owed is no longer counted.
  await db.insert(schema.quotaSettlements).values({ day: "2027-03-01", gatewayId: g.id, calls: 3, amountAtomic: 30_000n, payTo: holder, status: "paid" });
  assert.equal((await take("2027-03-02", 50_000n)).ok, true);
  // No float set: only the day's pool counts.
  assert.equal((await take("2027-03-02", null as unknown as bigint)).ok, true);
});

test("a float that can't be read stops quota calls, and nothing is served on credit", async () => {
  const db = await testDb();
  const g = await gateway(db);
  const holder = wallet();
  const h = harness(db, { day: "2026-11-26" });
  const deps = { ...h.deps, float: async () => { throw new Error("rpc down"); } };
  assert.deepEqual(await tryQuotaCall(request({ [QUOTA_HEADER]: passFor(holder, "2026-11-26") }), g, "/", deps), { kind: "none" });
  const empty = { ...h.deps, float: async () => 0n };
  const r = await tryQuotaCall(request({ [QUOTA_HEADER]: passFor(holder, "2026-11-26") }), g, "/", empty);
  assert.deepEqual(r, { kind: "refused", wallet: holder, left: "10/10", reason: "daily-limit" });
  assert.equal(h.calls.length, 0);
});

// ---------- paying for quota calls ----------

/** A database of its own: a settlement run pays for every holder's calls in it. */
async function ownDb() {
  const db = drizzle(blankPg(), { schema });
  await migrate(db, { migrationsFolder: "drizzle" });
  return db as unknown as DB;
}

/** A stand-in quota wallet: transfers land when sent, unless told otherwise. */
function fakeChain(usdg: bigint) {
  let nonce = 0;
  const byRaw = new Map<string, { hash: `0x${string}`; to: string; amount: bigint }>();
  const f = {
    balance: usdg,
    signs: 0,
    failSend: false,
    revert: false,
    transfers: [] as { to: string; amount: bigint }[],
    mined: new Map<string, "success" | "reverted">(),
  };
  const chain: QuotaChain = {
    wallet: "0x00000000000000000000000000000000000f10a7",
    usdg: async () => f.balance,
    gas: async () => ({ balance: 10n ** 18n, price: 1n }),
    sign: async (to, amount) => {
      f.signs++;
      const n = (++nonce).toString(16).padStart(8, "0");
      const raw = `0xra${n}` as `0x${string}`;
      const hash = `0xha${n}` as `0x${string}`;
      byRaw.set(raw, { hash, to, amount });
      return { raw, hash };
    },
    send: async (raw) => {
      if (f.failSend) throw new Error("connection reset");
      const t = byRaw.get(raw)!;
      if (f.mined.has(t.hash)) throw new Error("already known");
      f.mined.set(t.hash, f.revert ? "reverted" : "success");
      if (!f.revert) {
        f.balance -= t.amount;
        f.transfers.push({ to: t.to, amount: t.amount });
      }
    },
    receipt: async (hash) => f.mined.get(hash) ?? null,
  };
  return { f, chain };
}

const SPLITTER = (id: number) => `0x${id.toString(16).padStart(40, "5")}`;
const settleAt = (day: string) => Date.parse(`${day}T00:20:00Z`);

async function settled(db: DB) {
  const rows = (await db.select().from(schema.quotaSettlements)).sort((x, y) => x.id - y.id);
  return rows.map((r) => ({ day: r.day, gatewayId: r.gatewayId, calls: r.calls, amount: r.amountAtomic, status: r.status, payTo: r.payTo }));
}

test("a day is settled once it has been over for ten minutes", () => {
  assert.equal(lastSettleDay(Date.parse("2026-12-09T00:05:00Z")), "2026-12-07");
  assert.equal(lastSettleDay(Date.parse("2026-12-09T00:10:00Z")), "2026-12-08");
  assert.equal(lastSettleDay(Date.parse("2026-12-09T23:00:00Z")), "2026-12-08");
});

test("the quota wallet pays each official API its day's quota calls, once; never an API that isn't official", async () => {
  const db = await ownDb();
  const [plain, report] = [await gateway(db), await gateway(db, { priceUsd: "0.20" })];
  const creator = await gateway(db, { owner: wallet() });
  const holder = wallet();
  const take = (g: Gateway, day: string, price: bigint, weight = 1) =>
    takeQuotaCall(db, { gatewayId: g.id, holder, caller: holder, day, priceAtomic: price, weight, calls: 50, poolAtomic: 20_000_000n });
  for (let i = 0; i < 3; i++) await take(plain, "2026-12-01", 5_000n);
  await take(report, "2026-12-01", 100_000n, 5);
  await take(creator, "2026-12-01", 5_000n); // can't happen through the gateway; the keeper must still refuse it
  await take(plain, "2026-12-02", 5_000n); // today: not yet
  const { f, chain } = fakeChain(1_000_000n);
  const flushed: number[] = [];
  const deps = {
    db,
    chain,
    official: (g: Gateway) => g.owner === OFFICIAL,
    payToOf: async (g: Gateway) => SPLITTER(g.id),
    flush: async (g: Gateway) => void flushed.push(g.id),
    now: settleAt("2026-12-02"),
  };

  const run = await settleQuota(deps);
  assert.equal(run.planned, 3);
  assert.deepEqual(run.paid.map((p) => [p.slug, p.calls, p.amount]), [[plain.slug, 3, "0.015"], [report.slug, 1, "0.1"]]);
  assert.deepEqual(f.transfers, [{ to: SPLITTER(plain.id), amount: 15_000n }, { to: SPLITTER(report.id), amount: 100_000n }]);
  assert.deepEqual(run.failed.map((x) => x.slug), [creator.slug]);
  assert.equal(run.alerts.length, 1);
  assert.match(run.alerts[0], /not an official API/);
  assert.deepEqual(flushed, [plain.id, report.id]);
  assert.deepEqual(
    (await settled(db)).map((r) => [r.gatewayId, r.calls, r.amount, r.status]),
    [[plain.id, 3, 15_000n, "paid"], [report.id, 1, 100_000n, "paid"], [creator.id, 1, 5_000n, "failed"]],
  );

  // Sent again: nothing more is paid.
  const again = await settleQuota(deps);
  assert.equal(again.planned, 0);
  assert.equal(again.paid.length, 0);
  assert.equal(f.transfers.length, 2);
  assert.equal(f.signs, 2);
  // The next day, the day after's calls.
  const next = await settleQuota({ ...deps, now: settleAt("2026-12-03") });
  assert.deepEqual(next.paid.map((p) => [p.day, p.amount]), [["2026-12-02", "0.005"]]);
});

test("a run that stops after signing sends that same transaction next time, never a second one", async () => {
  const db = await ownDb();
  const g = await gateway(db);
  const holder = wallet();
  await takeQuotaCall(db, { gatewayId: g.id, holder, caller: holder, day: "2026-12-01", priceAtomic: 5_000n, weight: 1, calls: 10, poolAtomic: 20_000_000n });
  const { f, chain } = fakeChain(1_000_000n);
  const deps = { db, chain, official: () => true, payToOf: async () => SPLITTER(g.id), now: settleAt("2026-12-02") };
  f.failSend = true;
  const first = await settleQuota(deps);
  assert.equal(first.paid.length, 0);
  assert.equal(first.errors.length, 1);
  assert.equal((await settled(db))[0].status, "sent");
  f.failSend = false;
  const second = await settleQuota(deps);
  assert.equal(second.paid.length, 1);
  assert.equal(f.signs, 1, "signed once");
  assert.deepEqual(f.transfers, [{ to: SPLITTER(g.id), amount: 5_000n }]);
  assert.equal((await settled(db))[0].status, "paid");
});

test("too little USDG: the payment waits and the team is told; a top-up pays it on the next run", async () => {
  const db = await ownDb();
  const g = await gateway(db);
  const holder = wallet();
  for (let i = 0; i < 4; i++) {
    await takeQuotaCall(db, { gatewayId: g.id, holder, caller: holder, day: "2026-12-01", priceAtomic: 5_000n, weight: 1, calls: 10, poolAtomic: 20_000_000n });
  }
  const { f, chain } = fakeChain(10_000n);
  const deps = { db, chain, official: () => true, payToOf: async () => SPLITTER(g.id), now: settleAt("2026-12-02"), lowFloat: 40_000_000n };
  const run = await settleQuota(deps);
  assert.deepEqual(run.short, [{ day: "2026-12-01", slug: g.slug, amount: "0.02" }]);
  assert.match(run.alerts.join("\n"), /too little for 1 quota payments/);
  assert.equal(f.signs, 0);
  f.balance = 100_000_000n;
  const later = await settleQuota(deps);
  assert.equal(later.paid.length, 1);
  assert.deepEqual(later.alerts, []);
  f.balance = 1_000_000n;
  assert.match((await settleQuota(deps)).alerts.join("\n"), /under 40/);
});

test("a pay-to that changed since the row was made isn't paid, and a reverted transfer is left to a person", async () => {
  const db = await ownDb();
  const [a, b] = [await gateway(db), await gateway(db)];
  const holder = wallet();
  for (const g of [a, b]) {
    await takeQuotaCall(db, { gatewayId: g.id, holder, caller: holder, day: "2026-12-01", priceAtomic: 5_000n, weight: 1, calls: 10, poolAtomic: 20_000_000n });
  }
  const { f, chain } = fakeChain(1_000_000n);
  let reads = 0;
  // The first read makes the rows; the second, just before signing, finds a's pay-to moved.
  const payToOf = async (g: Gateway) => (g.id === a.id && ++reads > 1 ? "0x000000000000000000000000000000000000beef" : SPLITTER(g.id));
  f.revert = true;
  const run = await settleQuota({ db, chain, official: () => true, payToOf, now: settleAt("2026-12-02") });
  assert.deepEqual(run.failed.map((x) => [x.slug, /paid at 0x0+beef/.test(x.error) || x.error]), [[a.slug, true], [b.slug, "the transfer reverted"]]);
  assert.equal(run.alerts.length, 2);
  assert.equal(f.transfers.length, 0);
  assert.deepEqual((await settled(db)).map((r) => r.status), ["failed", "failed"]);
});

test("the dashboard's quota numbers: today, the last 30 days, and what the project paid", async () => {
  const db = await ownDb();
  const g = await gateway(db);
  const [h1, h2] = [wallet(), wallet()];
  const take = (holder: string, day: string) =>
    takeQuotaCall(db, { gatewayId: g.id, holder, caller: holder, day, priceAtomic: 5_000n, weight: 1, calls: 50, poolAtomic: 20_000_000n });
  await take(h1, "2026-10-01"); // more than 30 days before: left out
  await take(h1, "2026-12-01");
  await take(h2, "2026-12-01");
  await take(h1, "2026-12-02");
  const { chain } = fakeChain(1_000_000n);
  await settleQuota({ db, chain, official: () => true, payToOf: async () => SPLITTER(g.id), now: settleAt("2026-12-02") });
  assert.deepEqual(await quotaSummary(db, "2026-12-02"), { todayCalls: 1, calls30: 3, holders30: 2, value30: 15_000n, paid30: 10_000n, open: 0 });
});
