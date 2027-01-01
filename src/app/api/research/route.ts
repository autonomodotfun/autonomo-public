import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { isAddress } from "viem";
import { researchFreeDaily, reserveOnOrbio, reserveReport, returnOrbio, returnReport, webVisitorId, type Allowance } from "@/lib/agent/agent-limits";
import { CONNECTION_COOKIE, requestConnection } from "@/lib/agent/orbio-connect";
import { playgroundPaymentsEnabled } from "@/lib/agent/playground-pay";
import { type LaterChecks, noLaterChecks, noteLater, shareFacts, ticketFor } from "@/lib/agent/report-share";
import { orbioReportDeps, researchToken, type Report, type ResearchEvent } from "@/lib/agent/research";
import { researchSampleMode, sampleDeps } from "@/lib/agent/research-sample";

// Up to four payments one after another, a first-time Permit2 approval at most, and the written summary.
export const maxDuration = 120;

// The research agent behind the Playground's full reports: one free token report per request, paid by the
// Playground's wallet, streamed to the page as NDJSON (see ResearchEvent in src/lib/agent/research.ts). Once the free
// reports are used, a visitor signed in with Orbio keeps going: the summary is written on their Orbio balance, and the
// Playground's wallet still pays the checks.
// Like /api/playground, the real per-minute limit is a Vercel Firewall rule; this in-memory count covers local dev.

const MINUTE = 60_000;
const PING_MS = 10_000;
const recent = new Map<string, number[]>();

function tooFast(visitor: string) {
  const now = Date.now();
  const hits = (recent.get(visitor) ?? []).filter((t) => now - t < MINUTE);
  hits.push(now);
  recent.set(visitor, hits);
  if (recent.size > 5000) recent.clear();
  return hits.length > 5;
}

/** A fault here only costs the Share button: the report is finished and stays as it is. */
function offerShare(report: Report, later: LaterChecks, send: (e: ResearchEvent) => void) {
  try {
    const ticket = ticketFor(shareFacts(report, Date.now(), later));
    if (ticket) send({ type: "share", ticket });
  } catch (e) {
    console.error("report share ticket failed", (e as Error)?.name);
  }
}

export async function POST(request: Request) {
  const visitor = webVisitorId(request.headers);
  if (tooFast(visitor)) return Response.json({ error: "Too many reports, try again in a minute." }, { status: 429 });

  const body = (await request.json().catch(() => null)) as { token?: unknown; sample?: unknown } | null;
  const token = typeof body?.token === "string" ? body.token.trim() : "";
  if (!isAddress(token, { strict: false })) {
    return Response.json({ error: "Paste a token contract address: 0x followed by 40 characters." }, { status: 400 });
  }
  // Local development only: a sample report, with nothing paid and nothing counted (see research-sample.ts).
  const sample = researchSampleMode(body?.sample === true);
  if (!sample && !playgroundPaymentsEnabled()) return Response.json({ error: "Reports aren't live yet." }, { status: 503 });

  const { connection, cookie } = sample ? { connection: null, cookie: null } : await requestConnection((await cookies()).get(CONNECTION_COOKIE)?.value);
  // Responses that aren't the stream still carry a refreshed or ended connection.
  const json = (body: object, status: number) => {
    const res = NextResponse.json(body, { status });
    if (cookie) res.cookies.set(cookie);
    return res;
  };

  let allowance: Allowance | null = sample ? { ok: true, subject: "", left: researchFreeDaily() } : await reserveReport(visitor).catch(() => null);
  let onOrbio = false;
  if (allowance && !allowance.ok && connection) {
    allowance = await reserveOnOrbio({ token: connection.at, sub: connection.sub }).catch(() => null);
    onOrbio = true;
  }
  if (!allowance) return json({ error: "Reports are unavailable right now. Try again in a moment." }, 503);
  // `outOfFree`: the page can offer Sign in with Orbio.
  if (!allowance.ok) return json({ error: allowance.detail, freeLeft: 0, ...(onOrbio ? {} : { outOfFree: true }) }, 429);
  const { subject, left } = allowance;

  const encoder = new TextEncoder();
  let open = true;
  const stream = new ReadableStream({
    async start(controller) {
      // If the visitor leaves, the report still finishes what it paid for.
      let report: Report | null = null;
      const later = noLaterChecks();
      const send = (e: ResearchEvent) => {
        if (e.type === "report") report = e.report;
        else noteLater(later, e);
        if (open) controller.enqueue(encoder.encode(JSON.stringify(e) + "\n"));
      };
      const keepAlive = setInterval(() => send({ type: "ping" }), PING_MS);
      send(onOrbio ? { type: "allowance", freeLeft: 0, orbioLeft: left } : { type: "allowance", freeLeft: left });
      try {
        const outcome = sample
          ? await researchToken(token, send, sampleDeps(token))
          : await researchToken(token, send, onOrbio && connection ? orbioReportDeps(connection.at) : undefined);
        // Nothing is public yet: this is what Share sends back, if the visitor presses it.
        if (outcome.ok && report) offerShare(report, later, send);
        if (!sample && !outcome.ok && outcome.refund) {
          if (onOrbio) {
            await returnOrbio(subject).catch(() => {});
            send({ type: "allowance", freeLeft: 0, orbioLeft: left + 1 });
          } else {
            await returnReport(subject).catch(() => {});
            send({ type: "allowance", freeLeft: left + 1 });
          }
        }
      } catch (e) {
        console.error("research report failed", e);
        // Whether it was paid isn't known here, so the free report stays used.
        send({ type: "error", message: "The report stopped partway through. Any payment it made is still on-chain." });
      } finally {
        clearInterval(keepAlive);
      }
      if (open) controller.close();
    },
    cancel() {
      open = false;
    },
  });

  const res = new NextResponse(stream, {
    headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" },
  });
  if (cookie) res.cookies.set(cookie);
  return res;
}
