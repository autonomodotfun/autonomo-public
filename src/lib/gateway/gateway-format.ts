import { formatUnits } from "viem";
import { TOKEN } from "@/lib/constants";

// Amounts are stored in atomic units: USDG has 6 decimals, $AUTONOMO 18.

function trim(n: string, maxDecimals: number) {
  const [i, d = ""] = n.split(".");
  const dec = d.slice(0, maxDecimals).replace(/0+$/, "");
  return Number(i).toLocaleString("en") + (dec ? `.${dec}` : "");
}

export function fmtUsdg(atomic: string | null | undefined) {
  return `$${trim(formatUnits(BigInt(atomic || "0"), 6), 4)}`;
}

export function fmtAutonomo(atomic: string | null | undefined) {
  return `${trim(formatUnits(BigInt(atomic || "0"), TOKEN.decimals), 4)} AUTONOMO`;
}

/** Dollars as people write them: cents from 10 cents up ($0.30, $4.01), two significant digits under it ($0.086), and
 *  no cents from $100,000, which would be more digits than a column holds. */
export function fmtDollars(atomic: string) {
  const exact = Number(formatUnits(BigInt(atomic), 6));
  const usd = exact < 0.1 ? Number(exact.toPrecision(2)) : exact;
  const digits = usd < 100_000 ? 2 : 0;
  return usd < 0.1 ? `$${usd}` : `$${usd.toLocaleString("en", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/** Whole tokens, rounded down, without the symbol. A fraction shows only while there isn't a whole one: 4,545 or 0.05. */
export function fmtTokens(atomic: string) {
  const whole = BigInt(atomic) / 10n ** BigInt(TOKEN.decimals);
  return whole > 0n ? whole.toLocaleString("en") : trim(formatUnits(BigInt(atomic), TOKEN.decimals), 4);
}

/** The part of a payment its payee keeps, rounded the same way as the splitter contract. */
export function afterBurn(atomic: string | null, burnBps: number) {
  if (!atomic) return atomic;
  const amount = BigInt(atomic);
  return (amount - (amount * BigInt(burnBps)) / 10_000n).toString();
}

export function fmtRail(rail: string | null, atomic: string | null) {
  if (rail === "usdg") return fmtUsdg(atomic);
  if (rail === "autonomo") return fmtAutonomo(atomic);
  if (rail === "usdc_base") return `${fmtUsdg(atomic)} USDC on Base`;
  return "—";
}

/** Where a call's payment transaction can be looked up: Base payments on Basescan, the rest on Robinhood Chain. */
export function txUrl(rail: string | null, tx: string) {
  return rail === "usdc_base" ? `https://basescan.org/tx/${tx}` : `${TOKEN.explorer}/tx/${tx}`;
}

export function shortAddr(a: string | null | undefined) {
  return a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—";
}
