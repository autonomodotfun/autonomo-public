import { randomBytes } from "node:crypto";

// Feedback on paid calls: the rules. A paid answer carries a link in the X-Autonomo-Feedback header, with a short random
// code in it: https://autonomo.fun/f/K7Q2M9XD4T. Whoever has it can say once, within a day, whether the answer was
// right, by opening it with /good or /bad at the end, and ?why=… if they like. Only a payment gets a code, so only a
// payer can rate an API, and a call is rated once. An agent key, or an app connected to one, needs no code: the
// rate_answer tool rates its last answer.
//
// What is public is a count per API (feedback-store.ts): how many payers rated it and how many were satisfied. What a
// payer wrote never is: it is a stranger's text, for the API's owner only.

export const FEEDBACK_HEADER = "X-Autonomo-Feedback";
export const FEEDBACK_TTL_MS = 24 * 3_600_000;
/** Suggested to agents as a `why`. Any other short text is taken too. */
export const WHY_WORDS = ["wrong", "stale", "incomplete", "slow"] as const;
export const WHY_MAX = 280;
/** A public share needs this many different payers, so one wallet's opinion is never shown as the API's rating. */
export const MIN_PAYERS = 5;
export const SUMMARY_DAYS = 30;

/** Off, no code is made or given, the addresses answer 503 and no page mentions it. */
export const feedbackEnabled = () => process.env.FEEDBACK === "on";

// 32 letters and digits without I, L, O and U, which are easily misread. Ten of them are 50 random bits: with a day to
// use a code, guessing one that is open is hopeless.
const LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE = /^[0-9A-HJKMNP-TV-Z]{10}$/;

export const newCode = () => [...randomBytes(10)].map((b) => LETTERS[b & 31]).join("");

/** A code as typed or copied: any case, spaces and dashes out, O read as 0, I and L as 1. Null when it can't be one. */
export function readCode(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 40) return null;
  const code = value.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  return CODE.test(code) ? code : null;
}

export const feedbackLink = (origin: string, code: string) => `${origin.replace(/\/+$/, "")}/f/${code}`;

/** What a payer wrote, as kept: control characters out, spaces collapsed, cut at WHY_MAX. Null when nothing is left. */
export function cleanWhy(why: unknown): string | null {
  if (typeof why !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const text = why.slice(0, 4000).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/g, " ").replace(/\s+/g, " ").trim();
  return [...text].slice(0, WHY_MAX).join("") || null;
}

export type Vote = { ok: boolean; why: string | null };
export type RateResult = "saved" | "already" | "expired" | "unknown";

/** What the one who rated is told. */
export const RATE_TEXT: Record<RateResult, string> = {
  saved: "Saved, thank you.",
  already: "This answer was already rated. An answer can be rated once.",
  expired: "Too late: an answer can be rated for 24 hours.",
  unknown: "No paid answer has this code.",
};

export type FeedbackSummary = { days: number; payers: number; satisfied: number; share: number | null };

/** The public line for an API from its payers' latest votes. `share` stays null under MIN_PAYERS payers. */
export function summaryOf(votes: { ok: boolean | null }[], days = SUMMARY_DAYS): FeedbackSummary {
  const satisfied = votes.filter((v) => v.ok).length;
  return { days, payers: votes.length, satisfied, share: votes.length >= MIN_PAYERS ? Math.round((satisfied / votes.length) * 100) : null };
}
