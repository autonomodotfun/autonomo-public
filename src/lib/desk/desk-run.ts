import { formatUnits } from "viem";
import { analyze, type Market, type Signals, type TokenReport } from "@/lib/desk/analysts";
import { bookValue, buyLimits, decideBuy, priceExit, reportExit, score, type Position } from "@/lib/desk/decide";
import { LAUNCHPAD_START, type Graduation } from "@/lib/desk/universe";
import { excludedTokens, RECHECK_HOURS, type Mandate } from "@/lib/desk/mandate";
import type { MarketRow } from "@/lib/desk/market";

// One run of the desk (spec section 2), every 10 minutes from /api/cron/desk:
//   1. Universe: new graduated launchpad tokens, from the chain (free).
//   2. Market: DexScreener numbers for held tokens and, in turns, the rest of the universe (free).
//   3. Price exits on held tokens, every run: stop loss, take profit, time limit. This is the "at once when a held
//      token moves sharply" part.
//   4. Every 30 minutes, the full cycle: a fresh Token Report on each held token every 6 hours (creator sells, risk
//      worsens, score turns negative), then Token Reports on the best new candidates, the analysts, the risk manager
//      and the portfolio manager, and a buy filled at a Safe Swap quote.
// Every decision goes to the journal with its signals, limits, fill and receipts. Everything the cycle reads or
// writes goes through DeskIO, so it runs the same against the database (desk-store.ts) and in tests.

export const USDG_TOKEN = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";

export type Receipt = { api: string; amount: string; tx: string | null };
export type Paid<T> = { ok: true; data: T; receipt: Receipt } | { ok: false; status: number; error: string; budget?: boolean };

/** The parts of a Safe Swap quote the desk reads. */
export type Quote = {
  verdict: "ok" | "caution" | "block";
  flags?: { level: string; code: string; message: string }[];
  quote_id: string;
  expected_out: string;
  price_impact_pct?: number | null;
  round_trip_loss_pct?: number | null;
};

export type StoredPosition = Position & { id: number; amountRaw: string; decimals: number; lastReportAt: Date };

export type Decision = {
  desk: string;
  token: string;
  symbol: string | null;
  action: "buy" | "sell" | "refuse" | "hold";
  sizeUsd?: number | null;
  score?: number | null;
  reasons: string[];
  signals?: Signals | null;
  limits?: Record<string, unknown> | null;
  fill?: Record<string, unknown> | null;
  receipts: Receipt[];
  at: Date;
};

export type DeskIO = {
  now(): Date;
  getState(name: string): Promise<string | null>;
  setState(name: string, value: string): Promise<void>;
  /** Takes the run lock until `until`, unless another run holds it. */
  lock(until: Date, now: Date): Promise<boolean>;
  unlock(): Promise<void>;
  latestBlock(): Promise<bigint>;
  scan(from: bigint, to: bigint): Promise<{ found: Graduation[]; scannedTo: bigint }>;
  addTokens(found: Graduation[]): Promise<void>;
  dueForMarket(limit: number, now: Date): Promise<string[]>;
  readMarkets(tokens: string[]): Promise<{ rows: Map<string, MarketRow>; read: Set<string> }>;
  saveMarkets(rows: Map<string, MarketRow>, read: Set<string>, now: Date): Promise<void>;
  storedMarkets(tokens: string[]): Promise<Map<string, Market>>;
  /** Tokens worth a report: eligible, not blocked, not held, not reported lately, the most interesting first. */
  candidates(now: Date, exclude: string[], limit: number): Promise<{ token: string; symbol: string | null }[]>;
  reportsToday(now: Date): Promise<number>;
  block(token: string, why: string): Promise<void>;
  /** Whether the desk has a wallet to pay with. Without one, the cycle only reads free data. */
  canPay: boolean;
  report(token: string, since: Date | null): Promise<Paid<TokenReport>>;
  saveReport(token: string, report: TokenReport, at: Date): Promise<void>;
  quote(tokenIn: string, tokenOut: string, amountIn: bigint, purpose: "buy" | "sell"): Promise<Paid<Quote>>;
  decimals(token: string): Promise<number>;
  book(desk: string): Promise<{ cashUsd: number; positions: StoredPosition[] }>;
  open(desk: string, p: Omit<StoredPosition, "id">): Promise<number>;
  close(id: number, proceedsUsd: number, reason: string, at: Date): Promise<void>;
  touch(id: number, lastReportAt: Date, entry?: StoredPosition["entry"]): Promise<void>;
  journal(d: Decision): Promise<void>;
};

export type RunOptions = {
  fullEveryMinutes: number;
  marketTokens: number;
  reportsPerCycle: number;
  reportsPerDay: number;
};

export const DEFAULT_RUN: RunOptions = { fullEveryMinutes: 30, marketTokens: 600, reportsPerCycle: 2, reportsPerDay: 40 };

export type RunSummary = {
  skipped?: string;
  scannedTo?: string;
  newTokens: number;
  priced: number;
  full: boolean;
  bought: string[];
  sold: string[];
  refused: number;
  held: number;
  valueUsd: number | null;
  notes: string[];
};

const MINUTE = 60_000;
const round = (v: number) => Math.round(v * 100) / 100;

export async function runDesk(io: DeskIO, mandate: Mandate, options: RunOptions = DEFAULT_RUN): Promise<RunSummary> {
  const now = io.now();
  const summary: RunSummary = { newTokens: 0, priced: 0, full: false, bought: [], sold: [], refused: 0, held: 0, valueUsd: null, notes: [] };
  if (!(await io.lock(new Date(now.getTime() + 8 * MINUTE), now))) return { ...summary, skipped: "Another run holds the lock." };
  try {
    // 1. Universe.
    try {
      const from = BigInt((await io.getState("scan_block")) ?? String(LAUNCHPAD_START - 1n)) + 1n;
      const latest = await io.latestBlock();
      if (from <= latest) {
        const { found, scannedTo } = await io.scan(from, latest);
        await io.addTokens(found);
        await io.setState("scan_block", scannedTo.toString());
        summary.newTokens = found.length;
        summary.scannedTo = scannedTo.toString();
      }
    } catch (e) {
      summary.notes.push(`Universe scan stopped: ${message(e)}`);
    }

    // 2. Market: held tokens first, then the universe in turns.
    const book = await io.book(mandate.id);
    const heldTokens = book.positions.map((p) => p.token);
    const due = await io.dueForMarket(Math.max(0, options.marketTokens - heldTokens.length), now);
    const { rows, read } = await io.readMarkets([...new Set([...heldTokens, ...due])]);
    await io.saveMarkets(rows, read, now);
    summary.priced = read.size;
    const missing = heldTokens.filter((t) => !rows.has(t));
    const markets = new Map<string, Market>([...(await io.storedMarkets(missing)), ...rows]);

    const value = bookValue(book, markets);
    summary.valueUsd = round(value);
    const dayKey = `day_start:${mandate.id}:${now.toISOString().slice(0, 10)}`;
    let dayStart = Number((await io.getState(dayKey)) ?? NaN);
    if (!Number.isFinite(dayStart)) {
      dayStart = value;
      await io.setState(dayKey, String(round(value)));
    }

    const last = Number((await io.getState(`full_at:${mandate.id}`)) ?? 0);
    const full = now.getTime() - last >= options.fullEveryMinutes * MINUTE;
    summary.full = full;
    if (!io.canPay) {
      summary.notes.push("No desk wallet: only free data was read.");
      return summary;
    }
    let paidStopped = false;

    const sell = async (p: StoredPosition, reason: string, extra: { signals?: Signals; score?: number; receipts?: Receipt[] } = {}) => {
      const q = await io.quote(p.token, USDG_TOKEN, BigInt(p.amountRaw), "sell");
      if (!q.ok) {
        // Kept, and tried again next run; noted in the journal only on a full cycle, so a stuck sell isn't noted every 10 minutes.
        if (full) await io.journal({ desk: mandate.id, token: p.token, symbol: p.symbol, action: "hold", reasons: [reason, `Couldn't sell yet: ${q.error}`], signals: extra.signals ?? null, score: extra.score ?? null, receipts: extra.receipts ?? [], at: now });
        return false;
      }
      const proceeds = Number(formatUnits(BigInt(q.data.expected_out), 6));
      await io.close(p.id, proceeds, reason, now);
      const pnl = (proceeds / p.costUsd - 1) * 100;
      await io.journal({
        desk: mandate.id,
        token: p.token,
        symbol: p.symbol,
        action: "sell",
        sizeUsd: round(proceeds),
        score: extra.score ?? null,
        reasons: [reason, `${pnl >= 0 ? "+" : ""}${round(pnl)}% on $${round(p.costUsd)}`],
        signals: extra.signals ?? null,
        fill: { quoteId: q.data.quote_id.slice(0, 24), expectedOutUsd: round(proceeds), priceImpactPct: q.data.price_impact_pct ?? null },
        receipts: [...(extra.receipts ?? []), q.receipt],
        at: now,
      });
      summary.sold.push(p.symbol ?? p.token);
      book.cashUsd += proceeds;
      book.positions = book.positions.filter((x) => x.id !== p.id);
      return true;
    };

    // 3. Price exits, every run.
    for (const p of [...book.positions]) {
      const reason = priceExit(mandate, p, markets.get(p.token) ?? null, now);
      if (reason) await sell(p, reason);
    }
    if (!full) return summary;
    await io.setState(`full_at:${mandate.id}`, String(now.getTime()));

    const pay = async <T>(call: () => Promise<Paid<T>>) => {
      if (paidStopped) return null;
      const r = await call();
      if (!r.ok && r.budget) {
        paidStopped = true;
        summary.notes.push("Today's budget is spent: no more reports until tomorrow.");
      }
      return r;
    };
    let reportsLeft = options.reportsPerDay - (await io.reportsToday(now));

    // 4a. Rechecks: a fresh report on each held token every RECHECK_HOURS, with the creator's moves since the last one.
    for (const p of [...book.positions]) {
      if (now.getTime() - p.lastReportAt.getTime() < RECHECK_HOURS * 3_600_000 || reportsLeft <= 0) continue;
      const r = await pay(() => io.report(p.token, p.lastReportAt));
      if (!r) break;
      if (!r.ok) {
        summary.notes.push(`Recheck of ${p.symbol ?? p.token} failed: ${r.error}`);
        continue;
      }
      reportsLeft--;
      await io.saveReport(p.token, r.data, now);
      const signals = analyze(r.data, markets.get(p.token) ?? null);
      const s = score(signals, mandate);
      const reason = reportExit(mandate, p, r.data, signals);
      if (reason) {
        await sell(p, reason, { signals, score: s, receipts: [r.receipt] });
      } else {
        await io.touch(p.id, now);
        await io.journal({ desk: mandate.id, token: p.token, symbol: p.symbol, action: "hold", score: s, reasons: [`Recheck: score ${s}, ${r.data.verdict.light} light`], signals, receipts: [r.receipt], at: now });
        summary.held++;
      }
    }

    // 4b. New candidates. Before each paid report, the limits that hold whatever the token are checked for free: with
    // the positions full, cash down to the reserve or the day's loss limit reached, every report would be refused.
    const exclude = [...book.positions.map((p) => p.token), ...excludedTokens()];
    const candidates = await io.candidates(now, exclude, Math.min(options.reportsPerCycle, Math.max(0, reportsLeft)));
    for (const c of candidates) {
      const { refused: noRoom } = buyLimits(mandate, book, bookValue(book, markets), null, dayStart);
      if (noRoom) {
        summary.notes.push(`No reports on new tokens: ${noRoom}`);
        break;
      }
      const r = await pay(() => io.report(c.token, null));
      if (!r) break;
      if (!r.ok) {
        summary.notes.push(`Report on ${c.symbol ?? c.token} failed: ${r.error}`);
        continue;
      }
      await io.saveReport(c.token, r.data, now);
      const symbol = r.data.token.symbol ?? c.symbol;
      const market = markets.get(c.token) ?? (await io.storedMarkets([c.token])).get(c.token) ?? null;
      const signals = analyze(r.data, market);
      if (r.data.verdict.light === "red") await io.block(c.token, `Red light: ${r.data.verdict.facts?.[0] ?? "a check blocks it"}`);
      const refuse = async (reasons: string[], extra: Partial<Decision> = {}) => {
        await io.journal({ desk: mandate.id, token: c.token, symbol, action: "refuse", reasons, signals, receipts: [r.receipt], at: now, ...extra });
        summary.refused++;
      };
      if (!market) {
        await refuse(["No market data"], { score: score(signals, mandate) });
        continue;
      }
      const value = bookValue(book, markets);
      const decision = decideBuy({ mandate, report: r.data, signals, market, book, valueUsd: value, dayStartValueUsd: dayStart });
      if (decision.action === "refuse") {
        await refuse(decision.reasons, { score: decision.score, limits: decision.limits });
        continue;
      }
      // The fill: a Safe Swap quote for the size, which also runs Safe Swap's own checks on the token.
      const q = await pay(() => io.quote(USDG_TOKEN, c.token, BigInt(Math.floor(decision.sizeUsd * 1e6)), "buy"));
      if (!q) break;
      if (!q.ok) {
        await refuse([...decision.reasons, `No quote: ${q.error}`], { score: decision.score, limits: decision.limits });
        continue;
      }
      const receipts = [r.receipt, q.receipt];
      const why = (q.data.flags ?? []).map((f) => f.message);
      if (q.data.verdict === "block") {
        await io.block(c.token, `Safe Swap blocks it: ${why[0] ?? "see the quote"}`);
        await refuse([`Safe Swap blocks it`, ...why], { score: decision.score, limits: decision.limits, receipts });
        continue;
      }
      if (mandate.greenOnly && q.data.verdict !== "ok") {
        await refuse([`Safe Swap cautions`, ...why], { score: decision.score, limits: decision.limits, receipts });
        continue;
      }
      const decimals = await io.decimals(c.token);
      const raw = BigInt(q.data.expected_out);
      const tokens = Number(formatUnits(raw, decimals));
      if (!(tokens > 0)) {
        await refuse([...decision.reasons, "The quote returns nothing"], { score: decision.score, limits: decision.limits, receipts });
        continue;
      }
      const entryPriceUsd = decision.sizeUsd / tokens;
      const position = {
        token: c.token,
        symbol,
        amountRaw: raw.toString(),
        decimals,
        tokens,
        costUsd: decision.sizeUsd,
        entryPriceUsd,
        openedAt: now,
        lastReportAt: now,
        entry: { light: r.data.verdict.light, riskLevel: r.data.risk?.level ?? null },
      };
      const id = await io.open(mandate.id, position);
      book.cashUsd -= decision.sizeUsd;
      book.positions.push({ ...position, id });
      await io.journal({
        desk: mandate.id,
        token: c.token,
        symbol,
        action: "buy",
        sizeUsd: decision.sizeUsd,
        score: decision.score,
        reasons: decision.reasons,
        signals,
        limits: decision.limits,
        fill: {
          quoteId: q.data.quote_id.slice(0, 24),
          tokens,
          entryPriceUsd,
          priceImpactPct: q.data.price_impact_pct ?? null,
          roundTripLossPct: q.data.round_trip_loss_pct ?? null,
          verdict: q.data.verdict,
        },
        receipts,
        at: now,
      });
      summary.bought.push(symbol ?? c.token);
    }
    summary.valueUsd = round(bookValue(book, markets));
    return summary;
  } finally {
    await io.unlock();
  }
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);
