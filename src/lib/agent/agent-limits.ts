import "server-only";
import { createHmac } from "node:crypto";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import type { AgentReceipt, AgentUsage } from "@/lib/agent/agent-events";
import { orbioAccount } from "@/lib/agent/orbio-connect";
import { freeDaily } from "@/lib/agent/telegram";

// Daily limits on the AI agent, kept in the database so they hold across server instances and restarts. Every
// question costs model usage whether or not it pays for an API, so a question is counted before the model runs.
// Days are UTC.
//
// Env:
//   SESSION_SECRET       Keys the hash of visitor ids. Without it the agent takes no questions.
//   AGENT_FREE_DAILY     Optional: free questions per website visitor per day (default 5).
//   AGENT_SITE_DAILY     Optional: questions per day for everyone together, the ceiling on model costs (default 500).
//   RESEARCH_FREE_DAILY  Optional: free token reports per website visitor per day in the Playground
//                        (default 3). Top holder checks have their own count of the same size.
//   RESEARCH_SITE_DAILY  Optional: free reports and holder checks per day for everyone together (default 300).
//   DOCS_FREE_DAILY      Optional: questions per visitor per day to the docs agent on /docs/search (default 20).
//   DOCS_SITE_DAILY      Optional: docs agent questions per day for everyone together (default 300).
//   LISTING_FREE_DAILY   Optional: how many APIs a day the AI on "List your API" reads for one account (default 20).
//   LISTING_SITE_DAILY   Optional: the same for everyone together (default 200).
//   AGENT_COSTLY_DAILY   Optional: how many times a day, for everyone together, the agent may pay for an API priced above
//                        its ordinary payment limit (default 3). None is since Insider Check went from $1 to $0.30.
//   ORBIO_PLAYGROUND_DAILY  Optional: questions and reports a day for one Orbio account once its free ones are used,
//                        paid from its Orbio balance (default 30). The agent's wallet still pays the APIs.
//   ORBIO_SITE_DAILY     Optional: the same for every Orbio account together (default 300).
//   ORBIO_MIN_BALANCE    Optional: the least Orbio balance, in dollars, a question or report needs to start (default 0.20).

export type AgentSurface = "web" | "telegram";
type CountedSurface = AgentSurface | "research" | "research-holder" | "docs" | "listing" | "orbio";

/** What a visitor spends on full reports: a report, or a check of one of its top holders. */
export type ResearchKind = "report" | "holder";

const KEEP_COUNTERS_DAYS = 7;

function envLimit(name: string, fallback: number) {
  const n = Number(process.env[name] ?? fallback);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}

export const webFreeDaily = () => envLimit("AGENT_FREE_DAILY", 5);

const visitorLimit = (surface: AgentSurface) => (surface === "telegram" ? freeDaily() : webFreeDaily());

/** The visitor's IP from the request. One IPv6 network counts as one visitor, since each home can use millions of addresses. */
export function webVisitorId(headers: Headers) {
  const ip = headers.get("x-forwarded-for")?.split(",")[0].trim().toLowerCase() || "local";
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return mapped[1];
  if (!ip.includes(":")) return ip;
  const [head, tail = ""] = ip.split("::");
  const start = head ? head.split(":") : [];
  const end = tail ? tail.split(":") : [];
  const full = [...start, ...Array(Math.max(0, 8 - start.length - end.length)).fill("0"), ...end];
  return `${full.slice(0, 4).map((part) => part.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** A stable pseudonym, so we can count returning visitors without storing who they are. */
function subjectFor(surface: CountedSurface, visitorId: string) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET is not set");
  return createHmac("sha256", secret).update(`agent:${surface}:${visitorId}`).digest("base64url").slice(0, 32);
}

const utcDay = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

/** Adds one to a counter unless it's already at the limit. Returns the new count, or null when it was full. */
async function take(key: string, day: string, limit: number) {
  if (limit <= 0) return null;
  const db = await getDb();
  const t = schema.agentLimits;
  const [row] = await db
    .insert(t)
    .values({ key, day, count: 1 })
    .onConflictDoUpdate({ target: t.key, set: { count: sql`${t.count} + 1` }, where: sql`${t.count} < ${limit}` })
    .returning({ count: t.count });
  return row?.count ?? null;
}

export type Allowance = { ok: true; subject: string; left: number } | { ok: false; detail: string };

/** Counts one question against the visitor's limit and the site-wide one, or says why it can't be asked. */
export async function reserveQuestion(surface: AgentSurface, visitorId: string): Promise<Allowance> {
  const subject = subjectFor(surface, visitorId);
  const day = utcDay();
  const limit = visitorLimit(surface);

  const used = await take(`${surface}:${subject}:${day}`, day, limit);
  if (used === null) return { ok: false, detail: `You've used today's ${limit} free questions. Come back tomorrow.` };

  const siteCount = await take(`site:${day}`, day, envLimit("AGENT_SITE_DAILY", 500));
  if (siteCount === null) return { ok: false, detail: "The agent has answered all it can for today. Come back tomorrow." };

  // The first question of the day clears out old counters.
  if (siteCount === 1) {
    const db = await getDb();
    await db
      .delete(schema.agentLimits)
      .where(lt(schema.agentLimits.day, utcDay(Date.now() - KEEP_COUNTERS_DAYS * 24 * 3600 * 1000)))
      .catch((e) => console.error("couldn't clear old agent counters", e));
  }
  return { ok: true, subject, left: limit - used };
}

/** Counts one call to an API priced above the agent's ordinary limit. False when today's are used. */
export async function reserveCostlyCall() {
  const day = utcDay();
  return (await take(`costly:${day}`, day, envLimit("AGENT_COSTLY_DAILY", 3))) !== null;
}

/** Hands back a call that wasn't paid for. */
export async function returnCostlyCall() {
  await giveBack(`costly:${utcDay()}`);
}

export const orbioDaily = () => envLimit("ORBIO_PLAYGROUND_DAILY", 30);

export function orbioMinBalance() {
  const n = Number(process.env.ORBIO_MIN_BALANCE ?? 0.2);
  return Number.isFinite(n) && n >= 0 ? n : 0.2;
}

/**
 * Counts one question or report paid from an Orbio balance, once the free ones are used. Counted by Orbio account
 * (`sub`), questions and reports together, under its own site-wide limit: the model is the visitor's, the APIs are not.
 */
export async function reserveOrbio(sub: string): Promise<Allowance> {
  const subject = subjectFor("orbio", sub);
  const day = utcDay();
  const limit = orbioDaily();
  const used = await take(`orbio:${subject}:${day}`, day, limit);
  if (used === null) return { ok: false, detail: `You've used today's ${limit} questions and reports on your Orbio balance. Come back tomorrow.` };
  const siteCount = await take(`orbio-site:${day}`, day, envLimit("ORBIO_SITE_DAILY", 300));
  if (siteCount === null) {
    await giveBack(`orbio:${subject}:${day}`);
    return { ok: false, detail: "The agent has answered all it can on Orbio balances today. Come back tomorrow." };
  }
  return { ok: true, subject, left: limit - used };
}

/** The visitor's Orbio connection: their access token and their Orbio account id. */
export type OrbioPayer = { token: string; sub: string };

/** Checks that the visitor's Orbio balance can pay for a model run, then counts one on it. */
export async function reserveOnOrbio(payer: OrbioPayer, account: typeof orbioAccount = orbioAccount, reserve: typeof reserveOrbio = reserveOrbio): Promise<Allowance> {
  const a = await account(payer.token);
  if (!a.ok) {
    return {
      ok: false,
      detail: a.signedOut ? "Your Orbio sign-in has ended. Sign in with Orbio again to keep going." : "Your Orbio balance can't be read right now. Try again in a moment.",
    };
  }
  const min = orbioMinBalance();
  if (a.balanceUsd !== null && a.balanceUsd < min) return { ok: false, detail: `Your Orbio balance is under ${"$"}${min.toFixed(2)}. Add CREDIT at orbio.so, then try again.` };
  return reserve(payer.sub);
}

/** Hands back a report counted on an Orbio balance that wasn't paid for. */
export async function returnOrbio(subject: string) {
  const day = utcDay();
  await Promise.all([giveBack(`orbio:${subject}:${day}`), giveBack(`orbio-site:${day}`)]);
}

export const researchFreeDaily = () => envLimit("RESEARCH_FREE_DAILY", 3);

const researchSurface = (kind: ResearchKind): CountedSurface => (kind === "report" ? "research" : "research-holder");

/** Counts one free report or holder check against the visitor's limit and the site-wide one. Neither runs the model. */
export async function reserveReport(visitorId: string, kind: ResearchKind = "report"): Promise<Allowance> {
  const surface = researchSurface(kind);
  const subject = subjectFor(surface, visitorId);
  const day = utcDay();
  const limit = researchFreeDaily();
  const what = kind === "report" ? "reports" : "holder checks";

  const used = await take(`${surface}:${subject}:${day}`, day, limit);
  if (used === null) return { ok: false, detail: `You've used today's ${limit} free ${what}. Come back tomorrow.` };
  const siteCount = await take(`research-site:${day}`, day, envLimit("RESEARCH_SITE_DAILY", 300));
  if (siteCount === null) {
    await giveBack(`${surface}:${subject}:${day}`);
    return { ok: false, detail: `Today's free ${what} have all been used. Come back tomorrow.` };
  }
  return { ok: true, subject, left: limit - used };
}

/** Hands back a free report or check that wasn't paid for, such as a token Token Risk doesn't cover. */
export async function returnReport(subject: string, kind: ResearchKind = "report") {
  const day = utcDay();
  await Promise.all([giveBack(`${researchSurface(kind)}:${subject}:${day}`), giveBack(`research-site:${day}`)]);
}

export const docsFreeDaily = () => envLimit("DOCS_FREE_DAILY", 20);

/** Counts one docs question against the visitor's limit and the docs agent's own site-wide one. */
export async function reserveDocsQuestion(visitorId: string): Promise<Allowance> {
  const subject = subjectFor("docs", visitorId);
  const day = utcDay();
  const limit = docsFreeDaily();

  const used = await take(`docs:${subject}:${day}`, day, limit);
  if (used === null) return { ok: false, detail: `You've asked today's ${limit} questions. Search still works, and the agent is back tomorrow.` };
  const siteCount = await take(`docs-site:${day}`, day, envLimit("DOCS_SITE_DAILY", 300));
  if (siteCount === null) {
    await giveBack(`docs:${subject}:${day}`);
    return { ok: false, detail: "The docs agent has answered all it can for today. Search still works, and the agent is back tomorrow." };
  }
  return { ok: true, subject, left: limit - used };
}

/** Counts one API read by the AI on "List your API" against the account's limit and the site-wide one. */
export async function reserveListingRead(owner: string): Promise<Allowance> {
  const subject = subjectFor("listing", owner);
  const day = utcDay();
  const limit = envLimit("LISTING_FREE_DAILY", 20);

  const used = await take(`listing:${subject}:${day}`, day, limit);
  if (used === null) return { ok: false, detail: `The AI has read ${limit} APIs for you today, so fill in the boxes yourself.` };
  const siteCount = await take(`listing-site:${day}`, day, envLimit("LISTING_SITE_DAILY", 200));
  if (siteCount === null) {
    await giveBack(`listing:${subject}:${day}`);
    return { ok: false, detail: "The AI has read all it can for today, so fill in the boxes yourself." };
  }
  return { ok: true, subject, left: limit - used };
}

async function giveBack(key: string) {
  const db = await getDb();
  const t = schema.agentLimits;
  await db.update(t).set({ count: sql`${t.count} - 1` }).where(and(eq(t.key, key), gt(t.count, 0)));
}

export async function recordQuestion(q: { surface: AgentSurface | "docs" | "listing" | "web-orbio"; subject: string; outcome: "answer" | "fail"; usage: AgentUsage | null; receipts: AgentReceipt[] }) {
  const db = await getDb();
  await db.insert(schema.agentQuestions).values({
    surface: q.surface,
    subject: q.subject,
    outcome: q.outcome,
    model: q.usage?.model ?? null,
    inputTokens: q.usage?.inputTokens ?? 0,
    cachedTokens: q.usage?.cachedTokens ?? 0,
    cacheWriteTokens: q.usage?.cacheWriteTokens ?? 0,
    outputTokens: q.usage?.outputTokens ?? 0,
    receipts: q.receipts.map(({ api, amount, tx }) => ({ api, amount, tx })),
  });
}
