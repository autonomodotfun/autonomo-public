import "server-only";
import { teamWallets } from "@/lib/arena/team-wallets";
import { holderStatus } from "@/lib/payments/holder-price";
import { quotaCallsOf } from "@/lib/quota/quota-rules";

// A wallet's calls today from its own holding: for the quota's pages and passes (/api/v1/quota) and for people connected
// from an app (src/lib/connect/free-calls.ts), so both always say the same.

export type Standing =
  /** `minTokens`: what the holder price asks for today, in whole tokens, which the starter calls need too. */
  | { ok: true; calls: number; averageTokens: number; measuredDay: string; minTokens: number }
  | { ok: false; status: number; error: string; message: string };

export async function standing(wallet: string): Promise<Standing> {
  if (teamWallets().has(wallet.toLowerCase())) return { ok: false, status: 403, error: "team_wallet", message: "Autonomo's own wallets have no quota." };
  const s = await holderStatus(wallet);
  if (!s) return { ok: false, status: 503, error: "unavailable", message: "This wallet's holding can't be read right now. Try again in a minute." };
  return { ok: true, calls: quotaCallsOf(s), averageTokens: Math.floor(s.averageTokens), measuredDay: s.day, minTokens: s.minTokens };
}
