// Watching Token Chart's index: a message to the team when it hasn't been up to date for a while, and another when it is
// back.
//
// What counts is when the index was last up to date (`caught_up_at` in chart_state, ms), so one rule covers a run that
// fails, one that can't keep up with the chain, and one that is cut off at the function's time limit and never reports.
// Runs come every 15 minutes: one or two bad ones stay quiet. One message per change, never one per run (`watch`).
// If Vercel stops calling the cron altogether, nothing here runs, and nothing is sent.

import { alertTeam } from "./_alert.js";
import { PAGE } from "./_chartindex.js";
import { getState, setState } from "./_chartstore.js";

/** The third failed run in a row comes 45 minutes after the last good one. */
export const LATE_MS = 40 * 60_000;
/** A run that never reports is only seen when the next one starts, which a failed run's own report should come before. */
const SILENT_MS = 55 * 60_000;
/** Blocks behind that still count as up to date: about 15 minutes, the time between two runs. */
const NEAR = Number(PAGE) * 3;

/**
 * Updates the watch and sends what changed. `outcome`: { started: true } before a run, { run } with the run's summary
 * after it, or { error } when it failed. Returns the title it sent, or null. A run skipped for the lock changes nothing.
 */
export async function watchChartRun(db, outcome, { now = Date.now(), send = alertTeam } = {}) {
  if (outcome.run?.skipped) return null;
  const late = (await getState(db, "watch")) === "late";
  if (outcome.run && outcome.run.behind <= NEAR) {
    await db.tx([setState("caught_up_at", now), setState("watch", "ok")]);
    if (!late) return null;
    await send("Token Chart's index is back", ["Up to date with the chain again."]);
    return "Token Chart's index is back";
  }
  const at = await getState(db, "caught_up_at");
  // The first run ever: the time counts from here.
  if (at === null) await db.query(...setState("caught_up_at", now));
  if (at === null || late || now - Number(at) < (outcome.started ? SILENT_MS : LATE_MS)) return null;
  const why = outcome.error
    ? `Last error: ${outcome.error}.`
    : outcome.run
      ? `The last run ended ${outcome.run.behind} blocks behind the chain.`
      : "The last runs ended without a word: most likely cut off at the time limit.";
  await db.query(...setState("watch", "late"));
  await send("Token Chart's index has stopped keeping up", [
    `Last up to date ${Math.round((now - Number(at)) / 60_000)} minutes ago.`,
    why,
    "Charts still answer, but each reads the missing trades from the chain itself, more every hour, until that takes too long.",
  ]);
  return "Token Chart's index has stopped keeping up";
}
