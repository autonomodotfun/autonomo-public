import type { WalletBond } from "@/lib/trust/bond";

type Bond = Pick<WalletBond, "amount" | "pendingWithdraw" | "withdrawReadyAt" | "bonded" | "hiddenUntil" | "openSlashId">;

// No year: nothing here is more than a month or so away.
const day = (unix: number) => new Date(unix * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/**
 * How a creator's bond stands, in the few words the dashboard has room for. The window behind it tells the rest, so
 * this is the one thing that matters most: a slash that can still run, then the badge, then money on its way out.
 *
 * `mine` is the wallet the APIs pay and `earlier` the wallets they were paid at before, whose bond is still the
 * creator's. `apis` says of each API whether the wallet it pays is bonded, and which day its badge comes back when it
 * carries a slash from an earlier wallet (bond-carry.ts). Times are unix seconds.
 */
export function bondWords({ mine, earlier, apis, now }: { mine: Bond; earlier: Bond[]; apis: { bonded: boolean; hiddenUntil: number | null }[]; now: number }): {
  badge: boolean;
  words: string;
  warn: boolean;
} {
  const say = (words: string, over = {}) => ({ badge: false, words, warn: false, ...over });
  const all = [mine, ...earlier];
  if (all.some((b) => b.openSlashId > 0)) return say("A slash is open", { warn: true });
  const shown = apis.filter((a) => a.bonded && a.hiddenUntil === null).length;
  if (shown > 0) return say(shown < apis.length ? `on ${shown} of ${apis.length} APIs` : "", { badge: true });
  const back = mine.hiddenUntil ?? (mine.bonded ? Math.min(...apis.flatMap((a) => a.hiddenUntil ?? [])) : null);
  if (back !== null) return say(`Badge hidden until ${day(back)}`);
  const leaving = all.filter((b) => BigInt(b.pendingWithdraw) > 0n).map((b) => b.withdrawReadyAt);
  if (leaving.length) {
    const first = Math.min(...leaving);
    return say(first <= now ? "Withdrawal ready" : `Withdrawal ready ${day(first)}`);
  }
  if (BigInt(mine.amount) > 0n) return say("Not enough locked");
  return say(earlier.some((b) => BigInt(b.amount) > 0n) ? "On an earlier wallet" : "None yet");
}
