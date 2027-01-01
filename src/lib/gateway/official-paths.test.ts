// Which paths an official API's gateway forwards, and that the list matches every place a path is shown or called.
// Run: npx tsx --conditions=react-server --test src/lib/gateway/official-paths.test.ts

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { GATEWAY_USAGE } from "@/lib/agent/playground";
import { BAZAAR_LISTINGS } from "@/lib/gateway/bazaar";
import { OFFICIAL_PATHS, officialPathAllowed, officialPathsText, oneFieldPath, pathMatches } from "@/lib/gateway/official-paths";
import { RETIRED_SLUGS } from "@/lib/gateway/retired";
import { OFFICIAL_ROUTES } from "@/lib/router/router-apis";

const TOOLS = "https://tools.autonomo.fun/v1";
const TOKEN = "0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96";
const HASH = "0x01295eba2c428270708417f658d9a4a2f0fb08bfecd1d1229e0b0752c7bfd612";
const official = (slug: string) => ({ slug, upstreamUrl: TOOLS });
const sample = (path: string) => path.replace(/<[^>]+>|\{[^}]+\}|:\w+/g, (m) => (/hash/i.test(m) ? HASH : TOKEN));

test("each official API serves its own paths, and another API's path is refused", () => {
  assert.ok(officialPathAllowed(official("token-report"), `/report/${TOKEN}`));
  assert.ok(!officialPathAllowed(official("gas-now"), `/report/${TOKEN}`));
  assert.ok(!officialPathAllowed(official("token-lookup"), `/holders/${TOKEN}`));
  assert.ok(!officialPathAllowed(official("token-risk"), "/swap/quote"));
  assert.ok(officialPathAllowed(official("gas-now"), "/gas"));
  assert.ok(officialPathAllowed(official("safe-swap"), "/swap/quote"));
  assert.ok(officialPathAllowed(official("safe-swap"), "/swap/build/eyJ0b2tlbkluIjoiMHg1.J783oInc1moTBqEvSsC7hv_pvJjA"));
  assert.ok(officialPathAllowed(official("token-lookup"), "/price/$autonomo"));
});

test("a form with one field gets a path it can fill in, and none for an API that needs more", () => {
  assert.deepEqual(oneFieldPath("token-report"), { path: "/report/:token", needs: "token" });
  assert.deepEqual(oneFieldPath("stock-company"), { path: "/company/:token", needs: "token" }, "the one without a field needs a query");
  assert.deepEqual(oneFieldPath("gas-now"), { path: "/gas", needs: null });
  for (const slug of ["sell-check", "trade-check", "safe-swap", "token-compare", "public-data", "page-reader", "no-such-api"]) assert.equal(oneFieldPath(slug), null, slug);
});

test("a path that only looks like its own is refused: extra or missing segments, encoded or dot segments", () => {
  const g = official("token-report");
  for (const path of ["/report", "/report/", `/report/${TOKEN}/`, `/report/${TOKEN}/holders`, "/report/..", "/report/.", `/report/x%2F..%2Fholders%2F${TOKEN}`, "//report/0x1", "/REPORT/0x1"]) {
    assert.ok(!officialPathAllowed(g, path), path);
  }
  // The bare address still shows its price list; nothing behind it can be bought.
  assert.ok(officialPathAllowed(official("gas-now"), "/"));
  assert.ok(officialPathAllowed({ slug: "new-official-api", upstreamUrl: TOOLS }, "/"));
  assert.ok(!officialPathAllowed(official("gas-now"), "/gasx"));
  assert.ok(!officialPathAllowed(official("gas-now"), "/gas/now"));
  assert.ok(!pathMatches("/price/:token", `/price/${"a".repeat(513)}`));
});

test("an official API missing from the list serves nothing on the shared upstream, and anything on its own", () => {
  assert.ok(!officialPathAllowed({ slug: "new-official-api", upstreamUrl: TOOLS }, `/report/${TOKEN}`));
  // An address that doesn't parse can't be the shared upstream; forward() refuses it anyway.
  assert.ok(officialPathAllowed({ slug: "new-official-api", upstreamUrl: "not a url" }, "/anything"));
  assert.ok(!officialPathAllowed({ slug: "new-official-api", upstreamUrl: "https://TOOLS.autonomo.fun/v2" }, "/anything"));
  assert.ok(officialPathAllowed({ slug: "new-official-api", upstreamUrl: "https://api.example.com/v1" }, "/anything"));
  assert.equal(officialPathsText("token-report"), "/report/<token>");
  assert.equal(officialPathsText("safe-swap"), "/swap/quote, /swap/build, /swap/build/<quote>");
});

test("every official API listed on the Bazaar, and the retired ones, has its paths", () => {
  for (const slug of [...Object.keys(BAZAAR_LISTINGS), ...RETIRED_SLUGS]) assert.ok(OFFICIAL_PATHS[slug]?.length, slug);
});

test("every route of the tools API is some official API's path, so none is left unsold or sold twice", () => {
  const { rewrites } = JSON.parse(readFileSync("official-apis/tools/vercel.json", "utf8")) as { rewrites: { source: string }[] };
  const sources = rewrites.map((r) => r.source.replace(/^\/v1/, "")).filter((s) => s !== "/health");
  for (const source of sources) {
    const owners = Object.entries(OFFICIAL_PATHS).filter(([slug, list]) => !RETIRED_SLUGS.includes(slug) && list.includes(source));
    assert.equal(owners.length, 1, `${source}: ${owners.map(([s]) => s).join(", ") || "no API"}`);
  }
  for (const [slug, list] of Object.entries(OFFICIAL_PATHS)) for (const p of list) assert.ok(sources.includes(p), `${slug} ${p} isn't a tools route`);
});

test("the paths the Playground shows, the Router calls and the Bazaar lists all pass", () => {
  for (const [slug, usage] of Object.entries(GATEWAY_USAGE)) {
    if (!OFFICIAL_PATHS[slug]) continue; // creator APIs
    const path = sample(usage.split(" (")[0].split("?")[0]);
    assert.ok(officialPathAllowed(official(slug), path), `Playground ${slug}: ${path}`);
  }
  for (const [slug, route] of Object.entries(OFFICIAL_ROUTES)) {
    const path = sample(route.path.split("?")[0]);
    assert.ok(officialPathAllowed(official(slug), path), `Router ${slug}: ${path}`);
  }
  for (const [slug, listing] of Object.entries(BAZAAR_LISTINGS)) {
    const path = sample(listing.routeTemplate.slice(`/x/${slug}`.length));
    assert.ok(officialPathAllowed(official(slug), path), `Bazaar ${slug}: ${path}`);
  }
});
