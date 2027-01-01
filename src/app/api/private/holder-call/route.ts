import { getDb } from "@/db";
import { GATEWAY_USAGE } from "@/lib/agent/playground";
import { listAutonomoGateways } from "@/lib/directory/queries";
import { forward, getGateway, isOfficial } from "@/lib/gateway/gateway";
import { holderApis, holderCall, holderCallsOn } from "@/lib/private/holder-gateway";

// Holders' private calls, from the desk only (src/lib/private/holder-gateway.ts), and the APIs they can go to. Not found
// while they are off.

// The same as the paid gateway: upstream calls may take up to 55 s.
export const maxDuration = 90;
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!holderCallsOn()) return new Response(null, { status: 404 });
  return holderCall(request, { db: getDb, gateway: getGateway, official: isOfficial, forward });
}

export async function GET() {
  if (!holderCallsOn()) return new Response(null, { status: 404 });
  return Response.json({ apis: holderApis(await listAutonomoGateways(), isOfficial, GATEWAY_USAGE) }, { headers: { "Cache-Control": "public, max-age=0, s-maxage=300" } });
}
