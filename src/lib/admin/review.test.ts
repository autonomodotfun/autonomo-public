// How the review inbox judges what it checked: no network, no database.
// Run: npx tsx --conditions=react-server --test src/lib/admin/review.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { ContractFunctionExecutionError, ContractFunctionRevertedError, erc20Abi, HttpRequestError, RpcRequestError, type BaseError } from "viem";
import { chainUnread } from "@/lib/trust/verified";
import { nameCheck, offersCheck, shortAddress, since, textCheck, tokenPriceWarning, upstreamCheck, verdictOf, type Accept, type ExpectedOffer } from "./review";
import { cleanPath } from "./review-checks";

test("the verdict is the worst of the checks", () => {
  assert.equal(verdictOf([{ state: "pass" }, { state: "info" }]), "ready");
  assert.equal(verdictOf([{ state: "pass" }, { state: "look" }]), "look");
  assert.equal(verdictOf([{ state: "look" }, { state: "fail" }, { state: "pass" }]), "problem");
});

const answered = (status: number) => ({ ok: true as const, status, ms: 40, contentType: "application/json", preview: "{}" });

test("an API that answers passes, and the answer is kept to read", () => {
  const check = upstreamCheck(answered(200), "/price/x", true);
  assert.equal(check.state, "pass");
  assert.equal(check.text, "It answered 200 at /price/x in 40 ms, called with the saved key.");
  assert.equal(check.preview, "{}");
});

test("an API that refuses the key, errors or asks for payment itself fails", () => {
  assert.match(upstreamCheck(answered(401), "", true).text, /header name or key is wrong/);
  for (const status of [401, 402, 403, 500, 503]) assert.equal(upstreamCheck(answered(status), "", false).state, "fail", String(status));
});

test("a 404 asks for a look, since the path may not be a real one", () => {
  assert.equal(upstreamCheck(answered(404), "", false).state, "look");
  assert.match(upstreamCheck(answered(404), "/nope", false).text, /Is that a real path\?/);
});

test("an API that can't be reached is told about the creator's API, not the reviewer's", () => {
  const check = upstreamCheck({ ok: false, error: "Your API couldn't be reached. Check that it's running." }, "", false);
  assert.equal(check.state, "fail");
  assert.equal(check.text, "Their API couldn't be reached. Check that it's running.");
});

const SAFE = "0x92A99fbd386f87277b6009bff4c56728ec5f7354";
const USDG: ExpectedOffer = { rail: "USDG", amount: "10000", payTo: SAFE, label: "$0.01 USDG on Robinhood Chain", to: SAFE };
const asks = (over: Partial<Accept> = {}): Accept => ({ scheme: "exact", network: "eip155:4663", asset: "USDG", amount: "10000", payTo: SAFE.toLowerCase(), ...over });
const railOf = (a: Accept) => (a.asset === "USDG" ? "USDG" : null);

test("a 402 that asks what the settings say passes, whatever the case of the address", () => {
  const check = offersCheck([asks(), { scheme: "gloam-cashout" }], [USDG], railOf);
  assert.equal(check.state, "pass");
  assert.deepEqual(check.lines, [`$0.01 USDG on Robinhood Chain, to ${SAFE}`, "Gloam cash-out, for private payments"]);
});

test("a 402 that pays someone else fails, and says whom", () => {
  const other = "0x000000000000000000000000000000000000dead";
  const check = offersCheck([asks({ payTo: other })], [USDG], railOf);
  assert.equal(check.state, "fail");
  assert.ok(check.lines?.some((l) => l.includes(other)));
});

test("a 402 with another amount, a missing way to pay or one nobody set up fails", () => {
  assert.match(offersCheck([asks({ amount: "20000" })], [USDG], railOf).lines![0], /a different amount/);
  assert.match(offersCheck([], [USDG], railOf).lines![0], /^Not offered/);
  assert.match(offersCheck([asks(), asks({ asset: "OTHER" })], [USDG], railOf).lines![0], /a payment its settings don't have/);
  assert.equal(offersCheck([], [], railOf).state, "fail");
});

test("settings worth a look don't hide a 402 that is wrong", () => {
  const warnings = ["$9 a call is a lot."];
  assert.deepEqual([offersCheck([asks()], [USDG], railOf, { warnings }).state, offersCheck([asks()], [USDG], railOf, { warnings }).text], ["look", warnings[0]]);
  assert.equal(offersCheck([asks({ amount: "1" })], [USDG], railOf, { warnings }).state, "fail");
});

test("a copied name, a shared host or our own tools API stands out", () => {
  const clean = { official: false, ownTools: false, sameName: [], sameHost: [] };
  assert.equal(nameCheck("Gas Now", "gas-now", clean).state, "pass");
  assert.equal(nameCheck("Autonomo Prices", "prices", clean).state, "look");
  assert.equal(nameCheck("Pool Depth", "pool-depth", { ...clean, official: true, ownTools: true }).state, "pass");
  assert.equal(nameCheck("Pool Depth", "pool-depth-2", { ...clean, ownTools: true }).state, "fail");
  const check = nameCheck("Gas Now", "gas", { ...clean, sameName: ["/x/gas-now"], sameHost: ["/x/b"] });
  assert.deepEqual([check.state, check.text, check.lines], ["look", "Same name: /x/gas-now.", ["Same API host, another creator: /x/b."]]);
});

test("a missing or very short description asks for a look", () => {
  assert.equal(textCheck("  ").state, "look");
  assert.equal(textCheck("Gas prices.").state, "look");
  assert.equal(textCheck("The current gas price and what it costs to send.").state, "pass");
});

test("a token price far from 20% under the dollar price is named", () => {
  assert.equal(tokenPriceWarning(0.01, 40, 0.0002, 0.2), null);
  assert.equal(tokenPriceWarning(0.01, 46, 0.0002, 0.2), null);
  assert.match(tokenPriceWarning(0.01, 4, 0.0002, 0.2)!, /worth about \$0\.0008 today, where \$0\.008 is expected/);
  // The least an API can ask is one token, however much it's worth.
  assert.equal(tokenPriceWarning(0.0001, 1, 0.0002, 0.2), null);
  assert.equal(tokenPriceWarning(0.01, 40, 0, 0.2), null);
});

test("how long ago reads like a person would say it", () => {
  const now = Date.parse("2026-12-03T12:00:00Z");
  const at = (minutes: number) => since(new Date(now - minutes * 60_000).toISOString(), now);
  assert.deepEqual([at(0), at(1), at(59), at(60), at(47 * 60), at(72 * 60)], ["just now", "1 minute ago", "59 minutes ago", "1 hour ago", "47 hours ago", "3 days ago"]);
  // A clock that is behind the database's.
  assert.equal(at(-5), "just now");
});

test("only addresses are shortened", () => {
  assert.equal(shortAddress(SAFE), "0x92A9…7354");
  assert.equal(shortAddress("The creator"), "The creator");
});

test("a typed path starts with one slash, or is empty", () => {
  assert.deepEqual([cleanPath(" price/x "), cleanPath("/price/x"), cleanPath("/"), cleanPath("")], ["/price/x", "/price/x", "", ""]);
});

test("a rate limit isn't taken for a contract that isn't a Safe, and a revert is", () => {
  const call = (cause: BaseError) => new ContractFunctionExecutionError(cause, { abi: erc20Abi, functionName: "decimals" });
  const url = "https://rpc.example";
  assert.equal(chainUnread(call(new HttpRequestError({ url, status: 429 }))), true);
  assert.equal(chainUnread(call(new RpcRequestError({ url, body: {}, error: { code: 429, message: "over the limit" } }))), true);
  assert.equal(chainUnread(call(new RpcRequestError({ url, body: {}, error: { code: 3, message: "execution reverted" } }))), false);
  assert.equal(chainUnread(call(new ContractFunctionRevertedError({ abi: erc20Abi, functionName: "decimals" }))), false);
  assert.equal(chainUnread(new Error("other")), false);
});
