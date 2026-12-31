import { getAddress, type Hex } from "viem";
import { holderStatusWithin } from "@/lib/payments/holder-price";
import { passHome, signHolder } from "@/lib/private/pass-chain";

// The holder price of a private pass: whether a wallet has it today (src/lib/payments/holder-price.ts, the same rule as
// everywhere), and then a signature the contract takes for it. Asked for when a pass is bought, which is public anyway,
// and never for a private call. The wallet is in the body, so it doesn't stand in the access logs next to an IP address.

/** Longer than a paid call waits: someone is buying, and giving up means the full price. */
const WAIT_MS = 15_000;

export async function POST(request: Request) {
  const home = passHome();
  if (!home) return new Response(null, { status: 404 });
  const sent = (await request.json().catch(() => null)) as { wallet?: unknown } | null;
  const wallet = typeof sent?.wallet === "string" ? sent.wallet : "";
  const headers = { "Cache-Control": "private, no-store" };
  if (!/^0x[0-9a-fA-F]{40}$/.test(wallet)) return Response.json({ error: "bad_wallet" }, { status: 400, headers });
  const status = await holderStatusWithin(wallet, WAIT_MS);
  const signed = status?.qualifies ? await signHolder(home, getAddress(wallet.toLowerCase()) as Hex) : null;
  // `known` false: it couldn't be worked out right now, which isn't the same as "no".
  return Response.json({ known: status !== null, holder: signed !== null, ...(signed ?? {}) }, { headers });
}
