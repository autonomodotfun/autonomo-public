// Rebuilds the Smart Money index beside the live one (_smrebuild.js), run by Vercel's cron every five minutes until it is
// done; after that each call ends at once. Vercel calls it with `Authorization: Bearer $CRON_SECRET`. With the APIs' own
// key (x-api-key) it does nothing but say how far it is. SM_REBUILD=off stops it.

import { authorized, sendJson } from "./_lib.js";
import { rebuildStatus, runRebuild } from "./_smrebuild.js";
import { smDb } from "./_smstore.js";
import { fromCron } from "./sm-index.js";

export default async function handler(req, res) {
  const cron = fromCron(req);
  if (!cron && !authorized(req)) return sendJson(res, 401, { error: "unauthorized" });
  const db = smDb();
  if (!db) return sendJson(res, 200, { ok: true, skipped: "SM_DATABASE_URL isn't set." });
  try {
    if (!cron) return sendJson(res, 200, { ok: true, ...(await rebuildStatus(db)) });
    if (process.env.SM_REBUILD?.trim() === "off") return sendJson(res, 200, { ok: true, skipped: "SM_REBUILD is off." });
    const did = await runRebuild(db);
    if (did.stopped) console.error("smart money rebuild stopped:", did.stopped);
    console.log("smart money rebuild", JSON.stringify(did));
    return sendJson(res, 200, { ok: true, ...did });
  } catch (e) {
    // shortMessage leaves out the RPC address, which can carry a provider key.
    console.error(`smart money rebuild failed${e?.smPage ? ` at blocks ${e.smPage}` : ""}:`, e?.shortMessage ?? e?.name ?? "error");
    return sendJson(res, 500, { ok: false, error: e?.shortMessage ?? e?.name ?? "error" });
  }
}
