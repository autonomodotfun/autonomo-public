import { createHmac, timingSafeEqual } from "node:crypto";
import { parseUnits } from "viem";
import { holderAtomic } from "@/lib/payments/holder-rules";

export { linkMessage, quotaMessage, unlinkMessage } from "@/lib/quota/quota-messages";

// The holder quota: a wallet whose Autonomo-token balance, averaged over the previous full UTC day, was large enough
// gets a number of calls a day to Autonomo's official APIs without sending a payment. The rules only: no network, no
// database, so they can be tested on their own. The calls are kept in quota-store.ts and served by quota-gateway.ts.
//
// How a holder uses it: once a day the wallet signs quotaMessage() (free, no transaction) and gets back a day pass,
// valid until midnight UTC. Each call then carries the pass in the x-autonomo-quota header. When a call can't be served
// from the quota (none left, the day's limit reached, an API it doesn't cover, a pass that isn't valid), the gateway
// answers exactly as it does without one: a 402 with the prices for that wallet.
//
// A holder can link up to QUOTA_MAX_AGENTS agent wallets, each by a signature of linkMessage(). A linked agent signs its
// own daily message and gets a pass on the holder's quota: they share the holder's calls. Unlinking applies at once,
// to passes already given out too. Linking has its own switch, HOLDER_QUOTA_AGENTS: while it is off, nothing can be
// linked and an agent's pass isn't served, whatever links are kept.
//
// A call counts as one of the day's calls per two full cents of its holder price, and at least one (quotaWeight): most
// official APIs cost $0.005 to $0.015 at the holder price and count as one, a $0.10 Token Report counts as five. So a
// dearer API uses more of the day's calls. A call that counts for more than a whole day's calls (a Token Report, for a
// wallet with 3 a day) is served once in 7 days instead, beside the day's calls: takeQuotaCall in quota-store.ts.
//
// Env: HOLDER_QUOTA                "on" turns the quota on; anything else, or nothing, leaves it off.
//      HOLDER_QUOTA_STARTER_CALLS  the calls a day for a wallet below the first tier that held enough for the holder
//                                  price ($20 of the token on average, holder-rules.ts): 0 (the default) to 9. A
//                                  Partner Pass gives the holder price only, never these.
//      HOLDER_QUOTA_AGENTS         "on" also lets holders link agent wallets (needs HOLDER_QUOTA on too).
//      HOLDER_QUOTA_POOL_USD       what all quota calls of a UTC day may add up to, in dollars (default 63).
//      HOLDER_QUOTA_MAX_CALL_USD   the dearest call the quota covers, at the holder price, in dollars (default 0.10).
//      SESSION_SECRET              signs the day passes; without it the quota stays off.

/** The calls a day for an average holding, highest first. A wallet gets the first tier it reaches. */
export const QUOTA_TIERS = [
  { minTokens: 5_000_000, calls: 50 },
  { minTokens: 1_000_000, calls: 10 },
] as const;

const DEFAULT_POOL_USD = 63;
const DEFAULT_MAX_CALL_USD = 0.1;
/** USDG and USDC both have 6 decimals: the quota's prices are counted in that unit. */
const USD_DECIMALS = 6;
/** Two cents in that unit: a call counts as one of the day's calls per two full cents of its holder price. */
const WEIGHT_STEP_ATOMIC = 20_000n;

/** The agent wallets a holder can link at once. */
export const QUOTA_MAX_AGENTS = 3;
/** How old a link or unlink signature may be when it arrives, and how far ahead of our clock its time may be. */
const LINK_MAX_AGE_MS = 10 * 60_000;
const LINK_MAX_AHEAD_MS = 60_000;

/** The header a call carries its day pass in. */
export const QUOTA_HEADER = "x-autonomo-quota";
/** The answer's header: calls left today out of the day's calls, "7/10". */
export const QUOTA_LEFT_HEADER = "x-autonomo-quota-left";
/** Why a call with a valid pass wasn't served from the quota. */
export const QUOTA_REASON_HEADER = "x-autonomo-quota-reason";

/**
 * used: no calls left today. too-few-left: some left, but fewer than this call counts for. weekly-used: it counts for more
 * than a day's calls, and the one in 7 days was used. daily-limit: the day's pool is spent. not-covered: the quota doesn't
 * cover this API.
 */
export type QuotaRefusal = "used" | "too-few-left" | "weekly-used" | "daily-limit" | "not-covered";

function secret(raw = process.env.SESSION_SECRET) {
  return raw && raw.length >= 32 ? raw : null;
}

/** Whether the quota is on: switched on, and there is a key to sign day passes with. */
export function quotaEnabled(raw = process.env.HOLDER_QUOTA, key = process.env.SESSION_SECRET) {
  return raw?.trim().toLowerCase() === "on" && secret(key) !== null;
}

/** Whether holders can link agent wallets: the quota is on, and so is linking. */
export function quotaAgentsEnabled(raw = process.env.HOLDER_QUOTA_AGENTS) {
  return quotaEnabled() && raw?.trim().toLowerCase() === "on";
}

function dollars(raw: string | undefined, fallback: number) {
  const v = raw?.trim();
  return v && /^\d+(\.\d+)?$/.test(v) ? v : String(fallback);
}

/** What all quota calls of a day may add up to, in 6-decimal units. */
export const quotaPoolAtomic = (raw = process.env.HOLDER_QUOTA_POOL_USD) => parseUnits(dollars(raw, DEFAULT_POOL_USD), USD_DECIMALS);

/** The dearest call the quota covers, at the holder price, in 6-decimal units. */
export const quotaMaxCallAtomic = (raw = process.env.HOLDER_QUOTA_MAX_CALL_USD) => parseUnits(dollars(raw, DEFAULT_MAX_CALL_USD), USD_DECIMALS);

/** An API's holder price (half its dollar price, rounded up) in 6-decimal units: what one quota call counts for. */
export function quotaPriceAtomic(priceUsd: string | number) {
  const v = typeof priceUsd === "number" ? priceUsd.toFixed(USD_DECIMALS) : priceUsd.trim();
  return holderAtomic(parseUnits(v, USD_DECIMALS));
}

/** How many of the day's calls one call counts for: one per two full cents of its holder price (6-decimal units), at least one. */
export function quotaWeight(priceAtomic: bigint) {
  const steps = priceAtomic / WEIGHT_STEP_ATOMIC;
  return steps < 1n ? 1 : Number(steps);
}

/** The calls a day for an average holding in whole tokens: 0 below the first tier. */
export function quotaCallsFor(averageTokens: number) {
  if (!Number.isFinite(averageTokens)) return 0;
  return QUOTA_TIERS.find((t) => averageTokens >= t.minTokens)?.calls ?? 0;
}

/** The calls a day for a wallet that held enough for the holder price and less than the first tier. 0: there are none. */
export function starterCalls(raw = process.env.HOLDER_QUOTA_STARTER_CALLS) {
  return /^[1-9]$/.test(raw?.trim() ?? "") ? Number(raw) : 0;
}

/**
 * The calls a day for a wallet as holder-price.ts measured it: its tier's, or the starter calls. `minTokens` is what the
 * holder price asks for, in whole tokens. It is compared with the wallet's own tokens, so a Partner Pass doesn't count.
 */
export function quotaCallsOf(s: { averageTokens: number; minTokens: number }, starter = starterCalls()) {
  if (!Number.isFinite(s.averageTokens)) return 0;
  const enough = Number.isFinite(s.minTokens) && s.minTokens > 0 && s.averageTokens >= s.minTokens;
  return Math.max(quotaCallsFor(s.averageTokens), enough ? starter : 0);
}

/** A call that counts for more than a whole day's calls is served once in this many UTC days. */
export const QUOTA_BIG_CALL_DAYS = 7;

/**
 * The time a link or unlink signature was made, when it is a plain ISO time from the last ten minutes: older ones are
 * refused, so a signature that leaks can't be used later. Null for anything else.
 */
export function freshIssued(issued: unknown, now = Date.now()): Date | null {
  if (typeof issued !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(issued)) return null;
  const t = Date.parse(issued);
  if (!Number.isFinite(t)) return null;
  return t <= now + LINK_MAX_AHEAD_MS && t >= now - LINK_MAX_AGE_MS ? new Date(t) : null;
}

/** "7/10". */
export const quotaLeftText = (left: number, calls: number) => `${Math.max(0, left)}/${calls}`;

/** The first second of the next UTC day, as an ISO time: when a pass for `day` stops working. */
export const quotaExpiry = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString();

// ---------- day passes ----------
// A pass is "<payload>.<mac>": the payload names the holder, the agent when a linked agent asked for it, the UTC day
// and the day's calls; the mac is an HMAC with a
// key of its own, derived from SESSION_SECRET, so a pass can't stand in for a sign-in cookie or the other way round. A
// pass only works on the day it names. The calls are fixed for that day: they come from the previous day's average,
// which can't change once that day is over.

/** `wallet` is the holder whose quota it uses; `agent` the linked agent wallet that asked for it, when one did. */
export type QuotaPass = { wallet: string; day: string; calls: number; agent?: string };

const passKey = (key: string) => createHmac("sha256", key).update("autonomo-quota-pass-v1").digest();
const mac = (key: string, payload: string) => createHmac("sha256", passKey(key)).update(payload).digest("base64url");

/** A signed pass, or null when there is no key to sign it with. */
export function issuePass(pass: QuotaPass, key = process.env.SESSION_SECRET): string | null {
  const k = secret(key);
  if (!k) return null;
  const agent = pass.agent?.toLowerCase();
  const body = { w: pass.wallet.toLowerCase(), ...(agent ? { a: agent } : {}), d: pass.day, c: pass.calls };
  const payload = Buffer.from(JSON.stringify(body)).toString("base64url");
  return `${payload}.${mac(k, payload)}`;
}

/** The pass a header holds, when it is signed by us and names `today`. Null for anything else. */
export function readPass(value: string | null | undefined, today: string, key = process.env.SESSION_SECRET): QuotaPass | null {
  const k = secret(key);
  const token = value?.trim();
  if (!k || !token || token.length > 400) return null;
  const [payload, given, extra] = token.split(".");
  if (!payload || !given || extra !== undefined) return null;
  const expected = Buffer.from(mac(k, payload));
  const got = Buffer.from(given);
  if (expected.length !== got.length || !timingSafeEqual(expected, got)) return null;
  try {
    const p = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { w?: unknown; a?: unknown; d?: unknown; c?: unknown };
    if (typeof p.w !== "string" || !/^0x[0-9a-f]{40}$/.test(p.w)) return null;
    if (p.a !== undefined && (typeof p.a !== "string" || !/^0x[0-9a-f]{40}$/.test(p.a) || p.a === p.w)) return null;
    if (p.d !== today) return null;
    if (typeof p.c !== "number" || !Number.isInteger(p.c) || p.c < 1 || p.c > 1_000) return null;
    return { wallet: p.w, day: p.d, calls: p.c, ...(typeof p.a === "string" ? { agent: p.a } : {}) };
  } catch {
    return null;
  }
}
