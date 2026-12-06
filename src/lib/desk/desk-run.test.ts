// Whole desk runs against an in-memory desk: no database, chain or payments.
// Run: npx tsx --conditions=react-server --test src/lib/desk/desk-run.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Market, TokenReport } from "@/lib/desk/analysts";
import { cleanReport, healthyMarket, TOKEN_A, TOKEN_B } from "@/lib/desk/desk-fixtures";
import type { PoolToken } from "@/lib/desk/decide";
import { DEFAULT_RUN, reportFailedKey, runDesk, USDG_TOKEN, type Cost, type Decision, type DeskIO, type Paid, type Quote, type StoredPosition } from "@/lib/desk/desk-run";
import { CAREFUL, CAREFUL_V2, LIMITS } from "@/lib/desk/mandate";
import type { MarketRow } from "@/lib/desk/market";

const receipt = (api: string) => ({ api, amount: api === "token-report" ? "0.05" : "0.01", tx: `https://robinhoodchain.blockscout.com/tx/0x${api.length}` });

class FakeDesk implements DeskIO {
  clock = new Date("2026-12-01T12:00:00Z");
  canPay = true;
  state = new Map<string, string>();
  markets = new Map<string, Market>();
  reports = new Map<string, TokenReport>();
  quoteVerdict: Quote["verdict"] = "ok";
  budgetLeft = Infinity;
  candidateList: string[] = [];
  /** Each pool's age in hours: 400 when not set. */
  ages = new Map<string, number>();
  /** What the free cost check answers: 1.2% when not set. */
  costs = new Map<string, Cost>();
  costCalls: string[] = [];
  stored = new Map<string, NonNullable<PoolToken["cost"]>>();
  /** What a buy quote says a round trip loses. */
  roundTrip: number | null = 1.2;
  blocked = new Map<string, string>();
  positions: (StoredPosition & { closed?: { proceeds: number; reason: string; at: Date } })[] = [];
  decisions: Decision[] = [];
  saved: string[] = [];
  paidCalls: string[] = [];

  now = () => new Date(this.clock);
  async getState(name: string) { return this.state.get(name) ?? null; }
  async setState(name: string, value: string) { this.state.set(name, value); }
  async lock(until: Date, now: Date) {
    if (Number(this.state.get("lock") ?? 0) >= now.getTime()) return false;
    this.state.set("lock", String(until.getTime()));
    return true;
  }
  async unlock() { this.state.set("lock", "0"); }
  async latestBlock() { return 100n; }
  async scan() { return { found: [], scannedTo: 100n }; }
  async addTokens() {}
  async dueForMarket() { return [...this.markets.keys()]; }
  async readMarkets(tokens: string[]) {
    const rows = new Map<string, MarketRow>();
    for (const t of tokens) {
      const m = this.markets.get(t);
      if (m) rows.set(t, { ...m, symbol: null, pairCreatedAt: null, pool: null });
    }
    return { rows, read: new Set(tokens) };
  }
  async saveMarkets() {}
  async storedMarkets(tokens: string[]) { return new Map(tokens.filter((t) => this.markets.has(t)).map((t) => [t, this.markets.get(t)!])); }
  async pool(q: Parameters<DeskIO["pool"]>[0]) {
    const since = q.now.getTime() - q.againHours * 3_600_000;
    const decided = new Set(this.decisions.filter((d) => d.desk === q.desk && (d.action === "refuse" || d.action === "sell") && d.at.getTime() >= since).map((d) => d.token));
    return this.candidateList
      .filter((t) => !q.exclude.includes(t) && !this.blocked.has(t) && !decided.has(t) && this.markets.has(t))
      .map((token): PoolToken => ({ token, symbol: null, market: this.markets.get(token)!, ageHours: this.ages.get(token) ?? 400, eligibleSince: null, cost: this.stored.get(token) ?? null }))
      .filter((t) => (t.market.liquidityUsd ?? 0) >= q.floors.liquidityUsd && (t.ageHours ?? 0) >= q.floors.ageHours);
  }
  async lastStopLoss() {
    const stops = this.positions.filter((p) => p.closed?.reason.startsWith("Stop loss")).map((p) => p.closed!.at.getTime());
    return stops.length ? new Date(Math.max(...stops)) : null;
  }
  async cost(token: string): Promise<Cost> {
    this.costCalls.push(token);
    return this.costs.get(token) ?? { ok: true, percent: 1.2 };
  }
  async saveCost(token: string, percent: number, usd: number, at: Date) { this.stored.set(token, { percent, usd, at }); }
  async reportsToday() { return this.saved.length; }
  async block(token: string, why: string) { this.blocked.set(token, why); }
  private charge<T>(api: string, data: T, cost: number): Paid<T> {
    if (this.budgetLeft < cost) return { ok: false, status: 0, error: "Today's budget is spent.", budget: true };
    this.budgetLeft -= cost;
    this.paidCalls.push(api);
    return { ok: true, data, receipt: receipt(api) };
  }
  async report(token: string, since: Date | null) {
    const r = this.reports.get(token);
    if (!r) return { ok: false as const, status: 503, error: "checks_failed" };
    return this.charge("token-report", since ? { ...r, since: since.toISOString() } : r, 0.05);
  }
  async saveReport(token: string) { this.saved.push(token); }
  async quote(tokenIn: string, tokenOut: string, amountIn: bigint) {
    const buying = tokenIn === USDG_TOKEN;
    const token = buying ? tokenOut : tokenIn;
    const price = this.markets.get(token)?.priceUsd ?? 0;
    // Tokens have 18 decimals here; USDG 6.
    const out = buying ? BigInt(Math.floor((Number(amountIn) / 1e6 / price) * 1e6)) * 10n ** 12n : BigInt(Math.floor((Number(amountIn) / 1e18) * price * 1e6));
    const flags = this.quoteVerdict === "ok" ? [] : [{ level: this.quoteVerdict, code: "whale", message: "One wallet holds 16.0% of the supply." }];
    return this.charge<Quote>("safe-swap", { verdict: buying ? this.quoteVerdict : "ok", flags, quote_id: "eyJ0b2tlbkluIjoiMHg1ZmM1MzYw.sig", expected_out: out.toString(), price_impact_pct: 0.4, round_trip_loss_pct: this.roundTrip }, 0.01);
  }
  async decimals() { return 18; }
  async book() {
    const spent = this.positions.reduce((c, p) => c - p.costUsd + (p.closed ? p.closed.proceeds : 0), LIMITS.startingCashUsd);
    return { cashUsd: spent, positions: this.positions.filter((p) => !p.closed).map((p) => ({ ...p })) };
  }
  async open(_desk: string, p: Omit<StoredPosition, "id">) {
    const id = this.positions.length + 1;
    this.positions.push({ ...p, id });
    return id;
  }
  async close(id: number, proceeds: number, reason: string, at: Date) { this.positions.find((p) => p.id === id)!.closed = { proceeds, reason, at }; }
  async touch(id: number, at: Date) { this.positions.find((p) => p.id === id)!.lastReportAt = at; }
  async journal(d: Decision) { this.decisions.push(d); }
  later(minutes: number) { this.clock = new Date(this.clock.getTime() + minutes * 60_000); }
}

function deskWithTwoCandidates() {
  const io = new FakeDesk();
  io.markets.set(TOKEN_A, healthyMarket());
  io.markets.set(TOKEN_B, healthyMarket());
  io.reports.set(TOKEN_A, cleanReport());
  io.reports.set(TOKEN_B, cleanReport({ verdict: { light: "red", facts: ["One wallet holds 33.7% of the supply."] } }, TOKEN_B));
  io.candidateList = [TOKEN_A, TOKEN_B];
  return io;
}

test("a full cycle buys the clean token at its quote, refuses the red one and never looks at it again", async () => {
  const io = deskWithTwoCandidates();
  const run = await runDesk(io, CAREFUL);
  assert.equal(run.full, true);
  assert.deepEqual(run.bought, ["CLEAN"]);
  assert.equal(run.refused, 1);

  const [buy, refuse] = io.decisions;
  assert.equal(buy.action, "buy");
  assert.equal(buy.sizeUsd, 100);
  assert.deepEqual(buy.receipts.map((r) => r.api), ["token-report", "safe-swap"]);
  assert.equal(buy.fill?.verdict, "ok");
  assert.ok(buy.signals && buy.limits);
  assert.equal(refuse.action, "refuse");
  assert.equal(refuse.reasons[0], "The report's light is red; Careful buys green only");
  assert.deepEqual(refuse.receipts.map((r) => r.api), ["token-report"]);
  assert.match(io.blocked.get(TOKEN_B) ?? "", /^Red light/);

  const [position] = io.positions;
  assert.equal(position.costUsd, 100);
  assert.ok(Math.abs(position.tokens - 100_000) < 1);
  assert.ok(Math.abs(position.entryPriceUsd - 0.001) < 1e-9);
  assert.deepEqual(position.entry, { light: "green", riskLevel: "low" });
  assert.equal((await io.book()).cashUsd, 900);
  assert.equal(io.state.get("lock"), "0");
});

test("between full cycles, a sharp drop sells at once at a sell quote", async () => {
  const io = deskWithTwoCandidates();
  await runDesk(io, CAREFUL);
  io.later(10);
  io.markets.set(TOKEN_A, healthyMarket({ priceUsd: 0.00085 }));
  const run = await runDesk(io, CAREFUL);
  assert.equal(run.full, false);
  assert.deepEqual(run.sold, ["CLEAN"]);
  const sell = io.decisions.at(-1)!;
  assert.equal(sell.action, "sell");
  assert.match(sell.reasons[0], /^Stop loss: -15/);
  assert.match(sell.reasons[1], /^-15(\.\d+)?% on \$100$/);
  assert.equal(io.positions[0].closed?.reason, sell.reasons[0]);
  assert.ok(Math.abs((await io.book()).cashUsd - 985) < 0.01);
});

test("six hours on, the recheck asks for the creator's moves since the last report and sells when they sold", async () => {
  const io = deskWithTwoCandidates();
  await runDesk(io, CAREFUL);
  io.candidateList = [];
  io.later(3 * 60);
  await runDesk(io, CAREFUL); // full cycle, but no recheck yet
  assert.equal(io.saved.length, 2);
  io.later(3 * 60 + 1);
  io.reports.set(TOKEN_A, cleanReport({ dev: { ...cleanReport().dev, movesSince: { outPercent: 4, soldPercent: 4, sentPercent: 0, complete: true } } }));
  const run = await runDesk(io, CAREFUL);
  assert.deepEqual(run.sold, ["CLEAN"]);
  const sell = io.decisions.at(-1)!;
  assert.match(sell.reasons[0], /^Creator sells: 4%/);
  assert.deepEqual(sell.receipts.map((r) => r.api), ["token-report", "safe-swap"]);
});

test("a recheck with nothing wrong holds, and the position waits six more hours", async () => {
  const io = deskWithTwoCandidates();
  await runDesk(io, CAREFUL);
  io.candidateList = [];
  io.later(6 * 60 + 1);
  const run = await runDesk(io, CAREFUL);
  assert.equal(run.held, 1);
  assert.equal(io.decisions.at(-1)!.action, "hold");
  assert.equal(io.positions[0].lastReportAt.getTime(), io.clock.getTime());
});

test("a Safe Swap block on the quote blocks the token; a caution refuses it without blocking", async () => {
  const io = deskWithTwoCandidates();
  io.candidateList = [TOKEN_A];
  io.quoteVerdict = "block";
  await runDesk(io, CAREFUL);
  assert.equal(io.positions.length, 0);
  assert.match(io.blocked.get(TOKEN_A) ?? "", /^Safe Swap blocks it: One wallet holds 16.0%/);

  const io2 = deskWithTwoCandidates();
  io2.candidateList = [TOKEN_A];
  io2.quoteVerdict = "caution";
  await runDesk(io2, CAREFUL);
  assert.equal(io2.positions.length, 0);
  assert.equal(io2.blocked.size, 0);
  assert.equal(io2.decisions[0].reasons[0], "Safe Swap cautions");
});

test("a spent budget stops the paid calls; a held lock skips the run; no wallet means free reads only", async () => {
  const io = deskWithTwoCandidates();
  io.budgetLeft = 0.04;
  const run = await runDesk(io, CAREFUL);
  assert.deepEqual(io.paidCalls, []);
  assert.match(run.notes.join(" "), /budget is spent/);

  const busy = deskWithTwoCandidates();
  busy.state.set("lock", String(busy.clock.getTime() + 60_000));
  assert.match((await runDesk(busy, CAREFUL)).skipped ?? "", /lock/);
  assert.equal(busy.decisions.length, 0);

  const free = deskWithTwoCandidates();
  free.canPay = false;
  const r = await runDesk(free, CAREFUL);
  assert.equal(r.priced, 2);
  assert.deepEqual(free.paidCalls, []);
  assert.match(r.notes[0], /No desk wallet/);
});

test("$AUTONOMO and the tokens in DESK_EXCLUDE are never reported or bought", async () => {
  const autonomo = "0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96";
  const io = deskWithTwoCandidates();
  io.markets.set(autonomo, healthyMarket());
  io.reports.set(autonomo, cleanReport({}, autonomo));
  io.candidateList = [autonomo, TOKEN_B, TOKEN_A];
  process.env.DESK_EXCLUDE = ` ${TOKEN_B.toUpperCase().replace("0X", "0x")}, not-an-address`;
  try {
    await runDesk(io, CAREFUL);
  } finally {
    delete process.env.DESK_EXCLUDE;
  }
  assert.deepEqual(io.saved, [TOKEN_A]);
  assert.deepEqual(io.positions.map((p) => p.token), [TOKEN_A]);
});

test("the day's starting value is kept once a day, and a run within 30 minutes isn't a full cycle", async () => {
  const io = deskWithTwoCandidates();
  await runDesk(io, CAREFUL);
  assert.equal(io.state.get("day_start:careful:2026-12-01"), "1000");
  io.later(20);
  io.candidateList = [];
  assert.equal((await runDesk(io, CAREFUL)).full, false);
  io.later(11);
  assert.equal((await runDesk(io, CAREFUL)).full, true);
});

/** Gives the desk `n` open positions of `costUsd` each, on tokens other than the candidates, priced at their entry. */
function holding(io: FakeDesk, n: number, costUsd: number) {
  for (let i = 0; i < n; i++) {
    const token = `0x${(0xc0 + i).toString(16).padStart(40, "0")}`;
    const tokens = costUsd / 0.001;
    io.markets.set(token, healthyMarket());
    io.positions.push({
      id: io.positions.length + 1, token, symbol: `HELD${i}`, amountRaw: (BigInt(tokens) * 10n ** 18n).toString(), decimals: 18, tokens, costUsd,
      entryPriceUsd: 0.001, openedAt: io.now(), lastReportAt: io.now(), entry: { light: "green", riskLevel: "low" },
    });
  }
}

test("with no room for a buy, no report on a new token is paid for: cash at the reserve, positions full, or the day's loss", async () => {
  const atReserve = deskWithTwoCandidates();
  holding(atReserve, 8, 100); // $200 cash left, the 20% reserve
  const run = await runDesk(atReserve, CAREFUL);
  assert.equal(run.full, true);
  assert.deepEqual(atReserve.paidCalls, []);
  assert.deepEqual(atReserve.decisions, []);
  assert.match(run.notes.join(" "), /No reports on new tokens: The limits leave \$[\d.]+ \(cash reserve\)/);

  const full = deskWithTwoCandidates();
  holding(full, LIMITS.maxOpenPositions, 20);
  assert.match((await runDesk(full, CAREFUL)).notes.join(" "), /No reports on new tokens: Already 10 open positions/);
  assert.deepEqual(full.paidCalls, []);

  const down = deskWithTwoCandidates();
  down.state.set("day_start:careful:2026-12-01", "1200");
  assert.match((await runDesk(down, CAREFUL)).notes.join(" "), /No reports on new tokens: Down 16.67% today/);
  assert.deepEqual(down.paidCalls, []);
});

test("a buy that uses the last room stops the cycle's reports there; held tokens are still rechecked", async () => {
  const io = deskWithTwoCandidates();
  io.reports.set(TOKEN_B, cleanReport({}, TOKEN_B));
  holding(io, 7, 100); // room for one more $100 buy
  io.positions[0].lastReportAt = new Date(io.clock.getTime() - 7 * 3_600_000);
  io.reports.set(io.positions[0].token, cleanReport({}, io.positions[0].token));
  const run = await runDesk(io, CAREFUL);
  assert.equal(run.held, 1);
  assert.deepEqual(run.bought, ["CLEAN"]);
  assert.deepEqual(io.paidCalls, ["token-report", "token-report", "safe-swap"]);
  assert.deepEqual(io.saved, [io.positions[0].token, TOKEN_A]);
  assert.match(run.notes.join(" "), /No reports on new tokens: The limits leave/);
});

// ---------------------------------------------------------------- Careful v2

/** A clean report on a token old enough for Careful v2. */
const oldReport = (token = TOKEN_A, over: Partial<TokenReport> = {}) =>
  cleanReport({ token: { address: token, symbol: token === TOKEN_A ? "CLEAN" : "OTHER", ageHours: 600, creator: "0x1111111111111111111111111111111111111111" }, ...over }, token);

/** A desk whose candidates all pass Careful v2's free filters: deep, old, calmly traded pools with clean reports. */
function v2Desk(...tokens: string[]) {
  const io = new FakeDesk();
  for (const t of tokens) {
    io.markets.set(t, healthyMarket());
    io.reports.set(t, oldReport(t));
  }
  io.candidateList = tokens;
  return io;
}

test("Careful v2 measures the cost for free, then buys $50 of a deep, old, calm and clean token, on its own book", async () => {
  const io = v2Desk(TOKEN_A);
  const run = await runDesk(io, CAREFUL_V2);
  assert.deepEqual(run.bought, ["CLEAN"]);
  assert.deepEqual(io.costCalls, [TOKEN_A]);
  assert.deepEqual(io.paidCalls, ["token-report", "safe-swap"]);
  const [buy] = io.decisions;
  assert.equal(buy.desk, "careful-v2");
  assert.equal(buy.sizeUsd, 50);
  assert.equal(buy.fill?.roundTripLossPct, 1.2);
  assert.deepEqual(io.stored.get(TOKEN_A), { percent: 1.2, usd: 50, at: io.clock }); // the quote's own measure, kept
  assert.equal((await io.book()).cashUsd, 950);
  assert.equal(io.state.get("day_start:careful-v2:2026-12-01"), "1000");
  assert.equal(io.state.get("day_start:careful:2026-12-01"), undefined);
});

test("Careful v2's free filters: a thin, young, untraded, frenzied, spiking or crashing token is never paid for", async () => {
  const io = new FakeDesk();
  const cases: [Partial<Market>, number?][] = [
    [{ liquidityUsd: 29_000, volume24hUsd: 9_000 }], // under $30k
    [{ volume24hUsd: 2_000 }], // 0.05x the pool in a day
    [{ volume24hUsd: 64_000 }], // 1.6x
    [{ change1h: 11 }],
    [{ change24h: 31 }],
    [{ change24h: -31 }],
    [{}, 300], // a pool 12.5 days old
  ];
  cases.forEach(([over, age], i) => {
    const token = `0x${(0xd0 + i).toString(16).padStart(40, "0")}`;
    io.markets.set(token, healthyMarket(over));
    io.reports.set(token, oldReport(token));
    if (age) io.ages.set(token, age);
    io.candidateList.push(token);
  });
  const run = await runDesk(io, CAREFUL_V2);
  assert.equal(run.full, true);
  assert.deepEqual([io.paidCalls, io.costCalls, io.decisions], [[], [], []]);
  // The first Careful pays for reports on the same list.
  await runDesk(io, CAREFUL);
  assert.deepEqual(io.paidCalls.filter((c) => c === "token-report").length, 2);
});

test("a round trip over 4% is refused before any report is paid for, the deepest pool is measured first, and a cycle measures only so many", async () => {
  const io = v2Desk(TOKEN_A, TOKEN_B);
  io.markets.set(TOKEN_B, healthyMarket({ liquidityUsd: 90_000, volume24hUsd: 30_000 }));
  io.costs.set(TOKEN_B, { ok: true, percent: 6.1 });
  const run = await runDesk(io, CAREFUL_V2);
  assert.deepEqual(io.costCalls, [TOKEN_B, TOKEN_A]);
  const [refuse, buy] = io.decisions;
  assert.deepEqual([refuse.token, refuse.action, refuse.reasons], [TOKEN_B, "refuse", ["Buying $50 of it and selling straight back would lose about 6.1%, over the 4% limit"]]);
  assert.deepEqual(refuse.receipts, []);
  assert.equal(refuse.fill?.roundTripLossPct, 6.1);
  assert.deepEqual([buy.token, buy.action], [TOKEN_A, "buy"]);
  assert.deepEqual(io.paidCalls, ["token-report", "safe-swap"]); // for the cheap one only
  assert.equal(run.refused, 1);
  assert.equal(io.stored.get(TOKEN_B)?.percent, 6.1);

  // Once a cost is known, the cheapest goes first, whatever the pool's depth.
  const known = v2Desk(TOKEN_A, TOKEN_B);
  known.markets.set(TOKEN_B, healthyMarket({ liquidityUsd: 90_000, volume24hUsd: 30_000 }));
  known.stored.set(TOKEN_A, { percent: 0.9, usd: 50, at: new Date(known.clock.getTime() - 48 * 3_600_000) });
  await runDesk(known, CAREFUL_V2);
  assert.deepEqual(known.costCalls, [TOKEN_A, TOKEN_B]); // measured anew: the stored one is two days old
  assert.deepEqual(known.saved, [TOKEN_A, TOKEN_B]);

  // A cost measured in the last hours isn't measured again.
  const fresh = v2Desk(TOKEN_A);
  fresh.stored.set(TOKEN_A, { percent: 5, usd: 50, at: new Date(fresh.clock.getTime() - 3_600_000) });
  await runDesk(fresh, CAREFUL_V2);
  assert.deepEqual([fresh.costCalls, fresh.paidCalls], [[], []]);
  assert.match(fresh.decisions[0].reasons[0], /would lose about 5%, over the 4% limit/);

  // Three dear tokens and two measures a cycle: the third waits.
  const many = v2Desk(TOKEN_A, TOKEN_B, "0x00000000000000000000000000000000000000cc");
  for (const t of many.candidateList) many.costs.set(t, { ok: true, percent: 8 });
  await runDesk(many, CAREFUL_V2, { ...DEFAULT_RUN, costChecksPerCycle: 2 });
  assert.equal(many.costCalls.length, 2);
  assert.deepEqual(many.paidCalls, []);
});

test("a cost that can't be measured buys no report: an outage waits for the next cycle, no route is a refusal", async () => {
  const io = v2Desk(TOKEN_A, TOKEN_B);
  io.costs.set(TOKEN_A, { ok: false, error: "KyberSwap didn't answer (TimeoutError)" });
  io.costs.set(TOKEN_B, { ok: false, noRoute: true, error: "KyberSwap has no route to sell it back" });
  const run = await runDesk(io, CAREFUL_V2);
  assert.deepEqual(io.paidCalls, []);
  assert.match(run.notes.join(" "), /Cost of 0x0{38}aa not measured: KyberSwap didn't answer \(TimeoutError\)/);
  assert.deepEqual(io.decisions.map((d) => [d.token, d.action, d.reasons[0], d.receipts.length]), [[TOKEN_B, "refuse", "KyberSwap has no route to sell it back", 0]]);

  io.later(31);
  io.costs.delete(TOKEN_A);
  io.costs.delete(TOKEN_B);
  assert.deepEqual((await runDesk(io, CAREFUL_V2)).bought, ["CLEAN"]);
  assert.deepEqual(io.costCalls, [TOKEN_A, TOKEN_B, TOKEN_A]); // the refused one waits its three days
});

test("the quote's own round trip has the last word: over 4% at the real size refuses the buy and keeps the cost", async () => {
  const io = v2Desk(TOKEN_A);
  io.roundTrip = 5.2;
  await runDesk(io, CAREFUL_V2);
  assert.equal(io.positions.length, 0);
  const [refuse] = io.decisions;
  assert.equal(refuse.reasons[0], "Buying and selling straight back would lose 5.2%, over the 4% limit");
  assert.deepEqual(refuse.receipts.map((r) => r.api), ["token-report", "safe-swap"]);
  assert.equal(refuse.fill?.roundTripLossPct, 5.2);
  assert.equal(io.stored.get(TOKEN_A)?.percent, 5.2);
  assert.equal(io.blocked.size, 0);

  const blind = v2Desk(TOKEN_A);
  blind.roundTrip = null;
  await runDesk(blind, CAREFUL_V2);
  assert.equal(blind.positions.length, 0);
  assert.match(blind.decisions[0].reasons[0], /doesn't say what selling straight back would lose/);

  // The first Careful never read that number, and still doesn't.
  const v1 = v2Desk(TOKEN_A);
  v1.roundTrip = 9;
  assert.deepEqual((await runDesk(v1, CAREFUL)).bought, ["CLEAN"]);
  assert.deepEqual(v1.costCalls, []);
  assert.equal(v1.stored.get(TOKEN_A)?.percent, 9);
});

test("clean means clean: one caution keeps a report's light green, and Careful v2 still refuses", async () => {
  const flagged = oldReport(TOKEN_A, { verdict: { light: "green", facts: [], flags: [{ level: "caution", code: "site_does_not_show_token", message: "The listed website doesn't show this token's address." }] } });
  const io = v2Desk(TOKEN_A);
  io.reports.set(TOKEN_A, flagged);
  await runDesk(io, CAREFUL_V2);
  assert.deepEqual(io.decisions[0].reasons, ["The report flags it; Careful v2 buys with no flag at all", "The listed website doesn't show this token's address."]);
  assert.deepEqual(io.paidCalls, ["token-report"]); // no quote is bought on it

  const v1 = v2Desk(TOKEN_A);
  v1.reports.set(TOKEN_A, flagged);
  assert.deepEqual((await runDesk(v1, CAREFUL)).bought, ["CLEAN"]);
});

test("after a stop loss, Careful v2 buys nothing new for six hours; the first Careful buys again in the same run", async () => {
  const io = v2Desk(TOKEN_A);
  await runDesk(io, CAREFUL_V2);
  io.later(5);
  io.markets.set(TOKEN_A, healthyMarket({ priceUsd: 0.00085 }));
  const stop = await runDesk(io, CAREFUL_V2); // five minutes on, between full cycles
  assert.deepEqual([stop.full, stop.sold], [false, ["CLEAN"]]);

  io.markets.set(TOKEN_B, healthyMarket());
  io.reports.set(TOKEN_B, oldReport(TOKEN_B));
  io.candidateList = [TOKEN_B];
  const paid = io.paidCalls.length;
  io.later(30);
  const paused = await runDesk(io, CAREFUL_V2);
  assert.equal(paused.full, true);
  assert.match(paused.notes.join(" "), /No reports on new tokens: A stop loss 30 minutes ago: no new buys for 6 hours after one/);
  io.later(5 * 60 + 29); // 5 h 59 min after the stop
  assert.match((await runDesk(io, CAREFUL_V2)).notes.join(" "), /A stop loss 5\.98 hours ago/);
  assert.deepEqual([io.paidCalls.length, io.costCalls], [paid, [TOKEN_A]]);
  io.later(31);
  assert.deepEqual((await runDesk(io, CAREFUL_V2)).bought, ["OTHER"]);

  // A stop loss inside a full cycle pauses that same cycle.
  const scene = (mandate: typeof CAREFUL) => async () => {
    const d = v2Desk(TOKEN_A);
    await runDesk(d, mandate);
    d.later(30);
    d.markets.set(TOKEN_A, healthyMarket({ priceUsd: 0.00085 }));
    d.markets.set(TOKEN_B, healthyMarket());
    d.reports.set(TOKEN_B, oldReport(TOKEN_B));
    d.candidateList = [TOKEN_B];
    return runDesk(d, mandate);
  };
  const v2 = await scene(CAREFUL_V2)();
  assert.deepEqual([v2.full, v2.sold, v2.bought], [true, ["CLEAN"], []]);
  assert.match(v2.notes.join(" "), /A stop loss 0 minutes ago/);
  const v1 = await scene(CAREFUL)();
  assert.deepEqual([v1.sold, v1.bought], [["CLEAN"], ["OTHER"]]);
});

test("a token the desk refused or sold isn't looked at again for three days; the first Careful waits one day", async () => {
  const io = v2Desk(TOKEN_A);
  io.roundTrip = 5.2; // refused on the quote
  await runDesk(io, CAREFUL_V2);
  io.roundTrip = 1.2;
  io.later(71 * 60);
  await runDesk(io, CAREFUL_V2);
  assert.deepEqual([io.saved.length, io.costCalls.length], [1, 1]);
  io.later(61);
  assert.deepEqual((await runDesk(io, CAREFUL_V2)).bought, ["CLEAN"]);

  // Sold counts too: after the stop loss, the token is out for three days, well past the six-hour pause.
  io.later(5);
  io.markets.set(TOKEN_A, healthyMarket({ priceUsd: 0.00085 }));
  assert.deepEqual((await runDesk(io, CAREFUL_V2)).sold, ["CLEAN"]);
  io.markets.set(TOKEN_A, healthyMarket());
  const before = io.costCalls.length;
  io.later(71 * 60);
  await runDesk(io, CAREFUL_V2);
  assert.equal(io.costCalls.length, before);
  io.later(61);
  assert.deepEqual((await runDesk(io, CAREFUL_V2)).bought, ["CLEAN"]);

  const v1 = deskWithTwoCandidates();
  v1.candidateList = [TOKEN_A];
  v1.quoteVerdict = "caution";
  await runDesk(v1, CAREFUL);
  v1.later(23 * 60);
  await runDesk(v1, CAREFUL);
  assert.equal(v1.saved.length, 1);
  v1.later(61);
  await runDesk(v1, CAREFUL);
  assert.equal(v1.saved.length, 2);
});

test("Careful v2's own limits: four open positions, and no new buys from 5% down on the day", async () => {
  const full = v2Desk(TOKEN_A);
  holding(full, 4, 50);
  assert.match((await runDesk(full, CAREFUL_V2)).notes.join(" "), /No reports on new tokens: Already 4 open positions/);
  assert.deepEqual([full.paidCalls, full.costCalls], [[], []]);

  const down = v2Desk(TOKEN_A);
  down.state.set("day_start:careful-v2:2026-12-01", "1060");
  assert.match((await runDesk(down, CAREFUL_V2)).notes.join(" "), /No reports on new tokens: Down 5\.66% today/);
  assert.deepEqual([down.paidCalls, down.costCalls], [[], []]);

  // The same day leaves the first Careful free to buy.
  const v1 = v2Desk(TOKEN_A);
  v1.state.set("day_start:careful:2026-12-01", "1060");
  assert.deepEqual((await runDesk(v1, CAREFUL)).bought, ["CLEAN"]);
});

test("a token whose report failed waits six hours, so the next one in line gets the report slot", async () => {
  const io = new FakeDesk();
  io.markets.set(TOKEN_A, healthyMarket({ volume24hUsd: 30_000 })); // the busiest pool: first in line
  io.markets.set(TOKEN_B, healthyMarket());
  io.reports.set(TOKEN_B, cleanReport({}, TOKEN_B)); // TOKEN_A has none: its report answers 503
  io.candidateList = [TOKEN_A, TOKEN_B];
  const oneReport = { ...DEFAULT_RUN, reportsPerCycle: 1 };

  const first = await runDesk(io, CAREFUL, oneReport);
  assert.deepEqual(first.bought, []);
  assert.match(first.notes.join(" "), /Report on 0x0{38}aa failed: checks_failed/);
  const failedAt = io.now().getTime();
  assert.equal(io.state.get(reportFailedKey(TOKEN_A)), String(failedAt));

  io.later(31);
  assert.deepEqual((await runDesk(io, CAREFUL, oneReport)).bought, ["CLEAN"], "the slot goes to the next token");
  assert.deepEqual(io.paidCalls, ["token-report", "safe-swap"], "the failed one wasn't asked again");

  io.later(6 * 60);
  io.reports.set(TOKEN_A, cleanReport({ token: { address: TOKEN_A, symbol: "BACK", ageHours: 200, creator: "0x1111111111111111111111111111111111111111" } }));
  assert.deepEqual((await runDesk(io, CAREFUL, oneReport)).bought, ["BACK"], "six hours on, it is asked again");
});

test("a spent budget isn't the token's fault: no token waits for it", async () => {
  const io = deskWithTwoCandidates();
  io.budgetLeft = 0;
  const run = await runDesk(io, CAREFUL);
  assert.match(run.notes.join(" "), /budget is spent/);
  assert.equal(io.state.get(reportFailedKey(TOKEN_A)), undefined);
  assert.equal(io.state.get(reportFailedKey(TOKEN_B)), undefined);
});
