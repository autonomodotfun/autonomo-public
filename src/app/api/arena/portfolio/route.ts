import type { NextRequest } from "next/server";
import { signerOf } from "@/lib/arena/arena-chain";
import { entryOf } from "@/lib/arena/arena-store";
import { portfolioOf } from "@/lib/arena/arena-trade";

// A player's own Arena book, free and live: cash, open positions and trades so far. Only for the wallet itself:
// POST { message, signature } with a Sign-In with Ethereum message for this site, signed within 15 minutes (the same
// one can be reused for those 15 minutes). Everyone else sees positions on the leaderboard 24 hours later.

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const signer = await signerOf(typeof body?.message === "string" ? body.message : "", body?.signature, request.nextUrl.host);
  if ("error" in signer) return Response.json({ error: "invalid_signature", message: signer.error }, { status: 401 });
  try {
    const entry = await entryOf(signer.wallet);
    if (!entry) return Response.json({ error: "not_entered", message: "This wallet didn't enter the Arena." }, { status: 404 });
    return Response.json({ ...(await portfolioOf(signer.wallet)), tradesLeft: entry.credits, kind: entry.kind }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("arena portfolio failed", e instanceof Error ? e.message : e);
    return Response.json({ error: "unavailable", message: "Try again in a minute." }, { status: 503 });
  }
}
