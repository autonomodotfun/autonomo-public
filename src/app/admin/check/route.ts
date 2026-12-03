import { and, eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { getDb, schema } from "@/db";
import { isAuthorized } from "@/lib/admin/admin-auth";
import { apiChecks, cleanPath, payoutChecks, submissionChecks } from "@/lib/admin/review-checks";
import type { CheckLine } from "@/lib/admin/review";

// The live checks behind the review inbox, one JSON line per check as it comes in:
// /admin/check?kind=api&id=1&path=/price/x, ?kind=submission&id=2&draft=1, ?kind=payout&id=3.
// They run here rather than while the page renders, so the page opens and updates without waiting for them.

// A submission's paid address gets 20 seconds each for GET and POST, and the model 30 with one retry.
export const maxDuration = 120;

export async function GET(request: NextRequest) {
  // The proxy asks for the password on every /admin address; checked here too, like the actions do.
  if (!isAuthorized(request.headers.get("authorization"))) return new Response("Unauthorized", { status: 401 });
  // A page elsewhere can't send this header, so it can't make a signed-in reviewer's browser run checks.
  if (request.headers.get("x-autonomo-admin") !== "1") return new Response("Open /admin instead.", { status: 400 });

  const params = request.nextUrl.searchParams;
  const id = Number(params.get("id"));
  const run = Number.isInteger(id) && id > 0 ? await checksFor(params.get("kind"), id, params, request) : null;
  if (!run) return new Response("Not found", { status: 404 });

  const encoder = new TextEncoder();
  let open = true;
  const body = new ReadableStream({
    async start(controller) {
      const emit = (line: CheckLine) => {
        if (open) controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
      };
      try {
        await run(emit);
      } catch (e) {
        console.error("review checks failed:", e instanceof Error ? e.message : e);
      }
      if (open) controller.close();
      open = false;
    },
    cancel() {
      open = false;
    },
  });
  return new Response(body, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "private, no-store" } });
}

async function checksFor(kind: string | null, id: number, params: URLSearchParams, request: NextRequest) {
  const db = await getDb();
  const { gateways, submissions, payToRequests } = schema;
  if (kind === "api") {
    const [g] = await db.select().from(gateways).where(eq(gateways.id, id)).limit(1);
    const origin = `${request.headers.get("x-forwarded-proto") ?? "http"}://${request.headers.get("host") ?? "localhost:3000"}`;
    const path = cleanPath(params.get("path") ?? "");
    return g ? (emit: (line: CheckLine) => void) => apiChecks(g, { path, origin }, emit) : null;
  }
  if (kind === "submission") {
    const [s] = await db.select().from(submissions).where(and(eq(submissions.id, id), eq(submissions.status, "pending"))).limit(1);
    const draft = params.get("draft") === "1";
    return s ? (emit: (line: CheckLine) => void) => submissionChecks(s, { draft }, emit) : null;
  }
  if (kind === "payout") {
    const [r] = await db.select().from(payToRequests).where(and(eq(payToRequests.id, id), eq(payToRequests.status, "pending"))).limit(1);
    return r ? (emit: (line: CheckLine) => void) => payoutChecks(r, emit) : null;
  }
  return null;
}
