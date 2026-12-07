import "server-only";
import { and, eq, gte, isNull, sql } from "drizzle-orm";
import { formatUnits, isAddress } from "viem";
import { getDb, schema } from "@/db";
import { ARENA, arenaTime, deskIdOf, phaseAt } from "@/lib/arena/arena";
import { countTrade, internalCall, type Upstream } from "@/lib/arena/arena-engine";
import { entryOf } from "@/lib/arena/arena-store";
import type { Market } from "@/lib/desk/analysts";
import { bookValue, buyLimits } from "@/lib/desk/decide";
import { USDG_TOKEN, type DeskIO, type Quote } from "@/lib/desk/desk-run";
import { deskIO, readBook } from "@/lib/desk/desk-store";
import { CAREFUL, excludedTokens, FLOORS, LIMITS, type Mandate } from "@/lib/desk/mandate";

// A developer's own agent trading in the Arena: POST /x/arena-trade/trade, a paid call signed by the agent's own
// wallet. The server fetches the quote, applies the same hard limits as every desk, and fills the trade at the
// quote. The agent never states a price. Its book is kept under the same desk id as a holder's desk would be.

const HOUR = 3_600_000;
const round = (v: number) => Math.round(v * 100) / 100;

export type TradeAnswer = { status: number; body: Record<string, unknown> };
const refuse = (status: number, error: string, message: string): TradeAnswer => ({ status, body: { error, message } });

/** The limits an agent trades under: the hard ones, with the size it asks for. */
function agentMandate(desk: string, usd: number): Mandate {
  return { ...CAREFUL, id: desk, name: "Own agent", tradeUsd: usd, maxOpenPositions: LIMITS.maxOpenPositions, dailyLossPercent: LIMITS.dailyLossPercent };
}

export async function agentTrade(wallet: string | null, input: unknown, now = new Date(), up: Upstream = { call: internalCall }, io: DeskIO = deskIO()): Promise<TradeAnswer> {
  if (!wallet) return refuse(403, "no_wallet", "Pay from the wallet that entered: its payment says who is trading.");
  if (phaseAt(now) !== "running") return refuse(409, "closed", `Trades are taken during the week only: from ${arenaTime(ARENA.startsAt)} to ${arenaTime(ARENA.endsAt)}.`);
  const entry = await entryOf(wallet);
  if (!entry) return refuse(403, "not_entered", "This wallet didn't enter the Arena.");
  if (entry.outAt) return refuse(403, "out", "A reading found this wallet under the holding, so it is out of this Arena.");
  if (entry.kind !== "agent") return refuse(403, "a_desk", "This wallet entered a no-code desk: its desk makes its trades.");

  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const side = o.side === "buy" || o.side === "sell" ? o.side : null;
  const token = typeof o.token === "string" && isAddress(o.token) ? o.token.toLowerCase() : null;
  if (!side || !token) return refuse(400, "bad_request", 'Send JSON: { "side": "buy" | "sell", "token": "0x…", "usd": 100 } (usd for a buy).');
  if (excludedTokens().includes(token)) return refuse(422, "excluded", "This token can't be traded in the Arena.");

  const desk = deskIdOf(wallet);
  const book = await readBook(desk);

  if (side === "sell") {
    const p = book.positions.find((x) => x.token === token);
    if (!p) return refuse(422, "no_position", "There is no open position on this token.");
    const q = await quote(up, token, USDG_TOKEN, BigInt(p.amountRaw), wallet);
    if ("error" in q) return refuse(503, "no_quote", q.error);
    const proceeds = Number(formatUnits(BigInt(q.expected_out), 6));
    await countTrade(wallet);
    await io.close(p.id, proceeds, "Sold by the agent", now);
    const pnl = (proceeds / p.costUsd - 1) * 100;
    await io.journal({ desk, token, symbol: p.symbol, action: "sell", sizeUsd: round(proceeds), reasons: ["Sold by the agent", `${pnl >= 0 ? "+" : ""}${round(pnl)}% on $${round(p.costUsd)}`], fill: fillOf(q), receipts: [], at: now });
    return { status: 200, body: { ok: true, side, token, symbol: p.symbol, proceedsUsd: round(proceeds), costUsd: round(p.costUsd), pnlPercent: round(pnl), fill: fillOf(q) } };
  }

  const usd = typeof o.usd === "number" && Number.isFinite(o.usd) ? o.usd : 100;
  if (book.positions.some((p) => p.token === token)) return refuse(422, "held", "The agent already holds this token: sell it before buying it again.");
  const db = await getDb();
  const { deskTokens } = schema;
  const [t] = await db
    .select()
    .from(deskTokens)
    .where(and(eq(deskTokens.token, token), isNull(deskTokens.blocked), gte(deskTokens.marketAt, new Date(now.getTime() - 2 * HOUR))))
    .limit(1);
  if (!t) return refuse(422, "not_tradable", "This token isn't in the Arena's universe: a graduated launchpad token on Robinhood Chain, priced lately and not blocked.");
  if ((t.liquidityUsd ?? 0) < FLOORS.liquidityUsd) return refuse(422, "floor", `Its pool holds under $${FLOORS.liquidityUsd.toLocaleString("en")}.`);
  if (!t.pairCreatedAt || now.getTime() - t.pairCreatedAt.getTime() < FLOORS.ageHours * HOUR) return refuse(422, "floor", `Its pool is under ${FLOORS.ageHours} hours old.`);

  const market: Market = { priceUsd: t.priceUsd, liquidityUsd: t.liquidityUsd, exitUsd: t.exitUsd, volume24hUsd: t.volume24hUsd, change1h: t.change1h, change24h: t.change24h };
  const markets = await io.storedMarkets(book.positions.map((p) => p.token));
  const value = bookValue(book, markets);
  const dayKey = `day_start:${desk}:${now.toISOString().slice(0, 10)}`;
  let dayStart = Number((await io.getState(dayKey)) ?? NaN);
  if (!Number.isFinite(dayStart)) {
    dayStart = value;
    await io.setState(dayKey, String(round(value)));
  }
  const { limits, refused } = buyLimits(agentMandate(desk, usd), book, value, market, dayStart);
  if (refused) return { status: 422, body: { error: "limits", message: refused, limits } };

  const size = limits.maxUsd;
  const q = await quote(up, USDG_TOKEN, token, BigInt(Math.floor(size * 1e6)), wallet);
  if ("error" in q) return refuse(503, "no_quote", q.error);
  if (q.verdict === "block") return { status: 422, body: { error: "blocked", message: "Safe Swap blocks this token.", flags: q.flags ?? [] } };
  const decimals = await io.decimals(token);
  const raw = BigInt(q.expected_out);
  const tokens = Number(formatUnits(raw, decimals));
  if (!(tokens > 0)) return refuse(422, "no_fill", "The quote returns nothing.");

  await countTrade(wallet);
  const position = { token, symbol: t.symbol, amountRaw: raw.toString(), decimals, tokens, costUsd: size, entryPriceUsd: size / tokens, openedAt: now, lastReportAt: now, entry: { light: "agent", riskLevel: null } };
  await io.open(desk, position);
  await io.journal({ desk, token, symbol: t.symbol, action: "buy", sizeUsd: size, reasons: [`Bought by the agent (asked $${round(usd)}, limits allow $${size})`], limits, fill: fillOf(q), receipts: [], at: now });
  return { status: 200, body: { ok: true, side, token, symbol: t.symbol, usd: size, tokens, entryPriceUsd: size / tokens, limits, fill: fillOf(q) } };
}

async function quote(up: Upstream, tokenIn: string, tokenOut: string, amountIn: bigint, taker: string): Promise<Quote | { error: string }> {
  const q = new URLSearchParams({ token_in: tokenIn, token_out: tokenOut, amount_in: amountIn.toString(), taker, slippage_bps: "100" });
  const r = await up.call("safe-swap", `/swap/quote?${q}`);
  if (r.status !== 200 || typeof r.data?.expected_out !== "string") return { error: `No quote right now (${r.status}): nothing was traded.` };
  return r.data as Quote;
}

const fillOf = (q: Quote) => ({ quoteId: q.quote_id.slice(0, 24), verdict: q.verdict, priceImpactPct: q.price_impact_pct ?? null, roundTripLossPct: q.round_trip_loss_pct ?? null });

/** An agent's own book, for its owner: cash, open positions at their free market value, and its trades so far. */
export async function portfolioOf(wallet: string) {
  const desk = deskIdOf(wallet);
  const book = await readBook(desk);
  const markets = await deskIO().storedMarkets(book.positions.map((p) => p.token));
  const db = await getDb();
  const [row] = await db
    .select({ trades: sql<number>`(count(*) + count(${schema.deskPositions.closedAt}))::int` })
    .from(schema.deskPositions)
    .where(eq(schema.deskPositions.desk, desk));
  return {
    wallet,
    cashUsd: round(book.cashUsd),
    valueUsd: round(bookValue(book, markets)),
    trades: row?.trades ?? 0,
    positions: book.positions.map((p) => {
      const m = markets.get(p.token);
      return { token: p.token, symbol: p.symbol, tokens: p.tokens, costUsd: round(p.costUsd), priceUsd: m?.priceUsd ?? null, openedAt: p.openedAt.toISOString() };
    }),
  };
}
