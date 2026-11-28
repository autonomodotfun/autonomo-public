// The docs menu's two doors. Every guide sits on one side (agents, creators or reference), and the side menu, the
// previous / next links and the docs home all rely on that.
// Run: npx tsx --conditions=react-server --test src/app/docs/nav.test.ts

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { between } from "./excerpt";
import { NAV, SIDES, group, sideOf } from "./nav";

test("every group of guides is on one of the three sides, and no side is empty", () => {
  const sides = SIDES.map((s) => s.id);
  for (const g of NAV) assert.ok(sides.includes(g.side), `${g.title} is on a side the menu can show`);
  for (const side of sides) assert.ok(NAV.some((g) => g.side === side && g.items.length > 0), `${side} has guides`);
});

test("a guide is listed once, so the page it opens has one side", () => {
  const seen = new Map<string, string>();
  for (const g of NAV) {
    for (const item of g.items) {
      assert.ok(!seen.has(item.href), `${item.href} is in ${seen.get(item.href)} and in ${g.title}`);
      seen.set(item.href, g.title);
    }
  }
  assert.equal(sideOf("/docs/router"), "agents");
  assert.equal(sideOf("/docs/launch"), "creators");
  assert.equal(sideOf("/docs/faq"), "reference");
  assert.equal(sideOf("/docs"), undefined, "the docs home is on no side: the menu opens on agents");
});

test("every guide in the menu is a page that exists", () => {
  for (const item of NAV.flatMap((g) => g.items)) {
    const path = item.href.split("#")[0];
    assert.ok(existsSync(join(process.cwd(), "src", "app", ...path.split("/").filter(Boolean), "page.tsx")), `${item.href} has a page`);
  }
});

test("the groups the docs home is built from are there", () => {
  for (const title of ["Build an agent", "Frameworks", "Launch an API", "Reference"]) assert.ok(group(title).length > 0, `${title} has guides`);
  assert.ok(group("Build an agent").some((i) => i.href === "/docs/agents"), "the agents' door links to the overview");
  assert.ok(group("Launch an API").some((i) => i.href === "/docs/launch") && group("Launch an API").some((i) => i.href === "/docs/self-hosted"));
});

test("a piece of an example is cut by its first and last lines, with the indent taken off", () => {
  const text = ["start();", "for (;;) {", "  if (ok) {", "    done();", "  }", "  more();", "}"].join("\r\n");
  assert.equal(between(text, "  if (ok) {", "  }"), "if (ok) {\n  done();\n}");
  assert.equal(between(text, "for (;;) {", "}"), "for (;;) {\n  if (ok) {\n    done();\n  }\n  more();\n}");
  // A mark that ends in "…" names a line by its start.
  assert.equal(between(text, "  if…", "  mo…"), "if (ok) {\n  done();\n}\nmore();");
  // Whole lines otherwise: a deeper or a missing line is an error, not a quiet wrong cut.
  assert.throws(() => between(text, "if (ok) {", "  }"), /no line is "if \(ok\) \{"/);
  assert.throws(() => between(text, "  if (ok) {", "never"), /no line after/);
});
