// Offline tests for what an address is, from its code (api/_lib.js kindOfCode): no network.
// Run from official-apis/tools: node --test test/

import assert from "node:assert/strict";
import { test } from "node:test";
import { isWalletKind, kindOfCode } from "../api/_lib.js";

test("no code is a wallet, an EIP-7702 delegation is a smart wallet, anything else is a contract", () => {
  assert.deepEqual(kindOfCode("0x"), { kind: "wallet", delegate: null });
  assert.deepEqual(kindOfCode(undefined), { kind: "wallet", delegate: null });
  // A Kernel smart wallet, as read from $AUTONOMO's largest holder on Dec 1, 2026.
  assert.deepEqual(kindOfCode("0xef0100d6cedde84be40893d153be9d467cd6ad37875b28"), {
    kind: "smart_wallet",
    delegate: "0xd6cedde84be40893d153be9d467cd6ad37875b28",
  });
  assert.equal(kindOfCode("0xEF0100D6CEDDE84BE40893D153BE9D467CD6AD37875B28").kind, "smart_wallet");
  assert.equal(kindOfCode("0x6080604052348015600f57600080fd5b50").kind, "contract");
  // The prefix alone, or a longer code that starts with it, is not a delegation.
  assert.equal(kindOfCode("0xef0100").kind, "contract");
  assert.equal(kindOfCode("0xef0100d6cedde84be40893d153be9d467cd6ad37875b2800").kind, "contract");
});

test("smart wallets count as wallets; contracts and the pool don't", () => {
  assert.equal(isWalletKind("wallet"), true);
  assert.equal(isWalletKind("smart_wallet"), true);
  assert.equal(isWalletKind("contract"), false);
  assert.equal(isWalletKind("pool"), false);
  assert.equal(isWalletKind(null), false);
});
