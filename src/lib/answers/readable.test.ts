// Run: npx tsx --conditions=react-server --test src/lib/answers/readable.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import examples from "@/lib/gateway/bazaar-examples.json";
import { asText, inputError, labelOf, readable, SHOW, valueOf } from "@/lib/answers/readable";

const EX = examples as unknown as Record<string, Record<string, unknown>>;
const report = (over: Record<string, unknown>) => ({ ...EX["token-report"], ...over });
const flat = (r: ReturnType<typeof readable>) => JSON.stringify(r);

test("every API that shows something first has those fields in its own example answer", () => {
  for (const slug of Object.keys(SHOW)) {
    const r = readable(slug, EX[slug]);
    assert.ok(r, slug);
    // Newer than the saved example.
    for (const [label, path] of SHOW[slug]) if (`${slug}:${path}` !== "token-risk:market.exitLiquidityUsd") assert.ok(r.facts.some((f) => f.label.startsWith(label)), `${slug}: ${label}`);
  }
});

test("every saved answer reads well: no code, no object, no broken number", () => {
  for (const [slug, answer] of Object.entries(EX)) {
    const r = readable(slug, answer);
    assert.ok(r, slug);
    const facts = [...r.facts, ...r.groups.flatMap((g) => [...g.facts, ...g.rows.flatMap((x) => x.facts)])];
    assert.ok(facts.length, slug);
    for (const f of facts) {
      assert.ok(f.label && f.value, `${slug}: ${JSON.stringify(f)}`);
      assert.doesNotMatch(f.value, /\[object|undefined|NaN|Infinity|^\{/, `${slug}: ${f.label}`);
      assert.doesNotMatch(f.label, /_|undefined|  |: $|^ /, `${slug}: ${f.label}`);
    }
    assert.ok(!/undefined|\[object/.test(asText(slug, r)), slug);
  }
});

test("a token's result is never better than the worst of its light and its score, and never says safe", () => {
  const [light, level] = [["green", "orange", "red"], ["low", "medium", "high"]];
  const labels = ["No major red flags found", "Be careful", "High risk"];
  light.forEach((l, i) =>
    level.forEach((v, j) => {
      const r = readable("token-report", report({ verdict: { light: l, facts: [], flags: [] }, risk: { level: v, score: 12, flags: [] } }))!;
      assert.equal(r.result?.label, labels[Math.max(i, j)]);
      assert.equal(r.result?.detail, i > j ? null : "Risk score 12. From 3 it's medium, from 6 high.", "a low score doesn't speak against a worse light");
    }),
  );
  assert.equal(readable("token-risk", { risk: { level: "high", score: 80, flags: [] } })!.result?.label, "High risk");
  assert.equal(readable("token-risk", { risk: {} })!.result, null);
  for (const slug of Object.keys(EX)) assert.doesNotMatch(readable(slug, EX[slug])!.result?.label ?? "", /safe/i);
  const copied = asText("Token Report", readable("token-report", EX["token-report"])!);
  assert.match(copied, /No major red flags found\. Risk score 0\. From 3 it's medium, from 6 high\.\nThat doesn't make a token safe\./);
  assert.match(copied, /Not financial advice\.$/);
});

test("warnings come first, the worst on top, none twice, and none is lost", () => {
  const r = readable(
    "token-report",
    report({
      verdict: { light: "red", facts: [], flags: [{ level: "caution", code: "thin_liquidity", message: "Little to sell into" }, { level: "block", code: "sale_reverts", message: "A sale fails" }, { level: "caution", code: "risk_medium", message: "Risk score: all of it" }] },
      risk: { level: "medium", score: 30, flags: [{ severity: "info", text: "Note" }, { severity: "medium", text: "Little to sell into" }, { severity: "high", text: "One wallet holds most" }] },
      holders: { flags: [{ severity: "warn", text: "Snipers still hold" }] }, dev: { flags: ["plain words"] }, site: null,
    }),
  )!;
  assert.deepEqual(r.flags.map((f) => [f.tone, f.text]), [["bad", "A sale fails"], ["bad", "One wallet holds most"], ["careful", "Little to sell into"], ["careful", "Snipers still hold"], ["plain", "Note"], ["plain", "plain words"]]);
  // With no list of the score's own, the line that sums them up is all there is.
  assert.equal(readable("token-report", { verdict: { light: "orange", flags: [{ level: "caution", code: "risk_medium", message: "Risk score" }] }, risk: { level: "medium", flags: [] } })!.flags.length, 1);
});

test("a quiet result says which checks it doesn't rest on", () => {
  const risk = { level: "low", score: 0, flags: [], checks: { ran: ["holderCount"], notRun: ["creatorSales", "liquidity", "aCheckOfTomorrow"] } };
  const r = readable("token-risk", { risk, market: { exitLiquidityUsd: 950 }, history: { note: "Too many transfers" } })!;
  assert.equal(r.unchecked, "Not checked: the creator's sales, what a seller can get out, a check of tomorrow.");
  assert.ok(asText("Risk Checker", r).includes(r.unchecked!) && r.notes.includes("Too many transfers"));
  assert.ok(r.facts.some((f) => f.label === "Can be sold into the pool" && f.value === "$950"));
  assert.equal(readable("token-risk", { risk: { ...risk, checks: { ran: [], notRun: [] } } })!.unchecked, null);
  assert.match(readable("token-report", report({ risk: null, dev: null }))!.unchecked!, /the risk score, the creator\.$/);
  assert.match(readable("token-report", report({ risk: { level: "low", score: 0, flags: [], launchpad: false, notRun: ["botVolume"] } }))!.unchecked!, /trading by bots/);
  for (const slug of Object.keys(EX)) assert.equal(readable(slug, EX[slug])!.unchecked, null, slug);
});

test("a cost is shown with the size it was measured for, and why another wasn't", () => {
  const r = readable("token-report", report({ cost: { forUsd: 10, roundTripLossPercent: 6.2 }, costNote: "For $100, no route.", chainNote: null, siteNote: "No website found.", links: { explorer: "https://basescan.org/token/0x1" } }))!;
  assert.equal(r.facts.find((f) => f.label.startsWith("Lost on"))?.label, "Lost on buying and selling $10");
  assert.ok(r.notes.includes("For $100, no route.") && r.notes.includes("No website found."));
  assert.equal(r.link, "https://basescan.org/token/0x1");
});

test("Insider Check's reasons are its warnings", () => {
  const r = readable("insider-check", { verdict: { control: "proven", serial: "none_found", reasons: [{ code: "a", strength: "possible", text: "Bought together" }, { code: "b", strength: "proven", text: "The launch exempted 4 wallets" }] }, checks: { depth: "basic", incomplete: [] } })!;
  assert.deepEqual(r.flags, [{ tone: "bad", text: "The launch exempted 4 wallets" }, { tone: "careful", text: "Bought together" }]);
  assert.match(readable("insider-check", { checks: { incomplete: ["twins.history", "cashOut.0x1"] } })!.unchecked!, /^2 steps of this check couldn't finish/);
});

test("text written by strangers stays plain text", () => {
  const r = readable("token-risk", {
    token: "0x000000000000000000000000000000000000dEaD", symbol: "A\u202EB\u200B\n\nC", name: "x".repeat(5_000), risk: { level: "low", score: 0, flags: [{ severity: "info", text: "a\u0000b\u2066c" }] },
    explorer: "javascript:alert(1)", ["<b>\u202Ekey"]: "1",
  })!;
  assert.equal(r.title, "$A B C");
  assert.ok((r.sub ?? "").length <= 60 && r.link === null);
  assert.doesNotMatch(flat(r), /[\u202A-\u202E\u2066-\u2069\u200B-\u200F\u0000]|\\u20|\\u0000/);
  for (const bad of ["https://robinhoodchain.blockscout.com.evil.com/token/0x", "http://basescan.org/tx/0x", "https://a@basescan.org/", "https://basescan.org:444/", "data:text/html,x", 5, {}]) assert.equal(readable("x", { explorer: bad })!.link, null, String(bad));
  assert.equal(readable("x", { explorer: "https://basescan.org/tx/0x1" })!.link, "https://basescan.org/tx/0x1");
});

test("any answer is read, whatever its shape", () => {
  for (const odd of [null, undefined, 3, "x", [1, 2], true]) assert.equal(readable("token-risk", odd), null);
  for (const odd of [{}, { flags: 3 }, { flags: [null, 5, {}] }, { token: null }, { verdict: [] }, { risk: null }, { a: [[1], [2]] }, { a: [null, { b: 1 }, 3] }, { candles: [null, {}] }, { launches: [null, 3] }, { __proto__: { x: 1 } }, { constructor: 1 }]) {
    for (const slug of [...Object.keys(SHOW), "an-api-of-tomorrow"]) assert.ok(readable(slug, odd), `${slug} ${JSON.stringify(odd)}`);
  }
  const r = readable("an-api-of-tomorrow", { someNewField: 5, group: { inner_pct: 12.345, list: [{ name: "a", b: 1 }] } })!;
  assert.deepEqual(r.groups, [
    { title: "Group", facts: [{ label: "Inner", value: "12.3%" }], rows: [], more: 0 },
    { title: "Group: list", facts: [], rows: [{ title: "a", facts: [{ label: "B", value: "1" }] }], more: 0 },
    { title: "Other", facts: [{ label: "Some new field", value: "5" }], rows: [], more: 0 },
  ]);
  const many = readable("x", { rows: Array.from({ length: 500 }, (_, i) => ({ name: `n${i}` })) })!;
  assert.deepEqual([many.groups[0].rows.length, many.groups[0].more], [10, 490]);
  let deep: Record<string, unknown> = { end: 1 };
  for (let i = 0; i < 200; i++) deep = { a: deep };
  assert.ok(readable("x", deep));
});

test("values in words", () => {
  const v = (k: string, x: unknown) => valueOf(k, x as never).value;
  assert.deepEqual(
    [v("priceUsd", 0.00012950242809815006), v("marketCapUsd", 129502.42), v("usd", 1_234_567_890), v("net_usd", -483.53), v("usd", 336), v("top10Percent", 33.3045), v("gap_pct", -0.331), v("x_percent", 0), v("priceEth", 8.024113777615795e-8), v("volumeEth", 377.606)],
    ["$0.0001295", "$129.5K", "$1.2B", "-$483.53", "$336", "33.3%", "-0.33%", "0%", "0.00000008024 ETH", "377.61 ETH"],
  );
  assert.deepEqual([v("time", "2027-01-01T12:09:30.000Z"), v("filed", "2026-11-03"), v("side", "in_and_out"), v("x", null), v("x", true), v("net_tokens", "-154922031.15"), v("block", 104864389)], ["Jan 1, 2027, 12:09 UTC", "Nov 3, 2026", "In and out", "–", "Yes", "-154,922,031", "104864389"]);
  assert.deepEqual(valueOf("creator", `0x${"ab".repeat(20)}`), { value: "0xabab…abab", copy: `0x${"ab".repeat(20)}` });
  assert.equal(v("symbol", "my_token"), "my_token", "a name isn't reworded");
  assert.deepEqual(["marketCapUsd", "top10WalletsPercent", "smallBuyCost_pct", "volume24hUsd", "launchTx", "net_percent_of_supply"].map(labelOf), ["Market cap", "Top 10 wallets", "Small buy cost", "Volume 24h", "Launch transaction", "Net, of the supply"]);
});

test("what was typed is checked before anything is asked", () => {
  const [address, hash] = [`0x${"aB".repeat(20)}`, `0x${"c".repeat(64)}`];
  for (const [needs, good] of [["token", address], ["token", "$autonomo"], ["token", "AAPL"], ["wallet", address], ["address", ` ${address} `], ["hash", hash]]) assert.equal(inputError(needs, good), null, `${needs} ${good}`);
  assert.match(inputError("hash", address)!, /That is an address.*64 characters/);
  for (const needs of ["token", "wallet", "address"]) assert.match(inputError(needs, hash)!, /That is a transaction hash/);
  for (const needs of ["token", "wallet", "address", "hash"]) for (const bad of ["", "0x", address.slice(0, -1), `${address}0`, "a b", "../x", "0x12?y=1"]) assert.ok(inputError(needs, bad), `${needs} ${bad}`);
});
