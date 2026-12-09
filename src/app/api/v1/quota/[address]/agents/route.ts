import { NextResponse, type NextRequest } from "next/server";
import { isHex } from "viem";
import { getDb } from "@/db";
import { chainClient } from "@/lib/arena/arena-chain";
import { teamWallets } from "@/lib/arena/team-wallets";
import { payerHint } from "@/lib/payments/holder-rules";
import { freshIssued, linkMessage, QUOTA_MAX_AGENTS, quotaAgentsEnabled, unlinkMessage } from "@/lib/quota/quota-rules";
import { agentsOf, linkAgent, unlinkAgent } from "@/lib/quota/quota-store";

// The agent wallets a holder links to share its quota (src/lib/quota/quota-rules.ts).
//   GET  /api/v1/quota/<holder>/agents   the agents linked now, and the messages to sign
//   POST /api/v1/quota/<holder>/agents   { "agent": "0x…", "issued": "<ISO time>", "signature": "0x…", "action": "link" | "unlink" }
// The holder signs linkMessage() or unlinkMessage() with the time it signs at; a signature older than ten minutes is
// refused. Up to QUOTA_MAX_AGENTS agents at once. Unlinking applies at once, to passes the agent already has too.
// Free, no transaction. While the quota or linking (HOLDER_QUOTA_AGENTS) is off, both answer 404.

const HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Cache-Control": "private, no-store",
};

const answer = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: HEADERS });
const off = () => answer({ error: "not_found" }, 404);

const templates = (holder: string) => ({
  link: linkMessage(holder, "<agent>", "<issued>"),
  unlink: unlinkMessage(holder, "<agent>", "<issued>"),
});

async function handle(request: NextRequest, ctx: RouteContext<"/api/v1/quota/[address]/agents">) {
  if (!quotaAgentsEnabled()) return off();
  const holder = payerHint((await ctx.params).address);
  if (!holder) return answer({ error: "bad_address", message: "Give a wallet address: 0x and 40 hex characters." }, 400);
  const db = await getDb();

  if (request.method === "GET") {
    return answer({ data: { holder, agents: await agentsOf(db, holder), maxAgents: QUOTA_MAX_AGENTS, messages: templates(holder) } });
  }

  const body = (await request.json().catch(() => null)) as { agent?: unknown; issued?: unknown; signature?: unknown; action?: unknown } | null;
  const action = body?.action ?? "link";
  const agent = typeof body?.agent === "string" ? payerHint(body.agent) : null;
  const signature = body?.signature;
  if (action !== "link" && action !== "unlink") return answer({ error: "bad_request", message: "\"action\" is \"link\" or \"unlink\"." }, 400);
  if (!agent) return answer({ error: "bad_request", message: "Send \"agent\": the agent's wallet address, 0x and 40 hex characters." }, 400);
  if (agent === holder) return answer({ error: "bad_request", message: "A wallet can't be its own agent." }, 400);
  const issued = freshIssued(body?.issued);
  if (!issued) {
    return answer({ error: "stale", message: "Send \"issued\": the time you signed at, as an ISO time (2026-12-08T12:00:00.000Z), from the last ten minutes." }, 400);
  }
  if (!isHex(signature) || signature.length > 20_000) {
    return answer({ error: "bad_request", message: "Send \"signature\": the holder's signature of the message.", messages: templates(holder) }, 400);
  }
  const team = teamWallets();
  if (team.has(holder) || team.has(agent)) return answer({ error: "team_wallet", message: "Autonomo's own wallets can't link or be linked." }, 403);

  const message = (action === "link" ? linkMessage : unlinkMessage)(holder, agent, body!.issued as string);
  const valid = await chainClient()
    .verifyMessage({ address: holder as `0x${string}`, message, signature })
    .catch(() => false);
  if (!valid) return answer({ error: "invalid_signature", message: "The signature isn't the holder's, for this message.", messageToSign: message }, 401);

  if (action === "unlink") {
    const done = await unlinkAgent(db, holder, agent, issued);
    return answer({ data: { holder, agent, unlinked: done, agents: await agentsOf(db, holder), maxAgents: QUOTA_MAX_AGENTS } });
  }
  const result = await linkAgent(db, holder, agent, issued);
  if (result === "too-many") {
    return answer({ error: "too_many_agents", message: `A holder can link ${QUOTA_MAX_AGENTS} agents at once. Unlink one first.`, agents: await agentsOf(db, holder) }, 409);
  }
  if (result === "stale") return answer({ error: "stale", message: "This agent was unlinked by a newer signature. Sign again." }, 409);
  return answer({ data: { holder, agent, linked: true, agents: await agentsOf(db, holder), maxAgents: QUOTA_MAX_AGENTS } });
}

async function guarded(request: NextRequest, ctx: RouteContext<"/api/v1/quota/[address]/agents">) {
  try {
    return await handle(request, ctx);
  } catch (e) {
    console.error("quota agents route failed", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "temporarily_unavailable", message: "Try again in a minute." }, { status: 503, headers: { ...HEADERS, "Retry-After": "60" } });
  }
}

export const GET = (request: NextRequest, ctx: RouteContext<"/api/v1/quota/[address]/agents">) => guarded(request, ctx);
export const POST = (request: NextRequest, ctx: RouteContext<"/api/v1/quota/[address]/agents">) => guarded(request, ctx);

export function OPTIONS() {
  return quotaAgentsEnabled() ? new NextResponse(null, { status: 204, headers: HEADERS }) : off();
}
