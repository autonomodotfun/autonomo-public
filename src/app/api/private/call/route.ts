import { getDb } from "@/db";
import { forward, getGateway, isOfficial } from "@/lib/gateway/gateway";
import { reportShareOn, shareFactsFromTokenReport, ticketFor } from "@/lib/agent/report-share";
import { passHome, rootAt } from "@/lib/private/pass-chain";
import { preflight, privateCall } from "@/lib/private/pass-gateway";

// A call to an official API paid with a private pass's credits: POST, with everything in the body
// (src/lib/private/pass-gateway.ts). Not found while private calls are off.

// The same as the paid gateway: upstream calls may take up to 55 s.
export const maxDuration = 90;

export async function POST(request: Request) {
  const home = passHome();
  if (!home) return new Response(null, { status: 404 });
  // Only signs what is in the answer: nothing is saved, and nothing is public until the reader asks for it.
  const ticket = reportShareOn() ? (answer: string) => ticketFor(shareFactsFromTokenReport(JSON.parse(answer), Date.now())) : undefined;
  return privateCall(request, { home, db: getDb, gateway: getGateway, official: isOfficial, forward, rootAt: (n) => rootAt(home, n), ticket });
}

export const OPTIONS = () => (passHome() ? preflight() : new Response(null, { status: 404 }));
