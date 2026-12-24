import "server-only";
import { htmlToText } from "@/lib/docs/docs-text";
import { checkUpstream, readCapped } from "@/lib/gateway/gateway";

// Finds what an API says about itself, for "List your API": the page the creator pasted, an OpenAPI file, llms.txt, or
// the docs and front page of its site. Only public https pages, without the creator's key, and only a few of them.

export type DocsText = { url: string; text: string };

const TIMEOUT_MS = 6_000;
const MAX_BYTES = 2_000_000;
const MAX_HOPS = 3;
// Less than this isn't docs: an empty app shell, or an error.
const MIN_CHARS = 120;
const MAX_CHARS = { page: 9_000, all: 24_000 };
// First labels of a host that serve the API itself, so the site is one label up: open-meteo.com for api.open-meteo.com.
const API_LABEL = /^(api|apis|data|gateway|rest|v\d+)$/i;

/** Where an API's docs usually are, best first. */
export function docsPlaces(address: string): string[] {
  const url = new URL(address);
  const labels = url.hostname.split(".");
  const site = labels.length > 2 && API_LABEL.test(labels[0]) ? labels.slice(1).join(".") : null;
  const base = `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  return [
    ...new Set([
      `${base}/openapi.json`,
      `${url.origin}/openapi.json`,
      `${url.origin}/llms.txt`,
      ...(site ? [`https://${site}/llms.txt`, `https://${site}/docs`, `https://docs.${site}`, `https://${site}`] : [`${url.origin}/docs`, url.origin]),
    ]),
  ];
}

type Spec = {
  info?: { title?: unknown; description?: unknown };
  servers?: { url?: unknown }[];
  paths?: Record<string, Record<string, { summary?: unknown; description?: unknown; parameters?: { name?: unknown; in?: unknown; required?: unknown; example?: unknown; schema?: { example?: unknown; default?: unknown } }[] }>>;
};

const line = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** An OpenAPI file as a short text: what the API is, its address, and its GET calls with their parameters. */
export function specText(raw: string, from: string): string | null {
  let spec: Spec;
  try {
    spec = JSON.parse(raw) as Spec;
  } catch {
    return null;
  }
  if (!spec || typeof spec !== "object" || !spec.paths || typeof spec.paths !== "object") return null;
  const out = [line(spec.info?.title, 120), line(spec.info?.description, 1_500)];
  // Without servers, a spec's calls start at the root of the host it came from.
  for (const s of Array.isArray(spec.servers) && spec.servers.length ? spec.servers.slice(0, 3) : [{ url: "/" }]) {
    if (typeof s?.url === "string" && URL.canParse(s.url, from)) out.push(`Address: ${new URL(s.url, from).href}`);
  }
  for (const [path, methods] of Object.entries(spec.paths).slice(0, 40)) {
    const get = methods?.get;
    if (!get) continue;
    const params = (Array.isArray(get.parameters) ? get.parameters : [])
      .slice(0, 12)
      .map((p) => {
        const example = p?.example ?? p?.schema?.example ?? p?.schema?.default;
        const about = [p?.in === "path" ? "in the path" : "", p?.required ? "required" : "", example === undefined ? "" : `for example ${line(String(example), 60)}`].filter(Boolean);
        return `${line(p?.name, 60)}${about.length ? ` (${about.join(", ")})` : ""}`;
      });
    out.push(`GET ${path.slice(0, 200)}: ${line(get.summary, 160) || line(get.description, 160)}${params.length ? ` Parameters: ${params.join("; ")}.` : ""}`);
  }
  return out.filter(Boolean).join("\n");
}

/** One public page as text, or null when it can't be read. Every hop of a redirect is checked like the first address. */
export async function readPage(address: string): Promise<DocsText | null> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let next = address;
  try {
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      const url = new URL(next);
      url.search = url.hash = "";
      const check = await checkUpstream(url.href);
      if (!check.ok) return null;
      const res = await fetch(check.url, {
        headers: { accept: "text/html, application/json, text/plain, text/markdown;q=0.9", "user-agent": "Autonomo-Listing-Reader" },
        redirect: "manual",
        signal,
        cache: "no-store",
      });
      if (res.status >= 300 && res.status < 400) {
        const to = res.headers.get("location");
        if (!to) return null;
        next = new URL(to, check.url).href;
        continue;
      }
      const type = res.headers.get("content-type") ?? "";
      if (!res.ok || !/html|json|text\/(plain|markdown)/i.test(type)) return null;
      const data = await readCapped(res.body, MAX_BYTES);
      if (!data) return null;
      const raw = new TextDecoder().decode(data);
      const text = /json/i.test(type) ? specText(raw, check.url.href) : /html/i.test(type) ? htmlToText(raw) : raw.trim();
      return text && text.length >= MIN_CHARS ? { url: check.url.href, text } : null;
    }
  } catch {
    // Not there, too slow, or not text: the others may still say enough.
  }
  return null;
}

/** What could be read about an API. `pasted` is the page the creator gave, when it was one, and comes first. */
export async function findDocs(address: string, pasted: boolean, read: typeof readPage = readPage): Promise<DocsText[]> {
  const places = [...new Set([...(pasted ? [address] : []), ...docsPlaces(address)])];
  const found = (await Promise.all(places.map((p) => read(p)))).filter((p) => p !== null);
  const seen = new Set<string>();
  const out: DocsText[] = [];
  let room = MAX_CHARS.all;
  for (const page of found) {
    // Many sites answer every address with the same page.
    const start = page.text.slice(0, 400);
    if (seen.has(start) || room <= 0) continue;
    seen.add(start);
    const text = page.text.slice(0, Math.min(MAX_CHARS.page, room));
    room -= text.length;
    out.push({ url: page.url, text });
  }
  return out;
}
