import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HEAVY_PAGES, isHeavy } from "./heavy-pages";

test("the heavy pages and what is under them, whatever follows the address", () => {
  for (const href of ["/dashboard", "/dashboard#bond", "/dashboard/bulk", "/connect", "/connect/apps", "/connect?client_id=x", "/mcp/allowance", "/arena"]) assert.equal(isHeavy(href), true, href);
  for (const href of ["/", "/docs/mcp-hosted", "/projects", "/arenas", "/connected", "/docs/agents#connect", "https://example.com/dashboard"]) assert.equal(isHeavy(href), false, href);
});

test("no plain link leads to a heavy page from outside it: one is enough to load its scripts for every visitor", () => {
  const src = join(process.cwd(), "src");
  // Pages where the visitor already has those scripts, or that visitors don't see.
  const inside = ["app/dashboard/", "app/dashboard-start/", "app/connect/", "app/mcp/allowance/", "app/arena/", "app/admin/"];
  const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith(".tsx") && !inside.some((d) => f.startsWith(d)));
  assert.ok(files.length > 100, `only ${files.length} files read`);
  const plain: string[] = [];
  for (const f of files) {
    const text = readFileSync(join(src, f), "utf8");
    for (const m of text.matchAll(/<Link\b[^>]*?\bhref=(?:"([^"]*)"|\{\s*["'`]([^"'`]*)|\{\s*(ALLOWANCE_PAGE)\b)/g)) {
      const href = m[3] ? "/mcp/allowance" : (m[1] ?? m[2]);
      if (isHeavy(href)) plain.push(`${f}: ${href}`);
    }
    // A list of links drawn with one <Link href={x.href}> can't be read here: a file that names a heavy page needs PageLink.
    const names = HEAVY_PAGES.some((p) => text.includes(`href: "${p}`));
    if (names && /<Link\b[^>]*?\bhref=\{(?!["'`])/.test(text)) plain.push(`${f}: a list of links`);
  }
  assert.deepEqual(plain, [], "use PageLink (src/components/page-link.tsx) for these");
});
