// Token Chart's indexer, run by Vercel's cron every 15 minutes (vercel.json): the whole chain's trades since the last
// run, as candles in Token Chart's database, then the older history of pools a chart asked for. See _chartindex.js.
//
// Env: CHART_DATABASE_URL (Token Chart's own Neon database) and CRON_SECRET. Vercel calls it with
// `Authorization: Bearer $CRON_SECRET`; anyone else gets 401, and without CRON_SECRET nobody can run it. CHART_RPC_URL
// is optional: a Robinhood Chain RPC for following the chain, which otherwise reads the public one, never
// ROBINHOOD_RPC_URL (see _chartindex.js).

import { timingSafeEqual } from "node:crypto";
import { runIndex } from "./_chartindex.js";
import { ensureSchema, neonDb } from "./_chartstore.js";
import { sendJson } from "./_lib.js";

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
    const run = await runIndex(db, { budgetMs: 50_000 });
    console.log("chart index", JSON.stringify(run));
    return sendJson(res, 200, { ok: true, ...run });
  } catch (e) {
    // shortMessage leaves out the RPC address, which carries our provider key.
    console.error("chart index failed:", e?.shortMessage ?? e?.name ?? "error");
    return sendJson(res, 500, { ok: false, error: e?.shortMessage ?? e?.name ?? "error" });
  }
}
