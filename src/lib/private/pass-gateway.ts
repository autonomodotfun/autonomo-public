import type { DB } from "@/db";
import type { Gateway } from "@/db/schema";
import { webVisitorId } from "@/lib/agent/agent-limits";
import { isArenaGateway } from "@/lib/arena/arena";
import { minuteBudget } from "@/lib/flood/flood-limits";
import { officialPathAllowed, officialPathsText } from "@/lib/gateway/official-paths";
import { dayName, dayOf } from "@/lib/payments/holder-rules";
import { creditsFor, MAX_BODY_BYTES, readCallBody, type PassHome, type PrivateQuestion } from "@/lib/private/pass-rules";
import { countCall, holdCredits, releaseCredits, spendCredits } from "@/lib/private/pass-store";
import { withTicket } from "@/lib/private/pass-ticket";
import { verifyCredit } from "@/lib/private/pass-verify";

// A private call, paid with a pass's credits (src/app/api/private/call/route.ts).
//
// Everything about the call is in the body, the question included: an address with the question in it would stand in the
// host's access logs next to the caller's IP address. Nothing here writes the question, the caller or a credit to a log;
// messages for the log name what broke and no more. Keep it that way.
//
// What the server still sees while it answers: the question itself, and the IP address the request comes from. A pass
// hides which wallet is asking, not those.

export type PrivateDeps = {
  home: PassHome;
  db: () => Promise<DB>;
  gateway: (slug: string) => Promise<Gateway | null>;
  official: (g: Gateway) => boolean;
  /** Calls the API, as the gateway does for a paid call. */
  forward: (g: Gateway, request: Request, path: string) => Promise<Response>;
  rootAt: (count: number) => Promise<bigint | null>;
  /** The ticket for a Token Report's public page (pass-ticket.ts), or null when it gets none. Left out while sharing is off. */
  ticket?: (answer: string) => string | null;
  now?: () => number;
};

const HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Expose-Headers": "X-Autonomo-Credits",
  "Cache-Control": "private, no-store",
};
export const preflight = () => new Response(null, { status: 204, headers: HEADERS });

/** Says what happened to the call's credits: "spent", or "kept" when they can be used again. */
export const CREDITS_HEADER = "X-Autonomo-Credits";

export function say(status: number, error: string, message: string, more: Record<string, unknown> = {}) {
  return Response.json({ error, message, ...more }, { status, headers: { ...HEADERS, [CREDITS_HEADER]: "kept", ...(status === 429 || status === 503 ? { "Retry-After": "5" } : {}) } });
}

/** Whether a pass can pay for this API, and with how many credits. Only Autonomo's own: they are who the pass paid. */
export function passCredits(g: Pick<Gateway, "slug" | "status" | "priceUsd">, official: boolean) {
  if (!official || g.status !== "active" || isArenaGateway(g.slug)) return null;
  return creditsFor(String(g.priceUsd));
}

/** Proofs one server instance checks in a minute. Checking one takes some 25 ms. */
const checks = minuteBudget(1_200);

/** Bad proofs one address may send in a minute before it has to wait. A right proof never counts, so a relay that many
 * people share isn't slowed down. The addresses are only in memory, and gone with the minute. */
const MAX_BAD = 20;
let badMinute = -1;
const bad = new Map<string, number>();
function badProofs(visitor: string, now: number, add = 0) {
  const minute = Math.floor(now / 60_000);
  if (minute !== badMinute) {
    badMinute = minute;
    bad.clear();
  }
  const n = (bad.get(visitor) ?? 0) + add;
  if (add && (bad.has(visitor) || bad.size < 10_000)) bad.set(visitor, n);
  return n;
}

/** The body as text, or null when it is larger than allowed. Stops reading at the limit. */
export async function readBody(request: Request) {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return null;
  const reader = request.body?.getReader();
  if (!reader) return "";
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString("utf8");
}

export const note = (what: string, e: unknown) => console.error(`private call: ${what}`, e instanceof Error ? e.name : "error");

export async function privateCall(request: Request, deps: PrivateDeps): Promise<Response> {
  // A cookie would say who is asking: the site's own session names a wallet. Refused, so a client that sends one learns.
  if (request.headers.has("cookie") || request.headers.has("authorization")) {
    return say(400, "not_private", "This request carries a cookie or a login, which tells who you are. Send it without.");
  }
  const now = deps.now?.() ?? Date.now();
  const visitor = webVisitorId(request.headers);
  if (badProofs(visitor, now) >= MAX_BAD) return say(429, "busy", "Too many proofs that don't hold came from this address. Try again in a minute.");
  const text = await readBody(request);
  if (text === null) return say(413, "too_large", "The request is too large.");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return say(400, "bad_request", "Send a JSON object.");
  }
  const body = readCallBody(raw);
  if (!body.ok) return say(400, "bad_request", body.error);
  const { call } = body;

  let g: Gateway | null;
  try {
    g = await deps.gateway(call.api);
  } catch (e) {
    note("the API list can't be read", e);
    return say(503, "try_again", "Autonomo is briefly unavailable. Your credits are kept.");
  }
  const cost = g ? passCredits(g, deps.official(g)) : null;
  if (!g || cost === null) return say(404, "not_found", "No API by that name can be called with a pass.");
  if (call.path === "/" || !officialPathAllowed(g, call.path)) return say(404, "not_found", `${g.name} answers at ${officialPathsText(g.slug)}.`);
  if (call.proofs.length !== cost) return say(402, "credits_needed", `This call costs ${cost} credit${cost === 1 ? "" : "s"}.`, { credits: cost });

  let root: bigint | null;
  try {
    root = await deps.rootAt(call.count);
  } catch (e) {
    note("the list of passes can't be read", e);
    return say(503, "try_again", "The list of passes can't be read right now. Your credits are kept.");
  }
  if (root === null) return say(409, "list_too_short", "That many passes weren't sold yet. Read the list again.");

  const question = { api: call.api, path: call.path, query: call.query };
  for (const p of call.proofs) {
    if (!checks.take()) return say(429, "busy", "Too many private calls right now. Your credits are kept.");
    if (!verifyCredit(deps.home, root, question, p)) {
      badProofs(visitor, now, 1);
      return say(402, "bad_proof", "A proof doesn't hold for this question and this list of passes.");
    }
  }

  const answer = await answerHeld(deps, g, question, { nullifiers: call.proofs.map((p) => p.nullifier), cost, usage: g.slug }, (taken) => call.proofs.filter((p) => taken.has(p.nullifier)).map((p) => p.credit));
  return deps.ticket && g.slug === "token-report" && answer.status < 400 ? ticketed(answer, deps.ticket) : answer;
}

/** The report with its ticket. It is paid for by now, so whatever goes wrong here, it goes out as it came. */
async function ticketed(answer: Response, ticketOf: (answer: string) => string | null) {
  let text: string;
  try {
    text = await answer.text();
  } catch (e) {
    // The API broke off in the middle of its answer.
    note("a report broke off", e);
    return Response.json({ error: "api_failed", message: "The report broke off on its way. Its credits are used." }, { status: 502, headers: { ...HEADERS, [CREDITS_HEADER]: "spent" } });
  }
  let out = text;
  try {
    const ticket = ticketOf(text);
    if (ticket) out = withTicket(text, ticket);
  } catch (e) {
    note("no ticket for a report", e);
  }
  return new Response(out, { status: answer.status, headers: answer.headers });
}

/** Holds a question's credits, asks the API, and spends them or gives them back. `used` says which were already gone, in
 * the caller's own numbers. For holders' calls too (holder-gateway.ts). */
export async function answerHeld(
  deps: Pick<PrivateDeps, "db" | "forward" | "now">,
  g: Gateway,
  call: PrivateQuestion,
  credits: { nullifiers: string[]; cost: number; usage: string },
  used: (taken: Set<string>) => unknown[],
): Promise<Response> {
  let db: DB;
  let held: Awaited<ReturnType<typeof holdCredits>>;
  try {
    db = await deps.db();
    held = await holdCredits(db, credits.nullifiers);
  } catch (e) {
    note("credits can't be held", e);
    return say(503, "try_again", "Autonomo is briefly unavailable. Your credits are kept.");
  }
  if (!held.ok) {
    return say(409, "credit_used", "A credit was already used. Use others.", { used: used(new Set(held.taken)) });
  }

  // The API gets the question and nothing of the caller's request.
  const asked = new Request(`https://private.invalid${call.path}${call.query ? `?${call.query}` : ""}`, { headers: { accept: "application/json" } });
  let answer: Response;
  try {
    answer = await deps.forward(g, asked, call.path);
  } catch (e) {
    note("the API can't be reached", e);
    await releaseCredits(db, held.hold).catch((err) => note("credits not given back", err));
    return say(502, "api_failed", "The API could not be reached. Your credits are kept.");
  }
  const sold = answer.status < 400;
  const settle = sold ? spendCredits : releaseCredits;
  try {
    await settle(db, held.hold);
  } catch (e) {
    // Once more; if that fails too the hold runs out by itself, and the credits can be used again.
    note("credits not settled", e);
    await settle(db, held.hold).catch((err) => note("credits not settled twice", err));
  }
  if (sold) await countCall(db, dayName(dayOf((deps.now?.() ?? Date.now()) / 1000)), credits.usage, credits.cost).catch((e) => note("call not counted", e));

  const headers = new Headers(HEADERS);
  headers.set("Content-Type", answer.headers.get("content-type") ?? "application/json");
  headers.set(CREDITS_HEADER, sold ? "spent" : "kept");
  return new Response(answer.body, { status: answer.status, headers });
}
