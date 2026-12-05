import { timingSafeEqual } from "node:crypto";
import { revalidateTag } from "next/cache";
import { readValues, releaseArenaLock, runEngine, takeArenaLock } from "@/lib/arena/arena-engine";
import { ARENA_TAG, readHoldings } from "@/lib/arena/arena-store";

// The Agent Arena's clock (src/lib/arena), every 5 minutes from vercel.json:
//   1. Once an hour, every entered wallet's token balance (the holding rule). Later runs in the hour only retry the
//      wallets whose balance couldn't be read.
//   2. During the week, the desks: every holder's desk with trades left and the house desks, oldest run first, for
//      about 200 seconds (src/lib/arena/arena-engine.ts). Before the week, the house desks only, under rehearsal ids,
//      when ARENA_REHEARSAL=1.
//   3. Once an hour during the week, every desk's value and exposure.
// Vercel calls it with `Authorization: Bearer $CRON_SECRET`; anyone else gets 401.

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
  const now = new Date();
  if (!(await takeArenaLock(new Date(now.getTime() + 290_000), now).catch(() => false))) return Response.json({ ok: true, skipped: "Another run holds the lock." });
  try {
    const holdings = await readHoldings(now);
    const engine = await runEngine(now);
    const values = await readValues(now);
    if (holdings.out.length || values > 0 || engine.bought + engine.sold > 0) revalidateTag(ARENA_TAG, { expire: 0 });
    const summary = { holdings: { read: holdings.read, unread: holdings.unread, out: holdings.out.length }, engine, values };
    if (holdings.read + holdings.unread + engine.ran + values > 0) console.log("arena", JSON.stringify(summary));
    return Response.json({ ok: true, ...summary });
  } catch (e) {
    console.error("arena run failed", e instanceof Error ? e.message : e);
    return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  } finally {
    await releaseArenaLock().catch(() => {});
  }
}
