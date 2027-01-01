import { concatHex, pad, stringToHex, keccak256, type Hex } from "viem";
import { FIELD, questionError, text, toField, word, type PrivateQuestion } from "@/lib/private/pass-rules";

// Private calls for holders: free calls, from the holder's own computer, without a purchase or a sign-in that would show
// a wallet. The rules both ends share. No network, no database and no secret here.
//
// The list of holders is public: anyone can read it from the chain (holder-list.ts). The holder's computer proves in zero
// knowledge "I hold the key of one of these wallets, and I have calls left this week" (mcp-private/circuit/src/main.nr).
// Autonomo learns that one of them is asking, not which one, nor which tier it is in.
//
// Each call has a number, from 0 to the tier's calls, and gives a tag: a hash of the wallet's key, the week and the
// number. The same call always gives the same tag, so it can't be spent twice. Nobody can work a tag back to a wallet, or
// tell that two tags come from the same one.

/** The calls a week for an average balance over seven days, highest first. A wallet gets the first tier it reaches. */
export const HOLDER_TIERS = [
  { minTokens: 5_000_000, calls: 200 },
  { minTokens: 2_500_000, calls: 100 },
  { minTokens: 1_000_000, calls: 40 },
  { minTokens: 250_000, calls: 20 },
] as const;
/** The days a balance is averaged over. */
export const AVERAGE_DAYS = 7;
/** The most calls one question counts for: the circuit's MOST. A $0.20 Token Report counts for five. */
export const MOST_CALLS = 5;
/** The depth of the circuit's tree. Always this one, so all proofs look the same. */
export const HOLDER_DEPTH = 16;

export const DAY_S = 86_400;
/** The UTC day a moment is in, counted from 1 January 1970. */
export const dayAt = (unix: number) => Math.floor(unix / DAY_S);
/** The week a day is in. Weeks start on Monday, 00:00 UTC: 1 January 1970 was a Thursday. */
export const weekOf = (day: number) => Math.floor((day + 3) / 7);
/** When a week starts, in seconds. */
export const weekStart = (week: number) => (week * 7 - 3) * DAY_S;

/** The chain and the token a list is for. Part of every proof, so one works for this token only. */
export type HolderHome = { chainId: number; token: Hex };
const home = (h: HolderHome): Hex[] => [word(h.chainId), pad(h.token.toLowerCase() as Hex, { size: 32 })];

/** The week, as the proof carries it. */
export function weekScope(h: HolderHome, week: number) {
  return toField(concatHex([text("autonomo holder call: week v1"), ...home(h), word(week)]));
}

/** The question, as the proof carries it: a proof can't be used for another one. */
export function holderQuestion(h: HolderHome, q: PrivateQuestion) {
  return toField(concatHex([text("autonomo holder call: question v1"), ...home(h), text(q.api), text(q.path), text(q.query)]));
}

/** The calls a week for a balance in the token's smallest unit, summed over AVERAGE_DAYS midnights. */
export function callsForSum(sum: bigint, decimals: number) {
  const unit = 10n ** BigInt(decimals) * BigInt(AVERAGE_DAYS);
  return HOLDER_TIERS.find((t) => sum >= BigInt(t.minTokens) * unit)?.calls ?? 0;
}

/** The least that gives calls, summed over AVERAGE_DAYS midnights. */
export const leastSum = (decimals: number) => BigInt(HOLDER_TIERS[HOLDER_TIERS.length - 1].minTokens) * 10n ** BigInt(decimals) * BigInt(AVERAGE_DAYS);

/** What a proof shows, in the circuit's order. */
export function publicValues(a: { home: HolderHome; root: bigint; week: number; question: PrivateQuestion; tags: string[] }): bigint[] {
  const tags = Array.from({ length: MOST_CALLS }, (_, i) => BigInt(a.tags[i] ?? 0));
  return [a.root, weekScope(a.home, a.week), holderQuestion(a.home, a.question), BigInt(a.tags.length), ...tags];
}

// ---------- the message ----------

export const HOLDER_CALL = "holder-1";
export const HOLDER_LIST = "holder-list-1";
/** The proof's length in bytes. Always this one. */
export const PROOF_BYTES = 9_152;
/** The size of a holder's message on the line, filled up with spaces: a call and a request for the list look the same. */
export const HOLDER_BYTES = 16_384;

/** `day` is the list the proof was made with. */
export type HolderCall = PrivateQuestion & { v: typeof HOLDER_CALL; day: number; week: number; tags: string[]; proof: string };

const TAG = /^[1-9]\d{0,76}$/;
/** Tags for one question: one to five, each a number of the field written the one way it can be, all different. */
export function tagsError(tags: unknown): string | null {
  if (!Array.isArray(tags) || tags.length < 1 || tags.length > MOST_CALLS) return `tags must hold 1 to ${MOST_CALLS} tags.`;
  if (!tags.every((t) => typeof t === "string" && TAG.test(t) && BigInt(t) < FIELD)) return "A tag isn't a valid number.";
  return new Set(tags).size === tags.length ? null : "The same call is in there twice.";
}

/** Reads a holder's call, or says what is wrong with it. */
export function readHolderCall(raw: unknown): { ok: true; call: HolderCall } | { ok: false; error: string } {
  const no = (error: string) => ({ ok: false as const, error });
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return no("Send a JSON object.");
  const b = raw as Record<string, unknown>;
  const known = new Set(["v", "api", "path", "query", "day", "week", "tags", "proof"]);
  if (Object.keys(b).some((k) => !known.has(k))) return no("Send only v, api, path, query, day, week, tags and proof.");
  if (b.v !== HOLDER_CALL) return no(`v must be ${HOLDER_CALL}. A newer version of the program may be out.`);
  const wrong = questionError(b) ?? tagsError(b.tags);
  if (wrong) return no(wrong);
  if (!Number.isSafeInteger(b.day) || !Number.isSafeInteger(b.week)) return no("day and week must be whole numbers.");
  if (typeof b.proof !== "string" || b.proof.length !== Math.ceil(PROOF_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b.proof)) return no("The proof hasn't the right form.");
  return { ok: true, call: { v: HOLDER_CALL, api: b.api as string, path: b.path as string, query: b.query as string, day: b.day as number, week: b.week as number, tags: b.tags as string[], proof: b.proof } };
}

/** A proof made just before Monday, or before midnight, still counts a few minutes after. */
const LATE_S = 600;
/** Whether calls of this week can be spent now. */
export const weekOpen = (week: number, unix: number) => week === weekOf(dayAt(unix)) || week === weekOf(dayAt(unix - LATE_S));
/** Whether a list can still be used: today's, or yesterday's while everyone moves on to the new one. */
export const dayOpen = (day: number, unix: number) => day === dayAt(unix) || day === dayAt(unix) - 1;

// ---------- between the desk and the site ----------

/** What the desk hands to the site once it has checked the proof. */
export type HolderAsk = PrivateQuestion & { tags: string[] };
export const DESK_HEADER = "x-autonomo-desk";
/** What the desk signs: the time and the body. */
export const deskText = (unix: number, body: string) => `${unix}.${keccak256(stringToHex(body))}`;

export function readHolderAsk(raw: unknown): { ok: true; ask: HolderAsk } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "Send a JSON object." };
  const b = raw as Record<string, unknown>;
  const wrong = questionError(b) ?? tagsError(b.tags);
  return wrong ? { ok: false, error: wrong } : { ok: true, ask: { api: b.api as string, path: b.path as string, query: b.query as string, tags: b.tags as string[] } };
}

/** An API a holder can call, as the desk tells it. `calls` is how many of the week's calls one answer counts for. */
export type HolderApi = { api: string; name: string; about: string; calls: number; paths: string };
