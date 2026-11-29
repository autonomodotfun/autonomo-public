import { timingSafeEqual } from "node:crypto";
import { revalidateTag } from "next/cache";
import { syncPayerFunding } from "@/lib/directory/payer-funding";
import { CATALOG_TAGS } from "@/lib/directory/queries";

// Looks up who first funded each new payer (src/lib/directory/payer-funding.ts), which the track record needs before
// it can count that payer as a verified customer. Scheduled every 10 minutes in vercel.json, so a new payer is on
// file shortly after its first payment. Most runs find nobody new. Vercel calls it with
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
    const run = await syncPayerFunding();
    // The track records are kept for an hour; a payer just looked up should count sooner than that.
    if (run.looked.length > 0) revalidateTag(CATALOG_TAGS.gateways, { expire: 0 });
    if (run.looked.length > 0 || run.errors.length > 0) console.log("payer funding", JSON.stringify(run));
    return Response.json({ ok: true, ...run });
  } catch (e) {
    console.error("payer funding failed", e);
    return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
