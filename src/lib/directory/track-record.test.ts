// Offline tests for the track record's counting: no network, no database.
// Run: npx tsx --test src/lib/directory/track-record.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { GLOAM_VAULT } from "@/lib/payments/gloam-check";
import {
  KEPT_BEFORE,
  MIN_OFFICIAL_SPEND_USD,
  MIN_PAYER_AGE_DAYS,
  MIN_VERIFIED_CUSTOMERS,
  OFFICIAL_OWNER,
  summarize,
  type CallTotals,
  type PayerCalls,
  type PayerFacts,
  type RecordContext,
} from "@/lib/directory/track-record";

const DAY = 86400;
const NOW = KEPT_BEFORE + 40 * DAY;
const wallet = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const OWNER = wallet(0xc01); // the creator's sign-in wallet
const SAFE = wallet(0xc02); // the Safe its API pays
const TEAM = wallet(0x7ea);
const EXCHANGE = wallet(0xe0c); // a funder nobody here owns
const api = { owner: OWNER, payTo: SAFE, createdAt: "2026-11-20T00:00:00Z" };
const officialApi = { owner: OFFICIAL_OWNER, payTo: SAFE, createdAt: "2026-10-01T00:00:00Z" };
const totals = (settled: number): CallTotals => ({ medianMs: 120, settled, refused: 0, failed: 0, settledAllTime: settled });

/** A payer that paid `calls` calls, all answered, on `days` days, on Robinhood Chain. */
const paid = (payer: string, calls = 2, days = 2): PayerCalls => ({ payer, days, calls, attempts: calls, answered: calls, chains: ["robinhood"] });
/** A payer with a history of its own: funded by an exchange, $1 spent on official APIs, first paid 10 days ago. */
const real = (over: Partial<PayerFacts> = {}): PayerFacts => ({ firstPaidAt: NOW - 10 * DAY, officialUsd: 1, funders: { robinhood: [EXCHANGE] }, ...over });
const ctx = (facts: Record<string, PayerFacts>, over: Partial<RecordContext> = {}): RecordContext => ({
  internal: new Set([TEAM]),
  pastPayees: [],
  facts: new Map(Object.entries(facts)),
  now: NOW,
  ...over,
});

test("three self-funded wallets on two days leave the API unverified, with no customers and no success rate", () => {
  const socks = [wallet(0xd01), wallet(0xd02), wallet(0xd03)];
  // The creator funds each from its own wallet; each pays the API on 2 days and has paid nothing else.
  const facts = Object.fromEntries(socks.map((s) => [s, { firstPaidAt: NOW - 2 * DAY, officialUsd: 0, funders: { robinhood: [OWNER] } }]));
  const r = summarize(api, totals(8), [paid(OWNER), ...socks.map((s) => paid(s))], ctx(facts));
  assert.equal(socks.length, MIN_VERIFIED_CUSTOMERS);
  assert.equal(r.isNew, true);
  assert.equal(r.verifiedCustomers, 0);
  assert.equal(r.repeatCustomers, 0);
  assert.equal(r.successRate, null);
  assert.equal(r.paidCalls, 0);
  // Nothing is hidden: they still show as payers, which is the main number.
  assert.equal(r.outsidePayers, 3);
  assert.equal(r.repeatPayers, 3);
});

test("a payer with its own funding, official spend and a week of history is a verified customer", () => {
  const [a, b, c] = [wallet(1), wallet(2), wallet(3)];
  const r = summarize(api, totals(7), [paid(a, 3, 2), paid(b, 2, 1), paid(c, 2, 2)], ctx({ [a]: real(), [b]: real(), [c]: real() }));
  assert.equal(r.verifiedCustomers, 3);
  assert.equal(r.repeatCustomers, 2);
  assert.equal(r.outsidePayers, 3);
  assert.equal(r.isNew, false);
  assert.equal(r.paidCalls, 7);
  assert.equal(r.successRate, 1);
});

test("each of the three checks is needed on its own", () => {
  const p = wallet(1);
  const count = (facts: PayerFacts, over: Partial<RecordContext> = {}) => summarize(api, totals(2), [paid(p)], ctx({ [p]: facts }, over)).verifiedCustomers;
  assert.equal(count(real()), 1);
  assert.equal(count(real({ funders: { robinhood: [OWNER] } })), 0, "funded by the creator's sign-in wallet");
  assert.equal(count(real({ funders: { robinhood: [SAFE] } })), 0, "funded by the wallet the API pays");
  assert.equal(count(real({ funders: { robinhood: [wallet(0xc03)] } }), { pastPayees: [wallet(0xc03)] }), 0, "funded by a wallet the API was paid at before");
  assert.equal(count(real({ funders: { robinhood: [TEAM] } })), 0, "funded by a test wallet");
  assert.equal(count(real({ officialUsd: MIN_OFFICIAL_SPEND_USD - 0.01 })), 0, "a cent short on official APIs");
  assert.equal(count(real({ officialUsd: MIN_OFFICIAL_SPEND_USD })), 1);
  assert.equal(count(real({ firstPaidAt: NOW - MIN_PAYER_AGE_DAYS * DAY + 1 })), 0, "a second short of a week");
  assert.equal(count(real({ firstPaidAt: NOW - MIN_PAYER_AGE_DAYS * DAY })), 1);
  assert.equal(count(real({ funders: {} })), 0, "its funder hasn't been looked up yet");
  assert.equal(count(real({ funders: { robinhood: [] } })), 1, "looked up, and nobody funded it with a payment token");
});

test("a wallet funded by a payer that is itself left out is left out too, however long the chain", () => {
  const [first, second, third, honest] = [wallet(0xd01), wallet(0xd02), wallet(0xd03), wallet(1)];
  const facts = {
    [first]: real({ funders: { robinhood: [OWNER] } }),
    [second]: real({ funders: { robinhood: [first] } }),
    [third]: real({ funders: { robinhood: [second] } }),
    [honest]: real(),
  };
  // Given in an order that needs more than one pass to follow.
  const r = summarize(api, totals(8), [paid(third), paid(second), paid(first), paid(honest)], ctx(facts));
  assert.equal(r.verifiedCustomers, 1);
  assert.equal(r.outsidePayers, 4);
});

test("payers whose first paid call predates the report are kept as verified", () => {
  const [old, justAfter] = [wallet(1), wallet(2)];
  const facts = {
    // Nothing else is known or passes: no official spend, never looked up.
    [old]: { firstPaidAt: KEPT_BEFORE - 1, officialUsd: 0, funders: {} },
    [justAfter]: { firstPaidAt: KEPT_BEFORE, officialUsd: 0, funders: {} },
  };
  const r = summarize(api, totals(4), [paid(old), paid(justAfter)], ctx(facts));
  assert.equal(r.verifiedCustomers, 1);
  assert.equal(r.outsidePayers, 2);
});

test("the API's own wallets are never payers, kept or not", () => {
  const facts = { [OWNER]: { firstPaidAt: KEPT_BEFORE - 10 * DAY, officialUsd: 5, funders: {} }, [SAFE]: real(), [TEAM]: real() };
  const earlier = wallet(0xc03);
  const r = summarize(api, totals(8), [paid(OWNER), paid(SAFE), paid(TEAM), paid(earlier)], ctx({ ...facts, [earlier]: real() }, { pastPayees: [earlier] }));
  assert.equal(r.outsidePayers, 0);
  assert.equal(r.verifiedCustomers, 0);
  assert.equal(r.paidCalls, 0);
});

test("an official API doesn't ask for official spend, but still asks for the other two", () => {
  const [a, b, c] = [wallet(1), wallet(2), wallet(3)];
  const facts = {
    [a]: real({ officialUsd: 0.01 }),
    [b]: real({ officialUsd: 0.01, firstPaidAt: NOW - DAY }),
    [c]: real({ officialUsd: 0.01, funders: { robinhood: [OFFICIAL_OWNER] } }),
  };
  const r = summarize(officialApi, totals(6), [paid(a), paid(b), paid(c)], ctx(facts));
  assert.equal(r.verifiedCustomers, 1);
  assert.equal(r.outsidePayers, 3);
});

test("the success rate and paid calls come from verified customers' calls only", () => {
  const [good, sock] = [wallet(1), wallet(0xd01)];
  const facts = { [good]: real(), [sock]: real({ funders: { robinhood: [OWNER] } }) };
  // The verified customer got 2 answers out of 6; the creator's own wallet "got" 50 out of 50.
  const r = summarize(
    api,
    totals(52),
    [
      { payer: good, days: 2, calls: 2, attempts: 6, answered: 2, chains: ["robinhood"] },
      { payer: sock, days: 2, calls: 50, attempts: 50, answered: 50, chains: ["robinhood"] },
    ],
    ctx(facts),
  );
  assert.equal(r.paidCalls, 6);
  assert.equal(r.successRate, 2 / 6);
  assert.equal(r.settledCalls, 52, "the totals still count every payer");
});

test("a verified payer whose calls all failed still counts against the API, though it isn't a customer", () => {
  const p = wallet(1);
  const r = summarize(api, totals(0), [{ payer: p, days: 0, calls: 0, attempts: 5, answered: 0, chains: ["robinhood"] }], ctx({ [p]: real() }));
  assert.equal(r.outsidePayers, 0);
  assert.equal(r.verifiedCustomers, 0);
  assert.equal(r.paidCalls, 5);
  assert.equal(r.successRate, 0);
});

test("a payer is checked on the chain it paid on", () => {
  const p = wallet(1);
  const onBase: PayerCalls = { ...paid(p), chains: ["base"] };
  const both: PayerCalls = { ...paid(p), chains: ["robinhood", "base"] };
  const count = (calls: PayerCalls, funders: PayerFacts["funders"]) => summarize(api, totals(2), [calls], ctx({ [p]: real({ funders }) })).verifiedCustomers;
  assert.equal(count(onBase, { robinhood: [EXCHANGE] }), 0, "looked up on the other chain only");
  assert.equal(count(onBase, { base: [EXCHANGE] }), 1);
  assert.equal(count(both, { robinhood: [EXCHANGE], base: [OWNER] }), 0, "funded by the creator on one of the two");
  assert.equal(count(both, { robinhood: [EXCHANGE], base: [EXCHANGE] }), 1);
});

test("private payments through Gloam are counted as private calls, never as payers or customers", () => {
  const vault = GLOAM_VAULT.toLowerCase();
  const r = summarize(api, totals(9), [paid(vault, 9, 5)], ctx({ [vault]: real({ firstPaidAt: KEPT_BEFORE - DAY }) }));
  assert.equal(r.privateCalls, 9);
  assert.equal(r.outsidePayers, 0);
  assert.equal(r.verifiedCustomers, 0);
  assert.equal(r.paidCalls, 0);
});

test("a payer nothing is known about is a payer, but not a verified customer", () => {
  const r = summarize(api, totals(2), [paid(wallet(1))], ctx({}));
  assert.equal(r.outsidePayers, 1);
  assert.equal(r.verifiedCustomers, 0);
});

test("the success rate waits for 5 verified calls, and the speed with it", () => {
  const p = wallet(1);
  const four = summarize(api, totals(4), [paid(p, 4)], ctx({ [p]: real() }));
  assert.equal(four.successRate, null);
  assert.equal(four.medianMs, null);
  const five = summarize(api, totals(5), [paid(p, 5)], ctx({ [p]: real() }));
  assert.equal(five.successRate, 1);
  assert.equal(five.medianMs, 120);
});
