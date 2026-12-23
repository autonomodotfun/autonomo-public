// The Risk Checker's words and its liquidity rule, shared by both chains (risk.js, _riskbase.js).
//
// The score counts warning signs: 3 points for a heavy one, 2 for a medium one, 1 for a light one. From 3 points the
// level is medium, from 6 high. It says nothing about a token that shows none, which is most graduated tokens: a 0
// reads as "safe" unless the answer says what it is, so every answer carries `risk.meaning` next to the score.

/** The flag a token gets when no check raised one. */
export const NOTHING_FOUND = "No scam pattern found in the checks that ran";

/** What the score means, in one or two sentences. */
export function meaningOf(score, level) {
  if (score === 0) {
    return "No scam pattern found in the checks that ran. That isn't a safety rating: the score only counts warning signs, and a token with none can still lose its value.";
  }
  if (level === "high") return "Many or serious warning signs found: the flags say which.";
  if (level === "medium") return "Several warning signs found: the flags say which.";
  return "Few warning signs found. A low score counts warning signs; it doesn't make a token safe.";
}

export const THIN_USD = 1_000;
export const SHALLOW_USD = 10_000;

const dollars = (v) => `$${Math.round(v).toLocaleString("en-US")}`;

/**
 * How what a seller could get out counts, or null when it's enough to say nothing. `exitUsd` is the side of the
 * token's deepest pool that has a known price (ETH, USDG, USDC), in dollars.
 *
 * A pool under $1,000 is a heavy sign and one under $10,000 a light one. A token still on its launchpad curve sells
 * into the curve's own ETH, which starts at nothing for every launch, so little there is a light sign only.
 */
export function liquidityFlag({ exitUsd, quoteSymbol = null, onCurve = false, launchPool = false }) {
  if (exitUsd === null || exitUsd === undefined || !Number.isFinite(exitUsd)) return null;
  if (onCurve) return exitUsd < THIN_USD ? { points: 1, text: `Its bonding curve holds only ${dollars(exitUsd)} in ${quoteSymbol ?? "ETH"} to sell into` } : null;
  const side = quoteSymbol ? ` in ${quoteSymbol}` : "";
  // A Pons V3 launch opens in its pool, which starts as empty as a curve does: judged as one.
  if (launchPool && exitUsd < THIN_USD) return { points: 1, text: `Its launch pool holds only ${dollars(exitUsd)}${side} to sell into` };
  if (exitUsd < THIN_USD) return { points: 3, text: `Its main pool holds only ${dollars(exitUsd)}${side} to sell into` };
  if (exitUsd < SHALLOW_USD) return { points: 1, text: `Its main pool holds ${dollars(exitUsd)}${side} to sell into` };
  return null;
}
