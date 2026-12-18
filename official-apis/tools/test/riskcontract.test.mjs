// Token Risk for a Robinhood Chain token the launchpad didn't launch: the contract's facts and flags
// (api/_riskcontract.js), and the holder sorting it shares with Base (api/_riskbase.js). No network.

import assert from "node:assert/strict";
import { test } from "node:test";
import { adminOf, contractFacts, contractFlags, LAUNCHPAD_TOKEN, NOT_LAUNCHPAD_NOTE } from "../api/_riskcontract.js";
import { sortListed } from "../api/_riskbase.js";

const IMPL = "0x68184c449e1a8f34fa18d289737129fd27b66f8f";
const OWNER = "0xcfa0388f5ddf905fdc08c45c716c15dc10a14c6f";
const ZERO = "0x0000000000000000000000000000000000000000";
const DEAD = "0x000000000000000000000000000000000000dead";

test("a verified upgradeable proxy with an owner, as Blockscout and the chain describe USDG", () => {
  const about = { name: "ERC1967Proxy", is_verified: true, is_scam: false, proxy_type: "eip1967", implementations: [{ address_hash: "0x68184C449E1a8f34fA18d289737129FD27B66f8F", name: "USDG" }] };
  const c = contractFacts(about, { owner: "0xCFA0388f5ddf905fdc08c45c716c15dc10a14c6f", paused: false, admin: null });
  assert.deepEqual(c, {
    name: "ERC1967Proxy",
    verified: true,
    scam: false,
    proxy: { type: "eip1967", upgradeable: true, implementation: IMPL, admin: null },
    owner: OWNER,
    ownerRenounced: false,
    paused: false,
  });
  // 1 point each: many sound tokens are upgradeable and owned, so together they stay low.
  assert.deepEqual(contractFlags(c).map(([points]) => points), [1, 1]);
});

test("a minimal clone can't be upgraded, and a smart wallet's delegation isn't a proxy", () => {
  const clone = contractFacts({ is_verified: true, proxy_type: "eip1167", implementations: [{ address_hash: IMPL }] });
  assert.equal(clone.proxy.upgradeable, false);
  assert.deepEqual(contractFlags(clone), []);
  assert.equal(contractFacts({ is_verified: true, proxy_type: "eip7702" }).proxy, null);
});

test("an owner of zero or dead has renounced; no owner() function means nothing is said about it", () => {
  assert.equal(contractFacts({}, { owner: ZERO }).ownerRenounced, true);
  assert.equal(contractFacts({}, { owner: DEAD }).ownerRenounced, true);
  assert.equal(contractFacts({}, { owner: null }).ownerRenounced, null);
  assert.equal(contractFacts({}, { owner: "not an address" }).owner, null);
  assert.deepEqual(contractFlags(contractFacts({ is_verified: true }, { owner: ZERO })), []);
});

test("paused and marked as a scam weigh 3 points, unverified source 2", () => {
  const bad = contractFacts({ is_verified: false, is_scam: true }, { paused: true });
  const flags = contractFlags(bad);
  assert.deepEqual(flags.map(([points]) => points), [3, 3, 2]);
  assert.match(flags[0][1], /paused/);
  assert.match(flags[1][1], /scam/);
  assert.match(flags[2][1], /isn't verified/);
  // Blockscout not saying whether it's verified is not the same as unverified.
  assert.equal(contractFacts({}).verified, null);
  assert.deepEqual(contractFlags(contractFacts({})), []);
});

test("an EIP-1967 admin slot names the admin; an empty slot names none", () => {
  const word = `0x000000000000000000000000a3acd31afb851b4eb9dad00f5204c01d924267df`;
  assert.equal(adminOf(word), "0xa3acd31afb851b4eb9dad00f5204c01d924267df");
  assert.equal(contractFacts({ proxy_type: "eip1967" }, { admin: adminOf(word) }).proxy.admin, "0xa3acd31afb851b4eb9dad00f5204c01d924267df");
  assert.equal(contractFacts({ proxy_type: "eip1967" }, { admin: adminOf(`0x${"0".repeat(64)}`) }).proxy.admin, null);
  assert.equal(adminOf(null), null);
});

test("the launchpad's own token contract and the note are named for risk.js", () => {
  assert.equal(LAUNCHPAD_TOKEN, "PonsV2LauncherToken");
  assert.match(NOT_LAUNCHPAD_NOTE, /checks.notRun/);
});

test("listed holders are sorted: wallets and smart wallets are people, pools and launch contracts by name, unnamed left for the pool check", () => {
  const known = { pools: new Set(), launch: new Set(), people: new Set(), unnamed: new Set() };
  const item = (hash, address) => ({ address: { hash, ...address }, value: "1" });
  sortListed(
    [
      item("0xA1", { is_contract: false }),
      item("0xa2", { is_contract: true, proxy_type: "eip7702" }),
      item("0xa3", { is_contract: true, name: "UniswapV3Pool" }),
      item("0xa4", { is_contract: true, name: "VaultV2" }),
      item("0xa5", { is_contract: true, name: "TokenVesting" }),
      item("0xa6", { is_contract: true, name: "Morpho" }),
      item("0xa7", { is_contract: true }),
    ],
    known,
    /lock|vesting|bonding|curve|launch|airdrop/i,
  );
  assert.deepEqual([...known.people], ["0xa1", "0xa2", "0xa4", "0xa6"]);
  assert.deepEqual([...known.pools], ["0xa3"]);
  assert.deepEqual([...known.launch], ["0xa5"]);
  assert.deepEqual([...known.unnamed], ["0xa7"]);
  // Base's names still set a vault apart as a launch contract (Clanker's vaults).
  const base = { pools: new Set(), launch: new Set(), people: new Set(), unnamed: new Set() };
  sortListed([item("0xb1", { is_contract: true, name: "ClankerVault" })], base);
  assert.deepEqual([...base.launch], ["0xb1"]);
});
