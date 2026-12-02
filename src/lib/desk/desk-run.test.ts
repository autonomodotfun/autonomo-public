// Whole desk runs against an in-memory desk: no database, chain or payments.
// Run: npx tsx --conditions=react-server --test src/lib/desk/desk-run.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Market, TokenReport } from "@/lib/desk/analysts";
import { cleanReport, healthyMarket, TOKEN_A, TOKEN_B } from "@/lib/desk/desk-fixtures";
import { runDesk, USDG_TOKEN, type Decision, type DeskIO, type Paid, type Quote, type StoredPosition } from "@/lib/desk/desk-run";
import { CAREFUL, LIMITS } from "@/lib/desk/mandate";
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
  blocked = new Map<string, string>();
  positions: (StoredPosition & { closed?: { proceeds: number; reason: string } })[] = [];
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
  async candidates(_now: Date, exclude: string[], limit: number) {
    return this.candidateList.filter((t) => !exclude.includes(t) && !this.blocked.has(t)).slice(0, limit).map((token) => ({ token, symbol: null }));
  }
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
    return this.charge<Quote>("safe-swap", { verdict: buying ? this.quoteVerdict : "ok", flags, quote_id: "eyJ0b2tlbkluIjoiMHg1ZmM1MzYw.sig", expected_out: out.toString(), price_impact_pct: 0.4, round_trip_loss_pct: 1.2 }, 0.01);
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
  async close(id: number, proceeds: number, reason: string) { this.positions.find((p) => p.id === id)!.closed = { proceeds, reason }; }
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
