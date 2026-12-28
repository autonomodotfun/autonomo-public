import { revalidateTag } from "next/cache";
import type { NextRequest } from "next/server";
import { cleanSettings, phaseAt, type Kind } from "@/lib/arena/arena";
import { signerOf } from "@/lib/arena/arena-chain";
import { ARENA_TAG, enter, publicEntry } from "@/lib/arena/arena-store";

// Enters a wallet in the Agent Arena, or changes its desk before the week starts. Free: the wallet signs a Sign-In
// with Ethereum message for this site (no transaction), and it must hold 1,000,000 Autonomo-tokens now.
//
// POST { message, signature, kind: "desk" | "agent", settings?: { style, tradeUsd, stopLossPercent, takeProfitPercent } }
// The message's Issued At must be within the last 15 minutes. A developer's agent signs the same message with its
// own wallet, the one that will pay for its trades.

export async function POST(request: NextRequest) {
  // Said before anything is read or checked: once it has closed, an entry costs a server nothing.
  if (phaseAt(new Date()) !== "registration") return Response.json({ error: "refused", message: "Registration closed when the week started.", balanceTokens: null }, { status: 409 });
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return Response.json({ error: "bad_request", message: "Send JSON." }, { status: 400 });

  const kind: Kind | null = body.kind === "desk" || body.kind === "agent" ? body.kind : null;
  if (!kind) return Response.json({ error: "bad_request", message: 'kind must be "desk" or "agent".' }, { status: 400 });
  const settings = kind === "desk" ? cleanSettings(body.settings) : null;
  if (kind === "desk" && !settings) return Response.json({ error: "bad_request", message: "A desk needs settings with a known style." }, { status: 400 });

  const signer = await signerOf(typeof body.message === "string" ? body.message : "", body.signature, request.nextUrl.host);
  if ("error" in signer) return Response.json({ error: "invalid_signature", message: signer.error }, { status: 401 });

  let result: Awaited<ReturnType<typeof enter>>;
  try {
    result = await enter({ wallet: signer.wallet, kind, settings });
  } catch (e) {
    console.error("arena entry failed", e instanceof Error ? e.message : e);
    return Response.json({ error: "unavailable", message: "Entries are briefly unavailable. Try again in a minute." }, { status: 503 });
  }
  if (!result.ok) return Response.json({ error: "refused", message: result.error, balanceTokens: result.balanceTokens ?? null }, { status: result.status });
  revalidateTag(ARENA_TAG, { expire: 0 });
  return Response.json({ ok: true, updated: result.updated, entry: publicEntry(result.entry) });
}
