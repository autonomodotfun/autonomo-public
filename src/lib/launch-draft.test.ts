import assert from "node:assert/strict";
import { test } from "node:test";
import { RESERVED_SLUGS } from "@/lib/gateway/gateway";
import { slugError } from "@/lib/gateway/gateway-rules";
import { dollars, DRAFT_MS, parseDraft, readAddress, readPrice } from "./launch-draft";

const ok = (raw: string) => {
  const r = readAddress(raw);
  assert.ok(r.ok, raw);
  return r;
};
const bad = (raw: string) => {
  const r = readAddress(raw);
  assert.ok(!r.ok, raw);
  return r;
};

test("an address becomes a name and a paid address", () => {
  assert.deepEqual(ok("https://api.open-meteo.com/v1/forecast"), {
    ok: true,
    url: "https://api.open-meteo.com/v1/forecast",
    name: "Open Meteo Forecast",
    slug: "open-meteo-forecast",
  });
  assert.equal(ok("my-app.vercel.app").url, "https://my-app.vercel.app");
  assert.equal(ok("my-app.vercel.app").slug, "my-app");
  assert.equal(ok("https://api.example.com/").slug, "example");
  assert.equal(ok("https://weather.example.com/weather").slug, "weather", "the same word isn't said twice");
  assert.equal(ok("https://example.com/v2/prices.json").slug, "example-prices");
  assert.equal(ok("https://example.com/users/1234/0xabc").slug, "example-users", "ids aren't names");
});

test("what follows a ? or # is dropped, since the form refuses it and it can hold a key", () => {
  const r = ok("https://api.example.com/v1/data?api_key=secret#x");
  assert.equal(r.url, "https://api.example.com/v1/data");
  assert.ok(!JSON.stringify(r).includes("secret"));
});

test("addresses the form would refuse are refused here too", () => {
  assert.equal((bad("  ") as { empty?: true }).empty, true);
  for (const raw of ["http://api.example.com", "ftp://example.com", "https://localhost:3000", "localhost", "https://192.168.1.4/x", "https://10.0.0.1", "https://[::1]/x", "not an address", "https://user:pass@example.com", "javascript://example.com/%0aalert(1)"]) bad(raw);
});

test("the paid address always passes the form's rule and is never a reserved one", () => {
  const tries = [
    ...[...RESERVED_SLUGS].flatMap((s) => [`https://api.example.com/${s}`, `https://${s}.com`, `https://${s}.com/${s}`]),
    "https://a.co",
    "https://x.ai",
    "https://t.me/a",
    `https://${"long-name-".repeat(5)}x.com/${"path-".repeat(5)}x`,
    "https://api.api.com/v1",
    "https://1.1.1.1/dns-query",
    "https://bücher.example/preise",
  ];
  for (const raw of tries) {
    const r = ok(raw);
    assert.equal(slugError(r.slug, RESERVED_SLUGS), null, `${raw} → ${r.slug}`);
    assert.ok(r.name.length > 0 && r.name.length <= 80);
  }
});

test("prices follow the launch form's rule", () => {
  assert.equal(readPrice("0.01"), "0.01");
  assert.equal(readPrice(" $0.5 "), "0.5");
  assert.equal(readPrice(".25"), "0.25");
  assert.equal(readPrice("0,02"), "0.02");
  for (const raw of ["", "0", "-1", "abc", "101", "0.0000001", "1e-3"]) assert.equal(readPrice(raw), null, raw);
});

test("dollars are plain digits", () => {
  assert.equal(dollars(0.0095), "$0.0095");
  assert.equal(dollars(0.1), "$0.10");
  assert.equal(dollars(0.00005), "$0.00005");
  assert.equal(dollars(12), "$12");
});

test("a stored draft is checked again, and forgotten after an hour", () => {
  const now = 1_000_000_000;
  const stored = (over: object) => JSON.stringify({ url: "https://api.example.com/weather", name: "x", slug: "x", priceUsd: "0.05", at: now, ...over });
  assert.deepEqual(parseDraft(stored({}), now), { url: "https://api.example.com/weather", name: "Example Weather", slug: "example-weather", priceUsd: "0.05" });
  assert.equal(parseDraft(stored({}), now + DRAFT_MS + 1), null);
  assert.equal(parseDraft(stored({ at: now + 5 }), now), null);
  assert.equal(parseDraft(stored({ url: "http://localhost" }), now), null);
  assert.equal(parseDraft(stored({ priceUsd: "free" }), now), null);
  assert.equal(parseDraft("{", now), null);
  assert.equal(parseDraft(null, now), null);
});
