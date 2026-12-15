import { cachedRoute, json } from "@/lib/api";
import { GATEWAY_USAGE } from "@/lib/agent/playground";
import { getGatewayBonds, getTrackRecords, getVerifiedGateways, listAutonomoGateways } from "@/lib/directory/queries";
import { retrySoon } from "@/lib/prerender";
import { AUTONOMO_DISCOUNT } from "@/lib/gateway/gateway-rules";
import { holderEligible, offersBase } from "@/lib/gateway/gateway";
import { HOLDER_SHARE, holderAtomic, holderMinUsd, partnerPasses } from "@/lib/payments/holder-rules";
import { formatUnits, parseUnits } from "viem";

// Cached whole (see cachedRoute): one stored answer for every caller, whatever query is added to the address. It has
// no OPTIONS handler of its own, because a route with one is never stored; next.config.ts answers its preflight.
export const dynamic = "force-static";
export const revalidate = 300;

// Every listed, active Autonomo gateway, with prices and the path to call. Used by the Autonomo MCP server.
export const GET = cachedRoute(async () => {
  const [rows, { slugs }, bonds, records] = await Promise.all([
    listAutonomoGateways(),
    getVerifiedGateways(),
    getGatewayBonds(),
    getTrackRecords().catch((e) => (console.error("track records failed", e), null)),
  ]);
  // Without track records the answer is stored with nulls in their place: rebuild it after a minute, not five.
  if (!records) await retrySoon();
  return json({
    data: rows.map((g) => ({
      slug: g.slug,
      name: g.name,
      description: g.description,
      url: `https://autonomo.fun/x/${g.slug}`,
      usage: GATEWAY_USAGE[g.slug] ?? "/",
      price: {
        autonomo: g.autonomoAmount === null ? null : Number(g.autonomoAmount),
        usdg: g.acceptUsdg ? Number(g.priceUsd) : null,
        // USDC on Base, same dollar price. The 402 lists it while Coinbase's facilitator is answering.
        usdcBase: offersBase(g) ? Number(g.priceUsd) : null,
      },
      // The $AUTONOMO amount follows the dollar price, this much lower, at the previous day's average. Set daily.
      autonomoPricing: g.autonomoAmount === null ? null : { followsUsd: Number(g.priceUsd), discount: AUTONOMO_DISCOUNT },
      // Official APIs: half price for a wallet that held minUsd of the token on average the day before. Ask for it with
      // X-Autonomo-Payer on the unpaid request; GET /api/v1/holder/<wallet> says whether a wallet has it today.
      holderPrice: holderEligible(g)
        ? {
            share: HOLDER_SHARE,
            minUsd: holderMinUsd(),
            // Or a partner's token, in whole tokens on average the day before (the Partner Pass).
            partnerPass: partnerPasses().map((p) => ({ token: p.symbol, address: p.address, minTokens: p.minTokens })),
            usdg: g.acceptUsdg ? half(g.priceUsd, 6) : null,
            usdcBase: offersBase(g) ? half(g.priceUsd, 6) : null,
            autonomo: g.autonomoAmount === null ? null : half(g.autonomoAmount, 18),
          }
        : null,
      project: `https://autonomo.fun/projects/${g.projectSlug}`,
      verified: slugs.includes(g.slug),
      // The wallet this API pays has locked the provider bond's minimum and wasn't slashed in the last 30 days (/bond).
      bonded: bonds.slugs.includes(g.slug),
      trackRecord: trackRecordOf(records?.[g.slug]),
    })),
  });
});

/** A price halved the way the gateway halves it: in the token's smallest unit, rounded up. */
const half = (value: string | number, decimals: number) => Number(formatUnits(holderAtomic(parseUnits(String(Number(value)), decimals)), decimals));

// The public shape: counts from the last windowDays days of paid calls (see src/lib/directory/track-record.ts). null when the
// numbers can't be read right now. `new` is true until an API has 3 verified customers; `paidCalls` and `successRate`
// count verified customers' calls only, and `settledCalls`, `refusedCalls` and `failedCalls` every payer's.
function trackRecordOf(r: Awaited<ReturnType<typeof getTrackRecords>>[string] | undefined) {
  if (!r) return null;
  return {
    windowDays: r.windowDays,
    new: r.isNew,
    outsidePayers: r.outsidePayers,
    repeatPayers: r.repeatPayers,
    verifiedCustomers: r.verifiedCustomers,
    repeatCustomers: r.repeatCustomers,
    privateCalls: r.privateCalls,
    paidCalls: r.paidCalls,
    settledCalls: r.settledCalls,
    refusedCalls: r.refusedCalls,
    failedCalls: r.failedCalls,
    successRate: r.successRate,
    medianMs: r.medianMs,
    liveSince: r.liveSince,
  };
}
