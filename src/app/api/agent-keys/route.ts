import { isAddress } from "viem";
import { agentKeys } from "@/lib/mcp/agent-keys";

// GET /api/agent-keys?owner=0x…&after=<block>: a wallet's open agent keys and the payees a key can pay, for the agent
// keys page and /connect (src/lib/mcp/agent-keys.ts). Everything in it is public on the chain. No key is in it: the
// chain only has the hash of its secret.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const owner = params.get("owner");
  if (owner !== null && !isAddress(owner, { strict: false })) return Response.json({ message: "owner should be a wallet address." }, { status: 400, headers: NO_STORE });
  const after = params.get("after") ?? "0";
  if (!/^\d{1,15}$/.test(after)) return Response.json({ message: "after should be a block number." }, { status: 400, headers: NO_STORE });
  try {
    const answer = await agentKeys(owner, BigInt(after));
    if (!answer) return Response.json({ message: "Agent keys aren't switched on." }, { status: 404, headers: NO_STORE });
    return Response.json(answer, { headers: NO_STORE });
  } catch (e) {
    console.error("agent keys read failed", (e as Error)?.name ?? e);
    return Response.json({ message: "The keys couldn't be read just now." }, { status: 503, headers: NO_STORE });
  }
}
