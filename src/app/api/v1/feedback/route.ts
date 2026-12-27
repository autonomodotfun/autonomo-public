import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/db";
import { updating } from "@/lib/api";
import { teamWallets } from "@/lib/arena/team-wallets";
import { feedbackEnabled, type FeedbackSummary } from "@/lib/feedback/feedback-rules";
import { feedbackCounts } from "@/lib/feedback/feedback-store";

// GET /api/v1/feedback?api=<slug>: how many paying wallets rated an API and how many were satisfied (src/lib/feedback).
// Rating itself is done at /f/<code>.

const HEADERS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS", "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: HEADERS });

// The counts of every API, kept five minutes by each server instance and as long at the edge, so neither a busy caller nor
// a made-up name or query in the address reaches the database each time. A read that fails is not kept.
const COUNTS_MS = 5 * 60_000;
const COUNTS_HEADERS = { ...HEADERS, "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600" };
let kept: { until: number; counts: Promise<Map<string, FeedbackSummary>> } | null = null;

function counts() {
  if (kept && kept.until > Date.now()) return kept.counts;
  const next = { until: Date.now() + COUNTS_MS, counts: getDb().then((db) => feedbackCounts(db, { team: teamWallets() })) };
  next.counts.catch(() => {
    if (kept === next) kept = null;
  });
  kept = next;
  return next.counts;
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: HEADERS });
}

export async function GET(request: NextRequest) {
  if (!feedbackEnabled()) return json({ error: "not_enabled", message: "Feedback isn't switched on yet." }, 503);
  const slug = (request.nextUrl.searchParams.get("api") ?? "").trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,80}$/.test(slug)) return json({ error: "bad_request", message: "Name the API: /api/v1/feedback?api=<slug>" }, 400);
  try {
    const summary = (await counts()).get(slug);
    if (!summary) return json({ error: "not_found", message: "No API in the directory has this name." }, 404);
    return NextResponse.json({ api: slug, ...summary, note: "One vote per paying wallet, its latest. The share is shown from 5 payers." }, { headers: COUNTS_HEADERS });
  } catch (e) {
    console.error("feedback summary failed", e instanceof Error ? e.message : e);
    return updating();
  }
}
