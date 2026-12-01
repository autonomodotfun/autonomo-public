// The docs as text, for the docs search page and its agent.
// Run: npx tsx --conditions=react-server --test src/lib/docs/docs-text.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { docsForModel, docsSources, htmlToText, parseDocsPage, searchDocs, searchTerms, type DocsPage } from "./docs-text";

// The shape a guide renders to (Page, Section and Code in src/app/docs/ui.tsx), cut down.
const GUIDE = `<html><body><nav>Docs home Quickstart</nav><div hidden id="S:0"><article class="min-w-0 max-w-3xl">
<p class="font-mono">Start</p><h1 class="heading">Your first <!-- -->paid call</h1>
<div class="docs-body"><p>Three steps, with the <a href="/docs/cli">CLI</a>. Costs &lt;1&#162; &amp; more.</p>
<section id="try" class="pt-10"><h2 class="heading">1. Try it free</h2><p>Run <code>npx autonomo-sdk find</code>:</p>
<div class="relative"><div class="flex"><span class="font-mono text-xs text-faint">bash</span><button>Copy code</button></div>
<pre class="p-4"><code>npx autonomo-sdk find &quot;wallet&quot;
npx autonomo-sdk risk 0x86b5 --dry-run
</code></pre></div></section>
<section id="limits"><h2>Limits</h2><p>Two limits: one call and one <a href="https://example.com/day">UTC day</a>.</p>
<ul><li>0.5 a call</li><li>5 a day</li></ul><p data-live="true">It tracks 1.2K projects.</p></section>
</div></article></div><footer>Footer</footer></body></html>`;

test("rendered HTML becomes text: code keeps its lines and language, links keep where they go, buttons and live numbers go", () => {
  const page = parseDocsPage(GUIDE, "/docs/quickstart", "Start");
  assert.ok(page);
  assert.equal(page.title, "Your first paid call");
  assert.equal(page.group, "Start");
  assert.deepEqual(
    page.sections.map((s) => [s.href, s.title]),
    [
      ["/docs/quickstart", null],
      ["/docs/quickstart#try", "1. Try it free"],
      ["/docs/quickstart#limits", "Limits"],
    ],
  );
  assert.equal(page.sections[0].text, "Three steps, with the CLI (/docs/cli). Costs <1¢ & more.");
  assert.equal(page.sections[1].text, 'Run `npx autonomo-sdk find`:\n\n```bash\nnpx autonomo-sdk find "wallet"\nnpx autonomo-sdk risk 0x86b5 --dry-run\n```');
  assert.equal(page.sections[2].text, "Two limits: one call and one UTC day (https://example.com/day).\n\n- 0.5 a call\n- 5 a day");
  for (const s of page.sections) assert.doesNotMatch(s.text, /Copy code|Start|Footer|1\.2K/);
});

test("HTML without a guide in it isn't a page", () => {
  assert.equal(parseDocsPage("<html><body><h1>404</h1></body></html>", "/docs/x"), null);
  // A streamed page leaves only its loading state in <main>, so <main> is never read as the page.
  assert.equal(parseDocsPage('<main><div role="status"><h1>Loading…</h1></div></main><div hidden id="S:0"><h1>API</h1></div>', "/api-docs"), null);
  // Sections without an id (the API reference's endpoints) stay in the text around them.
  const reference = parseDocsPage('<article><h1>API</h1><p>Read-only JSON.</p><section><h2>GET /api/v1/projects</h2></section></article>', "/api-docs");
  assert.deepEqual(reference?.sections, [{ href: "/api-docs", page: "API", title: null, text: "Read-only JSON.\n\nGET /api/v1/projects" }]);
  assert.equal(htmlToText("<p>a</p><p>b</p>"), "a\n\nb", "paragraphs stay apart");
});

const pages: DocsPage[] = [parseDocsPage(GUIDE, "/docs/quickstart", "Start")!, {
  href: "/docs/gloam",
  title: "Pay privately with Gloam",
  group: "Ways to pay",
  sections: [
    { href: "/docs/gloam", page: "Pay privately with Gloam", title: null, text: "Gloam keeps the payment from linking back to your wallet." },
    { href: "/docs/gloam#setup", page: "Pay privately with Gloam", title: "Setup", text: "Install the Gloam MCP server. A wallet pays, and the limits still apply." },
  ],
}];

test("the text for the model is the same every time for the same docs, with each section's link", () => {
  const text = docsForModel(pages);
  assert.equal(text, docsForModel(structuredClone(pages)));
  assert.match(text, /^<page href="\/docs\/quickstart" title="Your first paid call" group="Start">\n# Your first paid call\n/);
  assert.match(text, /## Limits \(\/docs\/quickstart#limits\)\n/);
  assert.match(text, /<page href="\/docs\/gloam"[^>]*>[\s\S]*## Setup \(\/docs\/gloam#setup\)/);
});

test("search ranks sections with more of the words first, and skips words every section has", () => {
  assert.deepEqual(searchTerms("How do I pay privately?"), ["pay", "privately"]);
  assert.deepEqual(searchDocs(pages, "the and"), []);
  const hits = searchDocs(pages, "wallet limits");
  assert.equal(hits[0].href, "/docs/gloam#setup", "has both words");
  assert.equal(hits[1].href, "/docs/quickstart#limits", "has one word, in its title");
  assert.ok(hits.every((h) => h.snippet.length <= 182));
  assert.deepEqual(searchDocs(pages, "nothing-matches-this"), []);
});

test("an answer's sources are the docs links in it that exist, once each, in order", () => {
  const answer = "Use [Gloam](/docs/gloam#setup), see [limits](/docs/quickstart#limits) and [again](/docs/gloam#setup). Not [this](/docs/made-up) or [that](https://evil.example).";
  assert.deepEqual(docsSources(answer, pages), [
    { href: "/docs/gloam#setup", label: "Pay privately with Gloam › Setup" },
    { href: "/docs/quickstart#limits", label: "Your first paid call › Limits" },
  ]);
  assert.deepEqual(docsSources("[Quickstart](/docs/quickstart)", pages), [{ href: "/docs/quickstart", label: "Your first paid call" }]);
  // A page the menu links outside /docs (the API reference) counts too, once it's one of the pages read.
  const withReference = [...pages, { href: "/api-docs", title: "API", group: "Reference", sections: [] }];
  assert.deepEqual(docsSources("See the [API reference](/api-docs) and [home](/).", withReference), [{ href: "/api-docs", label: "API" }]);
});
