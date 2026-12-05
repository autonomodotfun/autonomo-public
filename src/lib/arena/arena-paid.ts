import "server-only";
import { sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { ARENA, phaseAt } from "@/lib/arena/arena";
export { ARENA_GATEWAYS, isArenaGateway } from "@/lib/arena/arena";
import { entryOf } from "@/lib/arena/arena-store";
import { agentTrade } from "@/lib/arena/arena-trade";

// The Arena's two paid calls, sold through ordinary official gateways (so they are priced, paid, split and burned
// like any API call, and counted as "Arena" in the stats), but answered here in-process instead of upstream:
//   /x/arena-pack/pack     ARENA.pack.trades trades for a no-code desk, credited to the wallet that paid.
//   /x/arena-trade/trade   one simulated trade for a developer's own agent.
// The payment's signer is the player: x402 has verified it before these run, and an answer under 400 is what lets
// the payment settle. A pack is credited only once its payment has settled (creditPack, after the answer).

/** The wallet that signed an x402 payment header, lowercased, or null. */
export function payerOf(header: string | null): string | null {
  if (!header) return null;
  try {
    const p = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
    const from = p?.payload?.authorization?.from ?? p?.payload?.permit2Authorization?.from;
    return typeof from === "string" && /^0x[0-9a-fA-F]{40}$/.test(from) ? from.toLowerCase() : null;
  } catch {
    return null;
  }
}

const json = (status: number, body: Record<string, unknown>) => Response.json(body, { status });

/** The answer to a paid Arena call, before its payment settles. Anything refused answers 4xx, so nothing is charged. */
export async function arenaAnswer(slug: string, request: Request, now = new Date()): Promise<Response> {
  const wallet = payerOf(request.headers.get("payment-signature"));
  if (slug === "arena-trade") {
    const body = request.method === "POST" ? await request.json().catch(() => null) : null;
    const r = await agentTrade(wallet, body, now);
    return json(r.status, r.body);
  }
  // arena-pack
  if (!wallet) return json(403, { error: "no_wallet", message: "Pay from the wallet that entered the Arena." });
  const phase = phaseAt(now);
  if (phase !== "registration" && phase !== "running") return json(409, { error: "closed", message: "The Arena is over: packs are no longer sold." });
  const entry = await entryOf(wallet);
  if (!entry) return json(403, { error: "not_entered", message: "Enter the Arena with this wallet first, on autonomo.fun/arena." });
  if (entry.outAt) return json(403, { error: "out", message: "A reading found this wallet under the holding, so it is out of this Arena." });
  if (entry.kind !== "desk") return json(403, { error: "an_agent", message: "This wallet entered as an own agent: it pays per trade, and needs no pack." });
  return json(200, { ok: true, wallet, trades: ARENA.pack.trades, tradesLeftBefore: entry.credits, message: `${ARENA.pack.trades} trades are added once the payment settles.` });
}

/** Credits a settled pack payment to its wallet, once per transaction. */
export async function creditPack(p: { wallet: string; tx: string; rail: string | null; asset: string | null; amount: string | null }) {
  const db = await getDb();
  const { arenaEntries, arenaPacks } = schema;
  const added = await db
    .insert(arenaPacks)
    .values({ tx: p.tx, wallet: p.wallet, trades: ARENA.pack.trades, rail: p.rail, asset: p.asset, amount: p.amount })
    .onConflictDoNothing()
    .returning({ tx: arenaPacks.tx });
  if (!added.length) return false;
  await db
    .update(arenaEntries)
    .set({ credits: sql`${arenaEntries.credits} + ${ARENA.pack.trades}` })
    .where(sql`${arenaEntries.wallet} = ${p.wallet}`);
  return true;
}
