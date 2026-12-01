import "server-only";
import { NAV } from "@/app/docs/nav";
import { parseDocsPage, type DocsPage } from "@/lib/docs/docs-text";

// The docs as text (docs-text.ts), read from the site's own rendered pages: the docs home and every page in the
// menu (the guides, and the API reference at /api-docs), in menu order. A server instance keeps its copy for an hour, so a deploy reaches the docs search within the
// hour. When a page can't be read, the rest are still used and the copy is tried again after a minute.
//
// Env:
//   NEXT_PUBLIC_SITE_URL   Where the pages are read from (default https://autonomo.fun).

const KEEP_MS = 60 * 60_000;
const RETRY_MS = 60_000;
const PAGE_TIMEOUT_MS = 15_000;
// A few at a time: a dev server compiles each page on its first visit.
const AT_ONCE = 6;

/** The pages to read: the docs home, then each guide once, in the order the menu lists them. */
export function docsPagePaths(): { href: string; group: string | null }[] {
  const seen = new Set<string>(["/docs"]);
  const paths: { href: string; group: string | null }[] = [{ href: "/docs", group: null }];
  for (const g of NAV) {
    for (const item of g.items) {
      const href = item.href.split("#")[0];
      if (seen.has(href)) continue;
      seen.add(href);
      paths.push({ href, group: g.title });
    }
  }
  return paths;
}

const siteUrl = () => (process.env.NEXT_PUBLIC_SITE_URL || "https://autonomo.fun").replace(/\/$/, "");

async function readPage(href: string, group: string | null): Promise<DocsPage | null> {
  try {
    const res = await fetch(siteUrl() + href, {
      cache: "no-store",
      headers: { "user-agent": "autonomo-docs-search" },
      signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const page = parseDocsPage(await res.text(), href, group);
    if (!page) throw new Error("no guide in the page");
    return page;
  } catch (e) {
    console.error(`docs search couldn't read ${href}:`, e instanceof Error ? e.message : e);
    return null;
  }
}

let kept: { pages: DocsPage[]; until: number } | null = null;
let reading: Promise<DocsPage[]> | null = null;

async function readAll(): Promise<DocsPage[]> {
  const paths = docsPagePaths();
  const pages: (DocsPage | null)[] = new Array(paths.length).fill(null);
  let next = 0;
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      while (next < paths.length) {
        const i = next++;
        pages[i] = await readPage(paths[i].href, paths[i].group);
      }
    }),
  );
  const found = pages.filter((p): p is DocsPage => p !== null);
  if (!found.length) throw new Error("none of the docs pages could be read");
  kept = { pages: found, until: Date.now() + (found.length === paths.length ? KEEP_MS : RETRY_MS) };
  return found;
}

/** Every docs page as text. Throws only when no page at all could be read. */
export async function loadDocs(): Promise<DocsPage[]> {
  if (kept && kept.until > Date.now()) return kept.pages;
  // Callers at the same moment share one read of the site. If it fails, an older copy is better than none.
  reading ??= readAll()
    .catch((e) => {
      if (kept) return kept.pages;
      throw e;
    })
    .finally(() => {
      reading = null;
    });
  return reading;
}
