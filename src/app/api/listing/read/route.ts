import { currentOwner } from "@/lib/auth/session";
import { headerNameValid } from "@/lib/gateway/gateway-rules";
import { checkExample } from "@/lib/gateway/listing-ai";
import type { ListingEvent, ListingRequest } from "@/lib/gateway/listing-events";
import { readListing } from "@/lib/gateway/listing-reader";

// Reads an API for the "List your API" page (src/lib/gateway/listing-reader.ts) and streams what it finds as NDJSON.
// For signed-in creators only. The session cookie isn't sent with another site's POST, so no other page can start one.
export const maxDuration = 120;

const PER_MINUTE = 8;
const PING_MS = 10_000;
const recent = new Map<string, number[]>();

function tooFast(owner: string) {
  const now = Date.now();
  const hits = (recent.get(owner) ?? []).filter((t) => now - t < 60_000);
  hits.push(now);
  recent.set(owner, hits);
  if (recent.size > 5000) recent.clear();
  return hits.length > PER_MINUTE;
}

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export async function POST(request: Request) {
  const owner = await currentOwner();
  if (!owner) return Response.json({ error: "Your sign-in has ended. Sign in again to go on." }, { status: 401 });
  if (tooFast(owner)) return Response.json({ error: "That's a lot of tests. Wait a minute and try again." }, { status: 429 });

  const body = (await request.json().catch(() => null)) as { address?: unknown; header?: unknown; secret?: unknown; path?: unknown; again?: unknown; keyOnly?: unknown; example?: { question?: unknown; path?: unknown } } | null;
  const header = text(body?.header, 64);
  if (header && !headerNameValid(header)) return Response.json({ error: "Use a plain header name for your key, like Authorization or X-API-Key." }, { status: 400 });
  const ask: ListingRequest = {
    address: text(body?.address, 500),
    header,
    secret: text(body?.secret, 2000),
    path: text(body?.path, 500),
    again: body?.again === true,
    keyOnly: body?.again === true && body.keyOnly === true,
    example: body?.example ? checkExample(text(body.example.question, 200), text(body.example.path, 500)) : null,
  };

  const encoder = new TextEncoder();
  let open = true;
  const stream = new ReadableStream({
    async start(controller) {
      const send = (e: ListingEvent) => {
        if (open) controller.enqueue(encoder.encode(JSON.stringify(e) + "\n"));
      };
      const keepAlive = setInterval(() => send({ type: "ping" }), PING_MS);
      try {
        await readListing(owner, ask, send, () => !open);
      } catch (e) {
        console.error("listing reader failed:", e instanceof Error ? e.message : e);
        send({ type: "note", text: "Something went wrong while reading your API. Fill in the boxes yourself, or try again." });
      } finally {
        clearInterval(keepAlive);
      }
      send({ type: "done" });
      if (open) controller.close();
    },
    cancel() {
      open = false;
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } });
}
