import { timingSafeEqual } from "node:crypto";
import { alertTeam } from "@/lib/alerts";
import { allowanceDeps } from "@/lib/mcp/allowance-chain";
import { settleLateCharges } from "@/lib/mcp/allowance-mode";
import { watchAllowance } from "@/lib/mcp/allowance-watch";

// Every 10 minutes (scheduled in vercel.json): reads the AgentAllowance contract's events since the last run and sends
// the team any change of operator, payee, guardian, cap, pause or owner, and a warning when the operator is low on gas
// (src/lib/mcp/allowance-watch.ts). Then settles owed charges that landed after all, so their calls count as paid
// without waiting for the wallet's next call (src/lib/mcp/allowance-mode.ts settleLateCharges). Without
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
    const settled = await settleLateCharges(allowanceDeps()).catch((e) => (console.error("allowance late charges failed", (e as Error)?.name ?? e), null));
    return Response.json({ ok: true, ...run, alerted, settled });
  } catch (e) {
    console.error("allowance watch failed", (e as Error)?.name ?? e);
    return Response.json({ ok: false, error: (e as Error)?.name ?? "failed" }, { status: 500 });
  }
}
