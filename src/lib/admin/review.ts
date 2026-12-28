// What the review inbox in /admin shows and how it judges it. Shared by the server, which runs the checks
// (review-checks.ts), and the page, which shows them as they come in. Nothing here touches the network or the database.

import type { Category } from "@/lib/constants";
import { testVerdict } from "@/lib/gateway/gateway-rules";
import type { UpstreamTest } from "@/lib/gateway/gateway";

export type ReviewKind = "api" | "submission" | "payout";

/** pass: as it should be. look: for a person to judge. fail: something is wrong. info: neither, worth knowing. */
export type CheckState = "pass" | "look" | "fail" | "info";
export type Check = {
  id: string;
  state: CheckState;
  text: string;
  /** Details, one per line. */
  lines?: string[];
  /** The start of an API's answer, to read. */
  preview?: string;
};

/** One thing the reviewer waits for, in the order it's shown. */
export type Step = { id: string; label: string };

export const API_STEPS: Step[] = [
  { id: "upstream", label: "Their API answers" },
  { id: "paid", label: "Paid address asks for payment" },
  { id: "pays", label: "Prices and who gets paid" },
  { id: "name", label: "Not a copy" },
  { id: "text", label: "Description" },
];
export const OFFICIAL_STEP: Step = { id: "paths", label: "Only its own paths" };
export const LISTED_STEP: Step = { id: "listed", label: "Shown in the directory" };
export const SUBMISSION_STEPS: Step[] = [
  { id: "endpoint", label: "Paid address" },
  { id: "website", label: "Website" },
  { id: "duplicate", label: "Not listed already" },
  { id: "text", label: "Their text" },
];
export const PAYOUT_STEPS: Step[] = [
  { id: "safe", label: "It's a real multisig" },
  { id: "signer", label: "Their own Safe" },
  { id: "holds", label: "Holds enough for Verified" },
];

export type Verdict = "ready" | "look" | "problem";

/** What the checks add up to: the worst of them. */
export function verdictOf(checks: Pick<Check, "state">[]): Verdict {
  if (checks.some((c) => c.state === "fail")) return "problem";
  return checks.some((c) => c.state === "look") ? "look" : "ready";
}

/** A submission's paid address, as read just now. */
export type ReadEndpoint = { url: string; method: string; price: string; chains: string; payTo: string | null };
export type FoundDuplicate = { slug: string; name: string; why: string; hidden: boolean; certain: boolean; gateway: boolean };

/** What the check of a submission fills its publish form with. */
export type SubmissionFacts = { website: string; endpointUrl: string | null; read: ReadEndpoint | null; duplicates: FoundDuplicate[]; failed?: boolean };
export type DraftText = { description: string; category: Category; notes: string[] };

/** One line of a check's answer. `draft` is null when the model gave no text that can be used. */
export type CheckLine = { check: Check } | { facts: SubmissionFacts } | { draft: DraftText | null };

/** One thing to check. `path` is where an API's test call goes; `draft` asks for a submission's text to be drafted. */
export type CheckRequest = { kind: ReviewKind; id: number; path?: string; draft?: boolean };
export const checkKey = (r: Pick<CheckRequest, "kind" | "id">) => `${r.kind}-${r.id}`;
/** The most things one request checks. */
export const CHECKS_MAX = 40;
/** One line of /admin/check: something found about one of them, or that there's nothing more. `gone`: it isn't waiting. */
export type BatchLine = { key: string } & (CheckLine | { done: true; gone?: boolean });

/** Whether a creator's payout wallet or sign-in wallet can be changed from /admin/payouts, without the creator asking.
 * Off: both actions refuse. Set it to true to do one creator's, then back. */
export const PAYOUT_CHANGES = false as boolean;

/** What an admin action says when it's done. */
export type ActionResult = { ok: boolean; message: string; href?: string; hrefLabel?: string };

// ---------- judging ----------

/** Whether the creator's API answered a test call, sent to `path` with the saved key. */
export function upstreamCheck(t: UpstreamTest, path: string, keyed: boolean): Check {
  const id = "upstream";
  const at = path ? ` at ${path}` : "";
  if (!t.ok) return { id, state: "fail", text: t.error.replace(/\bYour API\b/g, "Their API").replace(/\byour API/g, "their API") };
  const answered = `It answered ${t.status}${at} in ${t.ms} ms${keyed ? ", called with the saved key" : ""}.`;
  const preview = t.preview || undefined;
  if (t.status === 402) return { id, state: "fail", text: `${answered} It asks for payment itself, so a call paid here would fail.`, preview };
  if (!testVerdict(t).pass) {
    const why = t.status === 401 || t.status === 403 ? "It refused the call: the header name or key is wrong." : "That's an error on its own side.";
    return { id, state: "fail", text: `${answered} ${why}`, preview };
  }
  if (t.status >= 400) return { id, state: "look", text: path ? `${answered} Is that a real path?` : `${answered} Try one of its paths below to be sure it works.`, preview };
  return { id, state: "pass", text: answered, preview };
}

/** One way to pay, as a 402 answer lists it. */
export type Accept = { scheme?: string; network?: string; asset?: string; amount?: string; payTo?: string };
/** A way this API should be payable: `label` in words, and where the money should go. */
export type ExpectedOffer = { rail: string; amount: string; payTo: string; label: string; to: string };

const same = (a: string | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();

/**
 * Whether a 402 asks for what the API's settings say, paid to where they say. `railOf` names the token of one way to
 * pay, null for a token Autonomo doesn't settle. `warnings` are things the settings themselves make worth a look.
 */
export function offersCheck(accepts: Accept[], expected: ExpectedOffer[], railOf: (a: Accept) => string | null, notes: { warnings?: string[]; info?: string[] } = {}): Check {
  const id = "pays";
  const wrong: string[] = [];
  const lines: string[] = [];
  const exact = accepts.filter((a) => a.scheme === "exact");
  for (const want of expected) {
    const found = exact.find((a) => railOf(a) === want.rail);
    if (!found) wrong.push(`Not offered: ${want.label}.`);
    else if (found.amount !== want.amount) wrong.push(`${want.label}: the 402 asks a different amount.`);
    else if (!same(found.payTo, want.payTo)) wrong.push(`${want.label}: the 402 pays ${found.payTo ?? "nobody"}, not ${want.payTo}.`);
    else lines.push(`${want.label}, to ${want.to}`);
  }
  for (const a of exact) if (!expected.some((want) => want.rail === railOf(a))) wrong.push(`Also asks for a payment its settings don't have, to ${a.payTo ?? "nobody"}.`);
  for (const a of accepts) if (a.scheme && a.scheme !== "exact") lines.push(a.scheme === "gloam-cashout" ? "Gloam cash-out, for private payments" : `Also offers ${a.scheme}`);
  lines.push(...(notes.info ?? []));
  const warnings = notes.warnings ?? [];
  if (wrong.length) return { id, state: "fail", text: "The 402 doesn't match this API's settings.", lines: [...wrong, ...warnings, ...lines] };
  if (!lines.length && !expected.length) return { id, state: "fail", text: "It can't be paid in anything." };
  if (warnings.length) return { id, state: "look", text: warnings[0], lines: [...warnings.slice(1), ...lines] };
  return { id, state: "pass", text: "The 402 asks what its settings say, paid to the right place.", lines };
}

/** Something else with the same name or behind the same address. */
export type NameFacts = {
  official: boolean;
  /** Calls Autonomo's own tools API. */
  ownTools: boolean;
  sameName: string[];
  sameHost: string[];
};

/** Whether a name or an address makes it look like a copy of something else. */
export function nameCheck(name: string, slug: string, f: NameFacts): Check {
  const id = "name";
  if (f.ownTools && !f.official) return { id, state: "fail", text: "Its address is Autonomo's own tools API, which only official APIs use." };
  const lines: string[] = [];
  if (!f.official && /autonomo|official/i.test(`${name} ${slug}`)) lines.push("The name sounds like one of ours, and it isn't an official API.");
  for (const other of f.sameName) lines.push(`Same name: ${other}.`);
  for (const other of f.sameHost) lines.push(`Same API host, another creator: ${other}.`);
  if (lines.length) return { id, state: "look", text: lines[0], lines: lines.slice(1) };
  return { id, state: "pass", text: "Nothing else has its name, and no other creator uses its host." };
}

export function textCheck(description: string): Check {
  const id = "text";
  const text = description.trim();
  if (!text) return { id, state: "look", text: "No description, so agents can't tell what it does." };
  if (text.length < 30) return { id, state: "look", text: `Only ${text.length} characters. Agents read this to decide.` };
  return { id, state: "pass", text: `${text.length} characters.` };
}

// A $AUTONOMO price this far from 20% under the dollar price means the daily repricing missed it.
const PRICE_DRIFT = 0.25;

/** A warning when the $AUTONOMO amount is worth something else than the dollar price, 20% off. */
export function tokenPriceWarning(priceUsd: number, amount: number, tokenUsd: number, discount: number): string | null {
  const want = priceUsd * (1 - discount);
  const worth = amount * tokenUsd;
  if (!(want > 0) || !(worth > 0) || amount === 1 || Math.abs(worth / want - 1) <= PRICE_DRIFT) return null;
  const dollars = (n: number) => `$${Number(n.toPrecision(2))}`;
  return `${amount} $AUTONOMO is worth about ${dollars(worth)} today, where ${dollars(want)} is expected.`;
}

const ago = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;

/** How long ago something was, in the words a list has room for. */
export function since(iso: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return ago(minutes, "minute");
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? ago(hours, "hour") : ago(Math.floor(hours / 24), "day");
}

export const shortAddress = (a: string) => (/^0x[0-9a-f]{40}$/i.test(a) ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);
