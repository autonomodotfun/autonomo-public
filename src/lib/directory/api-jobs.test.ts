import assert from "node:assert/strict";
import { test } from "node:test";
import examples from "@/lib/gateway/bazaar-examples.json";
import { OFFICIAL_PATHS } from "@/lib/gateway/official-paths";
import { isRetired } from "@/lib/gateway/retired";
import { apiInfo, byJob, exampleOf, JOBS, LISTED, pickFields, reportExample } from "./api-jobs";

// Served, but not listed in the directory, so the homepage doesn't show it.
const UNLISTED = new Set(["ostrapad-offer-finder"]);

test("every official API has a job on the homepage, and an example answer", () => {
  for (const slug of Object.keys(OFFICIAL_PATHS).filter((s) => !isRetired(s) && !UNLISTED.has(s))) {
    const info = apiInfo(slug);
    assert.ok(info, `${slug} has no job in api-jobs.ts`);
    assert.ok(JOBS.some((j) => j.id === info.job));
    if (slug in examples) assert.ok(exampleOf(slug), `${slug} shows no example`);
  }
});

test("every field shown is in the API's own example answer", () => {
  for (const slug of LISTED) {
    if (!apiInfo(slug)!.show) continue;
    assert.ok(slug in examples, slug);
    assert.doesNotThrow(() => exampleOf(slug), slug);
    assert.ok(JSON.stringify(exampleOf(slug), null, 2).split("\n").length <= 22, `${slug} is too long to show`);
  }
});

test("fields are picked in order, inside lists too, and a missing one throws", () => {
  const answer = { a: 1, b: { c: "x", d: 0.123456789 }, list: [{ e: 1, f: 2 }, { e: 3, f: 4 }] };
  assert.deepEqual(pickFields(answer, ["b.d", "a"]), { b: { d: 0.1235 }, a: 1 });
  assert.deepEqual(pickFields(answer, ["list[].e"]), { list: [{ e: 1 }, { e: 3 }] });
  assert.deepEqual(pickFields(answer, ["list[1].e", "list[1].f"]), { list: [{ e: 1, f: 2 }] });
  assert.throws(() => pickFields(answer, ["nope"]));
  assert.throws(() => pickFields(answer, ["b.nope"]));
  assert.throws(() => pickFields(answer, ["a[].e"]));
});

test("APIs go under their job, retired ones nowhere, and unknown ones under More", () => {
  const groups = byJob([{ slug: "gas-now" }, { slug: "token-report" }, { slug: "somebody-new" }, { slug: "token-risk" }, { slug: "token-price" }]);
  assert.deepEqual(
    groups.map((g) => [g.job.id, g.apis.map((a) => a.slug)]),
    [
      ["token", ["token-risk", "token-report"]],
      ["now", ["gas-now"]],
      ["more", ["somebody-new"]],
    ],
  );
});

test("the homepage's example is Token Report's saved answer: its light, its first facts, its date", () => {
  const saved = (examples as unknown as Record<string, { verdict: { light: string; facts: string[] } }>)["token-report"];
  const r = reportExample();
  assert.ok(r, "the saved Token Report answer has a token, a light, facts, a date and a disclaimer");
  assert.equal(r.light, saved.verdict.light);
  assert.deepEqual(r.facts, saved.verdict.facts.slice(0, 3));
  assert.match(r.address, /^0x[0-9a-f]{40}$/i);
  assert.ok(!Number.isNaN(Date.parse(r.updatedAt)));
  // Anything missing or odd leaves the example out instead of showing it wrong.
  assert.equal(reportExample({ ...saved, verdict: { ...saved.verdict, light: "blue" } }), null);
  assert.equal(reportExample({ ...saved, verdict: { ...saved.verdict, facts: [] } }), null);
  assert.equal(reportExample(null), null);
});
