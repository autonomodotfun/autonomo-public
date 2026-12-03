import { and, eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { getDb, schema } from "@/db";
import { isAuthorized } from "@/lib/admin/admin-auth";
import { apiChecks, cleanPath, payoutChecks, submissionChecks } from "@/lib/admin/review-checks";
import { checkKey, CHECKS_MAX, type BatchLine, type CheckLine, type CheckRequest } from "@/lib/admin/review";

// The live checks behind the review inbox, one JSON line per check as it comes in. The body names what to check:
// { "items": [{ "kind": "api", "id": 1, "path": "/price/x" }, { "kind": "submission", "id": 2, "draft": true }] }.
// They run here rather than while the page renders, so the page opens and updates without waiting for them. All of them
// in one request: the firewall allows 30 a minute per address under /admin, against guessing the password.

// A submission's paid address gets 20 seconds each for GET and POST, and the model 30 with one retry.
export const maxDuration = 300;
// No new one is started after this long. The page asks again for the rest.
const STARTS_FOR_MS = 150_000;
// Checks call other people's servers, so they're worked through a few at a time.
const AT_ONCE = 6;

export async function POST(request: NextRequest) {
  // The proxy asks for the password on every /admin address; checked here too, like the actions do.
  if (!isAuthorized(request.headers.get("authorization"))) return new Response("Unauthorized", { status: 401 });
  // A page elsewhere can't send this header, so it can't make a signed-in reviewer's browser run checks.
  if (request.headers.get("x-autonomo-admin") !== "1") return new Response("Open /admin instead.", { status: 400 });
  const items = itemsIn(await request.json().catch(() => null));
  if (!items) return new Response("Not something to check", { status: 400 });

  const origin = `${request.headers.get("x-forwarded-proto") ?? "http"}://${request.headers.get("host") ?? "localhost:3000"}`;
  const encoder = new TextEncoder();
  const until = Date.now() + STARTS_FOR_MS;
  let open = true;
  const body = new ReadableStream({
    async start(controller) {
      const send = (line: BatchLine) => {
        if (open) controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
      };
      const queue = [...items];
      const worker = async () => {
        for (let item = queue.shift(); item && open && Date.now() < until; item = queue.shift()) {
          const key = checkKey(item);
          try {
            const run = await checksFor(item, origin);
            await run?.((line) => send({ key, ...line }));
            send(run ? { key, done: true } : { key, done: true, gone: true });
          } catch (e) {
            console.error(`review checks of ${key} failed:`, e instanceof Error ? e.message : e);
            send({ key, done: true });
          }
        }
      };
      await Promise.all(Array.from({ length: AT_ONCE }, worker));
      if (open) controller.close();
      open = false;
    },
    cancel() {
      open = false;
    },
  });
  return new Response(body, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "private, no-store" } });
}

/** What a body asks to check, or null when it isn't that. */
function itemsIn(body: unknown): CheckRequest[] | null {
  const items = (body as { items?: unknown } | null)?.items;
  if (!Array.isArray(items) || !items.length || items.length > CHECKS_MAX) return null;
  const ok = (i: Partial<CheckRequest> | null) =>
    i && (i.kind === "api" || i.kind === "submission" || i.kind === "payout") && Number.isInteger(i.id) && i.id! > 0 && i.id! <= 2 ** 31 - 1;
  return items.every(ok) ? items : null;
}

async function checksFor({ kind, id, path, draft }: CheckRequest, origin: string) {
  const db = await getDb();
  const { gateways, submissions, payToRequests } = schema;
  if (kind === "api") {
    const [g] = await db.select().from(gateways).where(eq(gateways.id, id)).limit(1);
    return g ? (emit: (line: CheckLine) => void) => apiChecks(g, { path: cleanPath(typeof path === "string" ? path : ""), origin }, emit) : null;
  }
  if (kind === "submission") {
    const [s] = await db.select().from(submissions).where(and(eq(submissions.id, id), eq(submissions.status, "pending"))).limit(1);
    return s ? (emit: (line: CheckLine) => void) => submissionChecks(s, { draft: draft === true }, emit) : null;
  }
  const [r] = await db.select().from(payToRequests).where(and(eq(payToRequests.id, id), eq(payToRequests.status, "pending"))).limit(1);
  return r ? (emit: (line: CheckLine) => void) => payoutChecks(r, emit) : null;
}
