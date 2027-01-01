import { concatHex, keccak256, numberToHex, pad, stringToHex, type Hex } from "viem";

// Private calls: the rules both sides share. No network, no database, no secret, so the buyer's browser, an agent and the
// server work out the same values, and tests can check them on their own.
//
// A pass (contracts/robinhood/src/PrivatePass.sol) is an entry in a public list on Robinhood Chain: the hash of a secret
// its buyer keeps. It holds PASS_CREDITS credits, numbered from 0. To spend credit 42, the buyer proves in zero knowledge
// "I know the secret of one entry of the list", with Semaphore's circuit, for the scope "credit 42". The proof shows a
// nullifier, the hash of that scope and the secret: always the same for the same credit of the same pass, so a credit
// can't be spent twice, and unrelated to the pass's entry or to its other credits, so nobody can tell whose it is.
//
// The proof also carries the hash of the request it pays for. Someone who sees a proof on its way can't use it for
// another question.

/** The credits of a pass: PrivatePass.CREDITS. */
export const PASS_CREDITS = 100;
/** The depth of the proof circuit's tree. Always this one, whatever the list's length, so proofs all look the same. */
export const TREE_DEPTH = 16;
/** The most credits one call can cost, and so the most proofs one request can carry. */
export const MAX_CALL_CREDITS = 10;
/** One credit per this much of an API's list price, in micro-dollars, and at least one: a $0.20 Token Report is 10. */
export const CREDIT_MICRO_USD = 20_000n;
/** The BN254 scalar field: what the circuit's numbers are elements of. */
export const FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;

/** Which list a proof is for. Part of every scope and message, so a proof works on one chain and one contract only. */
export type PassHome = { chainId: number; contract: Hex };

/** What a private call asks: an official API's slug, the path after it and the query, without its question mark. */
export type PrivateQuestion = { api: string; path: string; query: string };

/** One credit's proof, as it travels. Numbers are decimal strings. */
export type CreditProof = { credit: number; nullifier: string; points: string[] };

/** A private call's body. `count` is how many passes the list held when the proofs were made. */
export type PrivateCallBody = PrivateQuestion & { v: 1; count: number; proofs: CreditProof[] };

/** A keccak hash cut to 248 bits, which always fits the field (as Semaphore does it). */
export const toField = (data: Hex) => BigInt(keccak256(data)) >> 8n;
export const text = (s: string) => keccak256(stringToHex(s));
export const word = (n: number | bigint) => numberToHex(n, { size: 32 });
const home = (h: PassHome): Hex[] => [word(h.chainId), pad(h.contract.toLowerCase() as Hex, { size: 32 })];

/** The scope of a credit: the same for every pass, so it says nothing about whose credit it is. */
export function creditScope(h: PassHome, credit: number) {
  if (!Number.isInteger(credit) || credit < 0 || credit >= PASS_CREDITS) throw new Error("no such credit");
  return toField(concatHex([text("autonomo private call: credit v1"), ...home(h), word(credit)]));
}

/** The message a proof carries: the request it pays for. Each part is hashed first, so parts can't run into each other. */
export function questionMessage(h: PassHome, q: PrivateQuestion) {
  return toField(concatHex([text("autonomo private call: question v1"), ...home(h), text(q.api), text(q.path), text(q.query)]));
}

/** The credits a call costs, from its list price in dollars ("0.03"), or null when it can't be bought with a pass. */
export function creditsFor(priceUsd: string | number) {
  const v = typeof priceUsd === "number" ? priceUsd.toFixed(6) : priceUsd.trim();
  const m = /^(\d{1,6})(?:\.(\d{1,18}))?$/.exec(v);
  if (!m) return null;
  const micro = BigInt(m[1]) * 1_000_000n + BigInt((m[2] ?? "").slice(0, 6).padEnd(6, "0"));
  if (micro <= 0n) return null;
  const credits = Number(micro / CREDIT_MICRO_USD) || 1;
  return credits <= MAX_CALL_CREDITS ? credits : null;
}

/** The largest body accepted: ten proofs and a long question fit in half of it. */
export const MAX_BODY_BYTES = 32_768;

const SLUG = /^[a-z0-9][a-z0-9-]{0,99}$/;
const PATH = /^\/[A-Za-z0-9_.$/-]{0,600}$/;
/** What a query may hold once encoded, as URLSearchParams writes it. */
const QUERY = /^[A-Za-z0-9_.~!$&'()*+,;=:@/%-]{0,2000}$/;
/** A number below the field, written the one way it can be: no sign, no leading zero, nothing at or past the field. */
function fieldText(v: unknown, below = FIELD): v is string {
  return typeof v === "string" && /^(0|[1-9]\d{0,77})$/.test(v) && BigInt(v) < below;
}
/** The base field of BN254, which a proof's coordinates are elements of. */
const BASE_FIELD = 21888242871839275222246405745257275088696311157297823662689037894645226208583n;

/** What is wrong with a question's api, path or query, or null. */
export function questionError(b: Record<string, unknown>): string | null {
  if (typeof b.api !== "string" || !SLUG.test(b.api)) return "api must be an API's name, like token-risk.";
  if (typeof b.path !== "string" || !PATH.test(b.path) || b.path.split("/").some((s) => s === "." || s === "..")) return "path must be a path of the API, like /risk/0x….";
  if (typeof b.query !== "string" || !QUERY.test(b.query)) return "query must be an encoded query string without its question mark, or empty.";
  return null;
}

/**
 * Reads a private call's body, or says what is wrong with it. Everything is checked for its one valid form. In
 * particular a nullifier must be below the field: the same number plus the field would pass a careless proof check and
 * look like a credit never spent (the "double spend" known from other verifiers).
 */
export function readCallBody(raw: unknown): { ok: true; call: PrivateCallBody } | { ok: false; error: string } {
  const no = (error: string) => ({ ok: false as const, error });
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return no("Send a JSON object.");
  const b = raw as Record<string, unknown>;
  const known = new Set(["v", "api", "path", "query", "count", "proofs"]);
  if (Object.keys(b).some((k) => !known.has(k))) return no("Send only v, api, path, query, count and proofs.");
  if (b.v !== 1) return no("v must be 1.");
  const wrong = questionError(b);
  if (wrong) return no(wrong);
  if (!Number.isInteger(b.count) || (b.count as number) < 1 || (b.count as number) > 2 ** TREE_DEPTH) return no("count must be the number of passes the proofs were made with.");
  if (!Array.isArray(b.proofs) || b.proofs.length < 1 || b.proofs.length > MAX_CALL_CREDITS) return no(`proofs must hold 1 to ${MAX_CALL_CREDITS} proofs.`);
  const proofs: CreditProof[] = [];
  for (const p of b.proofs as Record<string, unknown>[]) {
    if (!p || typeof p !== "object") return no("A proof is missing.");
    if (!Number.isInteger(p.credit) || (p.credit as number) < 0 || (p.credit as number) >= PASS_CREDITS) return no(`credit must be 0 to ${PASS_CREDITS - 1}.`);
    if (!fieldText(p.nullifier)) return no("A nullifier isn't a valid number.");
    if (!Array.isArray(p.points) || p.points.length !== 8 || !p.points.every((x) => fieldText(x, BASE_FIELD))) return no("points must hold 8 valid numbers.");
    proofs.push({ credit: p.credit as number, nullifier: p.nullifier, points: p.points as string[] });
  }
  if (new Set(proofs.map((p) => p.nullifier)).size !== proofs.length) return no("The same credit is in there twice.");
  if (new Set(proofs.map((p) => p.credit)).size !== proofs.length) return no("The same credit number is in there twice.");
  return { ok: true, call: { v: 1, api: b.api as string, path: b.path as string, query: b.query as string, count: b.count as number, proofs } };
}

// ---------- the holder price of a pass ----------

/** How long the server's signature for the holder price is valid. */
export const HOLDER_SIGNATURE_S = 3600;

export const passDomain = (h: PassHome) => ({ name: "Autonomo Private Pass", version: "1", chainId: h.chainId, verifyingContract: h.contract }) as const;
export const HOLDER_TYPES = {
  HolderPrice: [
    { name: "buyer", type: "address" },
    { name: "until", type: "uint256" },
  ],
} as const;
