import { parseUnits } from "viem";
import { show, TOKENS, USDG_PICKS, type Pick, type TokenKey } from "./keys";

// The limits someone types for a key or a budget, on the Agent keys page and on /connect: the rules they follow, and the
// field each is typed in.

/**
 * The contract's maxTotalCap, raised from the 50 and 360,000 it was deployed with. If the owner changes it
 * (setMaxTotalCap), change it here too: the pages and the guide all take it from here. Making a key still reads the live
 * cap from the contract, so a stale number here only misleads the hint, never the check.
 */
export const MAX_TOTAL = { usdg: "1000", autonomo: "10000000" } as const;

/** Today's price of a Token Report, in whole tokens; in $AUTONOMO with how many pay for a dollar of calls, when known. */
export type Prices = {
  usdg: { report: string };
  autonomo: { report: string; perDollar: number } | null;
};

/** Up to two significant figures, rounding up, so a size in $AUTONOMO is a round number that pays for the same calls. */
function roundUp(n: number): number {
  const step = 10 ** (Math.floor(Math.log10(n)) - 1);
  return Number((Math.ceil(n / step - 1e-9) * step).toPrecision(12));
}

/** The sizes in a token: the USDG ones, or the same calls paid in $AUTONOMO at today's prices, kept under the cap. */
export function picksFor(token: TokenKey, prices: Prices, max: number): Pick[] {
  if (token === "usdg") return USDG_PICKS;
  const rate = prices.autonomo?.perDollar;
  if (!rate || !(rate > 0)) return [];
  return USDG_PICKS.map((p) => {
    const total = Math.min(roundUp(Number(p.total) * rate), max);
    const perCall = Math.min(roundUp(Number(p.perCall) * rate), total);
    return { ...p, total: String(total), perCall: String(perCall) };
  });
}

/** No call costs less than this in USDG's 6 decimals: each charge is a transaction, and its gas costs about that much. */
const CHEAPEST_USDG = 10_000n;

/** `daily` empty: no daily limit. */
export type Limits = { total: string; perCall: string; daily: string; days: string };

/** A typed amount in the token's units, or null when it isn't a positive number. */
function amount(value: string, decimals: number): bigint | null {
  if (!/^\d*\.?\d+$|^\d+\.$/.test(value.trim())) return null;
  try {
    const v = parseUnits(value.trim(), decimals);
    return v > 0n ? v : null;
  } catch {
    return null;
  }
}

/** The limits as they stand, checked as they're typed, so a mistake shows by its field before the wallet opens. */
export function checkLimits({ total, perCall, daily, days }: Limits, token: TokenKey, most: string, one: "call" | "answer" = "call") {
  const t = TOKENS[token];
  const totalCap = amount(total, t.decimals);
  const perCallCap = amount(perCall, t.decimals);
  // The contract always takes a cap per day. No daily limit is one as high as the total, which the total reaches first.
  const limited = daily.trim() !== "";
  const dailyCap = limited ? amount(daily, t.decimals) : totalCap;
  const d = Number(days);
  const daysOk = /^\d+$/.test(days.trim()) && d >= 1 && d <= 365;
  const max = parseUnits(most, t.decimals);
  const errors: Partial<Record<keyof Limits, string>> = {};
  if (perCallCap === null) errors.perCall = "Enter an amount, like 5 or 0.5.";
  else if (token === "usdg" && perCallCap < CHEAPEST_USDG) errors.perCall = `At least 0.01 USDG: no ${one} costs less.`;
  if (limited && dailyCap === null) errors.daily = "Enter an amount, or leave it empty for no limit.";
  else if (limited && dailyCap !== null && perCallCap !== null && dailyCap < perCallCap) errors.daily = `At least the cap per ${one}.`;
  if (totalCap === null) errors.total = "Enter an amount, like 5 or 0.5.";
  else if (dailyCap !== null && totalCap < dailyCap) errors.total = "At least the cap per day.";
  else if (perCallCap !== null && totalCap < perCallCap) errors.total = `At least the cap per ${one}.`;
  else if (totalCap > max) errors.total = `At most ${show(max, t.decimals)} ${t.symbol}.`;
  if (!daysOk) errors.days = "A whole number of days, from 1 to 365.";
  const problem = errors.total ?? errors.perCall ?? errors.daily ?? errors.days ?? null;
  return { totalCap, perCallCap, dailyCap, limited, days: daysOk ? d : null, errors, problem };
}

/** The field for the daily limit: empty, it says there is none. */
export const DailyField = ({ value, ...rest }: Omit<Parameters<typeof Field>[0], "hint" | "placeholder" | "mode">) => (
  <Field {...rest} value={value} hint={value.trim() ? "Starts again at midnight UTC." : "Type an amount to set a limit."} placeholder="No limit" />
);

/** One limit to type, with its unit, and under it what it means or what is wrong with it. */
export function Field({
  id,
  label,
  hint,
  error,
  value,
  set,
  unit,
  mode = "decimal",
  placeholder,
}: {
  id: string;
  label: string;
  hint: string;
  error?: string;
  value: string;
  set: (v: string) => void;
  unit: string;
  mode?: "decimal" | "numeric";
  placeholder?: string;
}) {
  // Empty with something to say instead of an amount: no unit, so the words have the room on a phone.
  const bare = Boolean(placeholder) && value === "";
  return (
    <div className="min-w-0 text-sm">
      <label htmlFor={id} className="text-ink">
        {label}
      </label>
      <span className="relative mt-1.5 block">
        <input
          id={id}
          value={value}
          onChange={(e) => set(e.target.value)}
          inputMode={mode}
          autoComplete="off"
          placeholder={placeholder}
          aria-invalid={error ? true : undefined}
          aria-describedby={`${id}-note`}
          className={`field h-11 bg-bg font-mono text-base aria-[invalid=true]:border-warn ${bare ? "" : unit.length > 5 ? "pr-24" : "pr-14"}`}
        />
        {!bare && <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-faint">{unit}</span>}
      </span>
      <span id={`${id}-note`} aria-live="polite" className={`mt-1.5 block text-xs leading-snug ${error ? "text-warn" : "text-faint"}`}>
        {error ?? hint}
      </span>
    </div>
  );
}
