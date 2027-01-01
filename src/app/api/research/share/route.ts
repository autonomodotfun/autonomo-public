import { getDb } from "@/db";
import { webVisitorId } from "@/lib/agent/agent-limits";
import { postText, readTicket, reportShareOn } from "@/lib/agent/report-share";
import { saveShare } from "@/lib/agent/report-share-store";

// Makes a report's public page, when its visitor presses Share: { ticket } gives { path: "/r/…", post } where
// post is the words X opens with. The ticket came with the report and is signed (src/lib/agent/report-share.ts), so
// nothing else can be published here.
// Like /api/research, the real per-minute limit is a Vercel Firewall rule; this in-memory count covers local dev. What
// can be saved is bounded by the reports themselves: one row each.

const MINUTE = 60_000;
const recent = new Map<string, number[]>();

function tooFast(visitor: string) {
  const now = Date.now();
  const hits = (recent.get(visitor) ?? []).filter((t) => now - t < MINUTE);
  hits.push(now);
  recent.set(visitor, hits);
  if (recent.size > 5000) recent.clear();
  return hits.length > 10;
}

export async function POST(request: Request) {
  if (!reportShareOn()) return Response.json({ error: "Sharing isn't switched on." }, { status: 404 });
  if (tooFast(webVisitorId(request.headers))) return Response.json({ error: "Too many tries. Wait a minute." }, { status: 429 });
  const body = (await request.json().catch(() => null)) as { ticket?: unknown } | null;
  const facts = readTicket(body?.ticket, Date.now());
  if (!facts) return Response.json({ error: "This report is too old to share. Run it again." }, { status: 400 });
  try {
    const id = await saveShare(await getDb(), body!.ticket as string, facts);
    return Response.json({ path: `/r/${id}`, post: postText(facts) }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    console.error("report share failed", (e as Error)?.name);
    return Response.json({ error: "The link couldn't be made. Try again in a moment." }, { status: 503 });
  }
}
