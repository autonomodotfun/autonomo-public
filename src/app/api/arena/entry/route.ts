import type { NextRequest } from "next/server";
import { isAddress } from "viem";
import { entryOf, judgedHolding, publicEntry } from "@/lib/arena/arena-store";

// One wallet's Arena entry, free: whether it entered, its desk, its holding as the rules judge it (readings up to its
// payout) and its trades left.
// GET /api/arena/entry?wallet=0x…

export async function GET(request: NextRequest) {
  const wallet = request.nextUrl.searchParams.get("wallet") ?? "";
  if (!isAddress(wallet)) return Response.json({ error: "bad_request", message: "Give ?wallet= an address." }, { status: 400 });
  try {
    const entry = await entryOf(wallet);
    return Response.json({ entered: entry !== null, entry: entry ? publicEntry(entry, await judgedHolding(entry)) : null }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("arena entry read failed", e instanceof Error ? e.message : e);
    return Response.json({ error: "unavailable", message: "Try again in a minute." }, { status: 503 });
  }
}
