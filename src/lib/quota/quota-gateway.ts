import type { DB } from "@/db";
import type { Gateway } from "@/db/schema";
import { isArenaGateway } from "@/lib/arena/arena";
import { dayName, dayOf } from "@/lib/payments/holder-rules";
import {
  quotaAgentsEnabled,
  quotaEnabled,
  quotaLeftText,
  quotaMaxCallAtomic,
  quotaPoolAtomic,
  quotaPriceAtomic,
  quotaWeight,
  readPass,
  starterCalls,
  QUOTA_HEADER,
  QUOTA_LEFT_HEADER,
  type QuotaRefusal,
} from "@/lib/quota/quota-rules";
import { quotaUsed, returnQuotaCall, takeQuotaCall } from "@/lib/quota/quota-store";

// A gateway call served from a holder's quota (the rules are in quota-rules.ts). Used by the gateway
// (src/app/x/[slug]/[[...path]]/route.ts) before it asks for a payment. Whatever goes wrong here, the call goes on as
// if it had no pass: a quota problem never breaks a call that would have worked with a payment.

type Deps = {
  db: () => Promise<DB>;
  /** Calls the API, as the gateway does for a paid call. */
  forward: (g: Gateway, request: Request, path: string) => Promise<Response>;
  /** Whether a gateway is one of Autonomo's official APIs. */
  official: (g: Gateway) => boolean;
  /** Autonomo's own wallets: they get no quota. */
  team: () => Set<string>;
  /**
   * What the wallet that pays for quota calls holds, in 6-decimal units, or null when there is no such wallet set (then
   * only the day's pool limits them). quota-settle.ts.
   */
  float?: () => Promise<bigint | null>;
  now?: () => number;
};

export type QuotaAttempt =
  /** No pass, a pass that isn't valid today, a call that carries a payment, or the quota is off: go on as without one. */
  | { kind: "none" }
  /** Served: the API's answer, with the calls left today. */
  | { kind: "served"; response: Response }
  /** A valid pass, but not served from the quota: go on to the 402 at the holder price for `wallet`, the one that calls. */
  | { kind: "refused"; wallet: string; left: string; reason: QuotaRefusal };

/** Whether a call carries a payment of any kind: then it is paid, never served from the quota. */
export function carriesPayment(headers: Headers) {
  return Boolean(headers.get("payment-signature") || headers.get("x-payment"));
}

/** Whether the quota covers this API at this price (its holder price, in 6-decimal units). */
export function quotaCovers(g: Pick<Gateway, "slug">, official: boolean, priceAtomic: bigint, maxCallAtomic = quotaMaxCallAtomic()) {
  return official && !isArenaGateway(g.slug) && priceAtomic > 0n && priceAtomic <= maxCallAtomic;
}

/** Tries to serve a call from the quota. `path` is everything after /x/<slug>. */
export async function tryQuotaCall(request: Request, g: Gateway, path: string, deps: Deps): Promise<QuotaAttempt> {
  const none = { kind: "none" } as const;
  if (!quotaEnabled() || carriesPayment(request.headers)) return none;
  const today = dayName(dayOf((deps.now?.() ?? Date.now()) / 1000));
  const pass = readPass(request.headers.get(QUOTA_HEADER), today);
  // An agent's pass only counts while linking is on.
  if (!pass || (pass.agent && !quotaAgentsEnabled())) return none;
  // A linked agent's pass uses its holder's quota; the agent is the one calling, and paying when it comes to that.
  const caller = pass.agent ?? pass.wallet;
  const team = deps.team();
  if (team.has(pass.wallet) || team.has(caller)) return none;

  let db: DB;
  let price: bigint;
  try {
    db = await deps.db();
    price = quotaPriceAtomic(String(g.priceUsd));
  } catch (e) {
    console.error("quota unavailable", e instanceof Error ? e.message : e);
    return none;
  }

  try {
    if (!quotaCovers(g, deps.official(g), price)) {
      const used = await quotaUsed(db, pass.wallet, today, pass.calls);
      return { kind: "refused", wallet: caller, left: quotaLeftText(pass.calls - used, pass.calls), reason: "not-covered" };
    }
    const weight = quotaWeight(price);
    const take = await takeQuotaCall(db, {
      gatewayId: g.id,
      holder: pass.wallet,
      caller,
      day: today,
      priceAtomic: price,
      weight,
      calls: pass.calls,
      weekly: starterCalls() > 0,
      poolAtomic: quotaPoolAtomic(),
      floatAtomic: deps.float ? await deps.float() : null,
    });
    if (!take.ok) {
      // An agent unlinked since it got its pass: the pass no longer counts, the same answer as no pass.
      if (take.reason === "unlinked") return none;
      return { kind: "refused", wallet: caller, left: quotaLeftText(pass.calls - take.used, pass.calls), reason: take.reason };
    }

    let upstream: Response;
    try {
      upstream = await deps.forward(g, request, path);
    } catch (e) {
      await returnQuotaCall(db, take.id).catch((err) => console.error("quota call not given back", take.id, err));
      throw e;
    }
    let used = take.used;
    if (upstream.status >= 400) {
      // The API failed: the call doesn't count, the same rule as a paid call that doesn't settle.
      await returnQuotaCall(db, take.id).catch((e) => console.error("quota call not given back", take.id, e));
      if (weight <= pass.calls) used -= weight;
    }
    const response = new Response(upstream.body, { status: upstream.status, headers: upstream.headers });
    response.headers.set(QUOTA_LEFT_HEADER, quotaLeftText(pass.calls - used, pass.calls));
    return { kind: "served", response };
  } catch (e) {
    console.error("quota call failed", e instanceof Error ? e.message : e);
    return none;
  }
}
