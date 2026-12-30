// A holder's free calls from a connected app, through the gateway's real quota step (tryQuotaCall) with a stand-in API, on
// an in-memory Postgres with every migration applied. No network.
import assert from "node:assert/strict";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { schema, type DB } from "@/db";
import type { Gateway } from "@/db/schema";
import { text } from "@/lib/mcp/x402-pass";
import { tryQuotaCall } from "@/lib/quota/quota-gateway";
import { issuePass, QUOTA_LEFT_HEADER, QUOTA_REASON_HEADER } from "@/lib/quota/quota-rules";
import { quotaUsed } from "@/lib/quota/quota-store";
import { blankPg } from "../../../scripts/test-pg.mjs";
import { holderPayer } from "./app-payer";
import { freeCalls, freeCallsSwitch, freeGrantId, HOLDING_WAIT_MS, isFreeGrant, type FreeDeps } from "./free-calls";

process.env.SESSION_SECRET = "k".repeat(40);
process.env.HOLDER_QUOTA = "on";
process.env.CONNECT_FREE_CALLS = "on";
process.env.HOLDER_QUOTA_STARTER_CALLS = "3";

const ORIGIN = "https://autonomo.test";
const db = drizzle(blankPg(), { schema }) as unknown as DB;
const ready = migrate(db as never, { migrationsFolder: "drizzle" });
let n = 0;

async function api(slug: string, priceUsd: string, owner = "0x0870df267e76ce27f81ea43273e152d0faefaa7a"): Promise<Gateway> {
  await ready;
  const [row] = await db.insert(schema.gateways).values({ slug: `${slug}-${++n}`, owner, name: slug, upstreamUrl: "https://example.com", priceUsd }).returning();
  return row;
}

/** A holder with `calls` a day, and its free calls. `upstream` is the API; `slow` how long it takes. */
function holder(calls: number, over: { upstream?: () => Response; slow?: number; deps?: Partial<FreeDeps>; day?: string; team?: boolean; float?: bigint; unpaid?: boolean } = {}) {
  const wallet = `0x${(++n).toString(16).padStart(40, "e")}`;
  let clock = Date.parse(`${over.day ?? "2026-12-26"}T18:48:00Z`);
  const seen: { url: string; pass: string | null; running: number }[] = [];
  let running = 0;
  const fetcher = (async (input: string | URL, init?: RequestInit) => {
    const request = new Request(String(input), { headers: init?.headers });
    assert.equal(init?.redirect, "manual");
    const url = new URL(request.url);
    const slug = url.pathname.split("/")[2];
    const g = (await db.query.gateways.findFirst({ where: (t, { eq }) => eq(t.slug, slug) })) as Gateway | undefined;
    if (!g) return Response.json({ error: "not_found" }, { status: 404 });
    running++;
    seen.push({ url: request.url, pass: request.headers.get("x-autonomo-quota"), running });
    try {
      if (over.slow) await new Promise((r) => setTimeout(r, over.slow));
      const a = await tryQuotaCall(request, g, url.pathname.slice(`/x/${slug}`.length), {
        db: async () => db,
        forward: async () => over.upstream?.() ?? Response.json({ light: "green" }),
        official: (x) => x.owner.startsWith("0x0870"),
        team: () => new Set(over.team ? [wallet] : []),
        float: async () => over.float ?? null,
        now: () => clock,
      });
      if (a.kind === "served") return a.response;
      // What the gateway answers while payments are down, before it gets to the quota's headers.
      if (over.unpaid) return Response.json({ error: "payments_unavailable", message: "Payments are not available for this API right now." }, { status: 503 });
      return Response.json({ error: "payment_required" }, { status: 402, headers: a.kind === "refused" ? { [QUOTA_LEFT_HEADER]: a.left, [QUOTA_REASON_HEADER]: a.reason } : {} });
    } finally {
      running--;
    }
  }) as typeof fetch;
  const deps: FreeDeps = {
    standing: async () => ({ ok: true, calls, averageTokens: 1_234_567, measuredDay: "2026-12-25", minTokens: 164_000 }),
    used: (w, day, c) => quotaUsed(db, w, day, c),
    pass: (p) => issuePass(p),
    fetch: fetcher,
    now: () => new Date(clock),
    ...over.deps,
  };
  return { wallet, seen, free: freeCalls({ owner: wallet, origin: ORIGIN, deps }), pass: (ms: number) => void (clock += ms) };
}
const said = (r: { content: { text: string }[] }) => r.content.map((c) => c.text).join(" | ");
/** A budget that notes what it is asked to pay. */
function budget(result = text("paid answer")) {
  const paid: string[] = [];
  return { paid, call: async (slug: string, path: string) => (paid.push(slug + path), result), status: async () => ({ left: "4 USDG" }) };
}

test("off unless its own switch and the holder quota are both on", () => {
  assert.equal(freeCallsSwitch(), true);
  process.env.HOLDER_QUOTA = "";
  assert.equal(freeCallsSwitch(), false);
  process.env.HOLDER_QUOTA = "on";
  process.env.CONNECT_FREE_CALLS = "true";
  assert.equal(freeCallsSwitch(), false);
  process.env.CONNECT_FREE_CALLS = "on";
  assert.equal(isFreeGrant({ allowanceId: freeGrantId("0xABC") }), true);
  assert.equal(isFreeGrant({ allowanceId: `0x${"1".repeat(64)}` }), false);
});

test("a holder's calls are served with no payment, each says what is left, and the one after the last says when more come", async () => {
  const g = await api("token-risk", "0.03");
  const h = holder(3);
  const payer = holderPayer({ free: h.free, budget: null });
  for (const left of [2, 1, 0]) {
    const r = await payer.call(g.slug, "/risk/0xabc?chain=base");
    assert.equal(r.isError, undefined);
    assert.match(said(r), new RegExp(`"light": "green".*From the holder calls of this wallet\. Nothing was charged\. Left today: ${left} of 3`, "s"));
  }
  assert.equal(h.seen[0].url, `${ORIGIN}/x/${g.slug}/risk/0xabc?chain=base`);
  const over = await payer.call(g.slug, "/risk/0xabc");
  assert.equal(over.isError, true);
  assert.match(said(over), /^Today's 3 holder calls for this wallet are used. New ones at midnight UTC, in 5 h 12 min. To pay for it instead, .*pick a budget/);
  h.pass(6 * 3_600_000);
  assert.match(said(await payer.call(g.slug, "/risk/0xabc")), /Left today: 2 of 3/, "a new day, with nothing to sign");
});

test("10 calls sent at the same moment by a wallet with 3 a day: 3 are served, side by side", async () => {
  const g = await api("token-risk", "0.03");
  const h = holder(3, { slow: 20 });
  const payer = holderPayer({ free: h.free, budget: null });
  const all = await Promise.all(Array.from({ length: 10 }, () => payer.call(g.slug, "/risk/0xabc")));
  assert.equal(all.filter((r) => !r.isError).length, 3);
  assert.ok(h.seen.some((s) => s.running > 1), "none waits for another's answer");
  assert.equal(await quotaUsed(db, h.wallet, "2026-12-26"), 3);
});

test("with a budget too: the free calls first, and the budget only for what is past them", async () => {
  const g = await api("token-risk", "0.03");
  const h = holder(2);
  const b = budget();
  const payer = holderPayer({ free: h.free, budget: b });
  await payer.call(g.slug, "/a");
  await payer.call(g.slug, "/b");
  assert.equal(b.paid.length, 0);
  assert.equal(said(await payer.call(g.slug, "/c")), "paid answer");
  assert.deepEqual(b.paid, [`${g.slug}/c`]);
  // A budget that can't pay either: the answer also says when the free calls are back.
  assert.match(said(await holderPayer({ free: h.free, budget: budget(text("Only 0 USDG is left.", true)) }).call(g.slug, "/d")), /Only 0 USDG is left. \| Today's 2 holder calls.*in 5 h 12 min/);
});

test("an API that fails, or doesn't answer, uses no call and isn't paid for instead", async () => {
  const g = await api("token-risk", "0.03");
  const b = budget();
  const h = holder(3, { upstream: () => Response.json({ message: "no pool for it" }, { status: 422 }) });
  assert.equal(said(await holderPayer({ free: h.free, budget: b }).call(g.slug, "/a")), "The API answered 422: no pool for it. It didn't use a holder call.");
  assert.equal(await quotaUsed(db, h.wallet, "2026-12-26"), 0);
  const dead = holder(3, { deps: { fetch: (async () => { throw new Error("timeout"); }) as typeof fetch } });
  assert.match(said(await holderPayer({ free: dead.free, budget: b }).call(g.slug, "/a")), /didn't answer in time/);
  assert.equal(b.paid.length, 0);
  assert.match(said(await holderPayer({ free: h.free, budget: b }).call("nothing-here", "/a")), /No such API/);
});

test("a wallet that sold: no more calls the day after, still connected, and a budget takes over", async () => {
  const g = await api("token-risk", "0.03");
  const h = holder(0);
  const r = await holderPayer({ free: h.free, budget: null }).call(g.slug, "/a");
  assert.match(said(r), /no holder calls today: they come from what it held of \$AUTONOMO on average the day before \(1,234,567\)/);
  const b = budget();
  assert.equal(said(await holderPayer({ free: h.free, budget: b }).call(g.slug, "/a")), "paid answer");
  assert.equal(h.seen.length, 0);
  assert.deepEqual(await holderPayer({ free: h.free, budget: b }).status(), { left: "4 USDG" });
});

test("a holding that can't be read, a team wallet, and quota passes that can't be made", async () => {
  const g = await api("token-risk", "0.03");
  for (const standing of [async () => ({ ok: false as const, status: 503, error: "", message: "" }), async () => Promise.reject(new Error("db"))]) {
    const h = holder(3, { deps: { standing } });
    assert.equal(await h.free.today(), null);
    assert.match(said(await holderPayer({ free: h.free, budget: null }).call(g.slug, "/a")), /can't be read right now/);
    assert.equal(h.seen.length, 0);
  }
  const team = holder(3, { deps: { standing: async () => ({ ok: false, status: 403, error: "team_wallet", message: "" }) } });
  assert.equal((await team.free.today())?.calls, 0);
  const b = budget();
  // Named a team wallet since its holding was read: the gateway refuses the pass too.
  assert.equal(said(await holderPayer({ free: holder(3, { team: true }).free, budget: b }).call(g.slug, "/a")), "paid answer");
  assert.equal(said(await holderPayer({ free: holder(3, { deps: { pass: () => null } }).free, budget: b }).call(g.slug, "/a")), "paid answer");
});

test("a holding that takes too long to read doesn't hold up someone with a budget", async () => {
  const g = await api("token-risk", "0.03");
  const h = holder(3, { deps: { standing: () => new Promise(() => {}) } });
  const b = budget();
  const began = Date.now();
  assert.equal(said(await holderPayer({ free: h.free, budget: b }).call(g.slug, "/a")), "paid answer");
  const took = Date.now() - began;
  assert.ok(took >= HOLDING_WAIT_MS - 50 && took < HOLDING_WAIT_MS + 3_000, `${took} ms`);
});

test("only official APIs, within the day's pool and what the quota wallet holds", async () => {
  const [official, creator] = [await api("token-risk", "0.03"), await api("other", "0.03", `0x${"9".repeat(40)}`)];
  const h = holder(3);
  assert.match(said(await holderPayer({ free: h.free, budget: null }).call(creator.slug, "/a")), /don't cover this API/);
  assert.equal(await quotaUsed(db, h.wallet, "2026-12-26"), 0);
  const poor = holder(3, { float: 100n });
  assert.match(said(await holderPayer({ free: poor.free, budget: null }).call(official.slug, "/a")), /of all wallets together are used/);
});

test("3 calls a day: one Token Report in 7 days beside them, and the day's calls stay", async () => {
  const [risk, report] = [await api("token-risk", "0.03"), await api("token-report", "0.2")];
  const h = holder(3, { day: "2026-08-03" });
  const payer = holderPayer({ free: h.free, budget: null });
  for (let i = 0; i < 3; i++) await payer.call(risk.slug, "/a");
  assert.match(said(await payer.call(report.slug, "/a")), /green.*Left today: 0 of 3/s, "also once the day's calls are used");
  assert.match(said(await payer.call(report.slug, "/a")), /one of those in 7 days, and has had it/);
  h.pass(6 * 86_400_000);
  assert.match(said(await payer.call(report.slug, "/a")), /one of those in 7 days/);
  h.pass(86_400_000);
  assert.match(said(await payer.call(report.slug, "/a")), /green/);
});

test("with payments down, calls sent together past the free ones still say those are used", async () => {
  const g = await api("token-risk", "0.03");
  const h = holder(3, { unpaid: true, slow: 5 });
  const all = await Promise.all(Array.from({ length: 6 }, () => h.free.call(g.slug, "/a")));
  assert.equal(all.filter((a) => a.kind === "answered" && !a.result.isError).length, 3);
  const others = all.filter((a) => a.kind === "not");
  assert.equal(others.length, 3);
  for (const a of others) assert.match(a.kind === "not" ? a.why : "", /3 holder calls for this wallet are used/);
  // With calls left, a 503 is the API's or the gateway's own, and is said as it is.
  const broken = holder(3, { upstream: () => new Response("{}", { status: 503 }) });
  const one = await broken.free.call(g.slug, "/a");
  assert.match(one.kind === "answered" ? said(one.result) : "", /answered 503.*didn't use a holder call/);
});

test("a path can't leave the API it names", async () => {
  const h = holder(3);
  for (const [slug, path] of [["../v1", "/a"], ["token-risk", "/../../api/admin"], ["token-risk", "//evil.test/a"], ["token-risk", "/a#b"], ["evil.test/", "/"]]) {
    await assert.rejects(h.free.call(slug, path), slug + path);
  }
  assert.equal(h.seen.length, 0);
});

test("what is left, for the app to say", async () => {
  const g = await api("token-risk", "0.03");
  const h = holder(10);
  await h.free.call(g.slug, "/a");
  assert.deepEqual(await holderPayer({ free: h.free, budget: null }).status(), {
    holder_calls: { a_day: 10, left_today: 9, new_ones: "at midnight UTC", held_on_average: 1_234_567, held_on: "2026-12-25" },
    budget: "None. Holder calls only.",
  });
});
