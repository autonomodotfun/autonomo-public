// Offline tests for the provider bond's rules: no network, no database.
// Run: npx tsx --test src/lib/trust/bond-rules.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeFunctionData } from "viem";
import {
  approveAbi,
  bondAbi,
  bondStanding,
  bondTokensFor,
  carriedHiddenUntil,
  carriesSlash,
  depositCalls,
  earlierPayees,
  EXECUTION_GRACE_S,
  foldSlashLogs,
  lockStanding,
  openSlashStatus,
  requestWithdrawCall,
  shortOfMinimum,
  SLASH_INTERVAL_S,
  slashIsLive,
  withdrawReadyIfAsked,
  type BondState,
  type SlashLog,
} from "@/lib/trust/bond-rules";

const T = 10n ** 18n;
const MIN = 460_000n * T;
const NOW = 1_800_000_000;
const none: BondState = { amount: 0n, pendingWithdraw: 0n, withdrawReadyAt: 0, nextSlashAt: 0, openSlashId: 0n };

test("a wallet at the minimum is bonded, one token under is not", () => {
  assert.equal(bondStanding({ ...none, amount: MIN }, MIN, NOW).bonded, true);
  assert.equal(bondStanding({ ...none, amount: MIN - 1n }, MIN, NOW).bonded, false);
  assert.equal(bondStanding(none, MIN, NOW).bonded, false);
});

test("an amount the creator asked to take out stops counting at once", () => {
  const s = bondStanding({ ...none, amount: MIN + 100n * T, pendingWithdraw: 101n * T, withdrawReadyAt: NOW + 14 * 86400 }, MIN, NOW);
  assert.equal(s.active, MIN - T);
  assert.equal(s.bonded, false);
});

test("a minimum of zero bonds nobody, as in the contract", () => {
  assert.equal(bondStanding({ ...none, amount: MIN }, 0n, NOW).meets, false);
});

test("after a slash the badge is hidden for 30 days, even above the minimum", () => {
  const slashedAt = NOW - 86400;
  const s = { ...none, amount: MIN * 2n, nextSlashAt: slashedAt + SLASH_INTERVAL_S };
  const during = bondStanding(s, MIN, NOW);
  assert.equal(during.meets, true);
  assert.equal(during.bonded, false);
  assert.equal(during.hiddenUntil, slashedAt + SLASH_INTERVAL_S);
  const after = bondStanding(s, MIN, slashedAt + SLASH_INTERVAL_S);
  assert.equal(after.bonded, true);
  assert.equal(after.hiddenUntil, null);
});

test("an open slash that has not run does not hide the badge", () => {
  assert.equal(bondStanding({ ...none, amount: MIN, openSlashId: 3n }, MIN, NOW).bonded, true);
});

test("an open slash waits, can run for 7 days, then is expired", () => {
  assert.equal(openSlashStatus(NOW + 1, NOW), "waiting");
  assert.equal(openSlashStatus(NOW, NOW), "ready");
  assert.equal(openSlashStatus(NOW - EXECUTION_GRACE_S, NOW), "ready");
  assert.equal(openSlashStatus(NOW - EXECUTION_GRACE_S - 1, NOW), "expired");
});

test("a voided slash is voided whatever its window says, and only waiting or ready slashes can still run", () => {
  assert.equal(openSlashStatus(NOW + 1, NOW, true), "voided");
  assert.equal(openSlashStatus(NOW, NOW, true), "voided");
  assert.equal(openSlashStatus(NOW - EXECUTION_GRACE_S - 1, NOW, true), "voided");
  assert.deepEqual(
    (["waiting", "ready", "expired", "voided", "executed", "cancelled"] as const).filter(slashIsLive),
    ["waiting", "ready"],
  );
});

test("the site reads the slash that can still run, not the last one stored", () => {
  const reads: string[] = bondAbi.filter((x) => x.type === "function").map((x) => x.name);
  assert.ok(reads.includes("activeSlashOf"));
  assert.ok(!reads.includes("openSlashOf"));
});

const WALLET_A = "0x00000000000000000000000000000000000000Aa";
const WALLET_B = "0x00000000000000000000000000000000000000bB";
const PAYER = "0x00000000000000000000000000000000000000Cc";
const ZERO = "0x0000000000000000000000000000000000000000";
const REASON = `0x${"ab".repeat(32)}` as const;
let block = 100n;
const at = () => ({ transactionHash: `0xtx${block}`, blockNumber: block++ });
const proposed = (id: bigint, provider: string, payer = PAYER): SlashLog => ({
  ...at(),
  eventName: "SlashProposed",
  args: { id, provider, payer, amount: 5n * T, reason: REASON, executableAt: BigInt(NOW) },
});
const voidedAll = (): SlashLog => ({ ...at(), eventName: "SlashesVoided", args: { newEpoch: 1n } });

test("a slash list from the contract's events: newest first, wallets lowercased, a zero payer means all burned", () => {
  const [two, one] = foldSlashLogs([proposed(1n, WALLET_A), proposed(2n, WALLET_B, ZERO)]);
  assert.equal(one.id, 1);
  assert.equal(one.provider, WALLET_A.toLowerCase());
  assert.equal(one.payer, PAYER.toLowerCase());
  assert.equal(one.amount, (5n * T).toString());
  assert.equal(one.state, "open");
  assert.equal(one.voided, false);
  assert.equal(two.id, 2);
  assert.equal(two.payer, null);
});

test("a slash that ran or was cancelled keeps its closing transaction and amounts", () => {
  const ran: SlashLog = { ...at(), eventName: "SlashExecuted", args: { id: 1n, provider: WALLET_A, refunded: 2n * T, burned: 3n * T } };
  const cancelled: SlashLog = { ...at(), eventName: "SlashCancelled", args: { id: 2n, provider: WALLET_B } };
  const [two, one] = foldSlashLogs([proposed(1n, WALLET_A), proposed(2n, WALLET_B), ran, cancelled]);
  assert.equal(one.state, "executed");
  assert.equal(one.refunded, (2n * T).toString());
  assert.equal(one.burned, (3n * T).toString());
  assert.equal(one.closedTx, ran.transactionHash);
  assert.equal(one.closedBlock, ran.blockNumber);
  assert.equal(two.state, "cancelled");
  assert.equal(two.refunded, null);
  assert.equal(two.closedTx, cancelled.transactionHash);
});

test("replacing the slasher voids the slashes open at that moment, not one that already ran or one opened later", () => {
  const ran: SlashLog = { ...at(), eventName: "SlashExecuted", args: { id: 1n, provider: WALLET_A, refunded: 0n, burned: 5n * T } };
  const logs = [proposed(1n, WALLET_A), ran, proposed(2n, WALLET_B), voidedAll(), proposed(3n, WALLET_A)];
  const [three, two, one] = foldSlashLogs(logs);
  assert.equal(one.state, "executed");
  assert.equal(one.voided, false);
  assert.equal(two.state, "open");
  assert.equal(two.voided, true);
  assert.equal(three.state, "open");
  assert.equal(three.voided, false);
});

test("a voided slash that is cleared afterwards reads as cancelled", () => {
  const cleared: SlashLog = { ...at(), eventName: "SlashCancelled", args: { id: 1n, provider: WALLET_A } };
  const [one] = foldSlashLogs([proposed(1n, WALLET_A), voidedAll(), cleared]);
  assert.equal(one.state, "cancelled");
  assert.equal(one.voided, true);
  assert.equal(one.closedTx, cleared.transactionHash);
});

test("an event for a slash opened before the search began is skipped, not invented", () => {
  const cancelled: SlashLog = { ...at(), eventName: "SlashCancelled", args: { id: 9n, provider: WALLET_A } };
  assert.deepEqual(foldSlashLogs([cancelled, voidedAll()]), []);
});

test("$100 becomes whole tokens at the weekly price, rounded to 10,000", () => {
  assert.equal(bondTokensFor(100, 0.0001693, 100_000), 590_000);
  assert.equal(bondTokensFor(100, 0.0001414, 100_000), 710_000);
  assert.equal(bondTokensFor(100, 0.00022, 100_000), 450_000);
});

test("the amount never goes under the contract's own minimum", () => {
  assert.equal(bondTokensFor(100, 0.01, 100_000), 100_000);
  assert.equal(bondTokensFor(100, 1, 0), 10_000);
});

test("a price that can't be right is refused instead of bonding everyone", () => {
  assert.throws(() => bondTokensFor(100, 0, 100_000));
  assert.throws(() => bondTokensFor(100, Number.NaN, 100_000));
});

test("a wallet that qualifies is locked at the weekly amount", () => {
  const r = lockStanding(null, 590_000, 590_000n * T);
  assert.deepEqual(r, { tokens: 590_000, locked: true, change: "insert", saveTokens: 590_000 });
  assert.equal(lockStanding(null, 590_000, 589_999n * T).change, "none");
});

test("when the price falls, a locked wallet keeps its badge at its old amount", () => {
  const r = lockStanding(590_000, 710_000, 600_000n * T);
  assert.equal(r.locked, true);
  assert.equal(r.tokens, 590_000);
  assert.equal(r.change, "none");
});

test("when the price rises, the locked amount moves down with it", () => {
  const r = lockStanding(590_000, 450_000, 600_000n * T);
  assert.equal(r.tokens, 450_000);
  assert.equal(r.change, "lower");
  assert.equal(r.saveTokens, 450_000);
});

test("falling below the locked amount drops the lock, and the weekly amount applies again", () => {
  const r = lockStanding(590_000, 710_000, 500_000n * T);
  assert.deepEqual(r, { tokens: 710_000, locked: false, change: "drop", saveTokens: 590_000 });
});

test("a withdrawal waits out the cooldown, but never past the day a second slash becomes possible", () => {
  const DAY = 86400;
  const cooldown = 14 * DAY;
  // Never slashed, or the 30 days are over: the full cooldown.
  assert.equal(withdrawReadyIfAsked(NOW, cooldown, 0), NOW + cooldown);
  assert.equal(withdrawReadyIfAsked(NOW, cooldown, NOW - DAY), NOW + cooldown);
  assert.equal(withdrawReadyIfAsked(NOW, cooldown, NOW), NOW + cooldown);
  // Slashed 25 days ago: a second slash is 5 days away, so the wait ends then.
  assert.equal(withdrawReadyIfAsked(NOW, cooldown, NOW + 5 * DAY), NOW + 5 * DAY);
  // Slashed 10 days ago: the cooldown ends first, 6 days before a second slash is possible.
  assert.equal(withdrawReadyIfAsked(NOW, cooldown, NOW + 20 * DAY), NOW + cooldown);
  assert.equal(withdrawReadyIfAsked(NOW, cooldown, NOW + cooldown), NOW + cooldown);
});

test("what is missing to reach the minimum", () => {
  assert.equal(shortOfMinimum(none, MIN), MIN);
  assert.equal(shortOfMinimum({ ...none, amount: MIN }, MIN), 0n);
  assert.equal(shortOfMinimum({ ...none, amount: MIN, pendingWithdraw: 10n * T }, MIN), 10n * T);
});

test("bonding approves exactly the amount, to the bond contract, then deposits it", () => {
  const token = "0xE83C85E1eaD16FCFe85401E2b337Fb4FB5B5cC96";
  const bond = "0x00000000000000000000000000000000000b0d01";
  const [approve, deposit] = depositCalls(token, bond, MIN);
  assert.equal(approve.to, token);
  const a = decodeFunctionData({ abi: approveAbi, data: approve.data });
  assert.equal(a.functionName, "approve");
  assert.equal(String(a.args[0]).toLowerCase(), bond);
  assert.equal(a.args[1], MIN);
  assert.equal(deposit.to, bond);
  const d = decodeFunctionData({ abi: bondAbi, data: deposit.data });
  assert.equal(d.functionName, "deposit");
  assert.deepEqual(d.args, [MIN]);
});

test("a withdrawal request carries its amount", () => {
  const call = requestWithdrawCall("0x00000000000000000000000000000000000b0d01", 5n * T);
  const d = decodeFunctionData({ abi: bondAbi, data: call.data });
  assert.equal(d.functionName, "requestWithdraw");
  assert.deepEqual(d.args, [5n * T]);
});

// ---------- a slash follows the API ----------

const DAY_S = 86400;
const OWNER = "0x00000000000000000000000000000000000000A1";
const SAFE_1 = "0x00000000000000000000000000000000000000B2";
const SAFE_2 = "0x00000000000000000000000000000000000000C3";
const lower = (a: string) => a.toLowerCase();

test("an API that never moved has no earlier wallets", () => {
  assert.deepEqual(earlierPayees([], OWNER), []);
});

test("setting a first Safe leaves the sign-in wallet behind as an earlier wallet", () => {
  assert.deepEqual(earlierPayees([{ from: OWNER, to: SAFE_1, at: NOW }], SAFE_1), [{ wallet: lower(OWNER), until: NOW }]);
});

test("a second move leaves the first Safe behind too: a payout change names the sign-in wallet as `from` every time", () => {
  const switches = [
    { from: OWNER, to: SAFE_1, at: NOW },
    { from: OWNER, to: SAFE_2, at: NOW + 10 * DAY_S },
  ];
  assert.deepEqual(earlierPayees(switches, SAFE_2), [
    { wallet: lower(OWNER), until: NOW },
    { wallet: lower(SAFE_1), until: NOW + 10 * DAY_S },
  ]);
});

test("a wallet the API came back to is not an earlier wallet", () => {
  const switches = [
    { from: OWNER, to: SAFE_1, at: NOW },
    { from: OWNER, to: OWNER, at: NOW + 5 * DAY_S },
  ];
  assert.deepEqual(earlierPayees(switches, OWNER), [{ wallet: lower(SAFE_1), until: NOW + 5 * DAY_S }]);
});

test("a slash on an earlier wallet counts when it was opened before the move, or in the 30 days after", () => {
  const earlier = [{ wallet: lower(OWNER), until: NOW }];
  assert.equal(carriesSlash(earlier, { provider: lower(OWNER), proposedAt: NOW - 3 * DAY_S }), true, "opened, then the API moved");
  assert.equal(carriesSlash(earlier, { provider: lower(OWNER), proposedAt: NOW + DAY_S }), true, "moved first, slashed the day after");
  assert.equal(carriesSlash(earlier, { provider: lower(OWNER), proposedAt: NOW + SLASH_INTERVAL_S }), true);
  assert.equal(carriesSlash(earlier, { provider: lower(OWNER), proposedAt: NOW + SLASH_INTERVAL_S + 1 }), false, "about what the wallet did without this API");
  assert.equal(carriesSlash(earlier, { provider: lower(SAFE_2), proposedAt: NOW }), false, "another wallet");
  assert.equal(carriesSlash([], { provider: lower(OWNER), proposedAt: NOW }), false);
});

test("a carried slash hides the badge for 30 days from when it ran, and only if it ran", () => {
  const ran = NOW - 5 * DAY_S;
  assert.equal(carriedHiddenUntil([{ state: "executed", closedAt: ran }], NOW), ran + SLASH_INTERVAL_S);
  assert.equal(carriedHiddenUntil([{ state: "executed", closedAt: NOW - SLASH_INTERVAL_S }], NOW), null, "the 30 days are over");
  assert.equal(carriedHiddenUntil([{ state: "open", closedAt: null }, { state: "cancelled", closedAt: NOW - DAY_S }], NOW), null, "open or cancelled: nothing ran");
  assert.equal(
    carriedHiddenUntil([{ state: "executed", closedAt: NOW - 40 * DAY_S }, { state: "executed", closedAt: ran }], NOW),
    ran + SLASH_INTERVAL_S,
    "the latest one decides",
  );
  assert.equal(carriedHiddenUntil([], NOW), null);
});
