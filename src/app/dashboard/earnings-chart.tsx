import { formatUnits } from "viem";
import { TOKEN } from "@/lib/constants";
import type { DayEarnings } from "@/lib/gateway/earnings";
import { TipLayer } from "@/components/tip-layer";

// The dashboard's 30 days as bars. Each bar is what the day earned in dollars; a creator paid only in the token sees
// tokens instead, and one with nothing earned yet sees paid calls. Pointing at a day shows all three for it.

const dayLabel = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" });
const usdOf = (atomic: string) => Number(formatUnits(BigInt(atomic), 6));
const tokensOf = (atomic: string) => Number(formatUnits(BigInt(atomic), TOKEN.decimals));
const compact = (n: number) => new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 2 }).format(n);

/** Dollars as people write them: cents from 10 cents up ($0.30, $4.01), two significant digits under it ($0.086). */
export function money(usd: number) {
  if (usd === 0) return "$0";
  return usd < 0.1 ? `$${Number(usd.toPrecision(2))}` : `$${usd.toLocaleString("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Round ticks from 0 up to the first that holds the most, so the top line reads $0.05, not $0.0437. Counts get no
 * half-call line. */
function ticks(most: number, whole: boolean): number[] {
  const step = 10 ** Math.floor(Math.log10(most || 1));
  const top = (whole ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10]).map((f) => f * step).find((t) => t >= most) ?? most;
  return whole && (top / 2) % 1 ? [0, top] : [0, top / 2, top];
}

export function EarningsChart({ days }: { days: DayEarnings[] }) {
  const usd = days.map((d) => usdOf(d.usd));
  const tokens = days.map((d) => tokensOf(d.tokens));
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const [values, show, unit] =
    sum(usd) > 0
      ? [usd, money, "Dollars earned"]
      : sum(tokens) > 0
        ? [tokens, (n: number) => compact(n), `${TOKEN.symbol} earned`]
        : [days.map((d) => d.paid), (n: number) => compact(n), "Paid calls"];
  const marks = ticks(Math.max(...values), sum(usd) === 0 && sum(tokens) === 0);
  const top = marks.at(-1) || 1;
  const n = days.length;
  const best = values.indexOf(Math.max(...values));

  return (
    <figure className="m-0">
      <figcaption className="sr-only">
        {unit} each day for the last {days.length} days, {show(sum(values))} in all
        {values[best] > 0 ? `, the most on ${dayLabel.format(new Date(days[best].day))} (${show(values[best])})` : ""}.
      </figcaption>
      <TipLayer className="mt-5">
        <div aria-hidden className="relative h-44 pb-6 pl-14 sm:h-52">
          {marks.map((v) => (
            <span key={v} className="absolute right-0 left-14 border-t border-line" style={{ bottom: `calc(1.5rem + (100% - 1.5rem) * ${v / top})` }}>
              <span className="absolute right-full mr-2 w-12 -translate-y-1/2 text-right font-mono text-[11px] text-faint">{show(v)}</span>
            </span>
          ))}
          <div className="relative flex h-full items-end gap-[2px]">
            {days.map((d, i) => (
              <div
                key={d.day}
                className="group flex h-full flex-1 items-end hover:bg-ink/5"
                data-tip-y={1 - values[i] / top}
                data-tip-title={i === days.length - 1 ? "Today" : dayLabel.format(new Date(d.day))}
                data-tip={
                  d.paid === 0
                    ? "No paid calls"
                    : [usd[i] > 0 && money(usd[i]), tokens[i] > 0 && `${compact(tokens[i])} ${TOKEN.symbol}`, `${d.paid.toLocaleString("en")} paid ${d.paid === 1 ? "call" : "calls"}`]
                        .filter(Boolean)
                        .join(" · ")
                }
              >
                {values[i] > 0 && <div className="w-full rounded-t-[3px] bg-brand" style={{ height: `max(2px, ${(values[i] / top) * 100}%)` }} />}
              </div>
            ))}
          </div>
          {[0, Math.floor((n - 1) / 2), n - 1].map((i) => (
            <span
              key={i}
              className={`absolute bottom-0 font-mono text-[11px] whitespace-nowrap text-faint ${i === 0 ? "" : i === n - 1 ? "-translate-x-full" : "-translate-x-1/2"}`}
              style={{ left: `calc(3.5rem + (100% - 3.5rem) * ${i === 0 ? 0 : i === n - 1 ? 1 : (i + 0.5) / n})` }}
            >
              {i === n - 1 ? "Today" : dayLabel.format(new Date(days[i].day))}
            </span>
          ))}
        </div>
      </TipLayer>
    </figure>
  );
}
