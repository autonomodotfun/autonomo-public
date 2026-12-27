// Offline tests for the creator's time locks (api/_locks.js): the lockers' answers are handed in as the chain gives them.
// Run from official-apis/tools: node --test test/

import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAINS } from "../api/_lib.js";
import { classify } from "../api/dev.js";
import { LOCK_GOOD_DAYS, lockedAway, lockFacts, lockFlags, readLocks, timeLockAt } from "../api/_locks.js";

const DEV = "0x00000000000000000000000000000000000000d1";
const OTHER = "0x00000000000000000000000000000000000000a1";
const TOKEN = "0x00000000000000000000000000000000000000f0";
const SIMPLE = "0xd0f7d8c6e9f6d80c297bebe4f7fd1b9c8125c32f"; // RobinhoodLocker
const PINK = "0xbe0b139abc90723af76a89d3051f60ba1b64c8d9"; // PinkLock02
const NOW = Date.UTC(2026, 11, 4, 12);
const DAY = 86_400;
const sec = (days) => Math.floor(NOW / 1000) + days * DAY;
const SUPPLY = 1_000_000n;
const pct = (raw) => Number((raw * 1_000_000n) / SUPPLY) / 10_000;
const lock = (over = {}) => ({ locker: SIMPLE, lockerName: "RobinhoodLocker", id: "7", owner: DEV, amount: 50_000n, unlocksAt: sec(90), vesting: null, ...over });

test("only a locker whose code was read counts as a lock: a name alone doesn't", () => {
  assert.equal(timeLockAt(CHAINS.robinhood, SIMPLE).name, "RobinhoodLocker");
  assert.equal(timeLockAt(CHAINS.robinhood, PINK.toUpperCase().replace("0X", "0x")).name, "PinkLock02");
  assert.equal(timeLockAt(CHAINS.robinhood, OTHER), null);
  assert.equal(timeLockAt(CHAINS.base, SIMPLE), null); // the same address on another chain is another contract
  assert.equal(classify(false, SIMPLE, null), "locked");
  assert.equal(classify(false, PINK, null), "locked");
  assert.equal(classify(false, OTHER, null), "sent");
  assert.equal(classify(false, SIMPLE, null, CHAINS.base), "sent");
});

test("a lock that opens in three months is in the token's favour, with its date", () => {
  const facts = lockFacts({ locks: [lock()], creator: DEV, sentRaw: 50_000n, pct, now: NOW });
  assert.equal(facts.read, true);
  assert.equal(facts.lockedPercent, 5);
  assert.equal(facts.openPercent, 0);
  assert.equal(facts.nextUnlockAt, new Date(sec(90) * 1000).toISOString());
  assert.deepEqual(facts.list, [{ locker: SIMPLE, lockerName: "RobinhoodLocker", id: "7", percent: 5, unlocksAt: facts.nextUnlockAt, open: false, vesting: null }]);
  const [flag, ...rest] = lockFlags(facts, NOW);
  assert.equal(rest.length, 0);
  assert.equal(flag.severity, "good");
  assert.equal(flag.code, "creator_locked");
  assert.equal(flag.text, "The creator has 5.00% of the supply in a time lock, until 2027-03-04");
  assert.equal(flag.extra.unlocksAt, facts.nextUnlockAt);
});

test("a lock that opens soon is shown, never counted in the token's favour", () => {
  const soon = lockFlags(lockFacts({ locks: [lock({ unlocksAt: sec(3) })], creator: DEV, sentRaw: 50_000n, pct, now: NOW }), NOW);
  assert.equal(soon[0].severity, "info");
  assert.match(soon[0].text, /until 2026-12-07 \(3 days from now\)$/);
  const tomorrow = lockFlags(lockFacts({ locks: [lock({ unlocksAt: sec(0.5) })], creator: DEV, sentRaw: 50_000n, pct, now: NOW }), NOW);
  assert.match(tomorrow[0].text, /less than a day from now/);
  // The line is drawn at LOCK_GOOD_DAYS.
  const at = (days) => lockFlags(lockFacts({ locks: [lock({ unlocksAt: sec(days) })], creator: DEV, sentRaw: 50_000n, pct, now: NOW }), NOW)[0].severity;
  assert.equal(at(LOCK_GOOD_DAYS), "good");
  assert.equal(at(LOCK_GOOD_DAYS - 1), "info");
});

test("a lock that reached its date can be taken out, and says so", () => {
  const facts = lockFacts({ locks: [lock({ unlocksAt: sec(-2) })], creator: DEV, sentRaw: 50_000n, pct, now: NOW });
  assert.equal(facts.lockedPercent, 0);
  assert.equal(facts.openPercent, 5);
  assert.equal(facts.nextUnlockAt, null);
  assert.equal(facts.list[0].open, true);
  const flags = lockFlags(facts, NOW);
  assert.deepEqual(flags.map((f) => [f.severity, f.code]), [["info", "creator_lock_open"]]);
  assert.match(flags[0].text, /5\.00% of the supply for the creator has reached its date/);
});

test("several locks: the soonest date leads, and an open one is said beside it", () => {
  const facts = lockFacts({
    locks: [lock({ id: "1", amount: 20_000n, unlocksAt: sec(200) }), lock({ id: "2", amount: 10_000n, unlocksAt: sec(45) }), lock({ id: "3", amount: 5_000n, unlocksAt: sec(-1) })],
    creator: DEV, sentRaw: 35_000n, pct, now: NOW,
  });
  assert.equal(facts.lockedPercent, 3);
  assert.equal(facts.openPercent, 0.5);
  const flags = lockFlags(facts, NOW);
  assert.deepEqual(flags.map((f) => [f.severity, f.code]), [["good", "creator_locked"], ["info", "creator_lock_open"]]);
  assert.match(flags[0].text, /3\.00% of the supply in a time lock, the first opens on 2027-01-18$/);
});

test("a lock handed to another wallet, or already taken out, is no lock of the creator's", () => {
  const facts = lockFacts({ locks: [lock({ owner: OTHER })], creator: DEV, sentRaw: 50_000n, pct, now: NOW });
  assert.equal(facts.lockedPercent, 0);
  assert.deepEqual(facts.list, []);
  const flags = lockFlags(facts, NOW);
  assert.deepEqual(flags.map((f) => [f.severity, f.code]), [["info", "creator_lock_ended"]]);
  assert.match(flags[0].text, /sent 5\.00% of the supply to a time lock and has no lock of their own there now/);
  assert.deepEqual(lockFlags(lockFacts({ locks: [], creator: DEV, sentRaw: 50_000n, pct, now: NOW }), NOW).map((f) => f.code), ["creator_lock_ended"]);
});

test("terms that couldn't be read are said, never guessed, and nothing sent is nothing said", () => {
  const facts = lockFacts({ locks: null, creator: DEV, sentRaw: 50_000n, pct, now: NOW });
  assert.equal(facts.read, false);
  assert.equal(facts.lockedPercent, null);
  const flags = lockFlags(facts, NOW);
  assert.deepEqual(flags.map((f) => [f.severity, f.code]), [["info", "creator_locked"]]);
  assert.match(flags[0].text, /Its date couldn't be read this time/);
  assert.deepEqual(lockFlags(lockFacts({ locks: [], creator: DEV, sentRaw: 0n, pct, now: NOW }), NOW), []);
});

test("a vesting lock keeps its terms, and counts as open from its first date", () => {
  const vesting = { firstPercent: 10, everyDays: 30, eachPercent: 15 };
  const before = lockFacts({ locks: [lock({ locker: PINK, lockerName: "PinkLock02", vesting })], creator: DEV, sentRaw: 50_000n, pct, now: NOW });
  assert.deepEqual(before.list[0].vesting, vesting);
  assert.equal(before.lockedPercent, 5);
  const after = lockFacts({ locks: [lock({ locker: PINK, lockerName: "PinkLock02", vesting, unlocksAt: sec(-10) })], creator: DEV, sentRaw: 50_000n, pct, now: NOW });
  assert.equal(after.lockedPercent, 0);
  assert.equal(after.openPercent, 5);
});

test("reading the lockers: each in its own way, withdrawn locks left out, an empty PinkLock list never asked for", async () => {
  const calls = [];
  const client = {
    async readContract({ address, functionName, args }) {
      calls.push(`${address === SIMPLE ? "simple" : "pink"}.${functionName}`);
      if (functionName === "locksByToken") return [3n, 9n];
      if (functionName === "getLock") return args[0] === 3n
        ? { owner: DEV.toUpperCase().replace("0X", "0x"), token: TOKEN, amount: 40_000n, unlockTime: BigInt(sec(60)), withdrawn: false }
        : { owner: DEV, token: TOKEN, amount: 9_000n, unlockTime: BigInt(sec(-5)), withdrawn: true };
      if (functionName === "totalLockCountForToken") return 1n;
      if (functionName === "getLocksForToken") {
        assert.deepEqual(args, [TOKEN, 0n, 0n]);
        return [{ id: 12n, token: TOKEN, owner: DEV, amount: 30_000n, lockDate: 1n, tgeDate: BigInt(sec(20)), tgeBps: 1_000n, cycle: BigInt(30 * DAY), cycleBps: 1_500n, unlockedAmount: 5_000n, description: "team" }];
      }
      throw new Error(`unexpected ${functionName}`);
    },
  };
  const chain = { key: "robinhood", client };
  const locks = await readLocks(chain, [SIMPLE, PINK, OTHER], TOKEN);
  assert.deepEqual(locks, [
    { locker: SIMPLE, lockerName: "RobinhoodLocker", id: "3", owner: DEV, amount: 40_000n, unlocksAt: sec(60), vesting: null },
    { locker: PINK, lockerName: "PinkLock02", id: "12", owner: DEV, amount: 25_000n, unlocksAt: sec(20), vesting: { firstPercent: 10, everyDays: 30, eachPercent: 15 } },
  ]);
  assert.ok(!calls.some((c) => c.startsWith("other")));

  const empty = { key: "robinhood", client: { async readContract({ functionName }) { if (functionName === "totalLockCountForToken") return 0n; throw new Error("reverts on an empty list"); } } };
  assert.deepEqual(await readLocks(empty, [PINK], TOKEN), []);
  // A locker that can't be read fails the whole read: "couldn't read" is never taken for "no locks".
  const down = { key: "robinhood", client: { async readContract() { throw new Error("rpc down"); } } };
  await assert.rejects(readLocks(down, [SIMPLE], TOKEN));
});

test("what a time lock holds for 30 days or more is set apart; the rest still counts as held", () => {
  const list = [
    lock({ locker: PINK, lockerName: "PinkLock02", amount: 177_000n, unlocksAt: sec(44), owner: OTHER }),
    lock({ locker: PINK, lockerName: "PinkLock02", amount: 1_000n, unlocksAt: sec(-27) }), // open already
    lock({ locker: PINK, lockerName: "PinkLock02", amount: 5_000n, unlocksAt: sec(1) }), // opens tomorrow
  ];
  const away = lockedAway(list, new Map([[PINK, 183_000n]]), NOW);
  assert.deepEqual([away.total, away.byLocker.get(PINK)], [177_000n, 177_000n]);
  assert.deepEqual(away.list, [{ locker: PINK, name: "PinkLock02", raw: 177_000n, unlocksAt: sec(44) }]);
  assert.equal(lockedAway(list, new Map([[PINK, 90_000n]]), NOW).total, 90_000n, "never more than the locker holds");
  assert.deepEqual([lockedAway(null, new Map([[PINK, 1n]]), NOW).total, lockedAway([], new Map(), NOW).total], [0n, 0n], "dates that couldn't be read set nothing apart");
});
