// Time locks the creator analysis can read (Dev Wallet Tracker, dev.js).
//
// A contract's name proves nothing: anyone can publish a contract called "Locker" that hands the tokens back the next
// day. So a transfer only counts as a lock when it went to a locker whose published code was read, and what the lock
// is worth comes from the locker itself: whose the tokens are, and from which date they can leave. A lock that opens
// next week says little; one that is already open says nothing.
//
// The lockers below were read on Sourcify on Dec 4, 2026 (chain 4663, full source). In both, locked tokens leave only
// to the lock's owner and only from its date, the date can be moved later and never earlier, and no admin can move
// locked tokens. The owner of a lock can hand it to another wallet, so each lock is listed with its owner today.
//
// The launchpad's own launch locker (0x2674…4952) isn't here: it gets its tokens from the launchpad at graduation,
// never from the creator, and has no way to send them out. dev.js classes a creator's transfer to it as locked for good.

import { parseAbi } from "viem";

const simpleAbi = parseAbi([
  "struct Lock { address owner; address token; uint256 amount; uint256 unlockTime; bool withdrawn; }",
  "function locksByToken(address token) view returns (uint256[])",
  "function getLock(uint256 id) view returns (Lock)",
]);
// PinkLock's interface, which PinkLock02 keeps: tgeDate is the unlock date of a plain lock, and of a vesting lock the
// date its first share comes out (tgeBps), with a further share (cycleBps) every `cycle` seconds after it.
const pinkAbi = parseAbi([
  "struct Lock { uint256 id; address token; address owner; uint256 amount; uint256 lockDate; uint256 tgeDate; uint256 tgeBps; uint256 cycle; uint256 cycleBps; uint256 unlockedAmount; string description; }",
  "function totalLockCountForToken(address token) view returns (uint256)",
  "function getLocksForToken(address token, uint256 start, uint256 end) view returns (Lock[])",
]);

const MAX_LOCKS = 20; // per locker and token: the newest ones
const low = (a) => String(a ?? "").toLowerCase();

/** A token's locks in a locker with locksByToken + getLock (RobinhoodLocker). Withdrawn locks are left out. */
async function readSimple(client, locker, token) {
  const ids = (await client.readContract({ address: locker, abi: simpleAbi, functionName: "locksByToken", args: [token] })).slice(-MAX_LOCKS);
  const locks = await Promise.all(ids.map((id) => client.readContract({ address: locker, abi: simpleAbi, functionName: "getLock", args: [id] })));
  return locks
    .map((l, i) => ({ id: ids[i].toString(), owner: low(l.owner), amount: l.withdrawn ? 0n : l.amount, unlocksAt: Number(l.unlockTime), vesting: null }))
    .filter((l) => l.amount > 0n);
}

/** A token's locks in a PinkLock-style locker (PinkLock02). A plain lock leaves the list once it's taken out. */
async function readPink(client, locker, token) {
  const count = await client.readContract({ address: locker, abi: pinkAbi, functionName: "totalLockCountForToken", args: [token] });
  if (count === 0n) return []; // getLocksForToken reverts on an empty list
  const start = count > BigInt(MAX_LOCKS) ? count - BigInt(MAX_LOCKS) : 0n;
  const locks = await client.readContract({ address: locker, abi: pinkAbi, functionName: "getLocksForToken", args: [token, start, count - 1n] });
  return locks
    .map((l) => ({
      id: l.id.toString(),
      owner: low(l.owner),
      amount: l.amount > l.unlockedAmount ? l.amount - l.unlockedAmount : 0n,
      unlocksAt: Number(l.tgeDate),
      vesting: l.tgeBps > 0n ? { firstPercent: Number(l.tgeBps) / 100, everyDays: Number(l.cycle) / 86_400, eachPercent: Number(l.cycleBps) / 100 } : null,
    }))
    .filter((l) => l.amount > 0n);
}

export const TIME_LOCKS = {
  robinhood: {
    "0xd0f7d8c6e9f6d80c297bebe4f7fd1b9c8125c32f": { name: "RobinhoodLocker", read: readSimple },
    // The contract's name on Blockscout, as Holders & Bundles shows it (Sourcify has the same contract as BDFLock02). A
    // contract's name says nothing about who runs it: never PinkSale's own locker.
    "0xbe0b139abc90723af76a89d3051f60ba1b64c8d9": { name: "PinkLock02", read: readPink },
  },
  // None read yet on Base: a transfer to a contract that calls itself a locker counts as sent there.
  base: {},
};

/** The known time lock at this address on this chain, or null. */
export const timeLockAt = (chain, address) => TIME_LOCKS[chain?.key]?.[low(address)] ?? null;

/** The token's live locks in these lockers: [{ locker, lockerName, id, owner, amount, unlocksAt, vesting }]. Throws when a locker can't be read. */
export async function readLocks(chain, lockers, token) {
  const lists = await Promise.all(
    lockers.map(async (locker) => {
      const known = timeLockAt(chain, locker);
      if (!known) return [];
      return (await known.read(chain.client, locker, token)).map((l) => ({ locker: low(locker), lockerName: known.name, ...l }));
    }),
  );
  return lists.flat();
}

/** A lock opening later than this counts in the token's favour; sooner, it is only shown. */
export const LOCK_GOOD_DAYS = 30;

/**
 * The part of a token's supply that known time locks hold for LOCK_GOOD_DAYS or more, whoever owns the locks: nobody can sell it, so
 * it isn't one large wallet's. `held` is what each locker holds now (Map(address -> raw)), and a lock never counts for more than that.
 * A vesting lock counts from its first date. { byLocker: Map(address -> raw), total, list: [{ locker, name, raw, unlocksAt }] }. Pure.
 */
export function lockedAway(locks, held, now = Date.now()) {
  const from = now / 1000 + LOCK_GOOD_DAYS * 86_400;
  const byLocker = new Map();
  const list = [];
  for (const [locker, group] of Map.groupBy((locks ?? []).filter((l) => l.unlocksAt >= from), (l) => l.locker)) {
    const sum = group.reduce((s, l) => s + l.amount, 0n);
    const raw = sum < (held.get(locker) ?? 0n) ? sum : (held.get(locker) ?? 0n);
    if (raw <= 0n) continue;
    byLocker.set(locker, raw);
    list.push({ locker, name: group[0].lockerName, raw, unlocksAt: Math.min(...group.map((l) => l.unlocksAt)) });
  }
  return { byLocker, total: [...byLocker.values()].reduce((s, v) => s + v, 0n), list };
}

const day = (unix) => new Date(unix * 1000).toISOString().slice(0, 10);

/**
 * What the creator's locks say today. `sentRaw` is everything the creator ever sent to these lockers; `locks` what the
 * lockers hold for this token now (null when they couldn't be read); `pct` turns a raw amount into percent of supply.
 *
 * Only locks the creator still owns count: one handed to another wallet pays out to that wallet. A vesting lock counts
 * as open from its first date, since part of it can leave from then on.
 */
export function lockFacts({ locks, creator, sentRaw, pct, now = Date.now() }) {
  if (!locks) return { read: false, sentPercent: pct(sentRaw), lockedPercent: null, openPercent: null, nextUnlockAt: null, list: [] };
  const nowSec = now / 1000;
  const own = locks.filter((l) => l.owner === low(creator));
  const closed = own.filter((l) => l.unlocksAt > nowSec);
  const open = own.filter((l) => l.unlocksAt <= nowSec);
  const sum = (list) => list.reduce((s, l) => s + l.amount, 0n);
  const next = closed.length ? Math.min(...closed.map((l) => l.unlocksAt)) : null;
  return {
    read: true,
    sentPercent: pct(sentRaw),
    lockedPercent: pct(sum(closed)),
    openPercent: pct(sum(open)),
    nextUnlockAt: next === null ? null : new Date(next * 1000).toISOString(),
    list: own.map((l) => ({
      locker: l.locker,
      lockerName: l.lockerName,
      id: l.id,
      percent: pct(l.amount),
      unlocksAt: new Date(l.unlocksAt * 1000).toISOString(),
      open: l.unlocksAt <= nowSec,
      vesting: l.vesting,
    })),
  };
}

/**
 * The flags for the creator's time locks: [{ severity, code, text, extra }]. A lock is "good" only when its date was
 * read and is at least LOCK_GOOD_DAYS away. Everything else is information: a short lock, an open one, tokens that
 * went to a locker and aren't in a lock of the creator's any more, and terms that couldn't be read.
 */
export function lockFlags(facts, now = Date.now()) {
  if (!(facts.sentPercent > 0)) return [];
  const sent = `${facts.sentPercent.toFixed(2)}%`;
  if (!facts.read) return [{ severity: "info", code: "creator_locked", text: `The creator sent ${sent} of the supply to a time lock. Its date couldn't be read this time`, extra: { unlocksAt: null } }];
  const out = [];
  if (facts.lockedPercent > 0) {
    const days = Math.floor((Date.parse(facts.nextUnlockAt) - now) / 86_400_000);
    const far = days >= LOCK_GOOD_DAYS;
    const several = facts.list.filter((l) => !l.open).length > 1;
    const until = `${several ? "the first opens on" : "until"} ${day(Date.parse(facts.nextUnlockAt) / 1000)}`;
    out.push({
      severity: far ? "good" : "info",
      code: "creator_locked",
      text: `The creator has ${facts.lockedPercent.toFixed(2)}% of the supply in a time lock, ${until}${far ? "" : ` (${days < 1 ? "less than a day" : `${days} day${days === 1 ? "" : "s"}`} from now)`}`,
      extra: { unlocksAt: facts.nextUnlockAt },
    });
  }
  if (facts.openPercent > 0) {
    out.push({ severity: "info", code: "creator_lock_open", text: `A time lock holding ${facts.openPercent.toFixed(2)}% of the supply for the creator has reached its date: those tokens can be taken out`, extra: {} });
  }
  if (!(facts.lockedPercent > 0) && !(facts.openPercent > 0)) {
    out.push({ severity: "info", code: "creator_lock_ended", text: `The creator sent ${sent} of the supply to a time lock and has no lock of their own there now: it was taken out, or the lock belongs to another wallet`, extra: {} });
  }
  return out;
}
