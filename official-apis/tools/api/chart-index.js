// Token Chart's indexer, run by Vercel's cron every 15 minutes (vercel.json): the whole chain's trades since the last
// run, as candles in Token Chart's database, then the older history of pools a chart asked for. See _chartindex.js.
//
// Env: CHART_DATABASE_URL (Token Chart's own Neon database) and CRON_SECRET. Vercel calls it with
// `Authorization: Bearer $CRON_SECRET`; anyone else gets 401, and without CRON_SECRET nobody can run it. CHART_RPC_URL
// is optional: a Robinhood Chain RPC for following the chain, which otherwise reads the public one. While that
// node keeps failing, runs read through ROBINHOOD_RPC_URL, up to a daily limit (INDEX_BACKUP_DAILY_UNITS, _backup.js).
//
// The team is told when the index stops keeping up, and when it is back (_chartwatch.js), through
// ALERT_TELEGRAM_CHAT_ID and TELEGRAM_BOT_TOKEN (_alert.js; without them, only the log).

import { timingSafeEqual } from "node:crypto";
import { alertTeam } from "./_alert.js";
import { withBackup } from "./_backup.js";
import { runIndex } from "./_chartindex.js";
import { ensureSchema, getState, neonDb, setState } from "./_chartstore.js";
import { watchChartRun } from "./_chartwatch.js";
import { sendJson } from "./_lib.js";

/** The backup node: from the third run in a row, 45 minutes after the last good one, with the usual node tried again
 * about every hour. */
const BACKUP = { name: "Token Chart's index", after: 2, retry: 3 };
const DB_ALERT_MS = 3 * 3_600_000;
let dbAlertAt = 0; // when this instance last said the database couldn't be reached

/** The watch around a run. It never stops the run. When the database can't be reached its state can't be kept either:
 * this instance then says so, at most every 3 hours. */
async function watch(db, outcome) {
  try {
    await watchChartRun(db, outcome);
  } catch {
    if (Date.now() - dbAlertAt < DB_ALERT_MS) return;
    dbAlertAt = Date.now();
    await alertTeam("Token Chart's index can't reach its database", ["The index and Token Chart are stopped until it answers."]);
  }
}

function fromCron(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(String(req.headers.authorization ?? ""));
  const want = Buffer.from(`Bearer ${secret}`);
  return given.length === want.length && timingSafeEqual(given, want);
}

export default async function handler(req, res) {
  if (!fromCron(req)) return sendJson(res, 401, { error: "unauthorized" });
  const db = neonDb();
  if (!db) return sendJson(res, 200, { ok: true, skipped: "CHART_DATABASE_URL isn't set." });
  try {
    await ensureSchema(db);
    await watch(db, { started: true });
    const store = { get: (k) => getState(db, k), set: (k, v) => db.query(...setState(k, v)) };
    const run = await withBackup(store, { ...BACKUP, own: process.env.CHART_RPC_URL }, () => runIndex(db, { budgetMs: 50_000 }));
    console.log("chart index", JSON.stringify(run));
    await watch(db, { run });
    return sendJson(res, 200, { ok: true, ...run });
  } catch (e) {
    // shortMessage leaves out the RPC address, which carries our provider key.
    const error = e?.shortMessage ?? e?.name ?? "error";
    console.error("chart index failed:", error);
    await watch(db, { error });
    return sendJson(res, 500, { ok: false, error });
  }
}
