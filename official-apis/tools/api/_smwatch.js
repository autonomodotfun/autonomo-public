// Watching the Smart Money index: after each run, a message to the team when it starts failing or falls behind, and
// another when it is back. From Dec 7 to Dec 11, 2026 every run failed on the same page and only the logs knew.
//
// One message per change, never one per run: the state is kept in sm_state (`watch`: ok, failing or behind, and
// `fails`: failed runs in a row). Failing means FAILS_TO_ALERT runs in a row, so one bad minute stays quiet. Behind
// means more than BEHIND_WARN seconds (10 minutes); the APIs that read it refuse to answer at 30.

import { alertTeam } from "./_alert.js";
import { BEHIND_WARN } from "./_smindex.js";
import { getSmState, setSmState } from "./_smstore.js";

export const FAILS_TO_ALERT = 3;
const minutes = (s) => Math.round(s / 60);

/**
 * Updates the watch after one run and sends what changed. `outcome`: { ok: true, run } with the run's summary, or
 * { ok: false, error, page }. Returns the title it sent, or null. A run skipped for the lock changes nothing.
 */
export async function watchSmRun(db, outcome, { send = alertTeam } = {}) {
  if (outcome.ok && outcome.run?.skipped) return null;
  const was = (await getSmState(db, "watch")) ?? "ok";
  const fails = outcome.ok ? 0 : Number((await getSmState(db, "fails")) ?? 0) + 1;
  let now = was;
  let message = null;
  if (!outcome.ok) {
    if (fails >= FAILS_TO_ALERT && was !== "failing") {
      now = "failing";
      message = [
        "Smart Money index is failing",
        [`${fails} runs in a row failed.`, `Last error: ${outcome.error}${outcome.page ? ` (blocks ${outcome.page})` : ""}.`, "Trader Profile and Buyers & Sellers refuse to answer once the index is 30 minutes behind."],
      ];
    }
  } else if ((outcome.run.behindSeconds ?? 0) > BEHIND_WARN) {
    if (was !== "behind") {
      now = "behind";
      message = ["Smart Money index is behind", [`${minutes(outcome.run.behindSeconds)} minutes behind the chain.`, "Trader Profile and Buyers & Sellers refuse to answer at 30 minutes."]];
    }
  } else if (was !== "ok") {
    now = "ok";
    message = ["Smart Money index is back", [`Up to date with the chain again (it was ${was}).`]];
  }
  await db.tx([setSmState("fails", fails), setSmState("watch", now)]);
  if (!message) return null;
  await send(...message);
  return message[0];
}
