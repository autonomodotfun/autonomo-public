import { timingSafeEqual } from "node:crypto";
import { alertTeam } from "@/lib/alerts";
import { keepFound } from "@/lib/mcp/agent-keys";
import { allowanceDeps } from "@/lib/mcp/allowance-chain";
import { settlePending } from "@/lib/mcp/allowance-mode";
import { watchAllowance } from "@/lib/mcp/allowance-watch";

// Every 10 minutes (scheduled in vercel.json): reads the events of the allowance contract in use since the last run and
// sends the team any change of operator, payee, guardian, cap, pause or owner, a warning when the operator is low on
// gas, and, once AgentKeys is in use, a line while the first version isn't paused
// (src/lib/mcp/allowance-watch.ts). Then settles charges sent and not seen to land when their call ended: one that
// landed is marked paid (its answer waits in the allowance tool), one that can't land any more is dropped, without
// waiting for the wallet's next call (src/lib/mcp/allowance-mode.ts settlePending). Last, it moves on the list of keys
// and payees the agent keys page reads (src/lib/mcp/agent-keys.ts). Without
// AGENT_ALLOWANCE_ADDRESS it does nothing: the contract isn't deployed yet.
// Vercel calls it with `Authorization: Bearer $CRON_SECRET`; anyone else gets 401.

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
    const run = await watchAllowance();
    if (!run) return Response.json({ ok: true, skipped: "AGENT_ALLOWANCE_ADDRESS is not set" });
    const alerted = run.lines.length ? await alertTeam("Agent allowance contract", run.lines) : false;
    const settled = await settlePending(allowanceDeps()).catch((e) => (console.error("allowance pending charges failed", (e as Error)?.name ?? e), null));
    // Keeps the list of keys the agent keys page asks for up to date, so opening that page has little to read.
    const keys = await keepFound().catch((e) => (console.error("agent keys place failed", (e as Error)?.name ?? e), null));
    return Response.json({ ok: true, ...run, alerted, settled, keys });
  } catch (e) {
    console.error("allowance watch failed", (e as Error)?.name ?? e);
    return Response.json({ ok: false, error: (e as Error)?.name ?? "failed" }, { status: 500 });
  }
}
