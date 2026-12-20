import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { and, desc, eq, gte, isNotNull, sql } from "drizzle-orm";
import { connection } from "next/server";
import { getDb, schema } from "@/db";
import type { Gateway } from "@/db/schema";
import { TOKEN } from "@/lib/constants";
import { offers, platform, type HolderPricing } from "@/lib/payments/payments";
import { holderPriceEnabled } from "@/lib/payments/holder-rules";
import { OFFICIAL_OWNER } from "@/lib/directory/track-record";
import { isArenaGateway } from "@/lib/arena/arena";

const { gateways, gatewayCalls } = schema;

export const RESERVED_SLUGS = new Set(["new", "api", "admin", "dashboard", "docs", "pro", "x", "www", "autonomo"]);
const MAX_REQUEST_BYTES = 1_000_000;
const MAX_RESPONSE_BYTES = 5_000_000;
const UPSTREAM_TIMEOUT_MS = 25_000;
// Official APIs given longer: Insider Check reads up to about 150 explorer pages and answers within 48 s
// (official-apis/tools/api/insider.js DONE_BY_MS). The /x route's maxDuration leaves room for it. Only an official
// gateway gets it, so a creator's API under the same slug never would.
const SLOW_UPSTREAM_MS: Record<string, number> = { "insider-check": 55_000 };
// A creator's API given longer, named by its paid address and the wallet it pays, so the same address under anyone
// else never gets it. Kestrel (Enclaus) scans a contract in 16 to 25 s, stops by itself at 45 s and answers a 504 then.
const SLOW_CREATOR_MS: Record<string, { payee: string; ms: number }> = {
  kestrel: { payee: "0xb98bc88b879ef457f8f59a3459ade38b1f1f43b9", ms: 50_000 },
};

/** How long forward() waits for a gateway's upstream. */
export function upstreamTimeoutMs(g: Pick<Gateway, "owner" | "slug" | "payTo">) {
  if (isOfficial(g)) return SLOW_UPSTREAM_MS[g.slug] ?? UPSTREAM_TIMEOUT_MS;
  const slow = SLOW_CREATOR_MS[g.slug];
  return slow && payeeOf(g) === slow.payee ? slow.ms : UPSTREAM_TIMEOUT_MS;
}

// ---------- upstream secret encryption (AES-256-GCM, key derived from GATEWAY_SECRET_KEY) ----------

export function secretsEnabled() {
  return (process.env.GATEWAY_SECRET_KEY?.length ?? 0) >= 32;
}

function key() {
  return createHash("sha256").update(process.env.GATEWAY_SECRET_KEY!).digest();
}

export function encryptSecret(plain: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
}

function decryptSecret(sealed: string) {
  const [, iv, tag, data] = sealed.split(".");
  const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
}

// ---------- SSRF protection ----------

const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3],
] as const) blocked.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const)
  blocked.addSubnet(net, prefix, "ipv6");

function isPrivate(ip: string) {
  const mapped = ip.toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return blocked.check(mapped[1], "ipv4");
  return blocked.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");
}

// Local development may point a gateway at a server on this machine.
const allowPrivate = process.env.NODE_ENV === "development" && process.env.GATEWAY_ALLOW_PRIVATE_UPSTREAMS === "1";

/** Validates an upstream base URL: https, no credentials, and a public address. */
export async function checkUpstream(raw: string): Promise<{ ok: true; url: URL } | { ok: false; error: string }> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: "Enter a full address, like https://api.example.com" };
  }
  if (url.username || url.password) return { ok: false, error: "Don't put a key in the address. Use the API key boxes instead." };
  if (url.protocol !== "https:" && !(allowPrivate && url.protocol === "http:")) {
    return { ok: false, error: "Your API's address has to start with https." };
  }
  if (url.search || url.hash) return { ok: false, error: "Leave off anything after a ? or #." };
  if (!allowPrivate) {
    try {
      const addrs = await lookup(url.hostname, { all: true, verbatim: true });
      if (!addrs.length || addrs.some((a) => isPrivate(a.address))) {
        return { ok: false, error: "That address points to a private network, so we can't reach it." };
      }
    } catch {
      return { ok: false, error: "We couldn't find that address. Check the spelling." };
    }
  }
  return { ok: true, url };
}

// ---------- forwarding ----------

const FORWARD_REQUEST_HEADERS = ["accept", "accept-language", "content-type", "user-agent"];
// retry-after: an API's "not ready yet, come back in N seconds", which the router reads (src/lib/router/router.ts).
const FORWARD_RESPONSE_HEADERS = ["content-type", "content-language", "etag", "last-modified", "retry-after"];

async function readCapped(body: ReadableStream<Uint8Array> | null, limit: number) {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

function problem(status: number, error: string, message: string) {
  return Response.json({ error, message }, { status });
}

/** Calls the gateway's upstream for one request. `path` is everything after /x/<slug>. */
export async function forward(g: Gateway, request: Request, path: string): Promise<Response> {
  const check = await checkUpstream(g.upstreamUrl);
  if (!check.ok) return problem(502, "upstream_blocked", check.error);

  const base = check.url.href.replace(/\/+$/, "");
  const target = new URL(base + (path.startsWith("/") ? path : `/${path}`) + new URL(request.url).search);
  // Dot segments (including encoded %2e%2e) must not climb out of the owner's base path.
  const basePath = check.url.pathname.replace(/\/+$/, "");
  if (target.host !== check.url.host || (basePath && target.pathname !== basePath && !target.pathname.startsWith(`${basePath}/`))) {
    return problem(400, "bad_path", "That path is outside this API.");
  }

  const headers = new Headers();
  for (const h of FORWARD_REQUEST_HEADERS) {
    const v = request.headers.get(h);
    if (v) headers.set(h, v);
  }
  if (g.upstreamAuthHeader && g.upstreamAuthSecret && secretsEnabled()) {
    headers.set(g.upstreamAuthHeader, decryptSecret(g.upstreamAuthSecret));
  }

  let body: Uint8Array | undefined;
  if (request.method !== "GET" && request.method !== "HEAD") {
    const read = await readCapped(request.body, MAX_REQUEST_BYTES);
    if (!read) return problem(413, "request_too_large", "Request bodies are limited to 1 MB.");
    body = read;
  }

  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method: request.method,
      headers,
      body: body as BodyInit | undefined,
      redirect: "manual",
      signal: AbortSignal.timeout(upstreamTimeoutMs(g)),
      cache: "no-store",
    });
  } catch (e) {
    const timeout = e instanceof Error && e.name === "TimeoutError";
    return problem(504, timeout ? "upstream_timeout" : "upstream_unreachable", timeout ? "The API took too long to respond." : "The API could not be reached.");
  }
  if (upstream.status >= 300 && upstream.status < 400) {
    return problem(502, "upstream_redirect", "The API answered with a redirect, which gateways don't follow.");
  }
  const data = await readCapped(upstream.body, MAX_RESPONSE_BYTES);
  if (!data) return problem(502, "response_too_large", "The API response is larger than 5 MB.");

  const out = new Headers();
  for (const h of FORWARD_RESPONSE_HEADERS) {
    const v = upstream.headers.get(h);
    if (v) out.set(h, v);
  }
  return new Response(data as BodyInit, { status: upstream.status, headers: out });
}

// ---------- test call ----------

const TEST_TIMEOUT_MS = 10_000;
const TEST_PREVIEW_CHARS = 600;

export type UpstreamTest =
  | { ok: true; status: number; ms: number; contentType: string | null; preview: string }
  | { ok: false; error: string };

/**
 * One GET to a creator's API before it is launched, sent the way forward() would send a paid call: same address
 * rules, same path containment, no redirects. Returns the status and the start of the answer.
 */
export async function testUpstream(baseUrl: string, path: string, auth?: { header: string; secret: string }): Promise<UpstreamTest> {
  const check = await checkUpstream(baseUrl);
  if (!check.ok) return { ok: false, error: check.error };

  const base = check.url.href.replace(/\/+$/, "");
  const extra = path.trim();
  let target: URL;
  try {
    target = new URL(base + (extra && !extra.startsWith("/") ? `/${extra}` : extra));
  } catch {
    return { ok: false, error: "That path isn't valid. Try something like /forecast?city=Lisbon" };
  }
  const basePath = check.url.pathname.replace(/\/+$/, "");
  if (target.host !== check.url.host || (basePath && target.pathname !== basePath && !target.pathname.startsWith(`${basePath}/`))) {
    return { ok: false, error: "That path is outside your API's address." };
  }

  const headers = new Headers({ accept: "application/json, text/plain;q=0.9, */*;q=0.5", "user-agent": "Autonomo-Gateway-Test" });
  if (auth?.header && auth.secret) headers.set(auth.header, auth.secret);

  const started = Date.now();
  let res: Response;
  try {
    res = await fetch(target, { method: "GET", headers, redirect: "manual", signal: AbortSignal.timeout(TEST_TIMEOUT_MS), cache: "no-store" });
  } catch (e) {
    const timeout = e instanceof Error && e.name === "TimeoutError";
    return { ok: false, error: timeout ? "Your API didn't answer within 10 seconds." : "Your API couldn't be reached. Check that it's running." };
  }
  const ms = Date.now() - started;
  if (res.status >= 300 && res.status < 400) {
    return { ok: false, error: `Your API answered with a redirect (${res.status}). Paid calls don't follow redirects, so use the address it redirects to.` };
  }
  const contentType = res.headers.get("content-type");
  const data = await readCapped(res.body, 64_000).catch(() => null);
  let preview = "";
  if (!data) preview = "(The answer is larger than this preview can show.)";
  else if (contentType && !/json|text|xml|javascript/i.test(contentType)) preview = `(${data.length} bytes of ${contentType.split(";")[0]})`;
  else preview = new TextDecoder().decode(data).slice(0, TEST_PREVIEW_CHARS);
  return { ok: true, status: res.status, ms, contentType, preview };
}

/** The same test call for an API that is already launched, sent with its saved key the way a paid call would be. */
export function testGateway(g: Pick<Gateway, "upstreamUrl" | "upstreamAuthHeader" | "upstreamAuthSecret">, path = "") {
  let auth: { header: string; secret: string } | undefined;
  if (g.upstreamAuthHeader && g.upstreamAuthSecret && secretsEnabled()) {
    try {
      auth = { header: g.upstreamAuthHeader, secret: decryptSecret(g.upstreamAuthSecret) };
    } catch {
      return Promise.resolve<UpstreamTest>({ ok: false, error: "The saved key couldn't be read." });
    }
  }
  return testUpstream(g.upstreamUrl, path, auth);
}

/**
 * The headers of the free uptime check (src/lib/router/router-gateway.ts). It carries the API's saved key the way a
 * paid call does, so the answer comes from the API itself: a server that refuses requests without its key, at its
 * own firewall for one, would otherwise answer the check from there and look up even with the API behind it broken.
 * A key that can't be read is left out, and the check is sent without it.
 */
export function uptimeHeaders(g: Pick<Gateway, "upstreamAuthHeader" | "upstreamAuthSecret">): Record<string, string> {
  const headers: Record<string, string> = { "user-agent": "autonomo-uptime/1" };
  if (g.upstreamAuthHeader && g.upstreamAuthSecret && secretsEnabled()) {
    try {
      headers[g.upstreamAuthHeader] = decryptSecret(g.upstreamAuthSecret);
    } catch {
      // Sent without the key.
    }
  }
  return headers;
}

// ---------- queries ----------

/** The wallet a gateway pays, which is also the one that holds for Verified. */
export const payeeOf = (g: Pick<Gateway, "owner" | "payTo">) => g.payTo ?? g.owner;

/** The wallet an owner's new gateways should pay: their existing pay-to wallet, if they have one. */
export async function ownerPayTo(owner: string) {
  const db = await getDb();
  const [g] = await db
    .select({ payTo: gateways.payTo })
    .from(gateways)
    .where(and(eq(gateways.owner, owner), isNotNull(gateways.payTo)))
    .limit(1);
  return g?.payTo ?? null;
}

/** Autonomo's own APIs. They carry Bazaar listings and are paid on Base straight to Autonomo's Safe there. */
export const isOfficial = (g: Pick<Gateway, "owner">) => g.owner === OFFICIAL_OWNER;

/** Whether creator APIs can take USDC on Base on this deployment: Base splitters are set up (src/lib/payments/burn.ts). */
export const baseForCreators = () => Boolean(process.env.BASE_SPLITTER_FACTORY?.trim());

/**
 * Whether an API takes USDC on Base: its owner left it switched on (acceptBase), and it's official or Base splitters
 * are set up, since that's where a creator's Base payments go. Whether the payee can be paid on Base is checked
 * when the 402 is built (basePayToFor in the gateway route).
 */
export const baseEligible = (g: Pick<Gateway, "owner" | "acceptBase">) => g.acceptBase && (isOfficial(g) || baseForCreators());

/**
 * Whether pages should say this API takes USDC on Base: Base is set up here and the API qualifies. The live 402 also
 * needs Coinbase answering and a payee that can be paid on Base (src/lib/payments/base-pay.ts), which pages don't wait for.
 */
export const offersBase = (g: Pick<Gateway, "owner" | "acceptBase">) => platform.base && baseEligible(g);

/** The chains a listed gateway's directory entry is filed under: Robinhood Chain, plus Base when it takes Base. */
export const gatewayNetworks = (g: Pick<Gateway, "owner" | "acceptBase">) =>
  offersBase(g) ? [TOKEN.network, "base"] : [TOKEN.network];

/**
 * Files a listed gateway's directory entry under the chains it takes now, so Explore's chain filter finds it. Called
 * when a listing is approved and when its settings are saved; drizzle/0014 did it once for the APIs already listed.
 */
export async function syncGatewayNetworks(g: Pick<Gateway, "projectId" | "owner" | "acceptBase">) {
  if (!g.projectId) return;
  const db = await getDb();
  await db
    .update(schema.projects)
    .set({ networks: gatewayNetworks(g), updatedAt: new Date() })
    .where(and(eq(schema.projects.id, g.projectId), eq(schema.projects.source, "gateway")));
}

/** Which APIs take USDC on Base on this deployment, for pages to say so: every API, official ones only, or none. */
export function baseCoverage(): "all" | "official" | "none" {
  if (!platform.base) return "none";
  return baseForCreators() ? "all" : "official";
}

/**
 * A gateway's payment options. `basePayTo` is where USDC on Base is paid when it can be offered right now: the
 * gateway's own pay-to, once Coinbase and the Safe are checked (see baseReady() and baseSafeOk()).
 */
export function gatewayOffers(
  g: Pick<Gateway, "owner" | "slug" | "priceUsd" | "acceptUsdg" | "autonomoAmount" | "acceptBase">,
  basePayTo: string | null = null,
  holder: HolderPricing | null = null,
) {
  return offers(
    { priceUsd: String(Number(g.priceUsd)), acceptUsdg: g.acceptUsdg, autonomoAmount: g.autonomoAmount },
    { basePayTo: baseEligible(g) ? basePayTo : null, holder: holderEligible(g) ? holder : null },
  );
}

/**
 * Whether an API has the holder price (src/lib/payments/holder-rules.ts): Autonomo's official APIs, while it is on.
 * Creator APIs keep their own price: half of it would come out of the creator's pocket. The Agent Arena's calls are
 * priced for holders already: every player holds far more than the holder price asks.
 */
export const holderEligible = (g: Pick<Gateway, "owner" | "slug">) => isOfficial(g) && !isArenaGateway(g.slug) && holderPriceEnabled();

// Every gateway call (paid or not) looks its gateway up, so rows are kept in memory for a short while. Kept per
// server instance rather than in the shared data cache, because rows hold the encrypted upstream secret.
// Owner edits (price, pause) take effect within GATEWAY_TTL_MS.
const GATEWAY_TTL_MS = 30_000;
const gatewayRows = new Map<string, { row: Gateway | null; until: number }>();

export async function getGateway(slug: string) {
  const hit = gatewayRows.get(slug);
  if (hit && hit.until > Date.now()) return hit.row;
  const db = await getDb();
  const [g] = await db.select().from(gateways).where(eq(gateways.slug, slug)).limit(1);
  if (gatewayRows.size > 500) gatewayRows.clear();
  gatewayRows.set(slug, { row: g ?? null, until: Date.now() + GATEWAY_TTL_MS });
  return g ?? null;
}

export async function getOwnedGateway(slug: string, owner: string) {
  await connection();
  const db = await getDb();
  const [g] = await db
    .select()
    .from(gateways)
    .where(and(eq(gateways.slug, slug), eq(gateways.owner, owner)))
    .limit(1);
  return g ?? null;
}

/** Logs a call; returns its row's id. */
export async function recordCall(row: typeof gatewayCalls.$inferInsert): Promise<number> {
  const db = await getDb();
  const [{ id }] = await db.insert(gatewayCalls).values(row).returning({ id: gatewayCalls.id });
  return id;
}

const since = (days: number) => new Date(Date.now() - days * 86_400_000);

// What the owner earned per rail in atomic units (as text, to keep precision), over settled calls. Each call's own burn
// rate is used, so payments from before burning started still count in full.
const earned = sql`${gatewayCalls.amount}::numeric - floor(${gatewayCalls.amount}::numeric * ${gatewayCalls.burnBps} / 10000)`;
const revenueCols = {
  calls: sql<number>`count(*)::int`,
  settled: sql<number>`count(*) filter (where ${gatewayCalls.settled})::int`,
  usdg: sql<string>`coalesce(sum(${earned}) filter (where ${gatewayCalls.settled} and ${gatewayCalls.rail} = 'usdg'), 0)::text`,
  autonomo: sql<string>`coalesce(sum(${earned}) filter (where ${gatewayCalls.settled} and ${gatewayCalls.rail} = 'autonomo'), 0)::text`,
  usdcBase: sql<string>`coalesce(sum(${earned}) filter (where ${gatewayCalls.settled} and ${gatewayCalls.rail} = 'usdc_base'), 0)::text`,
};

export type RevenueTotals = { calls: number; settled: number; usdg: string; autonomo: string; usdcBase: string };

export async function listOwnerGateways(owner: string) {
  await connection();
  const db = await getDb();
  const rows = await db.select().from(gateways).where(eq(gateways.owner, owner)).orderBy(desc(gateways.createdAt));
  const totals = rows.length
    ? await db
        .select({ gatewayId: gatewayCalls.gatewayId, ...revenueCols })
        .from(gatewayCalls)
        .innerJoin(gateways, eq(gatewayCalls.gatewayId, gateways.id))
        .where(and(eq(gateways.owner, owner), gte(gatewayCalls.createdAt, since(30))))
        .groupBy(gatewayCalls.gatewayId)
    : [];
  const byId = new Map(totals.map((t) => [t.gatewayId, t]));
  return rows.map((g) => ({ gateway: g, last30: byId.get(g.id) ?? null }));
}

/**
 * What an owner's APIs earned, for the dashboard: each UTC day of the last 30, all time, each API's last 7 days and
 * last paid call, and the latest paid calls. Amounts are the owner's share after the burn; dollars are USDG and USDC
 * on Base together (both 6 decimals).
 */
export async function ownerEarnings(owner: string, latest = 4) {
  await connection();
  const db = await getDb();
  const mine = eq(gateways.owner, owner);
  const usd = sql<string>`coalesce(sum(${earned}) filter (where ${gatewayCalls.settled} and ${gatewayCalls.rail} in ('usdg', 'usdc_base')), 0)::text`;
  const tokens = sql<string>`coalesce(sum(${earned}) filter (where ${gatewayCalls.settled} and ${gatewayCalls.rail} = 'autonomo'), 0)::text`;
  const paid = sql<number>`count(*) filter (where ${gatewayCalls.settled})::int`;
  // In SQL, as the track record does: a date passed in raw SQL isn't sent the same way by every driver.
  const week = sql`now() - interval '7 days'`;
  const [daily, allTime, apis, calls] = await Promise.all([
    db
      .select({ day: sql<string>`to_char(${gatewayCalls.createdAt} at time zone 'UTC', 'YYYY-MM-DD')`, usd, tokens, paid })
      .from(gatewayCalls)
      .innerJoin(gateways, eq(gatewayCalls.gatewayId, gateways.id))
      .where(and(mine, gte(gatewayCalls.createdAt, since(31))))
      .groupBy(sql`1`),
    db.select({ usd, tokens, paid }).from(gatewayCalls).innerJoin(gateways, eq(gatewayCalls.gatewayId, gateways.id)).where(mine),
    db
      .select({
        gatewayId: gatewayCalls.gatewayId,
        paid: sql<number>`count(*) filter (where ${gatewayCalls.settled} and ${gatewayCalls.createdAt} >= ${week})::int`,
        attempts: sql<number>`count(*) filter (where ${gatewayCalls.status} <> 402 and ${gatewayCalls.createdAt} >= ${week})::int`,
        failed: sql<number>`count(*) filter (where ${gatewayCalls.status} >= 500 and ${gatewayCalls.createdAt} >= ${week})::int`,
        lastPaidAt: sql<string | null>`max(${gatewayCalls.createdAt}) filter (where ${gatewayCalls.settled})`,
      })
      .from(gatewayCalls)
      .innerJoin(gateways, eq(gatewayCalls.gatewayId, gateways.id))
      .where(mine)
      .groupBy(gatewayCalls.gatewayId),
    db
      .select({ call: gatewayCalls, name: gateways.name, slug: gateways.slug })
      .from(gatewayCalls)
      .innerJoin(gateways, eq(gatewayCalls.gatewayId, gateways.id))
      .where(and(mine, eq(gatewayCalls.settled, true)))
      .orderBy(desc(gatewayCalls.createdAt))
      .limit(latest),
  ]);
  return {
    daily,
    allTime: allTime[0] ?? { usd: "0", tokens: "0", paid: 0 },
    apis: new Map(apis.map((a) => [a.gatewayId, { ...a, lastPaidAt: a.lastPaidAt ? new Date(a.lastPaidAt) : null }])),
    latest: calls,
  };
}

export async function gatewayStats(gatewayId: number) {
  const db = await getDb();
  const [allTime, last30, daily, recent] = await Promise.all([
    db.select(revenueCols).from(gatewayCalls).where(eq(gatewayCalls.gatewayId, gatewayId)),
    db.select(revenueCols).from(gatewayCalls).where(and(eq(gatewayCalls.gatewayId, gatewayId), gte(gatewayCalls.createdAt, since(30)))),
    db
      .select({
        day: sql<string>`to_char(date_trunc('day', ${gatewayCalls.createdAt}), 'YYYY-MM-DD')`,
        calls: sql<number>`count(*)::int`,
        settled: sql<number>`count(*) filter (where ${gatewayCalls.settled})::int`,
      })
      .from(gatewayCalls)
      .where(and(eq(gatewayCalls.gatewayId, gatewayId), gte(gatewayCalls.createdAt, since(14))))
      .groupBy(sql`1`)
      .orderBy(sql`1`),
    db
      .select()
      .from(gatewayCalls)
      .where(eq(gatewayCalls.gatewayId, gatewayId))
      .orderBy(desc(gatewayCalls.createdAt))
      .limit(25),
  ]);
  return { allTime: allTime[0] as RevenueTotals, last30: last30[0] as RevenueTotals, daily, recent };
}
