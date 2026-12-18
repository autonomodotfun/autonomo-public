import { json, options, withUpdating } from "@/lib/api";
import { TOKEN } from "@/lib/constants";
import { holderStatus } from "@/lib/payments/holder-price";
import { HOLDER_SHARE, holderMinUsd, partnerPassText, payerHint } from "@/lib/payments/holder-rules";

export { options as OPTIONS };

// Whether a wallet gets the holder price on Autonomo's official APIs today, and why: its average Autonomo-token balance
// over the previous full UTC day, what that was worth at the day's average price, and the minimum
// (src/lib/payments/holder-rules.ts). A wallet can also have it by a Partner Pass: its average holding of a partner's
// token, such as PAPA, in tokens. Free, no key. The answer for a wallet only changes once a day.
export const GET = withUpdating(async (_request: Request, ctx: RouteContext<"/api/v1/holder/[address]">) => {
  const minUsd = holderMinUsd();
  if (!(minUsd > 0)) return json({ error: "off", message: "The holder price is switched off." }, { status: 404 });
  const wallet = payerHint((await ctx.params).address);
  if (!wallet) return json({ error: "bad_address", message: "Give a wallet address: 0x and 40 hex characters." }, { status: 400 });
  const s = await holderStatus(wallet);
  if (!s) {
    const res = json({ error: "unavailable", message: "This wallet's holding can't be read right now. Try again in a minute." }, { status: 503 });
    res.headers.set("Retry-After", "60");
    return res;
  }
  const passes = partnerPassText();
  const res = json({
    data: {
      wallet: s.wallet,
      holderPrice: s.qualifies,
      // "autonomo", or the Partner Pass it has it by ("PAPA"); null when it doesn't have it.
      via: s.via,
      share: HOLDER_SHARE,
      appliesTo: "Autonomo's official APIs",
      validOn: s.validOn,
      measuredDay: s.day,
      averageTokens: Math.floor(s.averageTokens),
      averageUsd: Number(s.averageUsd.toFixed(2)),
      minUsd: s.minUsd,
      minTokens: s.minTokens,
      tokenUsd: s.tokenUsd,
      partnerPass: s.partners.map((p) => ({
        token: p.symbol,
        partner: p.partner,
        averageTokens: Math.floor(p.averageTokens),
        minTokens: p.minTokens,
        qualifies: p.qualifies,
      })),
      // On Base the holder price needs a plain wallet: the same key then holds the tokens on Robinhood Chain.
      onBase: s.qualifies && s.plainWallet,
      howToUse: s.qualifies
        ? `Send X-Autonomo-Payer: ${s.wallet} with the unpaid request and pay the halved amount the 402 lists. The SDK, CLI and MCP server do this for you.`
        : `Hold ${s.minTokens.toLocaleString("en-US")} ${TOKEN.symbol} or more (about $${s.minUsd})${passes ? `, or ${passes}` : ""} in this wallet on average over a whole UTC day, and it pays half the next day.`,
    },
  });
  res.headers.set("Cache-Control", "public, max-age=300");
  return res;
});
