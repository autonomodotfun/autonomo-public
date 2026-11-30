import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { and, eq, lt, sql } from "drizzle-orm";
import { createPublicClient, http, isHex, type Hex, type PublicClient } from "viem";
import { getDb, schema } from "@/db";
import type { Gateway } from "@/db/schema";
import { TOKEN } from "@/lib/constants";
import { OFFICIAL_OWNER } from "@/lib/directory/track-record";
import { checkCashout, GLOAM_SCHEME, GLOAM_USDG, GLOAM_VAULT, grossFor, MAX_TAG, QUOTE_WINDOW_S, vaultFeeBps } from "@/lib/payments/gloam-check";

// Gloam cash-out payments: an extra payment option on hosted gateways, for agents that pay from a private Gloam
// balance. The agent cashes out an exact amount from Gloam's vault to the gateway's splitter (or payee), through
// Gloam's relay, so the payment doesn't link to its wallet. The creator side is unchanged: the splitter receives
// normal USDG and splits it as usual. Autonomo holds no Gloam keys and no funds.
//
//   402    The usual x402 answer, plus one more `accepts` entry: scheme "gloam-cashout", the exact gross amount G to
//          cash out (price + the vault's fee + a tag that makes G unique per splitter among open quotes), and a
//          secret quote id that never goes on chain.
//   retry  X-PAYMENT: { scheme: "gloam-cashout", txHash, quoteId }, as JSON or base64 JSON. The quote must be this
//          gateway's, for this method and path; the transaction must be a Gloam cash-out of exactly G to payTo that
//          delivered at least the price, landed within 10 minutes of the quote, and was never used before.
//
// The payment lands before the call, so the transaction is locked while the API runs and only marked used once it
// answers below 400. This is the one way of paying where a call the API fails has already been paid for: the money is
// in the creator's splitter, and nothing here can send it back. So two things limit the harm until cash-outs go to an
// escrow that pays out only after a good answer:
//   - A failed call releases the transaction and keeps it on file. The agent can retry the same request with it for
//     RETRY_AFTER_FAILURE_S, long after the quote itself has expired, and still get the answer it paid for.
//   - It is only offered on official APIs, so no creator's API can keep payments by failing on purpose.
//
// Env:
//   GLOAM_CASHOUT            Set to "off" to stop offering it everywhere. Unset: official APIs that accept USDG.
//   ROBINHOOD_RPC_URL        Optional private RPC, as elsewhere.

/** How long after the 402 a quote can first be redeemed. Its cash-out must have landed in the first QUOTE_WINDOW_S. */
const QUOTE_TTL_S = QUOTE_WINDOW_S + 300;
/** How long after the 402 a payment whose call failed can still be used to retry that request. */
export const RETRY_AFTER_FAILURE_S = 7 * 24 * 3600;
/** Open quotes one visitor may hold at once, so nobody can use up a splitter's tags with unpaid 402s. */
const MAX_OPEN_PER_REQUESTER = 20;
/**
 * Open quotes for everyone together. A flood of unpaid 402s from many addresses stays under the limit above, so this
 * one stops it: once it is reached, a 402 goes out without the Gloam option and nothing is written. Real use is a few
 * dozen open quotes at a time; the small tags alone hold 999 for each price.
 */
export const MAX_OPEN_QUOTES = 1000;
/** How long one server instance takes the ceiling as still reached before it counts again. */
const FULL_FOR_MS = 10_000;
/** How often one server instance closes expired quotes while it issues new ones. */
const SWEEP_EVERY_MS = 60_000;
/** How long a transaction stays locked while its call runs. Longer than the 25 s upstream timeout. */
const LOCK_S = 90;
/** Small tags first (under $0.001), the wider range only when those are taken. */
const SMALL_TAG = 999n;

const { gloamQuotes, gloamPayments } = schema;

/**
 * Whether a gateway takes a Gloam payment at all: it accepts USDG, and GLOAM_CASHOUT isn't "off". This is what a retry
 * is checked against, so a payment made before the offer narrowed can still be used.
 */
export function gloamEnabledFor(gateway: Pick<Gateway, "acceptUsdg">) {
  return gateway.acceptUsdg && process.env.GLOAM_CASHOUT?.trim().toLowerCase() !== "off";
}

/**
 * Whether a gateway's 402 offers a Gloam payment: only official APIs, which Autonomo runs. On any other API the payment
 * would sit in a creator's splitter before the call, and an API that failed every call would keep every one of them.
 */
export function gloamOfferedFor(gateway: Pick<Gateway, "acceptUsdg" | "owner">) {
  return gloamEnabledFor(gateway) && gateway.owner.toLowerCase() === OFFICIAL_OWNER;
}

let client: PublicClient | undefined;
function chain() {
  client ??= createPublicClient({ transport: http(process.env.ROBINHOOD_RPC_URL?.trim() || TOKEN.rpcUrl, { timeout: 10_000 }) }) as PublicClient;
  return client;
}

// The fee only changes through the vault's 3-day timelock, so a few minutes of caching can't put a quote under it.
let fee: { bps: bigint; until: number } | undefined;
async function feeBps() {
  if (fee && fee.until > Date.now()) return fee.bps;
  const bps = await vaultFeeBps(chain());
  fee = { bps, until: Date.now() + 5 * 60_000 };
  return bps;
}

function requesterOf(request: Request) {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
  return createHash("sha256").update(`gloam:${ip}`).digest("hex").slice(0, 32);
}

function randomTag(max: bigint) {
  const n = BigInt(`0x${randomBytes(4).toString("hex")}`);
  return (n % max) + 1n;
}

// Per server instance: when expired quotes were last closed here, and until when the ceiling counts as reached.
let sweptAt = 0;
let fullUntil = 0;

/**
 * Frees the amounts of quotes that can no longer be redeemed. A quote past its time is refused whether or not it has
 * been closed (redeemGloamPayment checks its age), so this only gives its amount back; it runs once a minute per
 * server instance while quotes are issued, not on every 402.
 */
export async function closeExpiredQuotes(now = new Date()) {
  const db = await getDb();
  await db
    .update(gloamQuotes)
    .set({ open: false })
    .where(and(eq(gloamQuotes.open, true), lt(gloamQuotes.issuedAt, new Date(now.getTime() - QUOTE_TTL_S * 1000))));
  fullUntil = 0;
}

export type GloamAccept = {
  scheme: typeof GLOAM_SCHEME;
  network: string;
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra: { quoteId: string; vault: string; price: string; feeBps: number; header: string };
};

/**
 * Issues a quote for one request and returns the `accepts` entry for the 402, or null when none can be issued right
 * now (this visitor's limit or the ceiling for everyone is reached, no free tag, or the vault's fee couldn't be
 * read). A null just leaves the Gloam option out.
 */
export async function issueGloamQuote(opts: { gateway: Gateway; request: Request; path: string; payTo: string; price: bigint }): Promise<GloamAccept | null> {
  const db = await getDb();
  const now = new Date();
  const payTo = opts.payTo.toLowerCase();
  const requester = requesterOf(opts.request);

  // An unpaid 402 is the one thing anyone can ask for without paying, so it must stay cheap: while the ceiling is
  // reached it reads nothing, and otherwise it makes one count and one insert.
  if (fullUntil > now.getTime()) return null;
  if (now.getTime() - sweptAt >= SWEEP_EVERY_MS) {
    sweptAt = now.getTime();
    await closeExpiredQuotes(now);
  }

  const [{ mine, all }] = await db
    .select({ mine: sql<number>`count(*) filter (where ${gloamQuotes.requester} = ${requester})::int`, all: sql<number>`count(*)::int` })
    .from(gloamQuotes)
    .where(eq(gloamQuotes.open, true));
  if (all >= MAX_OPEN_QUOTES) {
    fullUntil = now.getTime() + FULL_FOR_MS;
    return null;
  }
  if (mine >= MAX_OPEN_PER_REQUESTER) return null;

  let bps: bigint;
  try {
    bps = await feeBps();
  } catch (e) {
    console.error("gloam fee read failed", e);
    return null;
  }

  const id = randomBytes(18).toString("base64url");
  for (let attempt = 0; attempt < 12; attempt++) {
    const tag = randomTag(attempt < 6 ? SMALL_TAG : MAX_TAG);
    const gross = grossFor(opts.price, bps, tag);
    const inserted = await db
      .insert(gloamQuotes)
      .values({
        id,
        gatewayId: opts.gateway.id,
        method: opts.request.method,
        path: opts.path,
        payTo,
        gross: gross.toString(),
        price: opts.price.toString(),
        requester,
        issuedAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: gloamQuotes.id });
    if (inserted.length) {
      return {
        scheme: GLOAM_SCHEME,
        network: TOKEN.network,
        amount: gross.toString(),
        asset: GLOAM_USDG,
        payTo: opts.payTo,
        maxTimeoutSeconds: QUOTE_WINDOW_S,
        extra: { quoteId: id, vault: GLOAM_VAULT, price: opts.price.toString(), feeBps: Number(bps), header: "X-PAYMENT" },
      };
    }
  }
  return null;
}

export type GloamPayment = { txHash: Hex; quoteId: string };

/** The Gloam payment a retry carries in X-PAYMENT (JSON or base64 JSON), or null. */
export function gloamPaymentOf(request: Request): GloamPayment | null {
  const raw = request.headers.get("x-payment");
  if (!raw) return null;
  let data: unknown;
  for (const text of [raw, Buffer.from(raw, "base64").toString("utf8")]) {
    try {
      data = JSON.parse(text);
      break;
    } catch {
      // Try the other encoding.
    }
  }
  const p = data as { scheme?: unknown; txHash?: unknown; quoteId?: unknown } | undefined;
  if (!p || p.scheme !== GLOAM_SCHEME) return null;
  if (typeof p.txHash !== "string" || !isHex(p.txHash) || p.txHash.length !== 66) return null;
  if (typeof p.quoteId !== "string" || p.quoteId.length > 64) return null;
  return { txHash: p.txHash.toLowerCase() as Hex, quoteId: p.quoteId };
}

export type Redeemed =
  /** `retryUntil`: until when the same payment can be used to retry this request if the call fails, in unix seconds. */
  | { ok: true; received: bigint; retryUntil: number }
  | { ok: false; status: number; error: string; message: string };

/**
 * Checks a Gloam payment for this request and, if it's good, locks its transaction for the call. Call
 * finishGloamPayment afterwards with whether the API answered below 400.
 *
 * A quote is redeemed within QUOTE_TTL_S. A payment that was accepted in that time and whose call then failed is
 * "held": its row stays in gloam_payments, unused, and it can retry the same request for RETRY_AFTER_FAILURE_S. A
 * row only exists once the cash-out passed its check, so a held payment is one that did land in its window.
 */
export async function redeemGloamPayment(opts: { gateway: Gateway; request: Request; path: string; payment: GloamPayment }): Promise<Redeemed> {
  const { payment } = opts;
  const db = await getDb();
  const fail = (status: number, error: string, message: string): Redeemed => ({ ok: false, status, error, message });

  const [q] = await db.select().from(gloamQuotes).where(eq(gloamQuotes.id, payment.quoteId)).limit(1);
  if (!q || q.gatewayId !== opts.gateway.id) return fail(402, "unknown_quote", "That quote isn't one this API issued. Call it again for a new 402.");
  if (q.method !== opts.request.method || q.path !== opts.path) {
    return fail(402, "quote_mismatch", "That quote was issued for a different request.");
  }
  const issuedAt = Math.floor(q.issuedAt.getTime() / 1000);
  const now = Date.now() / 1000;
  const retryUntil = issuedAt + RETRY_AFTER_FAILURE_S;

  const [used] = await db.select().from(gloamPayments).where(eq(gloamPayments.tx, payment.txHash)).limit(1);
  if (used?.used) return fail(402, "payment_used", "That transaction has already paid for a call.");
  if (used && used.quoteId !== q.id) return fail(402, "payment_used", "That transaction belongs to another quote.");
  // On file for this quote and not used: its call failed, or is running right now.
  const held = !!used;

  if (!q.open && q.tx !== payment.txHash && !held) return fail(402, "quote_closed", "That quote has been used or has expired. Call the API again for a new 402.");
  if (!held && now > issuedAt + QUOTE_TTL_S) return fail(402, "quote_expired", "That quote has expired. Call the API again for a new 402.");
  if (held && now > retryUntil) {
    return fail(402, "retry_expired", "That payment could be used to retry this request for 7 days after its quote, and that time is over.");
  }

  const check = await checkCashout(chain(), payment.txHash, { payTo: q.payTo, gross: BigInt(q.gross), price: BigInt(q.price), issuedAt });
  if (!check.ok) return fail(check.retry ? 503 : 402, check.retry ? "retry" : "payment_invalid", check.reason);

  // Claim the transaction in one statement, so two retries at once can't both run the call.
  const lockedUntil = new Date(Date.now() + LOCK_S * 1000);
  const claimed = await db
    .insert(gloamPayments)
    .values({ tx: payment.txHash, quoteId: q.id, lockedUntil })
    .onConflictDoUpdate({
      target: gloamPayments.tx,
      set: { lockedUntil },
      setWhere: and(eq(gloamPayments.used, false), eq(gloamPayments.quoteId, q.id), lt(gloamPayments.lockedUntil, sql`now()`)),
    })
    .returning({ tx: gloamPayments.tx });
  if (!claimed.length) return fail(409, "payment_in_use", "That transaction is already being used for a call. Retry in a moment.");
  return { ok: true, received: check.received, retryUntil };
}

/**
 * Marks the payment used when the API answered below 400. Otherwise releases its lock and keeps it on file, so the
 * same transaction can retry the request until RETRY_AFTER_FAILURE_S after its quote.
 */
export async function finishGloamPayment(payment: GloamPayment, succeeded: boolean) {
  const db = await getDb();
  if (succeeded) {
    await db.update(gloamPayments).set({ used: true }).where(eq(gloamPayments.tx, payment.txHash));
    await db.update(gloamQuotes).set({ open: false, tx: payment.txHash }).where(eq(gloamQuotes.id, payment.quoteId));
  } else {
    await db
      .update(gloamPayments)
      .set({ lockedUntil: sql`now() - interval '1 second'` })
      .where(and(eq(gloamPayments.tx, payment.txHash), eq(gloamPayments.used, false)));
  }
}

