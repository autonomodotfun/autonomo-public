import { timingSafeEqual } from "node:crypto";
import { revalidateTag } from "next/cache";
import { readDueMarks, SCORECARD_TAG } from "@/lib/scorecard/scorecard-store";

// The scorecard's price readings (src/lib/scorecard): for every Token Report sold, the price 6, 24 and 72 hours
// later, read for free from DexScreener. Scheduled every 15 minutes in vercel.json, so a mark is read close to its
// time; most runs find a handful of marks or none. Nothing here is paid. Vercel calls it with
// `Authorization: Bearer $CRON_SECRET`; anyone else gets 401.

export const maxDuration = 60;

function authorized(header: string | null) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(header ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return given.length === want.length && timingSafeEqual(given, want);
}

export async function GET(request: Request) {
  if (!authorized(request.headers.get("authorization"))) return new Response("unauthorized", { status: 401 });
  try {
    const run = await readDueMarks();
    // The page keeps its numbers 10 minutes; new readings should show sooner than that. The next visitor still gets the
    // stored page while the new one is made.
    if (run.priced + run.noPool + run.late > 0) revalidateTag(SCORECARD_TAG, "max");
    if (run.due > 0) console.log("scorecard", JSON.stringify(run));
    return Response.json({ ok: true, ...run });
  } catch (e) {
    console.error("scorecard run failed", e);
    return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
