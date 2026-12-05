import "server-only";
import type { Gateway } from "@/db/schema";
import { gatewayOffers, holderEligible } from "@/lib/gateway/gateway";
import { holderStatusWithin, type HolderStatus } from "@/lib/payments/holder-price";
import { PAYER_HEADER, payerHint, payerOfPayment } from "@/lib/payments/holder-rules";
import { railForAsset, type HolderPricing } from "@/lib/payments/payments";

// Which price a gateway call is offered or paid at: the list price, or the holder price (src/lib/payments/holder-rules.ts)
// for a wallet that qualifies. Used by the gateway (src/app/x/[slug]/[[...path]]/route.ts).

function decode(value: string | null): Record<string, any> | null {
  if (!value) return null;
  try {
    return JSON.parse(Buffer.from(value, "base64").toString("utf8"));
  } catch {
    return null;
  }
}

/**
 * The holder price for this request, or null for the list price. `asked` is true when a wallet was named or signed and
 * its holding was looked at. The wallet is the payment's signer when there is a payment, and the X-Autonomo-Payer
 * header only on the unpaid request, where nothing is paid. A payment at the list price is let through without a look.
 * A wallet that can't be read in time pays the list price; it is never refused for it.
 */
export async function holderPricingFor(
  headers: Headers,
  g: Gateway,
  basePayTo: string | null,
  statusOf: (wallet: string) => Promise<HolderStatus | null> = holderStatusWithin,
): Promise<{ pricing: HolderPricing | null; asked: boolean }> {
  const none = { pricing: null, asked: false };
  if (!holderEligible(g)) return none;
  const payment = decode(headers.get("payment-signature"));
  const wallet = payment ? payerOfPayment(payment) : payerHint(headers.get(PAYER_HEADER));
  if (!wallet) return none;
  if (payment && !paysHolderAmount(g, basePayTo, payment)) return none;
  const status = await statusOf(wallet);
  if (!status?.qualifies) return { pricing: null, asked: true };
  // On Base the wallet that paid must be the one holding on Robinhood Chain: sure for a plain wallet only.
  return { pricing: { robinhood: true, base: status.plainWallet }, asked: true };
}

/** Whether a payment is for one of the halved amounts (and not a list price that happens to be the same). */
export function paysHolderAmount(g: Gateway, basePayTo: string | null, payment: Record<string, any>) {
  const a = payment.accepted ?? {};
  const same = (o: { network: string; atomic: string; kind: string }) =>
    o.network === a.network && o.atomic === String(a.amount) && railForAsset(a.asset, a.network) === o.kind;
  const half = gatewayOffers(g, basePayTo, { robinhood: true, base: true });
  return half.some(same) && !gatewayOffers(g, basePayTo).some(same);
}
