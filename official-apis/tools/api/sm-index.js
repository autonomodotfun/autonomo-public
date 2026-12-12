// The Smart Money index, run by Vercel's cron every minute (vercel.json): the chain's trades since the last run,
// attached to their traders, in the index's own database. See _smindex.js.
//
// Env: SM_DATABASE_URL (the index's own Neon database), CRON_SECRET, and optionally SM_RPC_URL (a Robinhood Chain RPC of
// its own; the public one otherwise) and CHART_DATABASE_URL (Token Chart's database, for ETH's price at each trade's
// time). Vercel calls it with `Authorization: Bearer $CRON_SECRET`; anyone else gets 401.

import { timingSafeEqual } from "node:crypto";
import { neonDb } from "./_chartstore.js";
import { sendJson } from "./_lib.js";
import { runSmIndex } from "./_smindex.js";
import { smDb } from "./_smstore.js";

function fromCron(req) {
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
    const run = await runSmIndex(db, { chartDb: neonDb(), budgetMs: 45_000 });
    console.log("smart money index", JSON.stringify(run));
    return sendJson(res, 200, { ok: true, ...run });
  } catch (e) {
    // shortMessage leaves out the RPC address, which can carry a provider key.
    console.error(`smart money index failed${e?.smPage ? ` at blocks ${e.smPage}` : ""}:`, e?.shortMessage ?? e?.name ?? "error");
    return sendJson(res, 500, { ok: false, error: e?.shortMessage ?? e?.name ?? "error" });
  }
}
