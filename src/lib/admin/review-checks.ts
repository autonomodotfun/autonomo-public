import "server-only";
import { and, desc, eq, lt, ne, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import type { Gateway, Submission } from "@/db/schema";
import { checkSubmission } from "@/lib/directory/submission-check";
import { draftInput, submissionDraft } from "@/lib/directory/submission-draft";
import { BAZAAR_LISTINGS } from "@/lib/gateway/bazaar";
import { gatewayOffers, isOfficial, payeeOf, testGateway } from "@/lib/gateway/gateway";
import { AUTONOMO_DISCOUNT } from "@/lib/gateway/gateway-rules";
import { OFFICIAL_PATHS, officialPathsText, TOOLS_HOST } from "@/lib/gateway/official-paths";
import { BASE_OFF_TEXT, baseStatus } from "@/lib/payments/base-pay";
import { payToFor } from "@/lib/payments/burn";
import { formatUsd, networkLabel } from "@/lib/payments/networks";
import { railForAsset, type RailOffer } from "@/lib/payments/payments";
import { dayPriceOrNull } from "@/lib/payments/pool-price";
import { safeInfo, verifiedStatus } from "@/lib/trust/verified";
import {
  nameCheck,
  offersCheck,
  shortAddress,
  textCheck,
  tokenPriceWarning,
  upstreamCheck,
  type Accept,
  type Check,
  type CheckLine,
  type ExpectedOffer,
} from "./review";

// Runs the checks behind the review inbox and reports each one as it comes in. Nothing is paid and nothing is saved.

type Emit = (line: CheckLine) => void;

const { gateways, gatewayCalls, projects } = schema;
const TIMEOUT_MS = 8_000;
// A price above this is worth a second look.
const HIGH_PRICE_USD = 5;

/** A path that is known to answer: a paid call's, or the example an official API is listed with. */
export async function examplePath(g: Pick<Gateway, "id" | "slug" | "owner">): Promise<string> {
  const listing = isOfficial(g) ? BAZAAR_LISTINGS[g.slug as keyof typeof BAZAAR_LISTINGS] : undefined;
  if (listing) {
    const path = listing.routeTemplate.replace(`/x/${g.slug}`, "").replace(/:(\w+)/g, (_, key: string) => listing.pathParams?.[key] ?? "");
    const query = new URLSearchParams(listing.query ?? {}).toString();
    return query ? `${path}?${query}` : path;
  }
  const db = await getDb();
  const [paid] = await db
    .select({ path: gatewayCalls.path })
    .from(gatewayCalls)
    .where(and(eq(gatewayCalls.gatewayId, g.id), eq(gatewayCalls.settled, true), lt(gatewayCalls.status, 400)))
    .orderBy(desc(gatewayCalls.createdAt))
    .limit(1);
  return paid && paid.path !== "/" ? paid.path : "";
}

/** A path as typed: starts with a slash, or empty. */
export const cleanPath = (raw: string) => {
  const path = raw.trim().slice(0, 1000);
  return !path || path === "/" ? "" : path.startsWith("/") ? path : `/${path}`;
};

const failed = (id: string): Check => ({ id, state: "look", text: "The check itself failed. Check again." });

/** Runs one check, so a mistake in it doesn't take the others down. */
async function step(emit: Emit, id: string, run: () => Check | Promise<Check>) {
  try {
    emit({ check: await run() });
  } catch (e) {
    console.error(`review check ${id} failed:`, e instanceof Error ? e.message : e);
    emit({ check: failed(id) });
  }
}

// ---------- a launched API ----------

type Unpaid = { ok: true; status: number; accepts: Accept[] | null } | { ok: false };

/** One call to the API's paid address without paying, as an agent's first request. */
async function unpaidCall(origin: string, slug: string, path: string): Promise<Unpaid> {
  const url = new URL(`${origin}/x/${slug}${path}`);
  if (url.pathname !== `/x/${slug}` && !url.pathname.startsWith(`/x/${slug}/`)) return { ok: false };
  try {
    const res = await fetch(url, { redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
    await res.body?.cancel();
    const header = res.headers.get("payment-required");
    let accepts: Accept[] | null = null;
    try {
      const required = header ? JSON.parse(Buffer.from(header, "base64").toString("utf8")) : null;
      if (Array.isArray(required?.accepts)) accepts = required.accepts;
    } catch {
      // A 402 that can't be read states no price.
    }
    return { ok: true, status: res.status, accepts };
  } catch {
    return { ok: false };
  }
}

function paidCheck(unpaid: Unpaid, g: Gateway): Check {
  const id = "paid";
  if (g.status === "paused") return { id, state: "look", text: "It's paused, so it takes no payments right now." };
  if (!unpaid.ok) return { id, state: "fail", text: `It didn't answer within ${TIMEOUT_MS / 1000} seconds.` };
  if (unpaid.status === 402) {
    return unpaid.accepts?.length ? { id, state: "pass", text: "It answers 402 with its prices." } : { id, state: "fail", text: "It answers 402 but doesn't state a price." };
  }
  if (unpaid.status === 503) return { id, state: "fail", text: "It answers 503: payments aren't switched on." };
  return { id, state: "fail", text: `It answers ${unpaid.status} instead of asking for payment.` };
}

const RAIL_LABEL: Record<RailOffer["kind"], (o: RailOffer) => string> = {
  usdg: (o) => `$${"priceUsd" in o ? Number(o.priceUsd) : ""} USDG on Robinhood Chain`,
  autonomo: (o) => `${"amount" in o ? o.amount : ""} $AUTONOMO on Robinhood Chain`,
  usdc_base: (o) => `$${"priceUsd" in o ? Number(o.priceUsd) : ""} USDC on Base`,
};

/** The ways this API should be payable right now, and what about its settings is worth a look. */
async function expectedOffers(g: Gateway): Promise<{ expected: ExpectedOffer[]; warnings: string[]; info: string[] }> {
  const payee = payeeOf(g);
  const [payTo, base, tokenUsd] = await Promise.all([payToFor(payee), baseStatus(g), dayPriceOrNull()]);
  const warnings: string[] = [];
  const info: string[] = [];
  const expected = gatewayOffers(g, base.payTo).map((o) => {
    const to = o.kind === "usdc_base" ? o.payTo : payTo;
    const via = to.toLowerCase() === payee.toLowerCase() ? to : `${to}, the burn splitter of ${payee}`;
    return { rail: o.kind, amount: o.atomic, payTo: to, label: RAIL_LABEL[o.kind](o), to: via };
  });
  if (base.off === "switched_off") info.push("USDC on Base is switched off in its settings.");
  else if (base.off) warnings.push(`USDC on Base isn't offered. ${BASE_OFF_TEXT[base.off]}`);
  if (Number(g.priceUsd) > HIGH_PRICE_USD) warnings.push(`$${Number(g.priceUsd)} a call is a lot. Make sure it's meant.`);
  if (g.autonomoAmount && tokenUsd) {
    const warning = tokenPriceWarning(Number(g.priceUsd), Number(g.autonomoAmount), tokenUsd, AUTONOMO_DISCOUNT);
    if (warning) warnings.push(warning);
  }
  return { expected, warnings, info };
}

async function paysCheck(unpaid: Unpaid, g: Gateway): Promise<Check> {
  if (!unpaid.ok || !unpaid.accepts) return { id: "pays", state: "info", text: "Nothing to compare: it stated no price." };
  const { expected, warnings, info } = await expectedOffers(g);
  return offersCheck(unpaid.accepts, expected, (a) => railForAsset(a.asset, a.network), { warnings, info });
}

function hostOf(raw: string): string | null {
  try {
    return new URL(raw).host.toLowerCase();
  } catch {
    return null;
  }
}

/** What else has this API's name, or is behind its host under another creator. */
async function copyCheck(g: Gateway): Promise<Check> {
  const db = await getDb();
  const name = g.name.trim().toLowerCase();
  const host = hostOf(g.upstreamUrl);
  const hostSql = sql`lower(split_part(${gateways.upstreamUrl}, '/', 3))`;
  const [apis, listed] = await Promise.all([
    db
      .select({ slug: gateways.slug, name: gateways.name, owner: gateways.owner, upstreamUrl: gateways.upstreamUrl })
      .from(gateways)
      .where(and(ne(gateways.id, g.id), or(eq(sql`lower(trim(${gateways.name}))`, name), host ? and(eq(hostSql, host), ne(gateways.owner, g.owner)) : undefined)))
      .limit(10),
    db
      .select({ slug: projects.slug })
      .from(projects)
      .where(and(eq(sql`lower(trim(${projects.name}))`, name), g.projectId ? ne(projects.id, g.projectId) : undefined))
      .limit(5),
  ]);
  return nameCheck(g.name, g.slug, {
    official: isOfficial(g),
    ownTools: host === TOOLS_HOST,
    sameName: [
      ...apis.filter((a) => a.name.trim().toLowerCase() === name).map((a) => `/x/${a.slug}, by ${a.owner === g.owner ? "the same creator" : shortAddress(a.owner)}`),
      ...listed.map((p) => `/projects/${p.slug}`),
    ],
    sameHost: apis.filter((a) => a.owner !== g.owner && hostOf(a.upstreamUrl) === host).map((a) => `/x/${a.slug}, by ${shortAddress(a.owner)}`),
  });
}

/** Whether an official API is limited to its own paths: all of them share one upstream. */
async function pathsCheck(g: Gateway, origin: string): Promise<Check> {
  const id = "paths";
  if (!OFFICIAL_PATHS[g.slug]) {
    return hostOf(g.upstreamUrl) === TOOLS_HOST
      ? { id, state: "fail", text: "It has no paths in official-paths.ts, so every path answers 404." }
      : { id, state: "info", text: "It has an address of its own, so it can only reach itself." };
  }
  const other = await unpaidCall(origin, g.slug, "/not-one-of-its-paths");
  if (!other.ok) return { id, state: "look", text: "The test call to another path got no answer." };
  return other.status === 404
    ? { id, state: "pass", text: `It answers at ${officialPathsText(g.slug)} and 404 anywhere else.` }
    : { id, state: "fail", text: `Another path answers ${other.status}, so it can be used to reach other APIs.` };
}

/** Whether a listed API is where agents look for it. */
async function listedCheck(g: Gateway, origin: string): Promise<Check> {
  const id = "listed";
  const db = await getDb();
  const read = async (path: string) => {
    const res = await fetch(`${origin}${path}`, { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
    return res.ok ? await res.text() : "";
  };
  const [[project], list, llms] = await Promise.all([
    g.projectId ? db.select({ slug: projects.slug, status: projects.status }).from(projects).where(eq(projects.id, g.projectId)).limit(1) : [],
    read("/api/v1/gateways").catch(() => ""),
    read("/llms.txt").catch(() => ""),
  ]);
  if (!project) return { id, state: "fail", text: "It has no page in the directory." };
  if (project.status === "hidden") return { id, state: "look", text: `Its page, /projects/${project.slug}, is hidden.` };
  // Followed by a path or the end of the address, so /x/gas isn't found in /x/gas-now.
  const named = (text: string) => new RegExp(`/x/${g.slug}(?![a-z0-9-])`).test(text);
  const missing = [named(list) ? "" : "/api/v1/gateways", named(llms) ? "" : "/llms.txt"].filter(Boolean);
  if (missing.length) return { id, state: "look", text: `Not in ${missing.join(" or ")} yet.`, lines: ["Both lists are kept for a few minutes. A paused API isn't in them."] };
  return { id, state: "pass", text: `On /projects/${project.slug}, /api/v1/gateways and /llms.txt.` };
}

/** Everything a reviewer should know about a launched API. `path` is where its test calls go. */
export async function apiChecks(g: Gateway, { path, origin }: { path: string; origin: string }, emit: Emit) {
  const unpaid = unpaidCall(origin, g.slug, path);
  await Promise.all([
    step(emit, "upstream", async () => upstreamCheck(await testGateway(g, path), path, Boolean(g.upstreamAuthHeader))),
    step(emit, "paid", async () => paidCheck(await unpaid, g)),
    step(emit, "pays", async () => paysCheck(await unpaid, g)),
    step(emit, "name", () => copyCheck(g)),
    step(emit, "text", () => textCheck(g.description)),
    isOfficial(g) && step(emit, "paths", () => pathsCheck(g, origin)),
    g.listing === "listed" && step(emit, "listed", () => listedCheck(g, origin)),
  ]);
}

// ---------- a directory submission ----------

/** Reads a submission's paid address and website, finds listings it may already be, and has its text drafted. */
export async function submissionChecks(s: Submission, { draft }: { draft: boolean }, emit: Emit) {
  let check: Awaited<ReturnType<typeof checkSubmission>>;
  try {
    check = await checkSubmission(s);
  } catch (e) {
    console.error("submission check failed:", e instanceof Error ? e.message : e);
    for (const id of ["endpoint", "website", "duplicate", "text"]) emit({ check: failed(id) });
    emit({ facts: { website: s.website, endpointUrl: s.endpointUrl, read: null, duplicates: [], failed: true } });
    if (draft) emit({ draft: null });
    return;
  }
  const { read, duplicates } = check;
  const ok = read?.ok ? read : null;
  const about = (pattern: RegExp) => check.notes.filter((n) => pattern.test(n));
  const siteNotes = about(/\bwebsite\b/i);
  const textNotes = about(/^Their text/);
  const paidNotes = check.notes.filter((n) => !siteNotes.includes(n) && !textNotes.includes(n));

  const lines = ok
    ? [
        `${ok.method} ${ok.url}`,
        `${ok.priceUsd === null ? "Price not in dollars" : `${formatUsd(ok.priceUsd)} a call`}, on ${ok.networks.map(networkLabel).join(", ") || "no chain it names"}`,
        `Paid to ${ok.payTo ?? "nobody it names"}`,
      ]
    : undefined;
  emit({
    check: !read
      ? { id: "endpoint", state: "info", text: "None, so it would be listed with a description and links only." }
      : !read.ok
        ? { id: "endpoint", state: "fail", text: read.error }
        : { id: "endpoint", state: paidNotes.length ? "look" : "pass", text: paidNotes[0] ?? "It asks for payment, as it should.", lines: [...paidNotes.slice(1), ...lines!] },
  });
  emit({ check: siteNotes.length ? { id: "website", state: "look", text: siteNotes.join(" ") } : { id: "website", state: "pass", text: "It opens." } });
  const certain = duplicates.filter((d) => d.certain);
  emit({
    check: certain.length
      ? { id: "duplicate", state: "look", text: `It may be ${certain[0].name}, which is listed already.`, lines: certain.map((d) => `/projects/${d.slug}: ${d.why}`) }
      : duplicates.length
        ? { id: "duplicate", state: "info", text: "Possibly related to a listing.", lines: duplicates.map((d) => `/projects/${d.slug}: ${d.why}`) }
        : { id: "duplicate", state: "pass", text: "Nothing listed looks like it." },
  });
  emit({ check: textNotes.length ? { id: "text", state: "look", text: textNotes.join(" ") } : { id: "text", state: "pass", text: "No price in it that the paid address contradicts." } });
  emit({
    facts: {
      website: check.website,
      endpointUrl: check.endpointUrl,
      read: ok && { url: ok.url, method: ok.method, price: formatUsd(ok.priceUsd), chains: ok.networks.map(networkLabel).join(", "), payTo: ok.payTo },
      duplicates: duplicates.map((d) => ({ slug: d.slug, name: d.name, why: d.why, hidden: d.hidden, certain: d.certain, gateway: d.source === "gateway" })),
    },
  });

  if (!draft) return;
  const { name, description, category, github, twitter } = s;
  emit({ draft: await submissionDraft(draftInput({ name, description, category, website: check.website, github, twitter }, ok)).catch(() => null) });
}

// ---------- a payout request ----------

/** What the chain says about a Safe a creator asks to be paid at. */
export async function payoutChecks(r: { owner: string; payTo: string }, emit: Emit) {
  const safe = safeInfo(r.payTo).catch(() => undefined);
  await Promise.all([
    step(emit, "safe", async () => {
      const s = await safe;
      if (s === undefined) return { id: "safe", state: "look", text: "Couldn't read the chain. Check the Safe before approving." };
      if (s === null) return { id: "safe", state: "fail", text: "This address isn't a Safe on Robinhood Chain." };
      const text = `Safe ${s.version}, ${s.threshold} of ${s.owners.length} signers.`;
      return s.threshold < 2
        ? { id: "safe", state: "look", text: `${text} Only one signature moves the money, so it isn't a real multisig.`, lines: s.owners }
        : { id: "safe", state: "pass", text, lines: s.owners };
    }),
    step(emit, "signer", async () => {
      const s = await safe;
      if (!s) return { id: "signer", state: "info", text: "Can't be told without reading the Safe." };
      return s.owners.includes(r.owner.toLowerCase())
        ? { id: "signer", state: "pass", text: "The sign-in wallet is one of the signers." }
        : { id: "signer", state: "look", text: "The sign-in wallet isn't one of the signers. Confirm with the creator that the Safe is theirs." };
    }),
    step(emit, "holds", async () => {
      const status = await verifiedStatus(r.payTo);
      if (status.verified) return { id: "holds", state: "pass", text: "The Safe holds enough." };
      if (status.balance === null || status.required === null) return { id: "holds", state: "look", text: "Couldn't read what the Safe holds or what it needs." };
      return { id: "holds", state: "look", text: `The Safe holds ${status.balance} $AUTONOMO and needs ${status.required}, so these APIs would lose Verified.` };
    }),
  ]);
}
