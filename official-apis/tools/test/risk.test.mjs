// Token Risk on a busy token: when Blockscout counts more transfers than can be replayed in time, the holders come
// from its list and the balances that matter from the chain (api/risk.js).

import assert from "node:assert/strict";
import { test } from "node:test";
import { historyOf, holderCountOf, isBig, listedHolders, MAX_TRANSFERS } from "../api/risk.js";

const CURVE = "0x00000000000000000000000000000000000c0e00";
const POOL_MANAGER = "0x8366a39cc670b4001a1121b8f6a443a643e40951";
const LOCKER = "0x267444d099b10fb5ed7c3cc7b7c767adca574952";
const DEAD = "0x000000000000000000000000000000000000dead";
const ZERO = "0x0000000000000000000000000000000000000000";
const INFRA = new Set([CURVE, POOL_MANAGER, LOCKER, DEAD, ZERO]);
const item = (hash, value) => ({ address: { hash, is_contract: false }, value: String(value) });

test("a token is replayed up to MAX_TRANSFERS transfers; past it, or never when the count is unknown", () => {
  assert.equal(isBig({ transfers_count: "1230354" }), true);
  assert.equal(isBig({ transfers_count: String(MAX_TRANSFERS + 1) }), true);
  assert.equal(isBig({ transfers_count: String(MAX_TRANSFERS) }), false);
  assert.equal(isBig({ transfers_count: "5000" }), false);
  // Blockscout didn't answer, or doesn't know the token yet: replayed, as before.
  assert.equal(isBig(null), false);
  assert.equal(isBig({}), false);
  assert.equal(isBig({ transfers_count: "not a number" }), false);
});

test("Blockscout's list becomes holders biggest first, without the curve, the pool, the locker or burns", () => {
  const holders = listedHolders(
    [
      item(POOL_MANAGER.toUpperCase().replace("0X", "0x"), 900n * 10n ** 18n),
      item("0xAAAA000000000000000000000000000000000001", 70n * 10n ** 18n),
      item(LOCKER, 80n * 10n ** 18n),
      item("0xbbbb000000000000000000000000000000000002", 300n * 10n ** 18n),
      item(DEAD, 50n * 10n ** 18n),
      item("0xcccc000000000000000000000000000000000003", 0),
    ],
    INFRA,
  );
  assert.deepEqual(holders, [
    ["0xbbbb000000000000000000000000000000000002", 300n * 10n ** 18n],
    ["0xaaaa000000000000000000000000000000000001", 70n * 10n ** 18n],
  ]);
});

test("the holder count is Blockscout's, less the curve, pool, locker and dead address when they hold some", () => {
  // ZZZ on Dec 11, 2026: 10,639 listed; the pool, the locker and the dead address hold tokens, the curve doesn't.
  assert.equal(holderCountOf({ token_holders_count: "10639" }, [0n, 34n, 81n, 2n]), 10636);
  assert.equal(holderCountOf({ token_holders_count: "2" }, [5n, 5n, 5n, 5n]), 0);
  assert.equal(holderCountOf({}, [0n]), null);
});

test("a busy token's answer says what it was read from", () => {
  const h = historyOf({ transfers_count: "1230354" });
  assert.equal(h.transfers, 1230354);
  assert.match(h.note, /Blockscout's list/);
  assert.match(h.note, /last day/);
});
