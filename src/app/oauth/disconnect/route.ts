import { getDb } from "@/db";
import { disconnect } from "@/lib/connect/approve";
import { bodyOf, connectOn } from "@/lib/connect/http";
import { connectChain } from "@/lib/connect/connect-chain";
import { mcpOverLimit } from "@/lib/mcp/limit";

// POST /oauth/disconnect, from Autonomo's own pages only: no CORS headers, so another site's script can't read the answer.
// The rules are in src/lib/connect/approve.ts.
export const dynamic = "force-dynamic";
const answer = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request) {
  if (!connectOn()) return answer({ message: "Connecting an app isn't switched on." }, 404);
  if (await mcpOverLimit(request.headers)) return answer({ message: "Too many tries. Wait a minute." }, 429);
  let body: Record<string, unknown> | null = null;
  try {
    body = JSON.parse((await bodyOf(request)) ?? "null");
  } catch {
    body = null;
  }
  if (!body || typeof body !== "object") return answer({ message: "Nothing to read." }, 400);
  try {
    const r = await disconnect(body, { db: await getDb(), now: () => new Date(), verify: connectChain.verify });
    return r.ok ? answer(r.body) : answer({ message: r.message }, r.status);
  } catch (e) {
    console.error("connect disconnect failed", (e as Error)?.name);
    return answer({ message: "That didn't work just now. Please try again." }, 503);
  }
}
