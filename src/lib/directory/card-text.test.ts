// The words on the directory's cards. Run: npx tsx --test src/lib/directory/card-text.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { chainLine, plainText } from "@/lib/directory/card-text";

test("chains read as a short line, the filtered one first and test networks left out", () => {
  assert.equal(chainLine([]), "");
  assert.equal(chainLine(["base"]), "Base");
  assert.equal(chainLine(["base", "solana"]), "Base and Solana");
  assert.equal(chainLine(["base", "solana"], "solana"), "Solana and Base");
  assert.equal(chainLine(["base", "solana", "polygon", "arbitrum"]), "Base, Solana and 2 more");
  assert.equal(chainLine(["base", "eip155:24101"]), "Base and 1 more");
  assert.equal(chainLine(["hyperliquid:mainnet", "base", "solana"]), "Base, Solana and 1 more");
  assert.equal(chainLine(["base", "base-sepolia"]), "Base");
  assert.equal(chainLine(["base-sepolia"]), "Base Sepolia");
});

test("a listing's text loses its marks and line breaks, not its words", () => {
  assert.equal(plainText("**Weather**\nfor `any` city, see [the docs](https://example.net)"), "Weather for any city, see the docs");
  assert.equal(plainText("snake_case stays"), "snake_case stays");
  assert.equal(plainText(null), "");
});
