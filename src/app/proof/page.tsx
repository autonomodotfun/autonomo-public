import type { Metadata } from "next";
import Link from "next/link";
import { formatUnits } from "viem";
import { AUDIT_REPORT, TOKEN } from "@/lib/constants";
import { getTrackRecords } from "@/lib/directory/queries";
import { OFFICIAL_OWNER, TRACK_RECORD_DAYS } from "@/lib/directory/track-record";
import { fmtUsdg, shortAddr } from "@/lib/gateway/gateway-format";
import { burnEnabled, burnPercent, getBurns, type BurnReceipt } from "@/lib/payments/burn";
import { retrySoon } from "@/lib/prerender";
import { MIN_READINGS, type Scorecard } from "@/lib/scorecard/scorecard";
import { getScorecard } from "@/lib/scorecard/scorecard-store";
import { PageHead, SectionHead } from "@/components/page-head";
import { Receipt } from "@/components/receipt";
import { Term } from "@/components/term";
import { TipLayer } from "@/components/tip-layer";

// One page for what can be checked: what agents paid Autonomo's own APIs for, that nobody pays for a failure, how fast
// they answer, every token burned, whether the Token Report's light holds up, and where each payment goes. The full
// tables stay on /numbers, /scorecard and /burn, one click away. A part whose data can't be read is left out.

export const metadata: Metadata = {
  title: "Proof",
  description: "What agents paid Autonomo's APIs for, how fast they answered, every token burned and where each payment goes. All of it can be checked on chain.",
};

type Records = Awaited<ReturnType<typeof getTrackRecords>>;
type Row = Records[string];

const fmt = new Intl.NumberFormat("en");
const speed = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
const shortName = (name: string) => name.replace(/ \([^)]*\)$/, "");
const DAY_MS = 86_400_000;
const dayLabel = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" });
const dateLabel = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const tokens = (atomic: bigint | string) => Number(formatUnits(BigInt(atomic), TOKEN.decimals));
const twoDp = (n: number) => n.toLocaleString("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const LIGHTS = { green: "bg-green-600 dark:bg-green-400", orange: "bg-orange-500 dark:bg-orange-400", red: "bg-red-600 dark:bg-red-400" } as const;

async function orNull<T>(what: string, read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (e) {
    console.error(`${what} failed`, e);
    await retrySoon();
    return null;
  }
}

export default async function ProofPage() {
  const [records, burns, card] = await Promise.all([
    orNull("track records", getTrackRecords),
    burnEnabled() ? orNull("burns", getBurns) : Promise.resolve(null),
    orNull("scorecard", getScorecard),
  ]);
  const rows = Object.values(records ?? {})
    .filter((r) => r.owner.toLowerCase() === OFFICIAL_OWNER)
    .sort((a, b) => b.settledCalls - a.settledCalls || a.name.localeCompare(b.name));
  const sum = (k: "settledCalls" | "refusedCalls" | "failedCalls" | "settledAllTime") => rows.reduce((n, r) => n + r[k], 0);
  const paid = sum("settledCalls");
  const burn = burnPercent();

  return (
    <div className="mx-auto max-w-6xl px-4 sm:px-6">
      <PageHead
        label="Proof"
        title="Every paid call leaves a receipt"
        action={burns?.receipts.length ? { href: "#burns", label: "See the receipts" } : undefined}
        link={{ href: "/numbers", label: "Every number, as tables" }}
        live={
          rows.length
            ? { kicker: `Last ${TRACK_RECORD_DAYS} days`, value: fmt.format(paid), note: `paid calls on Autonomo's own APIs. ${fmt.format(sum("settledAllTime"))} since they went live.` }
            : undefined
        }
      >
        What agents paid for, how fast our APIs answered, and every token burned. All of it can be checked on chain.
      </PageHead>

      {records === null ? (
        <p className="rounded-lg border border-dashed border-line px-4 py-3 text-muted">The numbers can&apos;t be loaded right now. Try again in a few minutes.</p>
      ) : (
        rows.length > 0 && (
          <div className="grid items-start gap-5 lg:grid-cols-2">
            <PaidByApi rows={rows} />
            <div className="grid gap-5">
              <Card title="Nobody pays for a failure" sub={`Every call that came with a payment, last ${TRACK_RECORD_DAYS} days.`}>
                <ul className="mt-5 grid grid-cols-3 gap-4">
                  <Count n={paid} text="paid and answered" />
                  <Count n={sum("refusedCalls")} text="payment refused, nobody charged" />
                  <Count n={sum("failedCalls")} text="API failed, payment not taken" />
                </ul>
              </Card>
              <Speeds rows={rows} />
            </div>
          </div>
        )
      )}

      {burns && burns.receipts.length > 0 && burn !== undefined && <Burns totals={burns.totals} receipts={burns.receipts} burn={burn} />}

      {(card || burn !== undefined) && (
        <section className="mt-20 grid items-start gap-5 sm:mt-24 lg:grid-cols-2">
          {card && <Lights card={card} />}
          {burn !== undefined && (
            <Card title="Where each payment goes" sub="On an API someone else runs on Autonomo.">
              <div aria-hidden className="mt-6 flex h-4 gap-0.5 overflow-hidden rounded-full">
                <i className="block bg-ink/70" style={{ flex: 100 - burn }} />
                <i className="block bg-brand" style={{ flex: burn }} />
              </div>
              <p className="mt-3 flex justify-between gap-4 text-sm">
                <span>
                  The API&apos;s creator <b className="font-mono font-medium">{100 - burn}%</b>
                </span>
                <span>
                  <Term t="burn">Burned</Term> <b className="font-mono font-medium">{burn}%</b>
                </span>
              </p>
              <p className="mt-5 text-[15px] leading-relaxed text-muted">
                Autonomo keeps none of it. On Autonomo&apos;s own APIs, the {100 - burn}% is Autonomo&apos;s. The rate is fixed in the contract,
                which{" "}
                <a href={AUDIT_REPORT} target="_blank" rel="noopener noreferrer" className="text-ink underline decoration-brand underline-offset-4">
                  Kann Audits reviewed
                </a>
                .
              </p>
            </Card>
          )}
        </section>
      )}

      <p className="mt-16 text-sm text-faint">
        The full tables: <Link href="/numbers" className="underline hover:text-ink">Numbers</Link>,{" "}
        <Link href="/scorecard" className="underline hover:text-ink">Scorecard</Link>
        {burns ? (
          <>
            {" "}
            and <Link href="/burn" className="underline hover:text-ink">Burn</Link>
          </>
        ) : null}
        . Calls paid from an API&apos;s own wallets or Autonomo&apos;s test wallets count as calls, never as outside wallets.
      </p>
    </div>
  );
}

function Card({ title, sub, children }: { title: string; sub: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="reveal min-w-0 rounded-lg border border-line bg-surface p-5 sm:p-6">
      <h2 className="heading text-xl">{title}</h2>
      <p className="mt-1.5 text-sm text-muted">{sub}</p>
      {children}
    </section>
  );
}

function Count({ n, text }: { n: number; text: string }) {
  return (
    <li>
      <span className="heading block text-3xl leading-none sm:text-4xl">{fmt.format(n)}</span>
      <span className="mt-2 block text-sm leading-snug text-muted">{text}</span>
    </li>
  );
}

/** Paid calls per official API, as bars. The ones with none yet are named under them. */
function PaidByApi({ rows }: { rows: Row[] }) {
  const shown = rows.filter((r) => r.settledCalls > 0);
  const none = rows.filter((r) => r.settledCalls === 0).map((r) => shortName(r.name));
  const most = Math.max(1, ...shown.map((r) => r.settledCalls));
  return (
    <Card title="Paid calls, by API" sub={`Last ${TRACK_RECORD_DAYS} days. Point at a bar for more.`}>
      <TipLayer className="mt-5">
        <ul className="grid gap-2.5">
          {shown.map((r) => (
            <li
              key={r.gatewaySlug}
              data-tip-title={shortName(r.name)}
              data-tip={`${fmt.format(r.settledCalls)} paid · ${fmt.format(r.refusedCalls)} refused · ${fmt.format(r.failedCalls)} failed. ${fmt.format(r.outsidePayers)} outside ${r.outsidePayers === 1 ? "wallet" : "wallets"} paid${r.medianMs === null ? "" : `, typical answer ${speed(r.medianMs)}`}.`}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 text-sm sm:grid-cols-[10.5rem_minmax(0,1fr)_3rem]"
            >
              <Link href={`/projects/${r.projectSlug}`} className="truncate text-muted hover:text-ink">
                {shortName(r.name)}
              </Link>
              <span className="col-span-2 row-start-2 h-2.5 overflow-hidden rounded-r-sm bg-line/60 sm:col-span-1 sm:row-start-auto">
                <span className="block h-full rounded-r-sm bg-brand" style={{ width: `${(r.settledCalls / most) * 100}%` }} />
              </span>
              <span className="col-start-2 row-start-1 text-right font-mono sm:col-start-auto sm:row-start-auto">{fmt.format(r.settledCalls)}</span>
            </li>
          ))}
        </ul>
      </TipLayer>
      {none.length > 0 && (
        <p className="mt-5 text-sm text-faint">
          {listOf(none)} {none.length === 1 ? "has" : "have"} no paid calls yet.
        </p>
      )}
    </Card>
  );
}

/** Each API's typical answer on one line from zero, with the middle one marked. */
function Speeds({ rows }: { rows: Row[] }) {
  const timed = rows.filter((r): r is Row & { medianMs: number } => r.medianMs !== null).sort((a, b) => a.medianMs - b.medianMs);
  if (timed.length < 3) return null;
  const ms = timed.map((r) => r.medianMs);
  const middle = (ms[(ms.length - 1) >> 1] + ms[ms.length >> 1]) / 2;
  const top = Math.max(1, Math.ceil(ms.at(-1)! / 1000));
  const at = (v: number) => `${(v / (top * 1000)) * 100}%`;
  const slowest = timed.at(-1)!;
  // Dots closer than GAP of the width go on the next row down, so none hides another.
  const GAP = 0.04;
  const rowEnds: number[] = [];
  const rowOf = timed.map((r) => {
    const f = r.medianMs / (top * 1000);
    const row = rowEnds.findIndex((end) => f - end >= GAP);
    const at = row === -1 ? rowEnds.length : row;
    rowEnds[at] = f;
    return at;
  });
  const lines = rowEnds.length;
  return (
    <Card
      title="How fast they answer"
      sub={
        <>
          The <Term t="typical">typical answer</Term> of the {timed.length} APIs whose verified customers made enough paid calls to measure it. The
          middle one is {speed(middle)}.
        </>
      }
    >
      <TipLayer className="mt-8 mr-3 ml-1">
        <div className="relative" style={{ height: `${lines * 16 + 16}px` }}>
          {Array.from({ length: top + 1 }, (_, s) => (
            <span key={s} aria-hidden className="absolute inset-y-0 w-px bg-line" style={{ left: at(s * 1000) }} />
          ))}
          <span aria-hidden className="absolute -top-3 bottom-0 w-0.5 bg-ink/60" style={{ left: at(middle) }} />
          {timed.map((r, i) => (
            <button
              key={r.gatewaySlug}
              type="button"
              aria-label={`${shortName(r.name)}: ${speed(r.medianMs)}`}
              data-tip-title={shortName(r.name)}
              data-tip={`typical answer ${speed(r.medianMs)}`}
              className="absolute size-3.5 -translate-x-1/2 cursor-default rounded-full bg-brand ring-2 ring-surface hover:scale-125 focus-visible:scale-125"
              style={{ left: at(r.medianMs), top: `${8 + rowOf[i] * 16}px` }}
            />
          ))}
        </div>
        <div aria-hidden className="relative mt-2 h-4 font-mono text-[11px] text-faint">
          {Array.from({ length: top + 1 }, (_, s) => (
            <span key={s} className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: at(s * 1000) }}>
              {s} s
            </span>
          ))}
        </div>
      </TipLayer>
      <p className="mt-4 text-sm text-faint">
        Slowest: {shortName(slowest.name)}, {speed(slowest.medianMs)}.
      </p>
    </Card>
  );
}

/** The total burned over time, one step per day with a burn, and the latest receipts on paper. */
function Burns({ totals, receipts, burn }: { totals: { burned: string; count: number }[]; receipts: BurnReceipt[]; burn: number }) {
  const total = tokens(totals.reduce((s, t) => s + BigInt(t.burned), 0n));
  const count = totals.reduce((n, t) => n + t.count, 0);
  // Receipts come newest first and may be only the latest ones, so the line starts at whatever came before them.
  const byDay = new Map<number, number>();
  for (const r of receipts) {
    const d = Math.floor(Date.parse(r.burnedAt) / DAY_MS) * DAY_MS;
    byDay.set(d, (byDay.get(d) ?? 0) + tokens(r.burned));
  }
  const days = [...byDay.entries()].sort((a, b) => a[0] - b[0]);
  let run = total - days.reduce((s, [, v]) => s + v, 0);
  const steps = days.map(([t, add]) => ({ t, add, total: (run += add) }));
  const t0 = steps[0].t - DAY_MS;
  const t1 = Math.max(Date.now(), steps.at(-1)!.t + DAY_MS);
  const { top: yTop, ticks } = scale(total);
  const x = (t: number) => ((t - t0) / (t1 - t0)) * 1000;
  const y = (v: number) => 300 - (v / yTop) * 300;
  let line = `M0,${y(steps[0].total - steps[0].add)}`;
  for (const s of steps) line += ` H${x(s.t)} V${y(s.total)}`;
  line += ` H1000`;
  const dates = [0, 1 / 3, 2 / 3, 1].map((f) => t0 + DAY_MS + f * (t1 - t0 - DAY_MS));

  return (
    <section id="burns" className="mt-20 scroll-mt-24 sm:mt-24">
      <SectionHead title="Burned, receipt by receipt" link={{ href: "/burn", label: `All ${fmt.format(count)} receipts` }}>
        {burn}% of every paid call buys {TOKEN.symbol} and <Term t="burn">burns</Term> it. {twoDp(total)} tokens so far, in {fmt.format(count)}{" "}
        {count === 1 ? "receipt" : "receipts"}.
      </SectionHead>
      <div className="mt-8">
        <Card title="Total burned" sub="Each step is a day with a burn. Point at the line for that day.">
          <TipLayer className="mt-6">
            <div className="relative h-56 pb-6 pl-12 sm:h-64">
              {ticks.map((v) => (
                <span key={v} aria-hidden className="absolute left-0 w-10 -translate-y-1/2 text-right font-mono text-[11px] text-faint" style={{ top: `calc((100% - 1.5rem) * ${1 - v / yTop})` }}>
                  {compactTokens(v)}
                </span>
              ))}
              {dates.map((t) => (
                <span key={t} aria-hidden className="absolute bottom-0 -translate-x-1/2 font-mono text-[11px] whitespace-nowrap text-faint" style={{ left: `calc(3rem + (100% - 3rem) * ${x(t) / 1000})` }}>
                  {dayLabel.format(new Date(t))}
                </span>
              ))}
              <svg viewBox="0 0 1000 300" preserveAspectRatio="none" className="h-full w-full overflow-visible" role="img" aria-label={`Total burned grew to ${twoDp(total)} ${TOKEN.symbol} by ${dateLabel.format(new Date(steps.at(-1)!.t))}`}>
                {ticks.map((v) => (
                  <line key={v} x1="0" x2="1000" y1={y(v)} y2={y(v)} className="stroke-line" vectorEffect="non-scaling-stroke" />
                ))}
                <path d={`${line} V300 H0 Z`} className="fill-brand/15" />
                <path d={line} fill="none" className="stroke-brand" strokeWidth="2" vectorEffect="non-scaling-stroke" />
                {steps.map((s, i) => (
                  <rect
                    key={s.t}
                    x={x(s.t)}
                    width={Math.max(1, x(steps[i + 1]?.t ?? t1) - x(s.t))}
                    y="0"
                    height="300"
                    className="fill-transparent hover:fill-ink/5"
                    data-tip-y={y(s.total) / 300}
                    data-tip-title={dateLabel.format(new Date(s.t))}
                    data-tip={`${twoDp(s.total)} burned in total, +${twoDp(s.add)} that day`}
                  />
                ))}
              </svg>
            </div>
          </TipLayer>
        </Card>
      </div>
      <div className="reveal -mx-4 mt-8 grid snap-x snap-mandatory auto-cols-[82%] grid-flow-col gap-5 overflow-x-auto px-4 pt-1 pb-5 sm:mx-0 sm:auto-cols-auto sm:grid-flow-row sm:grid-cols-2 sm:overflow-visible sm:px-0 lg:grid-cols-4">
        {receipts.slice(0, 4).map((r) => (
          <Receipt
            key={`${r.tx}-${r.logIndex}`}
            className="snap-start"
            kind="Burn receipt"
            date={dateLabel.format(new Date(r.burnedAt))}
            amount={`${twoDp(tokens(r.burned))} AUTONOMO`}
            note={["Burned", "for good"]}
            lines={[
              ["Paid from", r.kind === "buyback" ? "a USDG buyback" : r.kind === "payment" ? `${TOKEN.symbol} payments` : "other"],
              ["USDG spent", r.usdgIn ? fmtUsdg(r.usdgIn) : "none"],
            ]}
            foot={{ id: shortAddr(r.tx), href: `${TOKEN.explorer}/tx/${r.tx}`, label: "Open on chain" }}
          />
        ))}
      </div>
    </section>
  );
}

/** How many readings each light has at 6 hours, and how far each is from showing its shares. */
function Lights({ card }: { card: Scorecard }) {
  const readings = card.lights.reduce((n, l) => n + l.marks["6h"].priced, 0);
  return (
    <Card
      title="Does the light hold up?"
      sub={
        <>
          A <Link href="/projects/token-report" className="underline hover:text-ink">Token Report</Link> gives a green, orange or red light. We check
          each one against the price 6, 24 and 72 hours later.
        </>
      }
    >
      <ul className="mt-6 grid grid-cols-3 gap-4">
        {card.lights.map((l) => {
          const m = l.marks["6h"];
          return (
            <li key={l.light}>
              <span className="flex items-center gap-2 text-sm font-medium">
                <span aria-hidden className={`size-2.5 rounded-full ${LIGHTS[l.light]}`} />
                {l.light[0].toUpperCase() + l.light.slice(1)}
              </span>
              <span className="heading mt-2 block text-3xl leading-none sm:text-4xl">{fmt.format(m.priced)}</span>
              <span aria-hidden className="mt-3 block h-1.5 overflow-hidden rounded-full bg-line">
                <span className="block h-full rounded-full bg-ink/60" style={{ width: `${Math.min(1, m.priced / MIN_READINGS) * 100}%` }} />
              </span>
              <span className="mt-2 block text-xs text-faint">
                {m.crashed === null ? `${fmt.format(m.priced)} of ${MIN_READINGS} readings` : `${Math.round(m.crashed * 100)}% fell 30% or more`}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="mt-5 text-sm text-muted">
        {card.reports === 0 ? (
          "No report has been counted yet."
        ) : (
          <>
            {fmt.format(readings)} {readings === 1 ? "reading" : "readings"} at 6 hours
            {card.house > 0 && (
              <>
                ; {fmt.format(card.house)} of the {fmt.format(card.reports)} reports were paid for by Autonomo&apos;s own agents and test wallets
              </>
            )}
            . A light shows its shares once it has {MIN_READINGS} readings, so one token can&apos;t swing them.
          </>
        )}{" "}
        <Link href="/scorecard" className="whitespace-nowrap text-ink underline underline-offset-4">
          See the scorecard
        </Link>
      </p>
    </Card>
  );
}

/** Round steps for the chart's scale, about four of them, with the top a step over the highest value. */
function scale(max: number) {
  const rough = Math.max(max, 1) / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= rough)!;
  const top = Math.ceil((max * 1.05) / step) * step || step;
  return { top, ticks: Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step) };
}

function compactTokens(v: number) {
  return new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(v);
}

function listOf(items: string[]) {
  return items.length < 3 ? items.join(" and ") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}
