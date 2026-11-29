// Offline tests for the search that finds a wallet's first incoming transfer: no network, no database.
// Run: npx tsx --conditions=react-server --test src/lib/directory/payer-funding.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { chainOfRail, firstSenderTo, firstTransferOver, type TransferIn } from "@/lib/directory/payer-funding";

/** A chain with these transfers into the wallet; records every range it is asked for. */
function chainWith(transfers: TransferIn[]) {
  const asked: [bigint, bigint][] = [];
  const search = async (from: bigint, to: bigint) => {
    asked.push([from, to]);
    return transfers.filter((t) => t.block >= from && t.block <= to);
  };
  return { asked, search };
}

test("the windows run oldest first, cover every block once, and stop at the first one with a transfer", async () => {
  const c = chainWith([
    { from: "0xlater", block: 27n, index: 0 },
    { from: "0xfirst", block: 21n, index: 4 },
  ]);
  const first = await firstTransferOver(c.search, 0n, 95n, 10n);
  assert.deepEqual(first, { from: "0xfirst", block: 21n, index: 4 });
  assert.deepEqual(c.asked, [[0n, 9n], [10n, 19n], [20n, 29n]]);
});

test("two transfers in one block are told apart by their place in it", async () => {
  const c = chainWith([
    { from: "0xsecond", block: 5n, index: 9 },
    { from: "0xfirst", block: 5n, index: 2 },
  ]);
  assert.equal((await firstTransferOver(c.search, 0n, 9n, 10n))?.from, "0xfirst");
});

test("the last window ends at the latest block, and a wallet nobody funded gives null", async () => {
  const c = chainWith([]);
  assert.equal(await firstTransferOver(c.search, 3n, 25n, 10n), null);
  assert.deepEqual(c.asked, [[3n, 12n], [13n, 22n], [23n, 25n]]);
});

test("a search that starts at the token's first block skips what came before, and no step means one search", async () => {
  const c = chainWith([{ from: "0xfunder", block: 150n, index: 0 }]);
  assert.equal((await firstTransferOver(c.search, 100n, 200n, null))?.from, "0xfunder");
  assert.deepEqual(c.asked, [[100n, 200n]]);
});

test("a search that fails is passed on, so nobody is filed as unfunded because the chain couldn't be read", async () => {
  const failing = async () => {
    throw new Error("429");
  };
  await assert.rejects(firstTransferOver(failing, 0n, 9n, 10n), /429/);
});

test("a payment in USDC on Base is on Base; everything else is on Robinhood Chain", () => {
  assert.equal(chainOfRail("usdc_base"), "base");
  assert.equal(chainOfRail("usdg"), "robinhood");
  assert.equal(chainOfRail("autonomo"), "robinhood");
  assert.equal(chainOfRail(null), "robinhood");
});

test("from the explorer's list, the funder is the sender of the first row that came in", () => {
  const me = "0x00000000000000000000000000000000000000Aa";
  const rows = [
    { from: me.toLowerCase(), to: "0xshop", value: "5", timeStamp: "100" },
    { from: "0xFunder", to: me.toLowerCase(), value: "7", timeStamp: "101" },
    { from: "0xlater", to: me, value: "9", timeStamp: "102" },
  ];
  assert.equal(firstSenderTo(me, rows), "0xfunder");
  assert.equal(firstSenderTo(me, []), null);
  assert.equal(firstSenderTo(me, [rows[0]]), null, "only sent, never received");
});

test("for gas, a failed transaction or one that carried no value doesn't fund anyone", () => {
  const me = "0x00000000000000000000000000000000000000aa";
  const rows = [
    { from: "0xcaller", to: me, value: "0", timeStamp: "100" },
    { from: "0xfailed", to: me, value: "1000", isError: "1", timeStamp: "101" },
    { from: "0xfunder", to: me, value: "1000", isError: "0", timeStamp: "102" },
  ];
  assert.equal(firstSenderTo(me, rows, true), "0xfunder");
  assert.equal(firstSenderTo(me, rows.slice(0, 2), true), null);
});
