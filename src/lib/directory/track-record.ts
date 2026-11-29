import { GLOAM_VAULT } from "@/lib/payments/gloam-check";

// The public track record of each Autonomo gateway, built from its own paid calls (see gateway_calls). Kept free of
// server-only imports so the summary can be tested on its own; the database read is trackRecords() in queries.ts.
//
// Two counts of payers. "Outside payers" is everyone who paid, less the API's own wallets (owner, pay-to and wallets
// it was paid at before, since a creator can pay their own API and get the money back) and the team's test wallets.
// The Playground wallet, which the Telegram bot also pays from, is counted: community users ask questions there, so
// it counts as one outside payer. Gloam cash-outs all come from Gloam's vault, so they are counted as private calls
// instead of as one payer.
//
// "Verified customers" is the count that can't be bought back. A creator who pays its own API from fresh wallets gets
// 95% of it back through its own splitter, so being a payer proves little. A payer is a verified customer of an API
// only when all three hold:
//   1. It isn't linked to the creator: not one of the API's own wallets, and not first funded by one of them or by
//      another payer left out for that reason. First funding is the first incoming transfer of a payment token, or of
//      gas when that can be read, on the chain it pays on (table payer_funding).
//   2. It has a history of its own: at least MIN_OFFICIAL_SPEND_USD spent on official APIs. That money goes to
//      Autonomo and through no creator's splitter, so it can't come back. Spend on other creators' APIs doesn't count:
//      a creator could own those too.
//   3. Its first paid call on Autonomo is at least MIN_PAYER_AGE_DAYS old.
// Official APIs skip the second: every payer of theirs would pass it by paying them. Payers whose first paid call
// predates KEPT_BEFORE are kept as verified: they built their history before the trick was known. Once a payer is
// verified, all its calls to the API count, earlier ones included. The success rate and the paid-call count come from
// verified customers' calls only, which is what the SDKs rank on.

export const TRACK_RECORD_DAYS = 30;
/** Below this many verified customers in the window, an API's record is shown as unverified. */
export const MIN_VERIFIED_CUSTOMERS = 3;
/** Fewer paid attempts by verified customers than this, and the success rate and speed aren't shown yet. */
export const MIN_CALLS = 5;
/** What a payer must have spent on official APIs, in dollars, to have a history of its own. */
export const MIN_OFFICIAL_SPEND_USD = 0.5;
/** How old a payer's first paid call on Autonomo must be, in days. */
export const MIN_PAYER_AGE_DAYS = 7;
/**
 * Payers whose first paid call is older than this are kept as verified, in unix seconds: Nov 28, 2026, the day the
 * fake-customer path was reported. Their history was built before anyone knew of it.
 */
export const KEPT_BEFORE = Date.UTC(2026, 10, 28) / 1000;

/** Autonomo's own test wallets, kept out of outside payers. Comma-separated in TRACK_RECORD_EXCLUDE. */
export function internalWallets(): Set<string> {
  const listed = (process.env.TRACK_RECORD_EXCLUDE ?? "").split(",");
  return new Set(listed.map((a) => a.trim().toLowerCase()).filter(Boolean));
}

/** The wallet that manages the official APIs, so their gateways can be picked out. */
export const OFFICIAL_OWNER = "0x0870df267e76ce27f81ea43273e152d0faefaa7a";

/** The chains a payment can be made on. A payment in USDC on Base is "base"; everything else is "robinhood". */
export type PayChain = "robinhood" | "base";

/**
 * One gateway's calls that carried a payment, from every payer. settled, refused and failed are in the window,
 * settledAllTime since launch.
 */
export type CallTotals = {
  medianMs: number | null;
  settled: number;
  refused: number;
  failed: number;
  settledAllTime: number;
};

/**
 * A wallet that paid this gateway in the window. `days` is on how many different days (UTC) a payment of its settled
 * and `calls` how many settled. `attempts` are its calls with a valid payment (not refused, 402), settled or not, and
 * `answered` those the API answered without a server error. A wallet whose calls all failed has attempts and no calls.
 */
export type PayerCalls = { payer: string; days: number; calls: number; attempts: number; answered: number; chains: PayChain[] };

/** What is known about a payer across all of Autonomo, whatever API it paid. */
export type PayerFacts = {
  /** Its first settled paid call on Autonomo, in unix seconds. Null if none settled. */
  firstPaidAt: number | null;
  /** Dollars it spent on official APIs, since launch. */
  officialUsd: number;
  /**
   * Who first funded it, per chain: the lowercased senders (empty when nobody did). A chain that hasn't been looked
   * up yet is missing, and the payer can't be verified for payments on it until it has.
   */
  funders: Partial<Record<PayChain, string[]>>;
};

export type TrackRecord = {
  /** When the gateway was created, ISO 8601. */
  liveSince: string;
  windowDays: number;
  /** Fewer than MIN_VERIFIED_CUSTOMERS verified customers in the window: the record is unverified. */
  isNew: boolean;
  /** Everyone who paid, less the API's own wallets and the team's test wallets. */
  outsidePayers: number;
  /** Outside payers whose payments settled on 2 or more different days. */
  repeatPayers: number;
  /** Outside payers that pass the three checks above, or are kept from before KEPT_BEFORE. */
  verifiedCustomers: number;
  /** Verified customers whose payments settled on 2 or more different days. */
  repeatCustomers: number;
  /** Settled calls paid privately through Gloam, whose payer can't be seen. */
  privateCalls: number;
  /** Verified customers' calls with a valid payment (not refused). */
  paidCalls: number;
  /** Calls whose payment settled on-chain, from every payer: the payer was charged. */
  settledCalls: number;
  /** Payments refused before the API was called (402): invalid, too low, expired or not enough balance. */
  refusedCalls: number;
  /** Valid payments the API didn't answer properly (5xx), from every payer; the payer isn't charged. */
  failedCalls: number;
  settledAllTime: number;
  /** Share of verified customers' paid calls the API answered without a server error, 0 to 1; null until MIN_CALLS. */
  successRate: number | null;
  /** Median response time of settled calls, in ms; null until MIN_CALLS. */
  medianMs: number | null;
};

export type RecordContext = {
  /** Autonomo's own test wallets. */
  internal: Set<string>;
  /** Wallets the API was paid at or owned by before, from wallet_switches. */
  pastPayees: string[];
  /** By lowercased payer. A payer with no entry has no settled call and nothing looked up. */
  facts: Map<string, PayerFacts>;
  /** Unix seconds. */
  now: number;
};

const NO_FACTS: PayerFacts = { firstPaidAt: null, officialUsd: 0, funders: {} };

/**
 * The payers, lowercased, that pass the three checks for this API, or are kept from before KEPT_BEFORE. The API's own
 * wallets, the team's test wallets and Gloam's vault are never in it.
 */
export function verifiedPayers(g: { owner: string; payTo: string | null }, payers: Pick<PayerCalls, "payer" | "chains">[], ctx: RecordContext): Set<string> {
  const own = ownWallets(g, ctx);
  const official = g.owner.toLowerCase() === OFFICIAL_OWNER;
  const factsOf = (payer: string) => ctx.facts.get(payer) ?? NO_FACTS;
  const outside = outsideOf(payers, own, ctx);

  // Check 1. A payer is linked when one of the API's own wallets first funded it, or a payer already found linked did.
  // Repeated until nothing changes, so a chain of wallets funding each other is followed to its end.
  const linked = new Set([...own, ...ctx.internal]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of outside) {
      if (linked.has(p.payer)) continue;
      const funders = p.chains.flatMap((c) => factsOf(p.payer).funders[c] ?? []);
      if (funders.some((f) => linked.has(f))) {
        linked.add(p.payer);
        grew = true;
      }
    }
  }

  const passes = (p: Pick<PayerCalls, "payer" | "chains">) => {
    const f = factsOf(p.payer);
    if (f.firstPaidAt !== null && f.firstPaidAt < KEPT_BEFORE) return true;
    if (linked.has(p.payer)) return false;
    // Not looked up yet on a chain it paid on: it can't be told apart from a wallet the creator funded.
    if (p.chains.length === 0 || p.chains.some((c) => f.funders[c] === undefined)) return false;
    if (!official && f.officialUsd < MIN_OFFICIAL_SPEND_USD) return false;
    return f.firstPaidAt !== null && ctx.now - f.firstPaidAt >= MIN_PAYER_AGE_DAYS * 86400;
  };
  return new Set(outside.filter(passes).map((p) => p.payer));
}

const ownWallets = (g: { owner: string; payTo: string | null }, ctx: RecordContext) =>
  new Set([g.owner, g.payTo, ...ctx.pastPayees].filter((a): a is string => !!a).map((a) => a.toLowerCase()));

/** The payers given, lowercased, less the API's own wallets, the team's test wallets and Gloam's vault. */
function outsideOf<P extends { payer: string }>(payers: P[], own: Set<string>, ctx: RecordContext): P[] {
  const vault = GLOAM_VAULT.toLowerCase();
  return payers.map((p) => ({ ...p, payer: p.payer.toLowerCase() })).filter((p) => p.payer !== vault && !own.has(p.payer) && !ctx.internal.has(p.payer));
}

export function summarize(
  g: { owner: string; payTo: string | null; createdAt: Date | string },
  totals: CallTotals,
  payers: PayerCalls[],
  ctx: RecordContext,
): TrackRecord {
  const vault = GLOAM_VAULT.toLowerCase();
  const outside = outsideOf(payers, ownWallets(g, ctx), ctx);
  const verified = verifiedPayers(g, payers, ctx);

  let outsidePayers = 0;
  let repeatPayers = 0;
  let verifiedCustomers = 0;
  let repeatCustomers = 0;
  let attempts = 0;
  let answered = 0;
  for (const p of outside) {
    const paid = p.calls > 0;
    if (paid) {
      outsidePayers++;
      if (p.days >= 2) repeatPayers++;
    }
    if (!verified.has(p.payer)) continue;
    // A verified payer's calls count even when none settled: an API that fails them all has to show it.
    attempts += p.attempts;
    answered += p.answered;
    if (paid) {
      verifiedCustomers++;
      if (p.days >= 2) repeatCustomers++;
    }
  }
  const privateCalls = payers.filter((p) => p.payer.toLowerCase() === vault).reduce((sum, p) => sum + p.calls, 0);
  const enough = attempts >= MIN_CALLS;
  return {
    liveSince: new Date(g.createdAt).toISOString(),
    windowDays: TRACK_RECORD_DAYS,
    isNew: verifiedCustomers < MIN_VERIFIED_CUSTOMERS,
    outsidePayers,
    repeatPayers,
    verifiedCustomers,
    repeatCustomers,
    privateCalls,
    paidCalls: attempts,
    settledCalls: totals.settled,
    refusedCalls: totals.refused,
    failedCalls: totals.failed,
    settledAllTime: totals.settledAllTime,
    successRate: enough ? answered / attempts : null,
    medianMs: enough && totals.medianMs !== null ? Math.round(totals.medianMs) : null,
  };
}
