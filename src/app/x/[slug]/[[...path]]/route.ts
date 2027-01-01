import { after, NextResponse, type NextRequest } from "next/server";
import { withX402 } from "@x402/next";
import { getDb } from "@/db";
import type { Gateway } from "@/db/schema";
import { updating } from "@/lib/api";
import { bazaarRouteFields } from "@/lib/gateway/bazaar";
import { baseStatus } from "@/lib/payments/base-pay";
import { BURN_BPS, noteBaseBurnCall, noteBurnCall, payToFor } from "@/lib/payments/burn";
import { forward, gatewayOffers, getGateway, isOfficial, recordCall, payeeOf } from "@/lib/gateway/gateway";
import { finishGloamPayment, gloamEnabledFor, gloamOfferedFor, gloamPaymentOf, issueGloamQuote, redeemGloamPayment } from "@/lib/payments/gloam";
import { GLOAM_USDG, GLOAM_VAULT } from "@/lib/payments/gloam-check";
import { minuteBudget } from "@/lib/flood/flood-limits";
import { paymentTaken, takePayment } from "@/lib/payments/one-call";
import { acceptsFor, railForAsset, x402Server, type HolderPricing } from "@/lib/payments/payments";
import { holderPricingFor } from "@/lib/gateway/holder-pricing";
import { HOLDER_HEADER, PAYER_HEADER } from "@/lib/payments/holder-rules";
import { noteRewardsCall, refHeaderOf } from "@/lib/rewards/rewards";
import { officialPathAllowed, officialPathsText } from "@/lib/gateway/official-paths";
import { retiredAnswer } from "@/lib/gateway/retired";
import { recordOutcome, SCORED_SLUG } from "@/lib/scorecard/scorecard-store";
import { ARENA_GATEWAYS, arenaAnswer, creditPack, isArenaGateway } from "@/lib/arena/arena-paid";
import { teamWallets } from "@/lib/arena/team-wallets";
import { QUOTA_HEADER, QUOTA_LEFT_HEADER, QUOTA_REASON_HEADER, quotaEnabled } from "@/lib/quota/quota-rules";
import { tryQuotaCall } from "@/lib/quota/quota-gateway";
import { quotaFloat } from "@/lib/quota/quota-chain";
import { FEEDBACK_HEADER, feedbackEnabled, feedbackLink, newCode } from "@/lib/feedback/feedback-rules";
import { openFeedback } from "@/lib/feedback/feedback-store";

// Hosted x402 gateway: autonomo.fun/x/<slug>/<path> -> <upstream>/<path>, paid per call.
// Payments go to the owner's wallet, or to its burn splitter when burning is on (src/lib/payments/burn.ts); the upstream is
// only called after the payment verifies, and the payment only settles when the upstream answers below 400.
// Gateways that accept USDG also offer a Gloam cash-out (src/lib/payments/gloam.ts), where the payment lands
// before the call; its transaction is only marked used once the upstream answers below 400.
// APIs also take USDC on Base, settled by Coinbase's facilitator (src/lib/payments/payments.ts). Official APIs are paid
// straight to Autonomo's Safe there; creator APIs to the creator's splitter on Base, which keeps 5% for the mirror
// burn (src/lib/payments/burn.ts). The burn itself happens on Robinhood Chain, from the mirror burn pot. Owners can switch
// Base off per API (acceptBase); where Base is paid, and why it's off, is worked out in src/lib/payments/base-pay.ts.
// A call may carry X-Autonomo-Ref, the ref code of whoever brought it. It is noted with a settled payment for the
// monthly rewards (src/lib/rewards/rewards.ts) and never passed on to the API.
// A Token Report that is sold leaves a row for the public scorecard (src/lib/scorecard): the light it gave and the
// price then, read from a copy of the answer after it is sent. Who paid isn't kept.
// Official APIs have a holder price (src/lib/payments/holder-rules.ts): half, for a wallet that held $20 of the token on
// average the day before, or a partner's token by a Partner Pass (1,000,000 PAPA). A client asks for it by naming its wallet in X-Autonomo-Payer on the unpaid request, and the
// 402 then lists the halved amounts. A payment at a halved amount is only taken from a wallet that qualifies: the
// wallet checked is the one that signed it, never the header.
// The Agent Arena's two paid calls (arena-pack, arena-trade) are ordinary official gateways answered here, in-process,
// instead of upstream (src/lib/arena/arena-paid.ts): the payer is the player, and a pack is credited once it settles.
// A holder with a quota (src/lib/quota) sends a day pass in X-Autonomo-Quota instead of a payment. A call the quota can
// serve is answered with no payment; any other goes on exactly as it would without the pass, its 402 at the holder price.

// Upstream calls may take up to 25 s, 55 s for Insider Check (see forward()); leave headroom for payment verification
// and settlement.
export const maxDuration = 90;

const HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "PAYMENT-SIGNATURE, X-PAYMENT, X-Autonomo-Ref, X-Autonomo-Payer, Content-Type, Accept",
  "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-PAYMENT-RESPONSE, X-Autonomo-Holder-Price, X-Autonomo-Feedback",
  "Cache-Control": "private, no-store",
};

// The quota's two headers, listed for browsers only while it is on.
const QUOTA_CORS = {
  "Access-Control-Allow-Headers": `${HEADERS["Access-Control-Allow-Headers"]}, X-Autonomo-Quota`,
  "Access-Control-Expose-Headers": `${HEADERS["Access-Control-Expose-Headers"]}, X-Autonomo-Quota-Left, X-Autonomo-Quota-Reason`,
};


function withHeaders(res: Response, slug?: string) {
  const out = new NextResponse(res.body, { status: res.status, headers: res.headers });
  for (const [k, v] of Object.entries(HEADERS)) out.headers.set(k, v);
  if (quotaEnabled()) for (const [k, v] of Object.entries(QUOTA_CORS)) out.headers.set(k, v);
  if (slug) out.headers.set("X-Autonomo-Gateway", slug);
  return out;
}

function decodeHeader(value: string | null): Record<string, any> | null {
  if (!value) return null;
  try {
    return JSON.parse(Buffer.from(value, "base64").toString("utf8"));
  } catch {
    return null;
  }
}

// One paid wrapper per gateway version, so edits take effect immediately.
const wrappers = new Map<string, (req: NextRequest) => Promise<NextResponse>>();
/** Refused payments one server instance writes down in a minute: far more than real ones, far fewer than a flood's. */
const refusedPayments = minuteBudget(60);

function paidHandler(g: Gateway, payTo: string, basePayTo: string | null, holder: HolderPricing | null = null) {
  const key = `${g.id}:${g.updatedAt.getTime()}:${payTo}:${basePayTo}:${holder ? `h${+holder.robinhood}${+holder.base}` : "list"}`;
  let fn = wrappers.get(key);
  if (!fn) {
    const prefix = `/x/${g.slug}`;
    fn = withX402(
      async (req: NextRequest) => {
        if (isArenaGateway(g.slug)) return NextResponse.json(...(await arenaJson(g.slug, req)));
        const res = await forward(g, req, req.nextUrl.pathname.slice(prefix.length) || "/");
        return new NextResponse(res.body, { status: res.status, headers: res.headers });
      },
      {
        accepts: acceptsFor(payTo, gatewayOffers(g, basePayTo, holder)),
        description: g.description || g.name,
        mimeType: "application/json",
        // Official APIs carry their Bazaar listing: description, how to call them and an example answer.
        ...(isOfficial(g) ? bazaarRouteFields(g.slug) : {}),
      },
      x402Server()!,
    );
    wrappers.set(key, fn);
  }
  return fn;
}

async function handle(request: NextRequest, ctx: { params: Promise<{ slug: string; path?: string[] }> }) {
  const { slug } = await ctx.params;
  let g: Awaited<ReturnType<typeof getGateway>>;
  try {
    g = await getGateway(slug);
  } catch (e) {
    // Database briefly unavailable: a clear, retryable 503 for agents instead of a 500. Nobody is charged.
    console.error(e);
    return withHeaders(updating(), slug);
  }
  if (!g) return withHeaders(Response.json({ error: "not_found" }, { status: 404 }));
  if (g.status !== "active") {
    // A retired API points to the one that replaced it (src/lib/gateway/retired.ts).
    const retired = retiredAnswer(g.slug, process.env.NEXT_PUBLIC_SITE_URL || request.nextUrl.origin);
    if (retired) return withHeaders(retired, slug);
    return withHeaders(Response.json({ error: "gateway_paused", message: "This API is paused by its owner." }, { status: 503 }), slug);
  }
  const path = request.nextUrl.pathname.slice(`/x/${slug}`.length) || "/";
  // The Arena's calls answer on their one path only. Nobody is charged.
  if (isArenaGateway(g.slug)) {
    if (path !== "/" && path !== ARENA_GATEWAYS[g.slug]) {
      return withHeaders(Response.json({ error: "not_found", message: `${g.name} answers at ${ARENA_GATEWAYS[g.slug]}.` }, { status: 404 }), slug);
    }
  } else if (isOfficial(g) && !officialPathAllowed(g, path)) {
    // An official API answers on its own paths only (src/lib/gateway/official-paths.ts). Nobody is charged.
    const paths = officialPathsText(g.slug);
    return withHeaders(
      Response.json({ error: "not_found", message: paths ? `${g.name} answers at ${paths}.` : "This API has no such path." }, { status: 404 }),
      slug,
    );
  }
  // A call with a day pass and no payment: served from the holder's quota when it can be (src/lib/quota).
  const quota = request.headers.has(QUOTA_HEADER)
    ? await tryQuotaCall(request, g, path, { db: getDb, forward, official: isOfficial, team: teamWallets, float: quotaFloat })
    : ({ kind: "none" } as const);
  if (quota.kind === "served") return withHeaders(quota.response, slug);

  if (!x402Server() || gatewayOffers(g).length === 0) {
    return withHeaders(Response.json({ error: "payments_unavailable", message: "Payments are not available for this API right now." }, { status: 503 }), slug);
  }

  let payTo: string;
  try {
    payTo = await payToFor(payeeOf(g));
  } catch (e) {
    // The burn splitter's address couldn't be read from the chain. Nobody is charged.
    console.error("burn splitter lookup failed", e);
    return withHeaders(updating(), slug);
  }

  const started = Date.now();
  const gloam = gloamEnabledFor(g) ? gloamPaymentOf(request) : null;
  // A private payment doesn't say who paid, and the Arena credits the payer: refused before anything is charged.
  if (gloam && isArenaGateway(g.slug)) {
    return withHeaders(Response.json({ error: "payer_needed", message: "Pay the Arena from the wallet that entered: a private payment can't be credited." }, { status: 400 }), slug);
  }
  if (gloam) return withHeaders(await gloamCall(request, g, payTo, path, gloam, started), slug);

  const basePayTo = (await baseStatus(g)).payTo;
  // A pass the quota couldn't serve names its wallet: the 402 lists that wallet's prices, as if it had sent X-Autonomo-Payer.
  const asked = quota.kind === "refused" && !request.headers.has(PAYER_HEADER) ? withPayer(request.headers, quota.wallet) : request.headers;
  const holder = await holderPricingFor(asked, g, basePayTo);
  const release = takePayment(request.headers);
  if (!release) return withHeaders(paymentTaken(), slug);
  let res: NextResponse;
  try {
    res = await paidHandler(g, payTo, basePayTo, holder.pricing)(request);
  } finally {
    release();
  }
  // The Arena credits the wallet that paid, which a private payment hides: its 402 never offers one.
  if (res.status === 402 && gloamOfferedFor(g) && !isArenaGateway(g.slug)) res = await withGloamOption(res, request, g, payTo, path);
  if (holder.asked) res.headers.set(HOLDER_HEADER, holder.pricing ? "half" : "none");
  if (quota.kind === "refused") {
    res.headers.set(QUOTA_LEFT_HEADER, quota.left);
    res.headers.set(QUOTA_REASON_HEADER, quota.reason);
  }

  // Record attempts that carried a payment, after the response is sent.
  const payment = decodeHeader(request.headers.get("payment-signature"));
  if (payment) {
    const settlement = decodeHeader(res.headers.get("payment-response"));
    const accepted = payment.accepted ?? {};
    const auth = payment.payload?.authorization ?? payment.payload?.permit2Authorization ?? {};
    const settled = settlement?.success === true;
    const rail = railForAsset(accepted.asset, accepted.network);
    // What the payee keeps: 5% less when the payment went to a splitter, on either chain. Official APIs on Base are
    // paid to the Safe itself, and the mirror burn covers them.
    const burnBps = (rail === "usdc_base" ? basePayTo !== payeeOf(g) : payTo !== payeeOf(g)) ? BURN_BPS : 0;
    const payer = (settlement?.payer ?? auth.from ?? null)?.toString().toLowerCase() ?? null;
    const tx = typeof settlement?.transaction === "string" ? settlement.transaction : null;
    const refHeader = refHeaderOf(request);
    const scored = scoredCopy(g, res, settled);
    // Whoever paid for a settled call can rate it once, at this link (src/lib/feedback).
    const rate = settled && payer && tx && feedbackEnabled() ? { code: newCode(), gatewayId: g.id, payer, tx } : null;
    if (rate) res.headers.set(FEEDBACK_HEADER, feedbackLink(process.env.NEXT_PUBLIC_SITE_URL || request.nextUrl.origin, rate.code));
    after(async () => {
      if (rate) await getDb().then((db) => openFeedback(db, rate)).catch((e) => console.error("feedback not opened", e instanceof Error ? e.message : e));
      if (scored) await noteOutcome(scored, payer);
      if (settled && g.slug === "arena-pack" && payer) {
        const key = tx ?? `nonce:${auth.nonce ?? ""}:${payer}`;
        await creditPack({ wallet: payer, tx: key, rail, asset: typeof accepted.asset === "string" ? accepted.asset : null, amount: typeof accepted.amount === "string" ? accepted.amount : null }).catch((e) =>
          console.error("arena pack credit failed", key, e instanceof Error ? e.message : e),
        );
      }
      // A made-up payment is refused for free, so only so many of those are written down.
      if (!settled && res.status === 402 && !refusedPayments.take()) return;
      await recordCall({
        gatewayId: g.id,
        method: request.method,
        path: path.slice(0, 300),
        status: res.status,
        latencyMs: Date.now() - started,
        rail,
        asset: typeof accepted.asset === "string" ? accepted.asset : null,
        amount: typeof accepted.amount === "string" ? accepted.amount : null,
        burnBps,
        payer,
        settled,
        tx,
      }).catch((e) => console.error("gateway call log failed", e));
      if (settled) await noteRewardsCall({ gatewayId: g.id, official: isOfficial(g), tx, payer, refHeader });
      if (settled && burnBps > 0) {
        const note = rail === "usdc_base" ? noteBaseBurnCall : noteBurnCall;
        await note(payeeOf(g)).catch((e) => console.error("burn flush failed", e));
      }
    });
  }
  return withHeaders(res, slug);
}

/** The request's headers with X-Autonomo-Payer set to a wallet. */
function withPayer(headers: Headers, wallet: string) {
  const out = new Headers(headers);
  out.set(PAYER_HEADER, wallet);
  return out;
}

/** A copy of a sold Token Report's answer, for the scorecard to read once the answer is sent. Null for anything else. */
function scoredCopy(g: Gateway, res: Response, sold: boolean) {
  return sold && res.status === 200 && isOfficial(g) && g.slug === SCORED_SLUG ? res.clone() : null;
}

/** An Arena call's answer as NextResponse.json arguments: its body and status. */
async function arenaJson(slug: string, req: NextRequest): Promise<[unknown, { status: number }]> {
  try {
    const res = await arenaAnswer(slug, req);
    return [await res.json(), { status: res.status }];
  } catch (e) {
    console.error("arena call failed", e instanceof Error ? e.message : e);
    return [{ error: "unavailable", message: "The Arena is briefly unavailable. Nothing was charged." }, { status: 503 }];
  }
}

/** Leaves the scorecard's row for a sold report. A report that can't be read or stored never fails the call. */
async function noteOutcome(copy: Response, payer: string | null) {
  try {
    await recordOutcome(await copy.json(), payer);
  } catch (e) {
    console.error("scorecard row failed", e instanceof Error ? e.message : e);
  }
}

/** Adds the Gloam cash-out option to an x402 402 answer. If no quote can be issued, the answer goes out as it was. */
async function withGloamOption(res: NextResponse, request: NextRequest, g: Gateway, payTo: string, path: string) {
  const required = decodeHeader(res.headers.get("payment-required"));
  const usdg = gatewayOffers(g).find((o) => o.kind === "usdg");
  if (!required || !Array.isArray(required.accepts) || !usdg) return res;
  let accept;
  try {
    accept = await issueGloamQuote({ gateway: g, request, path: path + request.nextUrl.search, payTo, price: BigInt(usdg.atomic) });
  } catch (e) {
    console.error("gloam quote failed", e);
    return res;
  }
  if (!accept) return res;
  required.accepts.push(accept);
  const out = new NextResponse(res.body, { status: res.status, headers: res.headers });
  out.headers.set("payment-required", Buffer.from(JSON.stringify(required)).toString("base64"));
  return out;
}

/** Serves a call paid with a Gloam cash-out. */
async function gloamCall(
  request: NextRequest,
  g: Gateway,
  payTo: string,
  path: string,
  payment: NonNullable<ReturnType<typeof gloamPaymentOf>>,
  started: number,
) {
  let redeemed: Awaited<ReturnType<typeof redeemGloamPayment>>;
  try {
    redeemed = await redeemGloamPayment({ gateway: g, request, path: path + request.nextUrl.search, payment });
  } catch (e) {
    console.error("gloam redeem failed", e);
    return updating();
  }
  if (!redeemed.ok) {
    const res = Response.json({ error: redeemed.error, message: redeemed.message }, { status: redeemed.status });
    if (redeemed.status === 503 || redeemed.status === 409) res.headers.set("Retry-After", "5");
    return res;
  }

  const upstream = await forward(g, request, path);
  const succeeded = upstream.status < 400;
  try {
    await finishGloamPayment(payment, succeeded);
  } catch (e) {
    // The lock expires on its own, so a retry still works; only a success might go unrecorded as used.
    console.error("gloam finish failed", e);
  }

  const burnBps = payTo === payeeOf(g) ? 0 : BURN_BPS;
  const refHeader = refHeaderOf(request);
  const scored = scoredCopy(g, upstream, succeeded);
  after(async () => {
    if (scored) await noteOutcome(scored, null);
    // The payer is Gloam's vault, so the call can count for a ref code but not for anyone's cashback.
    if (succeeded) await noteRewardsCall({ gatewayId: g.id, official: isOfficial(g), tx: payment.txHash, payer: GLOAM_VAULT, refHeader, hiddenPayer: true });
    await recordCall({
      gatewayId: g.id,
      method: request.method,
      path: path.slice(0, 300),
      status: upstream.status,
      latencyMs: Date.now() - started,
      rail: "usdg",
      asset: GLOAM_USDG,
      amount: redeemed.received.toString(),
      burnBps,
      // The cash-out comes from Gloam's vault, so that is the only payer on chain.
      payer: GLOAM_VAULT.toLowerCase(),
      settled: succeeded,
      tx: payment.txHash,
    }).catch((e) => console.error("gateway call log failed", e));
    if (succeeded && burnBps > 0) await noteBurnCall(payeeOf(g)).catch((e) => console.error("burn flush failed", e));
  });

  const retryUntil = new Date(redeemed.retryUntil * 1000).toISOString();
  const out = new NextResponse(upstream.body, { status: upstream.status, headers: upstream.headers });
  out.headers.set(
    "X-PAYMENT-RESPONSE",
    Buffer.from(
      JSON.stringify({
        success: succeeded,
        scheme: "gloam-cashout",
        transaction: payment.txHash,
        network: "eip155:4663",
        // The money already moved. A call the API failed can be sent again with the same payment until then.
        ...(succeeded ? {} : { retryUntil }),
      }),
    ).toString("base64"),
  );
  if (!succeeded) out.headers.set("X-Gloam-Retry-Until", retryUntil);
  return out;
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;

export function OPTIONS() {
  return withHeaders(new Response(null, { status: 204 }));
}
