// A shared report's public page: what it may say, who can make one and how long it lasts. In-memory database, no network.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { POST as research } from "@/app/api/research/route";
import { POST as share } from "@/app/api/research/share/route";
import { HIGH_FROM, TITLE_WIDTH, titleSize } from "@/app/r/[id]/card.png/card";
import { GET as card } from "@/app/r/[id]/card.png/route";
import { schema, type DB } from "@/db";
import { blankPg } from "../../../scripts/test-pg.mjs";
import { cardLineOf, cardTitleOf, factsFrom, FRESH_MS, isOld, isShareId, KEPT_MS, LATER_LIMITS, noLaterChecks, noteLater, postText, readTicket, SHARE_VERDICT, shareFacts, shareId, ticketFor, TICKET_MS, titleOf, type ShareFacts } from "./report-share";
import { readShare, saveShare } from "./report-share-store";
import { creatorRecordFrom, holdersCheckFrom, type Report, type ResearchEvent } from "./research";

const db = drizzle(blankPg(), { schema }) as unknown as DB;
const theDb = migrate(db as never, { migrationsFolder: "drizzle" }).then(() => db);
(globalThis as unknown as { __db?: Promise<DB> }).__db = theDb;

const TOKEN = `0x${"1".repeat(40)}`;
const WALLET = `0x${"dEaD".repeat(10)}`;
const NOW = Date.now();
const HOUR = 3_600_000;

const report = (over: Partial<Report> = {}): Report => ({
  token: TOKEN, name: "Test Coin", symbol: "TEST", verdict: "careful", score: 4,
  flags: [
    { severity: "low", text: "3 wallets bought in the launch block" },
    { severity: "medium", text: "Only 12 holders so far" },
    { severity: "high", text: "Top 10 wallets hold 81.0% of circulating supply" },
    { severity: "low", text: "More sells than buys in the last 24 hours" },
  ],
  priceUsd: 0.1, marketCapUsd: 1000, graduated: false, curvePercent: 10, launchedAt: null, creator: WALLET, holders: 12, top10Percent: 81,
  largestPercent: 30, creatorPercent: 9.5, launchBlockBuyers: 3, launchBlockBuyersPercent: 22, burnedPercent: 0, buys24h: 1, sells24h: 2, uniqueBuyers: 9,
  stillHolding: 4, volumeEth: 1, explorer: `https://robinhoodchain.blockscout.com/token/${TOKEN}`, launchTx: `0x${"ab".repeat(32)}`,
  topHolders: [{ address: WALLET, percent: 30 }],
  ...over,
});
const facts = (over: Partial<Report> = {}, at = NOW) => shareFacts(report(over), at) as ShareFacts;
const post = (body: unknown, ip = "1.2.3.4") => share(new Request("http://x/api/research/share", { method: "POST", headers: { "x-forwarded-for": ip }, body: JSON.stringify(body) }));
const picture = (id: string) => card(new Request("http://x"), { params: Promise.resolve({ id }) });

beforeEach(() => {
  process.env.SESSION_SECRET = "s".repeat(32);
  process.env.REPORT_SHARE = "on";
});
afterEach(async () => {
  await (await theDb).delete(schema.deskState);
});

test("only the short version is public: no creator, holder, launch, price or wallet", () => {
  const f = facts();
  assert.deepEqual(Object.keys(f).sort(), ["at", "chain", "exitUsd", "flags", "holders", "largestPercent", "moreFlags", "name", "score", "symbol", "token", "top10Percent", "verdict"]);
  assert.ok(!JSON.stringify(f).toLowerCase().includes("dead"));
  assert.equal(f.chain, "robinhood");
  assert.equal(facts({ explorer: `https://base.blockscout.com/token/${TOKEN}` }).chain, "base");
  assert.equal(facts({ explorer: "https://robinhoodchain.blockscout.com.evil.example/x" }).chain, null);
});

test("the three worst warnings show first, and the others are counted", () => {
  const f = facts();
  assert.deepEqual(f.flags.map((x) => x.severity), ["high", "medium", "info"]);
  assert.equal(f.moreFlags, 1);
  assert.equal(facts({ flags: [] }).moreFlags, 0);
});

test("a name can't carry a link, hidden letters or a wall of text", () => {
  for (const name of ["Claim at evil.com", "evil . xyz", "t.me/evil", "@evil", "https://evil", "www.evil", "ｅｖｉｌ．ｃｏｍ", "ev\u200bil.c\u200bom", "discord gg", "evil.lol", "EVIL.ru", "a-b.bot", "1x.casino", "狗.中国"]) {
    assert.equal(facts({ name }).name, null, name);
    assert.equal(facts({ symbol: name }).symbol, null, name);
  }
  assert.equal(facts({ name: "\u202eabc\u202c\n\n  def\u0000" }).name, "abc def");
  assert.equal([...(facts({ name: "x".repeat(5000) }).name ?? "")].length, 40);
  assert.equal([...(facts({ symbol: "x".repeat(5000) }).symbol ?? "")].length, 16);
  assert.ok((facts({ name: `Z${"\u0301".repeat(500)}` }).name ?? "").length < 5);
  // Ordinary names go through, in any alphabet.
  for (const name of ["Dr. Doge", "Pepe 2.0", "Discordia", "U.S. Coin", "Mr. Beast", "St. Community", "狗狗币", "Собака"]) assert.equal(facts({ name }).name, name);
  assert.equal(titleOf(facts({ symbol: "$$PEPE" })), "$PEPE");
  assert.equal(titleOf(facts({ symbol: null })), "0x1111…1111");
});

test("a warning that carries a link or an address isn't shown, but is counted", () => {
  const f = facts({ flags: [{ severity: "high", text: "One contract, evil.com, holds 90% of circulating supply" }, { severity: "high", text: `${WALLET} holds 90%` }, { severity: "low", text: "Only 12 holders so far" }] });
  assert.deepEqual(f.flags.map((x) => x.text), ["Only 12 holders so far"]);
  assert.equal(f.moreFlags, 2);
});

test("every sentence the Risk Checker writes about the token gets through", () => {
  for (const text of ["One contract, Vesting, holds 31.2% of circulating supply", "Its main pool holds only $812 in USDG to sell into", "Most buyers already sold: 4 of 90 still hold (often a sign of bot volume)", "Unnamed contracts hold 41.0% of circulating supply: what they are can't be told", "No scam pattern found in the checks that ran"]) {
    assert.equal(facts({ flags: [{ severity: "low", text }] }).flags[0]?.text, text);
  }
});

test("the Risk Checker's sentences about people are counted, never shown", () => {
  for (const text of [
    "The creator still holds 22.4% of total supply", "The creator holds 4.0% of total supply", "The creator has sold at least half of what they bought",
    "The creator sent 5.0% of the supply to 3 other wallets, without selling it", "The wallets the creator sent tokens to still hold 47.0% of circulating supply: probably one owner, not proven",
    "Wallets that bought in the launch block still hold 31.0% of circulating supply", "6 wallets bought in the launch block",
  ]) {
    const f = facts({ flags: [{ severity: "high", text }, { severity: "medium", text: "Only 12 holders so far" }] });
    assert.deepEqual([f.flags.map((x) => x.text), f.moreFlags], [["Only 12 holders so far"], 1], text);
    // Nor from a row already saved.
    assert.deepEqual(factsFrom({ ...f, flags: [{ severity: "high", text }] })?.flags, []);
  }
});

test("a good score isn't published as a good result when the later checks found serious things", async () => {
  const { T } = (await import(new URL("../../../official-apis/tools/api/swap.js", import.meta.url).href)) as { T: Record<string, number[]> };
  for (const [k, v] of Object.entries(LATER_LIMITS)) assert.deepEqual([...v], T[k], `${k} is the Token Report's limit`);

  const none = "No scam pattern found in the checks that ran";
  const good = report({ verdict: "okay", score: 1, flags: [{ severity: "info", text: none }] });
  const after = (o: { holders?: object; flags?: object[]; supply?: object; launches?: number }) => {
    const later = noLaterChecks();
    noteLater(later, { type: "holders", check: holdersCheckFrom({ token: { holders: 300 }, topHolders: [], summary: o.holders ?? {}, flags: o.flags ?? [] })! });
    noteLater(later, { type: "dev", record: creatorRecordFrom({ creator: { address: WALLET }, supply: { holdsPercent: 0, ...o.supply }, otherLaunches: { count: o.launches ?? 0 }, flags: [{ severity: "info", text: "Nothing stands out in what the creator did" }] })! });
    return shareFacts(good, NOW, later)!;
  };
  const linked = after({ holders: { linkedGroupsPercent: 45 }, flags: [{ severity: "warn", text: "2 groups of top holders hold 45.0% together" }] });
  assert.deepEqual([linked.verdict, linked.score, linked.flags, linked.moreFlags], ["careful", null, [], 1]);
  assert.doesNotMatch(JSON.stringify(linked), /groups|dead/i);
  assert.equal(after({ supply: { boughtPercent: 4, soldPercent: 4 }, launches: 12 }).verdict, "careful", "two smaller ones are enough");
  // One small warning is counted, as in the Token Report, and nothing at all leaves the result as it was.
  const one = after({ holders: { linkedGroupsPercent: 6 }, flags: [{ severity: "warn", text: "1 group" }] });
  assert.deepEqual([one.verdict, one.score, one.moreFlags], ["okay", 1, 1]);
  assert.deepEqual(after({}), shareFacts(good, NOW));
  // The score's own result is never softened, nor turned into High risk.
  const later = noLaterChecks();
  noteLater(later, { type: "holders", check: holdersCheckFrom({ topHolders: [], summary: { linkedGroupsPercent: 90 } })! });
  for (const verdict of ["careful", "high"] as const) assert.deepEqual([shareFacts(report({ verdict }), NOW, later)!.verdict, shareFacts(report({ verdict }), NOW, later)!.score], [verdict, 4]);
});

test("a tokenized share or fund gets no public page, nor does a copy of one", () => {
  for (const name of ["Some Company (Ondo Tokenized)", "Some Company (Ondo Tokenized Stock)", "Some Fund • Robinhood Token", "SOME ROBINHOOD  TOKEN", "Some Company xStock", "Some Token\u200bized Fund"]) {
    assert.equal(shareFacts(report({ name }), NOW), null, name);
  }
  for (const name of ["Robinhood", "Stock Cat", "Robin Hood Tokens", "Tokenize This", null]) assert.ok(shareFacts(report({ name }), NOW), String(name));
});

test("facts that aren't whole give nothing", () => {
  const good = facts();
  assert.deepEqual(factsFrom(good), good);
  for (const over of [{ token: "0x12" }, { token: 5 }, { verdict: "safe" }, { verdict: "toString" }, { score: -1 }, { score: "4" }, { score: undefined }, { score: null, verdict: "okay" }, { at: 0 }, { at: Infinity }, { at: "now" }]) assert.equal(factsFrom({ ...good, ...over }), null, JSON.stringify(over));
  for (const v of [null, 1, "x", []]) assert.equal(factsFrom(v), null);
  assert.equal(factsFrom({ ...good, top10Percent: 140 })?.top10Percent, null);
  assert.deepEqual(factsFrom({ ...good, flags: [null, 3, { text: 4 }] })?.flags, []);
});

test("a ticket is only good as this server signed it, and for a day", () => {
  const ticket = ticketFor(facts()) as string;
  assert.deepEqual(readTicket(ticket, NOW), facts());
  assert.equal(readTicket(ticket, NOW + TICKET_MS), null);
  assert.equal(readTicket(ticketFor(facts({}, NOW + HOUR)), NOW), null);
  const [body, mac] = ticket.split(".");
  const forged = Buffer.from(JSON.stringify({ ...facts(), verdict: "okay", score: 0 })).toString("base64url");
  for (const bad of [`${forged}.${mac}`, `${body}.`, body, `${ticket}.x`, `${body}.${mac.slice(0, -1)}`, "", null, 5, "x".repeat(5000)]) assert.equal(readTicket(bad, NOW), null);
  const longest = facts({ name: "🐸".repeat(90), symbol: "🐸".repeat(90), flags: Array.from({ length: 9 }, () => ({ severity: "high", text: "🐸".repeat(400) })) });
  assert.deepEqual(readTicket(ticketFor(longest), NOW), longest);
  process.env.SESSION_SECRET = "t".repeat(32);
  assert.equal(readTicket(ticket, NOW), null);
});

test("nothing is offered while sharing is off or the secret is missing", async () => {
  const ticket = ticketFor(facts());
  const id = await saveShare(await theDb, "kept", facts());
  for (const [on, secret] of [["", "s".repeat(32)], ["true", "s".repeat(32)], ["on", ""], ["on", "short"]]) {
    process.env.REPORT_SHARE = on;
    process.env.SESSION_SECRET = secret;
    assert.equal(ticketFor(facts()), null);
  }
  process.env.SESSION_SECRET = "s".repeat(32);
  process.env.REPORT_SHARE = "off";
  assert.equal((await post({ ticket })).status, 404);
  assert.equal((await (await theDb).select().from(schema.deskState)).length, 1);
  // The switch closes the pages already made, too.
  assert.equal((await picture(id)).status, 404);
  process.env.REPORT_SHARE = "on";
  assert.equal((await picture(id)).status, 200);
});

test("a link opens for 30 days from the report, then goes, and leaves the desk's own values alone", async () => {
  const db = await theDb;
  await db.insert(schema.deskState).values({ name: "lock", value: "0", updatedAt: new Date(0) });
  const old = facts({ symbol: "OLD" }, NOW - KEPT_MS + HOUR);
  const id = await saveShare(db, "old", old, new Date(NOW));
  assert.equal((await readShare(db, id, NOW))?.symbol, "OLD");
  assert.equal(await readShare(db, id, NOW + HOUR), null);
  await saveShare(db, "new", facts(), new Date(NOW + 2 * HOUR));
  const names = (await db.select().from(schema.deskState)).map((r) => r.name).sort();
  assert.deepEqual(names, ["lock", `report_share:${shareId("new")}`]);
});

test("a page taken down can't be brought back by sharing again", async () => {
  const db = await theDb;
  const ticket = ticketFor(facts()) as string;
  const { path } = await (await post({ ticket })).json();
  const id = path.slice(3);
  await db.update(schema.deskState).set({ value: "" }).where(eq(schema.deskState.name, `report_share:${id}`));
  assert.equal(await readShare(db, id), null);
  assert.equal((await post({ ticket })).status, 200);
  assert.equal(await readShare(db, id), null);
  assert.equal((await picture(id)).status, 404);
});

test("an id is only ever 12 letters and digits", async () => {
  assert.ok(isShareId(shareId("x")));
  for (const id of ["", "lock", "a".repeat(11), "a".repeat(13), "../../../etc1", "%a%a%a%a%a%a", ["a".repeat(12)]]) assert.equal(isShareId(id), false);
  assert.equal((await picture("lock")).status, 404);
});

test("pressing Share twice gives one link, and anything else gives none", async () => {
  const ticket = ticketFor(facts()) as string;
  const first = await post({ ticket });
  const body = await first.json();
  assert.equal(first.status, 200);
  assert.match(body.path, /^\/r\/[A-Za-z0-9]{12}$/);
  assert.deepEqual(await (await post({ ticket })).json(), body);
  assert.equal((await (await theDb).select().from(schema.deskState)).length, 1);
  for (const bad of [{}, { ticket: "x.y" }, { ticket: 5 }, null, { token: TOKEN, verdict: "okay" }]) assert.equal((await post(bad, "5.5.5.5")).status, 400);
  assert.equal((await (await theDb).select().from(schema.deskState)).length, 1);
});

test("one visitor can't make links in a loop", async () => {
  const codes = [];
  for (let i = 0; i < 12; i++) codes.push((await post({}, "9.9.9.9")).status);
  assert.deepEqual(codes.slice(-2), [429, 429]);
  assert.equal(codes[0], 400);
});

test("the words never call a token safe, and always give the date", () => {
  for (const verdict of ["okay", "careful", "high"] as const) {
    const text = postText(facts({ verdict }, Date.UTC(2026, 11, 27)));
    assert.match(text, /^\$TEST \(0x1111…1111\), checked with @useautonomo on Dec 27, 2026\. .+, risk score 4\.$/);
    assert.ok(!/safe|guarantee/i.test(text + SHARE_VERDICT[verdict].label));
  }
  assert.match(SHARE_VERDICT.okay.line, /doesn't make a token safe/);
  assert.equal(isOld(facts(), NOW + FRESH_MS), false);
  assert.equal(isOld(facts(), NOW + FRESH_MS + 1), true);
});

test("the picture's sentence: the worst warning, and never silence under a bad result", () => {
  const line = (verdict: "okay" | "careful" | "high", flags: ShareFacts["flags"] = [], moreFlags = 0) => cardLineOf({ verdict, flags, moreFlags });
  const [bad, mid, info] = [{ severity: "high", text: "A test sale fails" }, { severity: "medium", text: "Only 12 holders so far" }, { severity: "info", text: "A remark" }] as ShareFacts["flags"];
  assert.deepEqual(line("high", [bad]), { text: "A test sale fails", warning: true });
  assert.deepEqual(line("high", [bad, mid, info], 4), { text: "A test sale fails (+5 more)", warning: true });
  // One the picture's letters can't draw is counted, and the next one shown.
  assert.deepEqual(line("high", [{ severity: "high", text: "One contract, 狗狗, holds 90%" }, mid]), { text: "Only 12 holders so far (+1 more)", warning: true });
  assert.deepEqual(line("high"), { text: SHARE_VERDICT.high.line, warning: true });
  assert.deepEqual(line("careful", [info], 2), { text: "The checks found warning signs. 2 points to read in the full report.", warning: true });
  assert.deepEqual(line("okay", [info]), { text: "No major warning sign that day.", warning: false });
  assert.deepEqual(line("okay", [], 1), { text: "No major warning sign that day. 1 point to read in the full report.", warning: false });
  assert.ok(line("okay", [mid]).warning, "a smaller warning shows under a good result too");
  assert.ok(line("high", [{ severity: "high", text: "x".repeat(160) }], 99).text.length <= 96);
  for (const v of ["okay", "careful", "high"] as const) for (const more of [0, 1, 100]) assert.doesNotMatch(line(v, [], more).text, /safe/i);
});

test("a link made before the picture had four figures still works, and odd figures are left out", async () => {
  const { largestPercent: _l, exitUsd: _e, ...before } = facts();
  assert.deepEqual([factsFrom(before)?.largestPercent, factsFrom(before)?.exitUsd], [null, null]);
  for (const odd of [-1, 101, NaN, "30", null]) assert.equal(factsFrom({ ...before, largestPercent: odd })?.largestPercent, null);
  for (const odd of [-1, 1e13, Infinity, "9"]) assert.equal(factsFrom({ ...before, exitUsd: odd })?.exitUsd, null);
  assert.deepEqual([facts({ exitUsd: 912.4 }).exitUsd, facts().largestPercent], [912.4, 30]);
  await (await theDb).insert(schema.deskState).values({ name: "report_share:abcdefABCDEF", value: JSON.stringify(before), updatedAt: new Date() });
  assert.equal((await picture("abcdefABCDEF")).status, 200);
});

test("the picture says from where a score is high, and that is where the Risk Checker puts it", async () => {
  const { readFileSync } = await import("node:fs");
  for (const file of ["risk.js", "_riskbase.js"]) {
    const code = readFileSync(new URL(`../../../official-apis/tools/api/${file}`, import.meta.url), "utf8");
    assert.match(code, new RegExp(`>= ${HIGH_FROM} \\? "high"`), file);
  }
});

test("a name never runs over the robot, however wide its letters are", () => {
  // Widths in Geist Bold: W is 1 em, M 0.9, Q 0.77, $ 0.65. A symbol has 16 letters at most.
  for (const [c, em] of [["W", 1], ["M", 0.9], ["Q", 0.77]] as const) {
    for (let n = 1; n <= 16; n++) assert.ok(titleSize(`$${c.repeat(n)}`) * (0.65 + n * em) <= TITLE_WIDTH, `${n} ${c}`);
  }
  assert.equal(titleSize("$AUTONOMO"), 92);
  assert.ok(titleSize(`$${"W".repeat(16)}`) >= 44, "still easy to read");
});

test("the picture is drawn with nothing fetched, whatever the token is called", async () => {
  const real = globalThis.fetch;
  const asked: string[] = [];
  globalThis.fetch = (async (u: unknown) => (asked.push(String(u)), Promise.reject(new Error("no network")))) as typeof fetch;
  try {
    for (const symbol of ["TEST", "狗狗币", "🐸🐸", "a<b>&\"'", null]) {
      // The same for a contract's name in a warning.
      const id = await saveShare(await theDb, `t${symbol}`, facts({ symbol, flags: [{ severity: "high", text: `One contract, ${symbol}, holds 31.2% of circulating supply` }] }));
      const res = await picture(id);
      const bytes = Buffer.from(await res.arrayBuffer());
      assert.equal(bytes.subarray(1, 4).toString(), "PNG", String(symbol));
      assert.match(res.headers.get("cache-control") ?? "", /max-age=3600/);
    }
    assert.equal(cardTitleOf(facts({ symbol: "狗狗币" })), "0x1111…1111");
    assert.equal(cardTitleOf(facts({ symbol: "PEPE COIN" })), "$PEPE COIN");
    const id = shareId("tTEST");
    const added = await card(new Request(`http://x/r/${id}/card.png?v=2`), { params: Promise.resolve({ id }) });
    assert.deepEqual([added.status, added.headers.get("location")], [308, `/r/${id}/card.png`]);
    assert.deepEqual(asked.filter((u) => /^http/.test(u)), []);
  } finally {
    globalThis.fetch = real;
  }
});

test("the ticket comes after the finished report, never with a failed one", async () => {
  const run = async (token: string) => {
    const res = await research(new Request("http://x/api/research", { method: "POST", headers: { "x-forwarded-for": "7.7.7.7" }, body: JSON.stringify({ token, sample: true }) }));
    return (await res.text()).trim().split("\n").map((l) => JSON.parse(l) as ResearchEvent);
  };
  const [good, none] = await Promise.all([run(TOKEN), run(`0x${"0".repeat(40)}`)]);
  assert.deepEqual(good.slice(-2).map((e) => e.type), ["done", "share"]);
  const last = good.at(-1);
  assert.equal(readTicket(last?.type === "share" ? last.ticket : "", Date.now())?.symbol, "SFROG");
  assert.ok(!none.some((e) => e.type === "share"));
});
