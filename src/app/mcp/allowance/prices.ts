import "server-only";
import { listAutonomoGateways } from "@/lib/directory/queries";
import { retrySoon } from "@/lib/prerender";
import type { Prices } from "./limits";

/**
 * Today's price of a Token Report in each token, from the listed gateways (cached for five minutes): the hint by the
 * cap per call, and the sizes in $AUTONOMO, which pay for the same calls as the USDG ones. If it can't be read, USDG
 * falls back to the price of Dec 2026 and $AUTONOMO offers only your own limits.
 */
export async function todaysPrices(): Promise<Prices> {
  const fallback: Prices = { usdg: { report: "0.2" }, autonomo: null };
  try {
    const report = (await listAutonomoGateways()).find((g) => g.slug === "token-report");
    const usd = Number(report?.priceUsd);
    const aut = Number(report?.autonomoAmount);
    if (!(usd > 0)) {
      await retrySoon();
      return fallback;
    }
    return { usdg: { report: String(usd) }, autonomo: aut > 0 ? { report: String(aut), perDollar: aut / usd } : null };
  } catch {
    await retrySoon();
    return fallback;
  }
}
