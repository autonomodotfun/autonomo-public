import "server-only";
import { and, eq, ne, or, sql, type SQL } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { checkUpstream } from "@/lib/gateway/gateway";
import { isTestnet } from "@/lib/payments/networks";
import { readEndpoint, type EndpointRead, type ReadResult } from "./attach-endpoint";

// What can be established about a directory submission before it's published: what its paid address asks for, whether
// it's listed already, and whether its website is a page. Everything here comes from the network or the database.
// The listing text is drafted separately (submission-draft.ts) and decides none of it.

type Submission = Pick<typeof schema.submissions.$inferSelect, "name" | "description" | "website" | "github" | "endpointUrl" | "reviewNote">;

/** A listing this submission may already be. `certain` ones have to be confirmed before a second listing is made. */
export type Duplicate = { slug: string; name: string; source: string; hidden: boolean; certain: boolean; why: string };

export type SubmissionCheck = {
  /** What the paid address answered. Null when the submission has none. */
  read: ReadResult | null;
  /** The address to probe, which differs from the submitted one when that began with http://. */
  endpointUrl: string | null;
  /** The website to list, which is the submitted one unless that isn't a page. */
  website: string;
  duplicates: Duplicate[];
  /** What the reviewer should know, in plain words. */
  notes: string[];
};

export type CheckDeps = {
  read: (url: string, method?: string) => Promise<ReadResult>;
  /** Whether an origin is a public https address. */
  safe: (origin: string) => Promise<{ ok: boolean; error?: string }>;
  fetch: typeof fetch;
};
const defaultDeps = (): CheckDeps => ({ read: readEndpoint, safe: checkUpstream, fetch });

// Answers that can mean "not with GET": the paid call is then tried as a POST with no body.
const TRY_POST = new Set([400, 404, 405, 415, 422, 501]);
const SITE_TIMEOUT_MS = 8_000;

// Sites many projects share, so a listing with the same site isn't the same project.
const SHARED_SITE = /(^|\.)(github\.com|gitlab\.com|npmjs\.com|x\.com|twitter\.com|t\.me|telegram\.me|discord\.(gg|com)|medium\.com|notion\.(so|site)|google\.com|linktr\.ee|huggingface\.co|base\.org|autonomo\.fun)$/;

const bareHost = (host: string) => host.toLowerCase().replace(/^www\./, "");

function parse(raw: string | null | undefined): URL | null {
  try {
    return raw ? new URL(raw.trim()) : null;
  } catch {
    return null;
  }
}

/** The address with https, as the directory only lists https ones. */
function secure(raw: string): string {
  return raw.trim().replace(/^http:\/\//i, "https://");
}

/** Reads a submitted paid address without paying: GET, then POST if it doesn't take GET or its 402 asks for POST. */
export async function readSubmitted(raw: string, deps: CheckDeps = defaultDeps()): Promise<ReadResult> {
  const url = parse(secure(raw));
  if (!url) return { ok: false, error: "The paid address isn't a valid URL." };
  // Anyone can submit an address, so its name is looked up first and nothing on a private network is called.
  const safe = await deps.safe(url.origin);
  if (!safe.ok) return { ok: false, error: safe.error ?? "That address can't be reached." };

  const get = await deps.read(url.toString(), "GET");
  const wantsPost = get.ok ? get.declared === "POST" : get.status !== undefined && TRY_POST.has(get.status);
  if (!wantsPost) return get;
  const post = await deps.read(url.toString(), "POST");
  return post.ok ? post : get;
}

/** The website to list: the submitted one, or their GitHub when the submitted one is an API's raw answer. */
export async function checkWebsite(raw: string, github: string | null, deps: CheckDeps = defaultDeps()): Promise<{ website: string; note?: string }> {
  const website = secure(raw);
  const url = parse(website);
  if (!url) return { website, note: "The website isn't a valid URL." };
  const safe = await deps.safe(url.origin);
  if (!safe.ok) return { website, note: `The website can't be opened: ${safe.error ?? "no answer"}` };
  let res: Response;
  try {
    res = await deps.fetch(url, { redirect: "manual", cache: "no-store", headers: { accept: "text/html" }, signal: AbortSignal.timeout(SITE_TIMEOUT_MS) });
    await res.body?.cancel().catch(() => {});
  } catch {
    return { website, note: "The website didn't answer." };
  }
  if (res.status === 404 || res.status === 410 || res.status >= 500) return { website, note: `The website answers ${res.status}.` };
  if (/\bjson\b/i.test(res.headers.get("content-type") ?? "")) {
    const repo = parse(github && secure(github));
    return repo
      ? { website: repo.toString(), note: "Their website answers raw JSON instead of a page, so their GitHub is used as the website." }
      : { website, note: "Their website answers raw JSON instead of a page, and they gave no GitHub." };
  }
  return { website };
}

/** The listing an edit request from its page asks to change. */
export function editRequestSlug(reviewNote: string | null): string | null {
  return reviewNote?.match(/^Edit request for \/projects\/([a-z0-9-]+)$/)?.[1] ?? null;
}

/** Listings this submission may already be, the surest first. */
export async function findDuplicates(sub: Submission, read: EndpointRead | null): Promise<Duplicate[]> {
  const db = await getDb();
  const { projects, endpoints } = schema;
  const found = new Map<string, Duplicate>();
  const add = (rows: { slug: string; name: string; source: string; status: string }[], why: string, certain: boolean) => {
    for (const r of rows) {
      if (!found.has(r.slug)) found.set(r.slug, { slug: r.slug, name: r.name, source: r.source, hidden: r.status === "hidden", certain, why });
    }
  };
  const columns = { slug: projects.slug, name: projects.name, source: projects.source, status: projects.status };
  const listings = (where: SQL | undefined) => db.select(columns).from(projects).where(where).limit(5);
  const byEndpoint = (where: SQL | undefined) =>
    db.selectDistinct(columns).from(endpoints).innerJoin(projects, eq(projects.id, endpoints.projectId)).where(where).limit(5);

  const asked = editRequestSlug(sub.reviewNote);
  const paid = parse(sub.endpointUrl && secure(sub.endpointUrl));
  const paidHost = read?.row.host ?? paid?.hostname.toLowerCase();
  const site = parse(secure(sub.website));
  const siteHost = site ? bareHost(site.hostname) : null;
  const shared = siteHost !== null && SHARED_SITE.test(siteHost);

  if (asked) add(await listings(eq(projects.slug, asked)), "They asked to change this listing", true);
  if (read) add(await byEndpoint(and(eq(endpoints.url, read.url), eq(endpoints.method, read.method))), "Already has this paid address", true);
  if (paidHost) {
    add(
      [
        ...(await listings(eq(projects.host, paidHost))),
        ...(await byEndpoint(eq(sql`lower(split_part(${endpoints.url}, '/', 3))`, paidHost))),
      ],
      `Already has paid addresses on ${paidHost}`,
      true,
    );
  }
  if (siteHost && !shared) {
    add(
      await listings(or(eq(projects.host, siteHost), eq(sql`regexp_replace(lower(split_part(${projects.website}, '/', 3)), '^www\\.', '')`, siteHost))),
      `Already listed with the website ${siteHost}`,
      true,
    );
  }
  add(await listings(eq(sql`lower(${projects.name})`, sub.name.trim().toLowerCase())), "Has the same name", true);
  if (site && shared) {
    const same = site.toString().replace(/\/$/, "").toLowerCase();
    add(await listings(and(eq(sql`lower(rtrim(${projects.website}, '/'))`, same), ne(projects.source, "gateway"))), "Has the same website, which can also mean another API by the same people", false);
  }
  return [...found.values()].sort((a, b) => Number(b.certain) - Number(a.certain)).slice(0, 6);
}

/** Dollar amounts a text states: $0.005, 0.005 USDC, 5 cents. */
export function pricesIn(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/\$\s?(\d[\d,]*(?:\.\d+)?|\.\d+)|(\d[\d,]*(?:\.\d+)?|\.\d+)\s?(usdc|usdg|usdt|usd|dollars?|cents?|¢)/gi)) {
    const n = Number((m[1] ?? m[2]).replace(/,/g, ""));
    if (Number.isFinite(n)) out.push(/^(cents?|¢)$/i.test(m[3] ?? "") ? n / 100 : n);
  }
  return out;
}

/** Whether a text gives a price other than the endpoint's. */
export function wrongPrices(text: string, priceUsd: string | null): number[] {
  const live = priceUsd === null ? null : Number(priceUsd);
  return pricesIn(text).filter((p) => live === null || Math.abs(p - live) > 1e-9);
}

/** Everything the reviewer needs to know about one submission. Nothing is paid and nothing is saved. */
export async function checkSubmission(sub: Submission, deps: CheckDeps = defaultDeps()): Promise<SubmissionCheck> {
  const [read, site] = await Promise.all([sub.endpointUrl ? readSubmitted(sub.endpointUrl, deps) : null, checkWebsite(sub.website, sub.github, deps)]);
  const duplicates = await findDuplicates({ ...sub, website: site.website }, read?.ok ? read : null);
  const notes: string[] = [];
  if (site.note) notes.push(site.note);
  if (read?.ok) {
    const wrong = wrongPrices(sub.description, read.priceUsd);
    if (wrong.length && read.priceUsd !== null) {
      notes.push(`Their text mentions ${[...new Set(wrong)].map((p) => `$${p}`).join(", ")}; the paid address asks $${Number(read.priceUsd)}.`);
    }
    if (read.priceUsd === null) notes.push("The price isn't in a token we can show in dollars.");
    if (read.networks.length && read.networks.every(isTestnet)) notes.push("It only takes payment on a test network.");
  }
  return { read, endpointUrl: sub.endpointUrl ? secure(sub.endpointUrl) : null, website: site.website, duplicates, notes };
}
