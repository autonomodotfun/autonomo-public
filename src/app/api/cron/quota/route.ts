import { timingSafeEqual } from "node:crypto";
import { getDb } from "@/db";
import { alertTeam } from "@/lib/alerts";
import { isOfficial, payeeOf } from "@/lib/gateway/gateway";
import { noteBurnCall, payToFor } from "@/lib/payments/burn";
import { quotaChain } from "@/lib/quota/quota-chain";
import { quotaPoolAtomic } from "@/lib/quota/quota-rules";
import { settleQuota } from "@/lib/quota/quota-settle";

// Daily (scheduled in vercel.json, a little after midnight UTC): the quota wallet pays each official API for the holder
// quota calls it served the day before (src/lib/quota/quota-settle.ts), then flushes their splitters so the burn
// follows. Anything a person has to act on (a payment that reverted, the wallet low on USDG or gas) goes to the team
// chat. Without QUOTA_KEEPER_PRIVATE_KEY it does nothing. Vercel calls it with `Authorization: Bearer $CRON_SECRET`;
// anyone else gets 401.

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
  const chain = quotaChain();
  if (!chain) return Response.json({ ok: true, skipped: "QUOTA_KEEPER_PRIVATE_KEY is not set" });
  try {
    const run = await settleQuota({
      db: await getDb(),
      chain,
      official: isOfficial,
      payToOf: (g) => payToFor(payeeOf(g)),
      flush: (g) => noteBurnCall(payeeOf(g)),
      lowFloat: 2n * quotaPoolAtomic(),
    });
    console.log("quota settlement", run);
    const alerted = run.alerts.length ? await alertTeam("Autonomo quota payments", run.alerts) : false;
    const ok = run.errors.length === 0 && run.alerts.length === 0;
    return Response.json({ ok, ...run, alerted }, { status: ok ? 200 : 500 });
  } catch (e) {
    console.error("quota settlement failed", e);
    return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
