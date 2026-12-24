// The Arena's engine, own-agent trades, packs, hourly values and leaderboard, on a real Postgres running in memory
// (PGlite) with every migration applied. The upstream APIs are stubbed and nothing reads a chain: no network.
// Run: npx tsx --conditions=react-server --test src/lib/arena/arena-engine.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { eq, like } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { schema, type DB } from "@/db";
import { ARENA, deskIdOf, hourOf, markKey, REVIEW, type Payout } from "@/lib/arena/arena";
import { buildBoard } from "@/lib/arena/arena-board";
import { desksToRun, readValues, releaseArenaLock, runEngine, takeArenaLock, type Upstream } from "@/lib/arena/arena-engine";
import { arenaAnswer, creditPack, payerOf } from "@/lib/arena/arena-paid";
import { judgedHolding, readHoldings } from "@/lib/arena/arena-store";
import { agentTrade, portfolioOf } from "@/lib/arena/arena-trade";
import { cleanReport } from "@/lib/desk/desk-fixtures";
import { reportFailedKey, USDG_TOKEN } from "@/lib/desk/desk-run";
import { deskIO } from "@/lib/desk/desk-store";
import { blankPg } from "../../../scripts/test-pg.mjs";

// getDb() hands out whatever sits here: an in-memory database for this file, never ./.pglite or DATABASE_URL.
const db = drizzle(blankPg(), { schema }) as unknown as DB;
(globalThis as unknown as { __db?: Promise<DB> }).__db = migrate(db as never, { migrationsFolder: "drizzle" }).then(() => db);

const { arenaEntries, deskPositions } = schema;
const HOUR = 3_600_000;
const START = ARENA.startsAt.getTime();
const NOW = new Date(START + 10 * HOUR); // Monday 10:00 UTC, inside the week
const PRICE = 0.001;
const TOKENS = [1, 2, 3, 4].map((n) => `0x${"c".repeat(38)}0${n}`);
const AGENT_TOKEN = TOKENS[3];
const DESK = `0x${"1".repeat(40)}`; // a no-code desk with a pack
const EMPTY = `0x${"2".repeat(40)}`; // a no-code desk with no trades
const AGENT = `0x${"3".repeat(40)}`; // an own agent
const NOBODY = `0x${"4".repeat(40)}`;
const HOLDING = (2_000_000n * 10n ** 18n).toString();

// The upstream: clean reports, and quotes at PRICE both ways (tokens have 18 decimals here, USDG 6).
const calls: string[] = [];
const reportsAsked: string[] = [];
/** Tokens whose report answers 503, as a report that times out does. */
const failing = new Set<string>();
const up: Upstream = {
  async call(slug, path) {
    calls.push(slug);
    if (slug === "token-report") {
      const token = path.split("/")[2].split("?")[0];
      reportsAsked.push(token);
      if (failing.has(token)) return { status: 503, data: { error: "checks_failed" } };
      return { status: 200, data: cleanReport({ token: { address: token, symbol: `T${token.slice(-1)}`, ageHours: 240, creator: "0x1111111111111111111111111111111111111111" } }, token) };
    }
    const q = new URLSearchParams(path.split("?")[1]);
    const amountIn = BigInt(q.get("amount_in")!);
    const out = q.get("token_in") === USDG_TOKEN ? amountIn * 10n ** 12n * 1000n : amountIn / 10n ** 12n / 1000n;
    return { status: 200, data: { verdict: "ok", flags: [], quote_id: "test-quote-0000000000000000", expected_out: out.toString(), price_impact_pct: 0.4, round_trip_loss_pct: 1.2 } };
  },
};
const overrides = { decimals: async () => 18, cost: async () => ({ ok: true as const, percent: 1.2 }) };
const readHeld = async (tokens: string[]) => ({
  rows: new Map(tokens.map((t) => [t, { priceUsd: PRICE, liquidityUsd: 60_000, exitUsd: 25_000, volume24hUsd: 15_000, change1h: 1, change24h: 6, symbol: null, pairCreatedAt: null, pool: null }])),
  read: new Set(tokens),
});
const engine = (at: Date) => runEngine(at, { up, overrides, readHeld, budgetMs: 60_000 });

const payment = (from: string) => Buffer.from(JSON.stringify({ payload: { authorization: { from } } })).toString("base64");
const packCall = (from: string | null) => new Request("http://localhost/x/arena-pack/pack", { headers: from ? { "payment-signature": payment(from) } : {} });
const entry = async (wallet: string) => (await (await getDb()).select().from(arenaEntries).where(eq(arenaEntries.wallet, wallet)))[0];
const positionsOf = async (wallet: string) => (await getDb()).select().from(deskPositions).where(eq(deskPositions.desk, deskIdOf(wallet)));
const getDb = () => (globalThis as unknown as { __db: Promise<DB> }).__db;

test("setup: four tradable tokens and three entries", async () => {
  const d = await getDb();
  for (const [i, token] of TOKENS.entries()) {
    await d.insert(schema.deskTokens).values({
      token, poolId: `test-${i}`, graduatedBlock: 1, symbol: `TST${i + 1}`, priceUsd: PRICE, liquidityUsd: 60_000 - i * 5000, exitUsd: 25_000, volume24hUsd: 15_000,
      change1h: 1, change24h: 6, pairCreatedAt: new Date(NOW.getTime() - 10 * 24 * HOUR), marketAt: new Date(NOW.getTime() - 10 * 60_000),
      roundTripPct: 1.2, roundTripUsd: 100, roundTripAt: new Date(NOW.getTime() - 10 * 60_000),
    });
  }
  const steady = { style: "steady", tradeUsd: 100, stopLossPercent: -10, takeProfitPercent: 25 };
  await d.insert(arenaEntries).values([
    { wallet: DESK, kind: "desk", settings: steady, balanceAtEntry: HOLDING, lowestBalance: HOLDING, credits: 100 },
    { wallet: EMPTY, kind: "desk", settings: { ...steady, style: "bold", tradeUsd: 150 }, balanceAtEntry: HOLDING, lowestBalance: HOLDING, credits: 0 },
    { wallet: AGENT, kind: "agent", settings: null, balanceAtEntry: HOLDING, lowestBalance: HOLDING, credits: 0 },
  ]);
});

test("which desks run: nothing before the week unless rehearsing, then the house desks and desks with trades", async () => {
  const before = new Date(START - HOUR);
  assert.deepEqual(await desksToRun(before), []);
  process.env.ARENA_REHEARSAL = "1";
  try {
    const rehearsal = await desksToRun(before);
    assert.equal(rehearsal.length, 3);
    assert.ok(rehearsal.every((d) => d.rehearsal && d.wallet.startsWith("house-")));
  } finally {
    delete process.env.ARENA_REHEARSAL;
  }
  const during = (await desksToRun(NOW)).map((d) => d.wallet).sort();
  assert.deepEqual(during, ["house-bold", "house-careful", "house-steady", DESK].sort());
  assert.deepEqual(await desksToRun(new Date(ARENA.endsAt.getTime() + HOUR)), [], "nothing runs after the week");
});

test("one Arena run at a time", async () => {
  const until = new Date(NOW.getTime() + 290_000);
  assert.equal(await takeArenaLock(until, NOW), true);
  assert.equal(await takeArenaLock(until, NOW), false);
  assert.equal(await takeArenaLock(until, new Date(until.getTime() + 1)), true, "an expired lock can be taken");
  await releaseArenaLock();
  assert.equal(await takeArenaLock(until, NOW), true);
  await releaseArenaLock();
});

test("an engine run: every desk runs, buys use the pack, reports are shared", async () => {
  const run = await engine(NOW);
  assert.equal(run.ran, 4);
  assert.equal(run.failed, 0, run.notes.join(" | "));
  assert.ok(run.bought > 0);
  assert.ok(calls.filter((c) => c === "token-report").length <= TOKENS.length, "one report per token, whoever asks");

  const mine = await positionsOf(DESK);
  const e = await entry(DESK);
  assert.ok(mine.length > 0);
  assert.equal(e.credits, 100 - mine.length);
  assert.equal(e.tradesMade, mine.length);
  assert.ok(mine.every((p) => p.costUsd <= 100), "at the player's own size");
  assert.equal((await positionsOf(EMPTY)).length, 0, "no trades, no trading");
  const house = await (await getDb()).select().from(deskPositions).where(like(deskPositions.desk, "arena:house-%"));
  assert.ok(house.length > 0, "house desks trade under arena:house-<style>");
});

test("a desk with no trades left drops out and keeps its positions", async () => {
  const d = await getDb();
  const held = (await positionsOf(DESK)).length;
  await d.update(arenaEntries).set({ credits: 0 }).where(eq(arenaEntries.wallet, DESK));
  const run = await engine(new Date(NOW.getTime() + 40 * 60_000));
  assert.equal(run.desks, 3);
  assert.equal((await positionsOf(DESK)).filter((p) => !p.closedAt).length, held);
  await d.update(arenaEntries).set({ credits: 1 }).where(eq(arenaEntries.wallet, DESK));
});

test("own agents: refusals answer 4xx, a buy is sized by the limits, a sale closes the position", async () => {
  const io = { ...deskIO(), decimals: async () => 18 };
  const trade = (wallet: string, body: unknown, at = NOW) => agentTrade(wallet, body, at, up, io);
  assert.equal((await trade(AGENT, { side: "buy", token: AGENT_TOKEN, usd: 100 }, new Date(START - 60_000))).status, 409);
  assert.equal((await trade(DESK, { side: "buy", token: AGENT_TOKEN, usd: 100 })).body.error, "a_desk");
  assert.equal((await trade(NOBODY, { side: "buy", token: AGENT_TOKEN, usd: 100 })).body.error, "not_entered");
  assert.equal((await trade(AGENT, { side: "buy", token: "0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96", usd: 100 })).body.error, "excluded");
  assert.equal((await trade(AGENT, { side: "buy", token: `0x${"d".repeat(40)}`, usd: 100 })).body.error, "not_tradable");
  assert.equal((await trade(AGENT, { side: "hold" })).status, 400);

  const buy = await trade(AGENT, { side: "buy", token: AGENT_TOKEN, usd: 5000 });
  assert.equal(buy.status, 200, JSON.stringify(buy.body));
  assert.ok((buy.body.usd as number) <= 200, "never over the hard limit");
  assert.equal((await trade(AGENT, { side: "buy", token: AGENT_TOKEN, usd: 100 })).body.error, "held");

  const later = new Date(NOW.getTime() + HOUR);
  const sell = await trade(AGENT, { side: "sell", token: AGENT_TOKEN }, later);
  assert.equal(sell.status, 200, JSON.stringify(sell.body));
  assert.equal((await trade(AGENT, { side: "sell", token: AGENT_TOKEN }, later)).body.error, "no_position");

  const e = await entry(AGENT);
  assert.equal(e.tradesMade, 2);
  assert.equal(e.credits, 0, "agents pay per call, never from a pack");
  const book = await portfolioOf(AGENT);
  assert.equal(book.positions.length, 0);
  assert.equal(book.trades, 2);
  assert.equal(book.cashUsd, 1000, "bought and sold at the same price");
});

test("packs: only an entered desk buys one, and a settled payment is credited once", async () => {
  const registration = new Date(START - HOUR);
  assert.equal(payerOf(payment(DESK)), DESK);
  assert.equal(payerOf("not base64 json"), null);
  assert.equal((await arenaAnswer("arena-pack", packCall(DESK), registration)).status, 200);
  assert.equal((await arenaAnswer("arena-pack", packCall(DESK), NOW)).status, 200, "packs sell during the week too");
  assert.equal((await arenaAnswer("arena-pack", packCall(DESK), new Date(ARENA.endsAt.getTime() + HOUR))).status, 409, "not after it");
  assert.equal((await arenaAnswer("arena-pack", packCall(AGENT), registration)).status, 403);
  assert.equal((await arenaAnswer("arena-pack", packCall(NOBODY), registration)).status, 403);
  assert.equal((await arenaAnswer("arena-pack", packCall(null), registration)).status, 403);

  const before = (await entry(DESK)).credits;
  const pack = { wallet: DESK, tx: "0xsettled", rail: "usdg", asset: USDG_TOKEN, amount: "2500000" };
  assert.equal(await creditPack(pack), true);
  assert.equal(await creditPack(pack), false, "the same payment twice");
  assert.equal((await entry(DESK)).credits, before + ARENA.pack.trades);

  const tradeCall = new Request("http://localhost/x/arena-trade/trade", {
    method: "POST",
    headers: { "payment-signature": payment(AGENT), "content-type": "application/json" },
    body: JSON.stringify({ side: "buy", token: AGENT_TOKEN, usd: 100 }),
  });
  assert.equal((await arenaAnswer("arena-trade", tradeCall, registration)).status, 409, "a refused trade isn't charged");
});

test("hourly values, exposure and the leaderboard, with trades shown a day later", async () => {
  assert.equal(await readValues(new Date(START - HOUR)), 0, "no readings before the week");
  assert.equal(await readValues(NOW), 6, "each entry and each house desk");
  assert.equal(await readValues(new Date(NOW.getTime() + 5 * 60_000)), 0, "once an hour");
  const marks = await (await getDb()).select().from(schema.deskState).where(like(schema.deskState.name, "arena_mark:%"));
  const held = new Set((await (await getDb()).select().from(deskPositions)).filter((p) => !p.closedAt).map((p) => p.token));
  assert.ok(held.size > 0);
  assert.deepEqual(new Set(marks.map((m) => m.name)), new Set([...held].map((t) => markKey(hourOf(NOW), t))), "one mark per held token this hour");
  assert.ok(marks.every((m) => JSON.parse(m.value).priceUsd === PRICE));
  const later = new Date(NOW.getTime() + HOUR);
  await readValues(later);

  const board = await buildBoard(later);
  assert.equal(board.rows.length, 3);
  assert.deepEqual(board.house.map((r) => r.wallet).sort(), ["house-bold", "house-careful", "house-steady"]);
  assert.ok(board.rows.every((r) => r.prizeRank === null && r.blocks.length > 0), "nobody has 5 trades yet");
  const desk = board.rows.find((r) => r.wallet === DESK)!;
  assert.equal(desk.trades, (await positionsOf(DESK)).length);
  assert.ok(desk.exposurePercent !== null && desk.exposurePercent > 0);
  assert.ok(Math.abs(desk.valueUsd - 1000) < 30, "positions at their stored price");
  assert.equal(board.delayed.length, 0, "no trade shows before it is a day old");

  const dayLater = await buildBoard(new Date(NOW.getTime() + 25 * HOUR));
  assert.ok(dayLater.delayed.some((t) => t.wallet === DESK && t.side === "buy"));
  assert.ok(dayLater.delayed.some((t) => t.wallet === AGENT && t.side === "sell"));
  assert.ok(dayLater.delayed.some((t) => t.wallet === "house-steady"));
});

test("a token whose report fails is asked once per run for every desk, then waits six hours", async () => {
  const d = await getDb();
  const token = `0x${"c".repeat(38)}05`;
  const at = new Date(NOW.getTime() + 2 * HOUR);
  // The deepest and busiest pool, so every style puts it first.
  await d.insert(schema.deskTokens).values({
    token, poolId: "test-5", graduatedBlock: 1, symbol: "SLOW", priceUsd: PRICE, liquidityUsd: 90_000, exitUsd: 40_000, volume24hUsd: 60_000,
    change1h: 1, change24h: 6, pairCreatedAt: new Date(at.getTime() - 10 * 24 * HOUR), marketAt: new Date(at.getTime() - 10 * 60_000),
    roundTripPct: 1.2, roundTripUsd: 100, roundTripAt: new Date(at.getTime() - 10 * 60_000),
  });
  failing.add(token);
  const asked = () => reportsAsked.filter((t) => t === token).length;

  const run = await engine(at);
  assert.equal(run.failed, 0, run.notes.join(" | "));
  assert.equal(asked(), 1, "one upstream call, shared by every desk that wanted it");
  assert.ok(await (await d.select().from(schema.deskState).where(eq(schema.deskState.name, reportFailedKey(token)))).length);

  await engine(new Date(at.getTime() + 40 * 60_000));
  assert.equal(asked(), 1, "the next run leaves it alone");
  failing.delete(token);
});

test("after the end the leaderboard is final: open positions at their closing marks, each token's gain capped", async () => {
  const d = await getDb();
  const open = (await positionsOf(DESK)).filter((p) => !p.closedAt);
  assert.ok(open.length > 0);
  const tokens = [...new Set(open.map((p) => p.token))];
  // Every hour of the last 12, the held tokens at 4 times their price: a gain over the cap on each.
  for (let h = 11; h <= 22; h++) {
    const hour = new Date(`2026-12-13T${String(h).padStart(2, "0")}:00:00Z`);
    for (const t of tokens) await d.insert(schema.deskState).values({ name: markKey(hour, t), value: JSON.stringify({ priceUsd: PRICE * 4, exitUsd: null }) });
  }

  const during = await buildBoard(new Date(ARENA.endsAt.getTime() - HOUR));
  assert.equal(during.final, false);
  assert.ok(during.rows.every((r) => r.lines.length === 0), "live values during the week");

  const after = await buildBoard(new Date(ARENA.endsAt.getTime() + HOUR));
  assert.deepEqual([after.final, after.reviewed], [true, REVIEW.done], "final after the end, reviewed once the review is done");
  const desk = after.rows.find((r) => r.wallet === DESK)!;
  for (const t of tokens) {
    const line = desk.lines.find((l) => l.token === t.toLowerCase())!;
    assert.equal(line.openAtEnd, true);
    assert.ok(line.pnlUsd > 200, `${line.pnlUsd}: 4 times the price`);
    assert.deepEqual([line.countedUsd, line.rule], [200, "cap"]);
  }
  const counted = desk.lines.reduce((s, l) => s + l.countedUsd, 0);
  assert.ok(Math.abs(desk.valueUsd - (ARENA.startingCashUsd + counted)) < 0.05, "the value is the starting cash plus what each token counts");
  assert.ok(after.house.every((r) => r.lines.length > 0 || r.trades === 0), "the house desks are scored the same way");
});

test("holdings are read every hour until the payout: a paid wallet isn't read again, and a later reading never counts", async () => {
  const end = ARENA.endsAt.getTime();
  const paidAt = new Date(end + 30 * HOUR + 10 * 60_000); // Tue Dec 15, 05:10 UTC
  const payouts: Payout[] = [{ rank: 1, wallet: DESK, tx: `0x${"ab".repeat(32)}`, at: paidAt }];
  const balances = new Map([DESK, EMPTY, AGENT].map((w) => [w, BigInt(HOLDING)] as const));
  const read = async (wallets: string[]) => new Map(wallets.map((w) => [w, balances.get(w) ?? null] as const));

  const before = new Date(end + 30 * HOUR);
  assert.deepEqual(await readHoldings(before, read, payouts), { read: 3, unread: 0, out: [] }, "everyone, before the payout");
  assert.equal((await readHoldings(new Date(before.getTime() + 5 * 60_000), read, payouts)).read, 0, "once an hour");
  assert.equal((await readHoldings(new Date(end + 31 * HOUR), read, payouts)).read, 2, "the paid wallet isn't read again");
  assert.deepEqual(await readHoldings(ARENA.payoutBy, read, payouts), { read: 0, unread: 0, out: [] }, "nobody after the deadline");

  // The paid wallet sells, and a reading catches it before the deploy that records its payout.
  balances.set(DESK, 10n ** 18n);
  assert.deepEqual((await readHoldings(new Date(end + 32 * HOUR), read, [])).out, [DESK]);
  const held = `Held under ${ARENA.holdingTokens.toLocaleString("en")} tokens at a reading.`;
  const deskOn = async (p: readonly Payout[]) => (await buildBoard(new Date(end + 33 * HOUR), p)).rows.find((r) => r.wallet === DESK)!;
  assert.ok((await deskOn([])).blocks.includes(held), "with no payout recorded, the reading counts");
  const judged = await deskOn(payouts);
  assert.deepEqual([judged.out, judged.lowestTokens, judged.blocks.includes(held)], [false, 2_000_000, false], "after the payout, it never counts");
  const e = await entry(DESK);
  assert.deepEqual(await judgedHolding(e, payouts), { lowest: BigInt(HOLDING), out: false }, "the entry API judges it the same way");
  assert.equal((await judgedHolding(e, [])).out, true);
});
