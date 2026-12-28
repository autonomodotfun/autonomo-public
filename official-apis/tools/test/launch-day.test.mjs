// Offline tests for what a day of launches on Dec 27, 2026 showed (prices, creators, exemptions, wallets handed tokens).
// Run from official-apis/tools: node --test test/

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { credible, rankOf } from "../api/_depth.js";
import { gatheredBy, verdictOf } from "../api/_insider.js";
import { toEth } from "../api/_lib.js";
import { stockQuotes } from "../api/_stockquote.js";
import { exemptionsOf, linkedOf } from "../api/holders.js";
import { handedOut } from "../api/risk.js";
import { assessToken } from "../api/swap.js";

const a = (n) => `0x${n.toString(16).padStart(40, "0")}`;
const NVDA = "0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec";
const TX = `0x${"11".repeat(32)}`;

test("a side pool of a few dollars never comes before the launch pool, a real one does (LEZ)", () => {
  const sort = (pools) => [...pools].sort((x, y) => Number(credible(y)) - Number(credible(x)) || rankOf(y) - rankOf(x)).map((p) => p.id);
  const launch = { id: "launch", launchpad: true, exitLiquidityUsd: 0 };
  assert.deepEqual(sort([{ id: "side", exitLiquidityUsd: 1 }, launch]), ["launch", "side"]);
  assert.deepEqual(sort([launch, { id: "side", exitLiquidityUsd: 5_000 }]), ["side", "launch"]);
});

test("a launch paired with a Stock Token is priced at the share's reference, and one paired with anything else isn't", async () => {
  const list = async () => ({ byAddress: new Map([[NVDA, { address: NVDA, symbol: "NVDA", decimals: 18 }]]) });
  const stocks = await stockQuotes([NVDA, a(9)], { list, referencesOf: async () => new Map([[NVDA, { usd: 150 }]]) });
  assert.deepEqual([...stocks.keys()], [NVDA]);
  assert.equal(toEth(NVDA, 1_500, stocks)(2e18), 0.2);
  assert.equal(toEth(a(9), 1_500, stocks), null);
  assert.equal((await stockQuotes([NVDA], { list: async () => { throw new Error("down"); } })).size, 0);
});

test("what the launch transaction bought for an exempted wallet is said apart (TrumpIRA)", () => {
  const facts = { tx: TX, beyond: [{ address: a(1) }], undecodedLogs: 0 };
  const early = [{ from: a(7), to: a(1), value: "60", hash: TX }, { from: a(7), to: a(1), value: "10", hash: `0x${"22".repeat(32)}` }];
  const x = exemptionsOf(facts, new Map([[a(1), { kind: "wallet" }]]), early, { venues: new Set([a(7)]), pct: (r) => Number(r) / 10 });
  assert.equal(x.boughtPercent, 1);
  assert.equal(x.boughtInLaunchTxPercent, 6);
});

test("Insider Check counts every token the creator launched", () => {
  const v = verdictOf({ ownLaunches: [a(1), a(2)], others: [{ token: a(2), sameCreator: true, sharedExempted: [] }] });
  assert.equal(v.serial, "proven");
  assert.match(v.reasons[0].text, /launched 2 other tokens/);
  assert.equal(verdictOf({}).serial, "none_found");
});

test("tokens the creator handed to wallets are counted, their trades and contracts aren't (HAMSTER)", async () => {
  const DEV = a(1);
  const row = (hash, from, to, value) => ({ hash, from, to, value });
  const rows = [row("s1", DEV, a(2), 10n), row("s2", DEV, a(3), 5n), row("sale", DEV, a(8), 50n), row("lock", DEV, a(9), 7n)];
  const kindsOf = async (list) => new Map(list.map((x) => [x, { kind: x === a(9) ? "contract" : "wallet" }]));
  const got = await handedOut(rows, DEV, new Set(["sale"]), new Set(), kindsOf);
  assert.deepEqual([got.wallets, got.raw], [2, 15n]);
  assert.equal(await handedOut(rows, DEV, new Set(["sale"]), new Set(), async () => new Map()), null);
});

test("Safe Swap and Trade Check say when a creator launches in series", () => {
  const ok = (body) => ({ status: 200, body });
  const read = (count) =>
    assessToken({ holders: ok({ token: { address: a(5), holders: 500 }, summary: {} }), risk: ok({ risk: { level: "low", flags: [] } }), dev: ok({ supply: {}, otherLaunches: { count } }) }).flags.map((f) => f.code);
  assert.deepEqual(read(445), ["serial_launcher"]);
  assert.deepEqual(read(2), []);
});

test("holders funded in one same transaction are one group, whoever sent it (RushWorld), and other tokens have none", () => {
  const real = JSON.parse(readFileSync(new URL("./fixtures/holders-funding-dec27.json", import.meta.url), "utf8"));
  const read = (symbol) => {
    const wallets = real[symbol].holders.map((h) => ({ ...h, funding: { ...h.funding, at: 0 } }));
    return linkedOf(wallets, { service: new Map(wallets.map((w) => [w.funding.funder, w.funding.service])) });
  };
  const rush = read("RushWorld");
  assert.deepEqual(rush.map((g) => g.wallets.length), [21, 6]);
  assert.ok(rush[0].percent + rush[1].percent > 35);
  assert.ok(rush.every((g) => g.sameTransaction));
  for (const other of ["CARD", "HOOKR", "OFFORBIT", "BRETT"]) assert.deepEqual(read(other), [], other);
});

test("wallets that all send the token to one wallet are told, sales and a few gifts aren't", () => {
  const POOL = a(0x99);
  const t = (from, to, value = "10") => ({ from, to, value, timeStamp: "1798412235" });
  const farm = [1, 2, 3, 4, 5, 6].map((n) => t(a(n), a(0x70)));
  const others = [1, 2, 3, 4, 5, 6].map((n) => t(a(n), POOL)).concat([t(a(1), a(0x71)), t(a(2), a(0x71))]);
  const got = gatheredBy([...farm, ...others], new Set([POOL]));
  assert.deepEqual(got.map((g) => [g.address, g.senders, g.raw]), [[a(0x70), 6, 60n]]);
  const v = verdictOf({ gathered: [{ address: a(0x70), senders: 6, percent: 12 }] });
  assert.deepEqual([v.control, v.serial, v.reasons[0].code], ["possible", "none_found", "tokens_gathered"]);
});
