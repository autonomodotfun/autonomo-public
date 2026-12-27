// The Smart Money index, run by Vercel's cron every minute (vercel.json): the chain's trades since the last run,
// attached to their traders, in the index's own database. See _smindex.js.
//
// Env: SM_DATABASE_URL (the index's own Neon database), CRON_SECRET, and optionally SM_RPC_URL (a Robinhood Chain RPC of
// its own; the public one otherwise). While that node keeps failing, runs read through ROBINHOOD_RPC_URL, up to a daily
// limit (INDEX_BACKUP_DAILY_UNITS, _backup.js). Token Chart's database is never opened here: this run comes every minute,
// and would keep it from ever sleeping. Vercel calls it with `Authorization: Bearer $CRON_SECRET`; anyone else gets 401.
//
// After the trades come the launches of the same blocks: the wallets each one exempted from its anti-snipe tax, whose
// gains on that token don't count (_smlaunch.js).
//
// After each run the team is told when the index starts failing or falls behind, and when it is back (_smwatch.js),
// through ALERT_TELEGRAM_CHAT_ID and TELEGRAM_BOT_TOKEN (_alert.js; without them, only the log).

import { timingSafeEqual } from "node:crypto";
import { alertTeam } from "./_alert.js";
import { withBackup } from "./_backup.js";
import { sendJson } from "./_lib.js";
import { runSmIndex } from "./_smindex.js";
import { runLaunches } from "./_smlaunch.js";
import { ensureSmSchema, getSmState, setSmState, smDb } from "./_smstore.js";
import { watchSmRun } from "./_smwatch.js";

/** The backup node: from the sixth minute without a good run, with the usual node tried again every sixth run. */
const BACKUP = { name: "Smart Money index", after: 5, retry: 5 };
const DB_ALERT_MS = 30 * 60_000;
let dbAlertAt = 0; // when this instance last said the database couldn't be read

/** The watch after a run. When the database itself can't be read, the state can't be kept either: this instance then
 * says so at most every 30 minutes. */
async function watch(db, outcome) {
  try {
    await watchSmRun(db, outcome);
  } catch {
    if (Date.now() - dbAlertAt < DB_ALERT_MS) return;
    dbAlertAt = Date.now();
    await alertTeam("Smart Money index can't reach its database", ["The index, Trader Profile and Buyers & Sellers are stopped until it answers."]);
  }
}

export function fromCron(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(String(req.headers.authorization ?? ""));
  const want = Buffer.from(`Bearer ${secret}`);
  return given.length === want.length && timingSafeEqual(given, want);
}

export default async function handler(req, res) {
  if (!fromCron(req)) return sendJson(res, 401, { error: "unauthorized" });
  const db = smDb();
  if (!db) return sendJson(res, 200, { ok: true, skipped: "SM_DATABASE_URL isn't set." });
  try {
    const started = Date.now();
    await ensureSmSchema(db);
    const store = { get: (k) => getSmState(db, k), set: (k, v) => db.query(...setSmState(k, v)) };
    const run = await withBackup(store, { ...BACKUP, own: process.env.SM_RPC_URL }, async () => {
      const done = await runSmIndex(db, { budgetMs: 45_000 });
      if (!done.skipped) done.exempted = await runLaunches(db, { deadline: started + 45_000 });
      return done;
    });
    console.log("smart money index", JSON.stringify(run));
    await watch(db, { ok: true, run });
    return sendJson(res, 200, { ok: true, ...run });
  } catch (e) {
    // shortMessage leaves out the RPC address, which can carry a provider key.
    console.error(`smart money index failed${e?.smPage ? ` at blocks ${e.smPage}` : ""}:`, e?.shortMessage ?? e?.name ?? "error");
    await watch(db, { ok: false, error: e?.shortMessage ?? e?.name ?? "error", page: e?.smPage ?? null });
    return sendJson(res, 500, { ok: false, error: e?.shortMessage ?? e?.name ?? "error" });
  }
}
