import "server-only";
import { deskWallet } from "@/lib/desk/desk-pay";
import { internalWallets } from "@/lib/directory/track-record";

/**
 * Autonomo's own wallets: ARENA_TEAM_WALLETS, the track record's own wallets and the desk wallet. They run in the Arena
 * but are never ranked (arena-board.ts), and get no holder quota (src/lib/quota).
 */
export function teamWallets() {
  const listed = (process.env.ARENA_TEAM_WALLETS ?? "").split(",").map((a) => a.trim().toLowerCase());
  const desk = deskWallet();
  return new Set([...listed.filter((a) => /^0x[0-9a-f]{40}$/.test(a)), ...internalWallets(), ...(desk ? [desk] : [])]);
}
