// ETH's dollar price for the Smart Money index: Chainlink's ETH/USD rounds on Base, kept in the index's own database
// (sm_eth). Until Dec 23, 2026 they were read from Token Chart's database, which the index's run every minute then kept
// awake all day for nothing else.
//
// The feed's rounds are numbered one after another within a phase (the high bits of the id), and a round comes every few
// minutes (601 in 55 hours, 28 seconds apart at the least; measured Dec 23, 2026). So a run already has the newest one
// from latestRound, and asks for others only when it skipped some: usually none.

import { latestRound, pricerOf, roundsById } from "./_chartindex.js";
import { getSmState, setSmState, smRounds, writeRounds } from "./_smstore.js";

/** How many rounds back the first run reads (about nine hours), and the first after the feed moved to a new phase. */
export const FIRST_ROUNDS = 100n;
/** The most rounds one run reads: about a week of them. After a longer stop the next runs read the rest. */
export const MOST_ROUNDS = 2_000n;

const PHASE_BITS = 64n;
const smaller = (a, b) => (a < b ? a : b);
const bigger = (a, b) => (a > b ? a : b);

/** The rounds to ask for by id, oldest first: those after `last` (the newest one stored, or null) and before `newest`,
 * which is known already. */
export function roundsMissing(last, newest) {
  const firstOfPhase = ((newest >> PHASE_BITS) << PHASE_BITS) + 1n;
  const from = last !== null && last >> PHASE_BITS === newest >> PHASE_BITS ? last + 1n : bigger(newest - FIRST_ROUNDS, firstOfPhase);
  const to = smaller(newest - 1n, from + MOST_ROUNDS - 1n);
  return to < from ? [] : Array.from({ length: Number(to - from + 1n) }, (_, i) => from + BigInt(i));
}

/**
 * Stores the rounds made since the last run and returns the newest one. When the missing ones can't be read, nothing is
 * stored and the run goes on with the rounds it has: the next run asks for the same ones again.
 */
export async function syncRounds(db, { latest = latestRound, byId = roundsById } = {}) {
  const [round, stored] = await Promise.all([latest(), getSmState(db, "eth_round")]);
  const last = stored === null ? null : BigInt(stored);
  // The same round as the last run's, or an older one from a node that is behind.
  if (last !== null && last >= round.id) return round;
  const missing = roundsMissing(last, round.id);
  let found;
  try {
    found = missing.length ? await byId(missing) : [];
  } catch (e) {
    // shortMessage leaves out the RPC address, which can carry a provider key.
    console.error("smart money index: ETH rounds not read:", e?.shortMessage ?? e?.name ?? "error");
    return round;
  }
  if (found.length < missing.length) console.error(`smart money index: ${missing.length - found.length} of ${missing.length} ETH rounds aren't in the feed`);
  const upTo = missing.at(-1) ?? round.id - 1n;
  const caughtUp = upTo === round.id - 1n;
  const add = writeRounds(caughtUp ? [...found, round] : found);
  await db.tx([...(add ? [add] : []), setSmState("eth_round", caughtUp ? round.id : upTo)]);
  return round;
}

/** ETH's dollar price at any time between `from` and `to` (seconds), from the stored rounds and the newest one. */
export const smPricer = async (db, from, to, newest) => pricerOf([...(await smRounds(db, from, to)), newest]);
