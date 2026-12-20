// An official API's page: its answer in plain words and how to call it. Run: npx tsx --test src/lib/directory/api-page.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { TOKEN } from "@/lib/constants";
import { GATEWAY_USAGE } from "@/lib/agent/playground";
import { callWays, examplePath, plainWords } from "@/lib/directory/api-page";

test("a usage path is filled with example values and loses its optional parts", () => {
  assert.equal(examplePath(GATEWAY_USAGE["token-report"]), `/report/${TOKEN.address}`);
  assert.equal(examplePath(GATEWAY_USAGE["page-reader"]), "/page?url=https%3A%2F%2Fexample.com");
  assert.equal(examplePath(GATEWAY_USAGE["stock-token-gap"]), "/gap?symbol=AAPL");
  assert.equal(examplePath(GATEWAY_USAGE["kestrel"]), `/${TOKEN.address}`);
  assert.equal(examplePath("/gas"), "/gas");
});

test("no usage path keeps a placeholder", () => {
  for (const [slug, usage] of Object.entries(GATEWAY_USAGE)) assert.doesNotMatch(examplePath(usage), /[<>]/, slug);
});

test("the Token Report's example is said in plain words, from its own fields", () => {
  const lines = new Map(plainWords("token-report"));
  assert.equal(lines.get("Light"), "Green");
  assert.match(lines.get("Top 10 wallets") ?? "", /^hold \d+(\.\d)?% of the supply$/);
  assert.match(lines.get("Selling") ?? "", /about \$\d/);
  assert.deepEqual(plainWords("no-such-api"), []);
});

test("three ways to call an API, each naming it", () => {
  const ways = callWays({ slug: "token-report", name: "Token Report", usage: GATEWAY_USAGE["token-report"], site: "autonomo.fun" });
  assert.deepEqual(ways.map((w) => w.id), ["claude", "sdk", "http"]);
  assert.match(ways[1].code, /npx autonomo-sdk call --slug token-report --path "\/report\/0x[0-9a-f]{40}" --dry-run/i);
  assert.match(ways[2].code, /curl -i "https:\/\/autonomo\.fun\/x\/token-report\/report\/0x/);
  // An API with an SDK shortcut uses it.
  assert.match(callWays({ slug: "token-risk", name: "Risk Checker", usage: GATEWAY_USAGE["token-risk"], site: "autonomo.fun" })[1].code, /npx autonomo-sdk risk 0x/);
});
