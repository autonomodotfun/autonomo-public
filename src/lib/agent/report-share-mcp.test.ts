// Public links for Token Reports paid through the hosted MCP: what the page may say, who can have one made and when.
// The reports are built by the real Token Report code from made-up checks. In-memory database, no network.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { eq, like, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { schema, type DB } from "@/db";
import { hostedServer, type AllowancePayer } from "@/lib/mcp/hosted";
import { PAYMENT_META } from "@/lib/mcp/x402-pass";
import { blankPg } from "../../../scripts/test-pg.mjs";
import { factsFrom, isShareId, postText, shareDate, shareFactsFromTokenReport, shareId, ticketFor, TICKET_MS, type ShareFacts } from "./report-share";
import { sharer } from "./report-share-mcp";
import { keepTicket, readShare, shareByCode } from "./report-share-store";

const db = drizzle(blankPg(), { schema }) as unknown as DB;
const theDb = migrate(db as never, { migrationsFolder: "drizzle" }).then(() => db);
(globalThis as unknown as { __db?: Promise<DB> }).__db = theDb;

const ORIGIN = "https://autonomo.test";
const TOKEN = `0x${"1".repeat(40)}`;
const CREATOR = `0x${"dEaD".repeat(10)}`;
const NOW = Date.now();
const HOUR = 3_600_000;

type Answer = Record<string, any>;
type Checks = { level?: string; flags?: { severity: string; text: string }[]; summary?: Answer; supply?: Answer; launches?: number; name?: string; symbol?: string; change?: number; liquidity?: number; cost?: unknown };
const { buildReport } = (await import(new URL("../../../official-apis/tools/api/report.js", import.meta.url).href)) as { buildReport: (a: object) => { status: number; body: Answer } };
function answer(c: Checks = {}): Answer {
  const ok = (body: object) => ({ status: 200, body });
  const made = buildReport({
    token: TOKEN,
    risk: ok({ name: c.name ?? "Test", symbol: c.symbol ?? "TST", risk: { level: c.level ?? "low", score: 1, flags: c.flags ?? [{ severity: "info", text: "No scam pattern found in the checks that ran" }] }, launch: { launchedAt: "2026-11-20T00:00:00.000Z", creator: CREATOR }, market: { priceUsd: 0.0002, priceEth: 1e-7, graduated: true, marketCapUsd: 200_000 } }),
    holders: ok({
      token: { address: TOKEN, name: c.name ?? "Test", symbol: c.symbol ?? "TST", holders: 640 },
      summary: { largestWalletPercent: 3, top10WalletsPercent: 14, linkedGroupsPercent: 0, snipersBoughtPercent: 2, snipersStillHoldPercent: 0.5, unknownContractsPercent: 4, poolLaunchBurnPercent: 30, ...c.summary },
      topHolders: [{ address: CREATOR, name: null, percent: 1, kind: "wallet", isCreator: true }], linkedGroups: [], snipers: null, sameBlockBuyers: [], flags: [], explorer: `https://robinhoodchain.blockscout.com/token/${TOKEN}`,
    }),
    dev: ok({ creator: { address: CREATOR }, flags: [], supply: { holdsPercent: 1, boughtPercent: 4, soldPercent: 0, sentPercent: 0, burnedPercent: 0, lockedPercent: 0, ...c.supply }, tokenMoves: { count: 0, list: [] }, otherLaunches: { count: c.launches ?? 0, tokens: [], outcomes: [] } }),
    site: null, siteUrl: null, ethPrice: 2_000,
    pairs: [{ dexId: "uniswap", labels: ["v4"], pairAddress: "0xPOOL", baseToken: { address: TOKEN }, quoteToken: { address: `0x${"0".repeat(40)}`, symbol: "ETH" }, priceUsd: "0.00019", marketCap: 190_000, liquidity: { usd: c.liquidity ?? 40_000, base: 1e8, quote: 10 }, priceChange: { h1: -2, h24: c.change ?? 12 }, volume: { h24: 30_000 }, txns: { h24: { buys: 120, sells: 90 } }, url: "https://dexscreener.com/robinhood/0xpool" }],
    ...(c.cost ? { cost: c.cost } : {}),
    now: NOW,
  });
  assert.equal(made.status, 200);
  return made.body;
}
const facts = (c: Checks = {}) => shareFactsFromTokenReport(answer(c), NOW)!;

beforeEach(async () => {
  process.env.REPORT_SHARE = "on";
  process.env.SESSION_SECRET = "s".repeat(40);
  await theDb;
  await db.delete(schema.deskState);
});
afterEach(() => void delete process.env.REPORT_SHARE);

test("a report comes out as the page needs it, with nothing about people", () => {
  const f = facts();
  assert.deepEqual(f, { token: TOKEN, chain: "robinhood", name: "Test", symbol: "TST", verdict: "okay", score: 1, flags: [{ severity: "info", text: "No scam pattern found in the checks that ran" }], moreFlags: 0, holders: 640, top10Percent: 14, largestPercent: 3, exitUsd: 20_000, at: NOW });
  // Everything about the creator and linked wallets counts for the result, and only that.
  const people = { supply: { soldPercent: 4 }, launches: 12, summary: { linkedGroupsPercent: 45, snipersStillHoldPercent: 30 } };
  const a = answer(people);
  const codes = a.verdict.flags.map((x: Answer) => x.code);
  assert.ok(["dev_moved_tokens", "serial_launcher", "linked_wallets", "snipers"].every((x) => codes.includes(x)), codes.join());
  const p = shareFactsFromTokenReport(a, NOW)!;
  assert.notEqual(p.verdict, "okay");
  assert.deepEqual(p.flags, []);
  assert.equal(p.moreFlags, codes.length);
  assert.doesNotMatch(JSON.stringify(p), /creator|launched|linked|same source|first seconds|dead/i);
  // The Risk Checker's own sentences about the creator come by another way, and stay in too.
  const own = facts({ level: "high", flags: [{ severity: "high", text: "The creator still holds 22.4% of total supply" }, { severity: "medium", text: "Only 12 holders so far" }] });
  assert.deepEqual([own.verdict, own.flags.map((x) => x.text), own.moreFlags], ["high", ["Only 12 holders so far"], 1]);
});

test("the page is never better than the report", () => {
  const rank = { okay: 0, careful: 1, high: 2 };
  const light = { green: 0, orange: 1, red: 2 } as Record<string, number>;
  const level = { low: 0, medium: 1, high: 2 } as Record<string, number>;
  const seen = new Set<string>();
  for (const l of ["low", "medium", "high"])
    for (const change of [12, -80])
      for (const liquidity of [40_000, 50])
        for (const linked of [0, 25, 60])
          for (const launches of [0, 12]) {
            const a = answer({ level: l, change, liquidity, launches, summary: { linkedGroupsPercent: linked }, flags: [{ severity: l === "low" ? "info" : l, text: "A sign" }] });
            const f = shareFactsFromTokenReport(a, NOW)!;
            seen.add(`${a.verdict.light}/${l}`);
            assert.equal(rank[f.verdict], Math.max(light[a.verdict.light], level[l]));
            // Nothing reassuring under a result it doesn't fit: no such remark, and no low score.
            const worse = light[a.verdict.light] > level[l];
            assert.equal(f.score, worse ? null : 1);
            if (worse) assert.ok(f.flags.every((x) => x.severity !== "info"));
            assert.ok(f.moreFlags >= 0);
          }
  assert.ok(seen.size >= 5, [...seen].join());
});

test("what the market does with the token may be shown, worst first", () => {
  const f = facts({ change: -80, level: "medium", flags: [{ severity: "medium", text: "Only 12 holders so far" }] });
  assert.equal(f.verdict, "careful");
  assert.ok(f.flags.some((x) => /down 80/.test(x.text)) && f.flags.some((x) => /12 holders/.test(x.text)));
  // Every sentence of that kind the report can write passes the page's own filter.
  const said = [
    { level: "block", code: "sale_reverts", message: "Selling a $5 buy right back reverts." }, { level: "block", code: "no_sell_route", message: "No route to sell this token back, for $100." },
    { level: "caution", code: "round_trip", message: "Buying $100 of it and selling right away would lose about 24.00% (tax and fees)." },
  ];
  const a = { ...answer(), verdict: { light: "red", flags: said } };
  const g = shareFactsFromTokenReport(a, NOW)!;
  assert.deepEqual(g.flags.map((x) => x.severity), ["high", "high", "medium"]);
  // An unknown warning, added to the report later, is counted and never shown.
  const h = shareFactsFromTokenReport({ ...a, verdict: { light: "red", flags: [{ level: "block", code: "something_new", message: "Bob did it" }] } }, NOW)!;
  assert.deepEqual([h.flags, h.moreFlags, h.verdict], [[], 1, "high"]);
});

test("no page for tokenized shares, a report without a score, or anything else", () => {
  assert.equal(shareFactsFromTokenReport(answer({ name: "Tesla Robinhood Token" }), NOW), null);
  assert.equal(shareFactsFromTokenReport({ ...answer(), risk: null }, NOW), null);
  const a = answer();
  for (const bad of [null, "x", {}, { ok: true }, { ...a, verdict: { light: "blue", flags: [] } }, { ...a, verdict: null }, { ...a, token: { address: "0x1" } }, { ...a, risk: { level: "low", score: 900, flags: [] } }]) assert.equal(shareFactsFromTokenReport(bad, NOW), null);
  assert.equal(facts({ name: "win at evil.com", symbol: "FREE.XYZ" }).name, null);
});

test("without a score, the words leave it out", () => {
  const f = { ...facts(), score: null, verdict: "high" as const };
  assert.equal(postText(f), `$TST (0x1111…1111), checked with @useautonomo on ${shareDate(NOW)}. High risk.`);
  assert.deepEqual(factsFrom(JSON.parse(JSON.stringify(f))), f);
  const { score: _score, ...missing } = f;
  assert.equal(factsFrom(missing), null, "left out on purpose, or not whole");
});

test("a code works for a day, twice gives one page, and a page taken down stays down", async () => {
  const ticket = ticketFor(facts())!;
  const code = await keepTicket(db, ticket);
  assert.ok(isShareId(code));
  assert.equal(await readShare(db, code), null, "nothing is public yet");
  const one = await shareByCode(db, code);
  assert.deepEqual([one!.id, (await shareByCode(db, code))!.id], [shareId(ticket), one!.id]);
  assert.deepEqual(await readShare(db, one!.id), facts());
  await db.update(schema.deskState).set({ value: "" }).where(eq(schema.deskState.name, `report_share:${one!.id}`));
  assert.equal(await shareByCode(db, code), null);

  const old = await keepTicket(db, ticketFor({ ...facts(), at: NOW - TICKET_MS - 1 } as ShareFacts)!);
  for (const c of [old, "nothingthere", "", "a".repeat(40), "%", "report_share"]) assert.equal(await shareByCode(db, c), null, c);
  // A row changed in the database isn't signed any more.
  const other = await keepTicket(db, ticketFor(facts({ symbol: "OTHER" }))!);
  await db.update(schema.deskState).set({ value: sql`replace(${schema.deskState.value}, substr(${schema.deskState.value}, 5, 1), 'Z')` }).where(eq(schema.deskState.name, `report_ticket:${other}`));
  assert.equal(await shareByCode(db, other), null);
});

test("tickets nobody used go after a day, and nothing else goes with them", async () => {
  await db.insert(schema.deskState).values([{ name: "something_else", value: "1", updatedAt: new Date(NOW - 90 * 24 * HOUR) }]);
  await keepTicket(db, ticketFor(facts())!, new Date(NOW - 25 * HOUR));
  const kept = await keepTicket(db, ticketFor(facts({ symbol: "NEW" }))!);
  assert.deepEqual((await db.select({ name: schema.deskState.name }).from(schema.deskState)).map((r) => r.name).sort(), [`report_ticket:${kept}`, "something_else"]);
});

// ---------- through the server, as an app sees it ----------

const REQUIRED = { x402Version: 2, accepts: [{ scheme: "exact", network: "eip155:4663", asset: "0x1", amount: "1", payTo: "0x2" }] };
async function connect(over: { body?: string; allowance?: AllowancePayer | null; share?: ReturnType<typeof sharer> } = {}) {
  const doFetch = (async (u: string, init?: RequestInit) => {
    if (String(u).endsWith("/api/v1/gateways")) return Response.json({ data: [{ slug: "token-report", name: "Token Report" }] });
    if (!new Headers(init?.headers).get("payment-signature")) return new Response("{}", { status: 402, headers: { "payment-required": Buffer.from(JSON.stringify(REQUIRED)).toString("base64") } });
    return new Response(over.body ?? JSON.stringify(answer()), { headers: { "payment-response": Buffer.from(JSON.stringify({ success: true })).toString("base64") } });
  }) as unknown as typeof fetch;
  const [a, b] = InMemoryTransport.createLinkedPair();
  await hostedServer({ origin: ORIGIN, fetch: doFetch, allowance: over.allowance ?? null, share: over.share === undefined ? sharer(ORIGIN) : over.share }).connect(b);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown> = {}, paid = false) =>
    (await client.callTool({ name, arguments: args, ...(paid ? { _meta: { [PAYMENT_META]: { x402Version: 2, accepted: REQUIRED.accepts[0], payload: {} } } } : {}) })) as { content: { text: string }[]; isError?: boolean };
  return { client, call };
}
const codeIn = (r: { content: { text: string }[] }) => /with the code (\w+)/.exec(r.content.at(-1)!.text)?.[1];
const pages = async () => (await db.select().from(schema.deskState).where(like(schema.deskState.name, "report_share:%"))).length;

test("a paid report comes with a code, and the link is made only when asked for", async () => {
  const { call } = await connect();
  const r = await call("token_report", { token: TOKEN }, true);
  assert.deepEqual(JSON.parse(r.content[0].text), JSON.parse(JSON.stringify(answer())), "the answer itself is untouched and first");
  const code = codeIn(r)!;
  assert.ok(isShareId(code));
  assert.equal(await pages(), 0);
  const made = await call("share_report", { code: ` ${code} ` });
  assert.ok(!made.isError && made.content[0].text.startsWith(`${ORIGIN}/r/${code}\n`), made.content[0].text);
  assert.match(made.content[0].text, /\$TST \(0x1111…1111\), checked with @useautonomo/);
  assert.equal(await pages(), 1);
  // The same report through the general tool.
  assert.ok(isShareId(codeIn(await call("call_api", { slug: "token-report", path: `/report/${TOKEN}` }, true))));
});

test("a report paid from a budget gets a code too", async () => {
  const allowance = { call: async () => ({ content: [{ type: "text" as const, text: JSON.stringify(answer(), null, 1) }] }), status: async () => ({}) } as unknown as AllowancePayer;
  const { call } = await connect({ allowance });
  assert.ok(isShareId(codeIn(await call("token_report", { token: TOKEN }))));
  assert.equal(codeIn(await call("token_risk", { token: TOKEN })), undefined, "only full reports have a page");
});

test("no payment, no code, and made-up codes make nothing", async () => {
  const { call } = await connect();
  const unpaid = await call("token_report", { token: TOKEN });
  assert.ok(unpaid.isError && !codeIn(unpaid));
  for (const code of ["AAAAAAAAAAAA", "", "../../x"]) assert.equal((await call("share_report", { code })).isError, true);
  // A call that failed gives none, whatever it says.
  const failed = { call: async () => ({ content: [{ type: "text" as const, text: JSON.stringify(answer()) }], isError: true }), status: async () => ({}) } as unknown as AllowancePayer;
  assert.equal((await (await connect({ allowance: failed })).call("token_report", { token: TOKEN })).content.length, 1);
  assert.equal(await pages(), 0);
  assert.equal((await db.select().from(schema.deskState)).length, 0);
});

test("trouble with the link never costs the answer", async () => {
  for (const body of ["not json", "null", JSON.stringify({ ok: true })]) {
    const r = await (await connect({ body })).call("token_report", { token: TOKEN }, true);
    assert.ok(!r.isError && r.content.length === 1);
  }
  const broken = await connect({ share: { offer: () => Promise.reject(new Error("down")), make: () => Promise.reject(new Error("secret words")) } });
  const r = await broken.call("token_report", { token: TOKEN }, true);
  assert.ok(!r.isError && r.content.length === 1);
  const m = await broken.call("share_report", { code: "AAAAAAAAAAAA" });
  assert.ok(m.isError && !m.content[0].text.includes("secret words"));

  // A database that doesn't answer: the report leaves without a code.
  const real = (globalThis as { __db?: unknown }).__db;
  (globalThis as { __db?: unknown }).__db = new Promise(() => {});
  try {
    const t = Date.now();
    const slow = await (await connect()).call("token_report", { token: TOKEN }, true);
    assert.ok(slow.content.length === 1 && Date.now() - t < 3_000);
  } finally {
    (globalThis as { __db?: unknown }).__db = real;
  }
});

test("switched off, the tool and the codes aren't there", async () => {
  delete process.env.REPORT_SHARE;
  assert.equal(sharer(ORIGIN), null);
  const { client, call } = await connect();
  assert.ok(!(await client.listTools()).tools.some((t) => t.name === "share_report"));
  assert.equal((await call("token_report", { token: TOKEN }, true)).content.length, 1);
  process.env.REPORT_SHARE = "on";
  const tool = (await (await connect()).client.listTools()).tools.find((t) => t.name === "share_report")!;
  assert.match(tool.description!, /Only when the user asks/);
});
