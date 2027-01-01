import { createHmac, timingSafeEqual } from "node:crypto";
import type { DB } from "@/db";
import type { Gateway } from "@/db/schema";
import { isArenaGateway } from "@/lib/arena/arena";
import { officialPathAllowed, officialPathsText } from "@/lib/gateway/official-paths";
import { dayName } from "@/lib/payments/holder-rules";
import { dayAt, DESK_HEADER, deskText, MOST_CALLS, readHolderAsk, weekOf, weekStart, type HolderApi } from "@/lib/private/holder-rules";
import { answerHeld, CREDITS_HEADER, note, readBody, say, type PrivateDeps } from "@/lib/private/pass-gateway";
import { giveBackWeek, holdWeek } from "@/lib/private/pass-store";
import { quotaMaxCallAtomic, quotaPriceAtomic, quotaWeight } from "@/lib/quota/quota-rules";

// Holders' private calls, on the site (src/app/api/private/holder-call/route.ts). They only come from the desk
// (scripts/private-line.ts), which has checked the proof: its signature on the request stands for that. The site counts
// the week's calls and asks the API. It gets the question and the tags, and nothing about who is asking.
//
// The project pays for these calls. A wallet's limit is in the proof, and all of them together have one for the week too:
// whoever got hold of the desk's secret could make up calls, and the number of holders grows. To stop, turn the switch off.
//
// Env: HOLDER_PRIVATE_CALLS   "on" turns them on, here and on the desk. Anything else, or nothing, leaves them off.
//      PRIVATE_DESK_SECRET    the same on the site and the desk: 32 characters or more, made at random.
//      HOLDER_PRIVATE_WEEK    the most calls a week for all holders together (default 14,000).

const secretOf = (raw = process.env.PRIVATE_DESK_SECRET) => (raw && raw.trim().length >= 32 ? raw.trim() : null);
export const holderCallsOn = (raw = process.env.HOLDER_PRIVATE_CALLS, secret = process.env.PRIVATE_DESK_SECRET) => raw?.trim().toLowerCase() === "on" && secretOf(secret) !== null;

const DEFAULT_WEEK = 14_000;
/** The most calls a week for all holders together. Anything that isn't a whole number leaves the default. */
export const weekLimit = (raw = process.env.HOLDER_PRIVATE_WEEK) => (raw && /^\d{1,7}$/.test(raw.trim()) ? Number(raw.trim()) : DEFAULT_WEEK);

/** They need the wallet that holds or trades the tokens: asking would say who is asking, so they aren't offered here. */
const ASKS_FOR_WALLET = new Set(["sell-check", "trade-check", "safe-swap"]);

/** How old the desk's signature may be, and how far ahead its clock. */
const WINDOW_S = 120;
const mac = (secret: string, unix: number, body: string) => createHmac("sha256", secret).update(deskText(unix, body)).digest("hex");

/** The header the desk sends with a request. */
export function deskSignature(body: string, unix = Math.floor(Date.now() / 1000), secret = secretOf()) {
  if (!secret) throw new Error("PRIVATE_DESK_SECRET must be 32 characters or more");
  return `${unix}.${mac(secret, unix, body)}`;
}
export function deskSigned(header: string | null, body: string, unix: number, secret = secretOf()) {
  const m = /^(\d{10})\.([0-9a-f]{64})$/.exec(header ?? "");
  if (!m || !secret || Math.abs(Number(m[1]) - unix) > WINDOW_S) return false;
  return timingSafeEqual(Buffer.from(m[2], "hex"), Buffer.from(mac(secret, Number(m[1]), body), "hex"));
}

/** How many of a week's calls one answer counts for, as in the holder quota, or null when it isn't covered. */
export function holderCost(g: Pick<Gateway, "slug" | "status" | "priceUsd">, official: boolean) {
  if (!official || g.status !== "active" || isArenaGateway(g.slug) || ASKS_FOR_WALLET.has(g.slug)) return null;
  const price = quotaPriceAtomic(String(g.priceUsd));
  if (price <= 0n || price > quotaMaxCallAtomic()) return null;
  const calls = quotaWeight(price);
  return calls <= MOST_CALLS ? calls : null;
}

/** The APIs holders can call, for the desk to pass on. `usage` says how to ask each, with the parameters it needs. */
export function holderApis<G extends Pick<Gateway, "slug" | "name" | "description" | "priceUsd">>(list: G[], official: (g: G) => boolean, usage: Readonly<Record<string, string>> = {}): HolderApi[] {
  return list.flatMap((g) => {
    const calls = holderCost({ slug: g.slug, status: "active", priceUsd: g.priceUsd }, official(g));
    return calls === null ? [] : [{ api: g.slug, name: g.name, about: g.description.slice(0, 300), calls, paths: usage[g.slug] ?? officialPathsText(g.slug) }];
  });
}

export async function holderCall(request: Request, deps: Omit<PrivateDeps, "home" | "rootAt">): Promise<Response> {
  const text = await readBody(request);
  if (text === null) return say(413, "too_large", "The request is too large.");
  if (!deskSigned(request.headers.get(DESK_HEADER), text, Math.floor((deps.now?.() ?? Date.now()) / 1000))) return say(403, "desk_only", "Holders' private calls come in through the private line.");
  let raw: unknown = null;
  try {
    raw = JSON.parse(text);
  } catch {
    // Refused just below.
  }
  const read = readHolderAsk(raw);
  if (!read.ok) return say(400, "bad_request", read.error);
  const { ask } = read;

  let g: Gateway | null;
  try {
    g = await deps.gateway(ask.api);
  } catch (e) {
    note("the API list can't be read", e);
    return say(503, "try_again", "Autonomo is briefly unavailable. Your calls are kept.");
  }
  const cost = g ? holderCost(g, deps.official(g)) : null;
  if (!g || cost === null) return say(404, "not_found", "No API by that name is free for holders.");
  if (ask.path === "/" || !officialPathAllowed(g, ask.path)) return say(404, "not_found", `${g.name} answers at ${officialPathsText(g.slug)}.`);
  if (ask.tags.length !== cost) return say(402, "calls_needed", `This question counts for ${cost} of the week's calls.`, { calls: cost });

  const monday = dayName(dayAt(weekStart(weekOf(dayAt((deps.now?.() ?? Date.now()) / 1000)))));
  let db: DB;
  try {
    db = await deps.db();
    if (!(await holdWeek(db, monday, cost, weekLimit()))) return say(429, "week_full", "Holders have used all of this week's free private calls together. They renew on Monday, 00:00 UTC. Your own calls are kept.");
  } catch (e) {
    note("the week can't be counted", e);
    return say(503, "try_again", "Autonomo is briefly unavailable. Your calls are kept.");
  }
  // Counted apart from the passes' calls, so what holders cost stays visible: "holder/token-risk" in pass_usage.
  const res = await answerHeld(deps, g, { api: ask.api, path: ask.path, query: ask.query }, { nullifiers: ask.tags, cost, usage: `holder/${g.slug}` }, (taken) => ask.tags.flatMap((t, i) => (taken.has(t) ? [i] : [])));
  // Nothing was sold, so the week keeps it. If this fails, the week only ends a little sooner.
  if (res.headers.get(CREDITS_HEADER) === "kept") await giveBackWeek(db, monday, cost).catch((e) => note("the week not given back", e));
  return res;
}
