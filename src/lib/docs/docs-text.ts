// The docs as plain text, for the docs search page and the agent that answers questions there.
//
// The guides are React pages, so their words only exist once a page is rendered. corpus.ts fetches each rendered
// page and this file turns its <article> into sections of text: the page's own intro, then one per <Section> (which
// always carries an id, see src/app/docs/ui.tsx). Nothing here reads the network, so it can be tested on saved HTML.

export type DocsSection = {
  /** The page, plus "#id" for a section. A link to it lands on that section. */
  href: string;
  /** The page's title, as its <h1> shows it. */
  page: string;
  /** The section's title, or null for the text above the first section. */
  title: string | null;
  text: string;
};

export type DocsPage = { href: string; title: string; group: string | null; sections: DocsSection[] };

export type SearchHit = { href: string; page: string; title: string | null; snippet: string };

export type DocsSource = { href: string; label: string };

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", rarr: "→", larr: "←", mdash: "—", ndash: "–", middot: "·", times: "×" };

function decode(text: string) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

const stripTags = (html: string) => html.replace(/<[^>]*>/g, "");

/**
 * Rendered HTML as readable text. Code blocks keep their lines inside ``` fences, inline code keeps its backticks,
 * links keep where they point when that isn't their own text, and copy buttons, icons and scripts are dropped.
 */
export function htmlToText(html: string): string {
  const blocks: string[] = [];
  let s = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|svg|button|template|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    // Live numbers (`data-live`, such as the directory's counts) would change the text, and so throw away the cached
    // copy the docs agent reads, every time they move. A marked element must not hold another of its own tag.
    .replace(/<([a-z][a-z0-9]*)\b[^>]*\bdata-live\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    // A code block's language sits in the bar above it (`Code` in src/app/docs/ui.tsx); it goes on the fence instead.
    .replace(/<span\b[^>]*>([\w.+#-]{1,20})<\/span>\s*<\/div>\s*<pre\b/gi, '</div><pre data-lang="$1"')
    // Code blocks are set aside first, so the rules below can't touch their lines and spaces.
    .replace(/<pre\b([^>]*)>([\s\S]*?)<\/pre>/gi, (_, attrs: string, inner: string) => {
      const lang = attrs.match(/data-lang="([^"]*)"/)?.[1] ?? "";
      blocks.push(lang + "\n" + decode(stripTags(inner)).replace(/\n+$/, ""));
      return `\n\u0000${blocks.length - 1}\u0000\n`;
    })
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner: string) => "`" + stripTags(inner) + "`")
    .replace(/<a\b[^>]*?href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href: string, inner: string) => {
      const label = stripTags(inner).trim();
      const to = decode(href);
      return !label || to === label || to.startsWith("#") ? label : `${label} (${to})`;
    })
    .replace(/<\/td>\s*<td\b[^>]*>/gi, " — ")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<(br|hr)\b[^>]*>/gi, "\n")
    .replace(/<\/?(p|div|section|article|h[1-6]|ul|ol|tr|table|tbody|thead|dl|dt|dd|figure|figcaption|blockquote)\b[^>]*>/gi, "\n");
  s = decode(stripTags(s))
    .split("\n")
    .map((line) => line.replace(/[ \t ]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return s.replace(/\u0000(\d+)\u0000/g, (_, i: string) => "```" + blocks[Number(i)] + "\n```");
}

/**
 * One rendered docs page as sections of text, or null when the HTML has no guide in it. The label above the title
 * (the menu group) is left out: `group` carries it. The page is its <article> (the API reference at /api-docs has one
 * too): the site's <main> won't do, since a streamed page leaves only its loading state there.
 */
export function parseDocsPage(html: string, href: string, group: string | null = null): DocsPage | null {
  const article = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1];
  if (!article) return null;
  const h1 = article.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  if (!h1 || h1.index === undefined) return null;
  const title = htmlToText(h1[1]);
  const body = article.slice(h1.index + h1[0].length);

  // A guide's sections are siblings, so the body splits at each <section id="…">. A section without an id (a card
  // on the docs home) stays part of the text around it.
  const parts = body.split(/(?=<section\b[^>]*\bid=")/i);
  const sections: DocsSection[] = [];
  const intro = htmlToText(parts[0]);
  if (intro) sections.push({ href, page: title, title: null, text: intro });
  for (const part of parts.slice(1)) {
    const id = decode(part.match(/^<section\b[^>]*\bid="([^"]*)"/i)?.[1] ?? "");
    const h2 = part.match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/i);
    const sectionTitle = h2 ? htmlToText(h2[1]) : null;
    const text = htmlToText(h2 && h2.index !== undefined ? part.slice(h2.index + h2[0].length) : part);
    if (!text && !sectionTitle) continue;
    sections.push({ href: id ? `${href}#${id}` : href, page: title, title: sectionTitle, text });
  }
  return { href, title, group, sections };
}

/**
 * Every page as one text, for the model to read. It must come out the same for the same docs, byte for byte, or the
 * cached copy the model already read is thrown away: so no dates or counts, and the pages stay in menu order.
 */
export function docsForModel(pages: DocsPage[]): string {
  return pages
    .map((p) => {
      const sections = p.sections.map((s) => (s.title ? `## ${s.title} (${s.href})\n${s.text}` : s.text));
      return `<page href="${p.href}" title="${p.title}"${p.group ? ` group="${p.group}"` : ""}>\n# ${p.title}\n${sections.join("\n\n")}\n</page>`;
    })
    .join("\n\n");
}

// Words that would match almost every section.
const STOP = new Set("a an and are as at be by can do does for from how i in is it my of on or the to what when where which who why with you your".split(" "));

/** The words of a search, lowercased, without the ones every section has. */
export function searchTerms(query: string): string[] {
  const words = query.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}._-]*/gu) ?? [];
  return [...new Set(words.filter((w) => w.length > 1 && !STOP.has(w)))].slice(0, 8);
}

const count = (haystack: string, needle: string) => {
  let n = 0;
  for (let i = haystack.indexOf(needle); i >= 0 && n < 5; i = haystack.indexOf(needle, i + needle.length)) n++;
  return n;
};

/** A short piece of a section around the first word of the search it contains. */
function snippetOf(text: string, terms: string[], size = 180) {
  const flat = text.replace(/```\n?/g, "").replace(/\s+/g, " ").trim();
  const lower = flat.toLowerCase();
  const at = Math.min(...terms.map((t) => lower.indexOf(t)).filter((i) => i >= 0), Infinity);
  if (!Number.isFinite(at) || at < size / 3) return flat.length > size ? flat.slice(0, size).trimEnd() + "…" : flat;
  const start = flat.lastIndexOf(" ", at - size / 3) + 1;
  const piece = flat.slice(start, start + size).trimEnd();
  return "…" + piece + (start + size < flat.length ? "…" : "");
}

/**
 * The sections that best match a search, best first. A section that has more of the words ranks above one that has
 * one word many times, and a word in a title counts more than one in the text.
 */
export function searchDocs(pages: DocsPage[], query: string, limit = 8): SearchHit[] {
  const terms = searchTerms(query);
  if (!terms.length) return [];
  const scored = pages.flatMap((p) =>
    p.sections.map((s) => {
      const title = (s.title ?? "").toLowerCase();
      const page = s.page.toLowerCase();
      const text = s.text.toLowerCase();
      let score = 0;
      let matched = 0;
      for (const t of terms) {
        const inText = count(text, t);
        const hit = (title.includes(t) ? 6 : 0) + (page.includes(t) ? 3 : 0) + inText;
        if (hit) matched++;
        score += hit;
      }
      return { s, score: score + matched * matched * 4, matched };
    }),
  );
  return scored
    .filter((x) => x.matched > 0)
    .sort((a, b) => b.matched - a.matched || b.score - a.score)
    .slice(0, limit)
    .map(({ s }) => ({ href: s.href, page: s.page, title: s.title, snippet: snippetOf(s.text, terms) }));
}

/**
 * The docs an answer links to, as "Page › Section" labels, in the order the answer gives them. Links to anything
 * that isn't a page or section of the docs are left out, so a made-up link never shows as a source.
 */
export function docsSources(answer: string, pages: DocsPage[], limit = 6): DocsSource[] {
  const known = new Map<string, string>();
  for (const p of pages) {
    known.set(p.href, p.title);
    for (const s of p.sections) if (s.title) known.set(s.href, `${p.title} › ${s.title}`);
  }
  const found: DocsSource[] = [];
  for (const m of answer.matchAll(/\]\((\/[^)\s]*)\)/g)) {
    const href = m[1];
    const label = known.get(href);
    if (label && !found.some((f) => f.href === href)) found.push({ href, label });
    if (found.length >= limit) break;
  }
  return found;
}
