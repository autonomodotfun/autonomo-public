// The holder price: a wallet whose Autonomo-token balance, averaged over the previous full UTC day, was worth at least
// HOLDER_PRICE_USD (default $20) at that day's average token price pays half for Autonomo's official APIs, the whole
// next day. The rules only: no network, no database, so they can be tested on their own. The chain reads are in
// holder-price.ts.
//
// Why a day's average and not the balance now: a balance can be borrowed or bought for one block and sold the next. An
// average over a whole day that has already ended can't be moved after the fact, and the price of the day it is valued at
// is the same one the API prices follow (src/lib/payments/pool-price.ts).

/** What a holder pays, as a share of the price. */
export const HOLDER_SHARE = 0.5;
export const HOLDER_LABEL = "half price";
const DEFAULT_USD = 20;

/** The dollar value to hold on average. HOLDER_PRICE_USD overrides it; 0 turns the holder price off. */
export function holderMinUsd(raw = process.env.HOLDER_PRICE_USD) {
  const v = raw?.trim();
  return v && /^\d+(\.\d+)?$/.test(v) ? Number(v) : DEFAULT_USD;
}

export const holderPriceEnabled = () => holderMinUsd() > 0;

/**
 * A Partner Pass: a partner's holders get the holder price too, measured the same way (the average over the previous
 * full UTC day, in the wallet that pays) but against a number of whole tokens, not dollars. Agreed with Paparazzi on
 * Dec 15, 2026: 1,000,000 PAPA, 0.1% of its supply. In return Paparazzi gives its own perks to wallets that hold
 * 1,000,000 Autonomo-tokens. A pass gives the half price only, never the holder quota.
 */
export type PartnerPass = { symbol: string; partner: string; address: `0x${string}`; decimals: number; minTokens: number };

const PAPA_DEFAULT = 1_000_000;

/** The PAPA a wallet must hold on average. PAPA_HOLDER_MIN overrides it; 0 turns PAPA's pass off. */
export function papaMinTokens(raw = process.env.PAPA_HOLDER_MIN) {
  const v = raw?.trim();
  return v && /^\d+$/.test(v) ? Number(v) : PAPA_DEFAULT;
}

/** The Partner Passes in force. None while the holder price itself is off. */
export function partnerPasses(): PartnerPass[] {
  const papa = papaMinTokens();
  if (!holderPriceEnabled() || !(papa > 0)) return [];
  return [{ symbol: "PAPA", partner: "Paparazzi", address: "0x8adB88F79c991d572D82144aE6CA8516df2420FC", decimals: 18, minTokens: papa }];
}

/** "1,000,000 PAPA or 2,000 XYZ": what the passes ask for, for a sentence. Empty when there are none. */
export function partnerPassText(passes = partnerPasses()) {
  return passes.map((p) => `${p.minTokens.toLocaleString("en-US")} ${p.symbol}`).join(" or ");
}

/** Half of an amount in a token's smallest unit, rounded up, so a holder never pays less than one unit. */
export function holderAtomic(atomic: bigint) {
  if (atomic <= 0n) throw new Error("a price must be above zero");
  return (atomic + 1n) / 2n;
}

/** The header a client sends with its first, unpaid request to be shown the prices for its wallet. */
export const PAYER_HEADER = "x-autonomo-payer";
/** The header the gateway answers with: "half" when the holder price was given, "none" when it was asked for and not. */
export const HOLDER_HEADER = "x-autonomo-holder-price";

const DAY_S = 86_400;

/** The UTC day a unix time (seconds) falls in, counted from the epoch. */
export const dayOf = (unix: number) => Math.floor(unix / DAY_S);
/** A day's first second. */
export const dayStart = (day: number) => day * DAY_S;
/** "2026-12-04" for a day. */
export const dayName = (day: number) => new Date(day * DAY_S * 1000).toISOString().slice(0, 10);

/** One block's change to a wallet's balance: what came in less what went out, in the token's smallest unit. */
export type BalanceChange = { block: bigint; delta: bigint };

/**
 * A wallet's average balance over the blocks [from, to), each block weighted the same, worked back from its balance
 * after block `latest` and every change to it in blocks [from, latest]. Robinhood Chain makes blocks at a steady pace,
 * so a block is a fixed slice of time (the token's day price is averaged the same way).
 *
 * Throws when the changes can't be right: one outside the range read, or a balance that would have been below zero.
 */
export function averageBalance(endBalance: bigint, changes: BalanceChange[], from: bigint, to: bigint, latest: bigint) {
  if (!(from < to) || to > latest + 1n) throw new Error("bad block range");
  const byBlock = new Map<bigint, bigint>();
  for (const c of changes) {
    if (c.block < from || c.block > latest) throw new Error("a change outside the blocks read");
    byBlock.set(c.block, (byBlock.get(c.block) ?? 0n) + c.delta);
  }
  const blocks = [...byBlock.keys()].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));

  // Walk back from the latest block. `balance` is what the wallet held after block `cursor - 1`, down to the next change.
  let balance = endBalance;
  let cursor = latest + 1n;
  let weighted = 0n;
  const take = (start: bigint, end: bigint, held: bigint) => {
    const lo = start > from ? start : from;
    const hi = end < to ? end : to;
    if (hi > lo) weighted += held * (hi - lo);
  };
  for (const block of blocks) {
    if (balance < 0n) throw new Error("the balance went below zero");
    take(block, cursor, balance);
    balance -= byBlock.get(block)!;
    cursor = block;
  }
  if (balance < 0n) throw new Error("the balance went below zero");
  take(from, cursor, balance);
  return weighted / (to - from);
}

/** Whole tokens worth `usd` at a price, rounded up: the average a wallet must hold. */
export function holderMinTokens(usd: number, tokenUsd: number) {
  if (!(usd > 0) || !(tokenUsd > 0)) throw new Error("the holder minimum needs two prices above zero");
  return Math.ceil(usd / tokenUsd);
}

/** Whether an average balance (in whole tokens) is enough, and what it was worth. */
export function holderVerdict(averageTokens: number, tokenUsd: number, minUsd: number) {
  const minTokens = holderMinTokens(minUsd, tokenUsd);
  return { qualifies: averageTokens >= minTokens, averageUsd: averageTokens * tokenUsd, minTokens };
}

/** A wallet address in a header, lowercased, or null when it isn't one. */
export function payerHint(value: string | null | undefined) {
  const v = value?.trim();
  return v && /^0x[0-9a-fA-F]{40}$/.test(v) ? v.toLowerCase() : null;
}

/**
 * Who signed an x402 payment: the `from` of its EIP-3009 or Permit2 authorization, lowercased. The facilitator checks
 * the signature against it before anything settles, so this is the wallet that pays.
 */
export function payerOfPayment(payment: Record<string, any> | null) {
  const auth = payment?.payload?.authorization ?? payment?.payload?.permit2Authorization;
  return payerHint(typeof auth?.from === "string" ? auth.from : null);
}
