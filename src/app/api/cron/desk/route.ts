import { timingSafeEqual } from "node:crypto";
import { deskIO } from "@/lib/desk/desk-store";
import { runDesk } from "@/lib/desk/desk-run";
import { activeMandate } from "@/lib/desk/mandate";

// The Agent Desk's run (src/lib/desk/desk-run.ts), every 5 minutes from vercel.json: new tokens, free market
// numbers, price exits, and every 30 minutes the full cycle with paid Token Reports and Safe Swap quotes. A run that
// is still going when the next one starts holds the lock, and the next one skips. One desk runs, privately: its
// journal is on /admin/desk.
//
// Env:
//   DESK_ENABLED       "1" to run. Anything else and the cron answers without doing anything.
//   DESK_MANDATE       Optional: which desk runs, by its mandate's id (src/lib/desk/mandate.ts). "careful-v2" for
//                      Careful v2; unset, or anything unknown, runs the first Careful. Each desk has its own book.
//   DESK_PRIVATE_KEY   The desk's wallet (src/lib/desk/desk-pay.ts). Without it, only free data is read.
//   DESK_DAILY_USD     Optional daily spend cap in dollars (default 5).
// Vercel calls it with `Authorization: Bearer $CRON_SECRET`; anyone else gets 401.

// A full cycle pays for a few reports one after another, each up to about 20 seconds.
export const maxDuration = 300;

function authorized(header: string | null) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(header ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return given.length === want.length && timingSafeEqual(given, want);
}

export async function GET(request: Request) {
  if (!authorized(request.headers.get("authorization"))) return new Response("unauthorized", { status: 401 });
  if (process.env.DESK_ENABLED?.trim() !== "1") return Response.json({ ok: true, skipped: "DESK_ENABLED isn't 1." });
  try {
    const mandate = activeMandate();
    const run = await runDesk(deskIO(), mandate);
    if (run.bought.length || run.sold.length || run.notes.length) console.log("desk", mandate.id, JSON.stringify(run));
    return Response.json({ ok: true, desk: mandate.id, ...run });
  } catch (e) {
    console.error("desk run failed", e);
    return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
