import type { Metadata } from "next";
import Link from "next/link";
import { retrySoon } from "@/lib/prerender";
import { PageHead } from "@/components/page-head";
import { CRASH_PERCENT, MARKS, MIN_READINGS, type LightSummary, type MarkSummary, type Scorecard } from "@/lib/scorecard/scorecard";
import { getScorecard } from "@/lib/scorecard/scorecard-store";

export const metadata: Metadata = {
  title: "Scorecard",
  description: "What the price did 6, 24 and 72 hours after a Token Report, by the light the report gave: green, orange or red.",
};

const fmt = new Intl.NumberFormat("en");
const share = (v: number | null) => (v === null ? "—" : `${Math.round(v * 100)}%`);
const change = (v: number | null) => (v === null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(1)}%`);
const day = (iso: string) => new Date(iso).toLocaleDateString("en", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const DOT: Record<LightSummary["light"], string> = { green: "bg-green-600 dark:bg-green-400", orange: "bg-orange-500 dark:bg-orange-400", red: "bg-red-600 dark:bg-red-400" };
const CRASH = Math.abs(CRASH_PERCENT);

export default async function ScorecardPage() {
  let card: Scorecard | null = null;
  try {
    card = await getScorecard();
  } catch (e) {
    console.error("scorecard failed", e);
    await retrySoon();
  }
  const anyReading = card?.lights.some((l) => MARKS.some((m) => l.marks[m.key].priced >= MIN_READINGS)) ?? false;

  return (
    <div className="mx-auto max-w-6xl px-4 sm:px-6">
      <PageHead
        label="Scorecard"
        title="Does the light hold up?"
        link={{ href: "/projects/token-report", label: "About the Token Report" }}
        live={card && card.reports > 0 ? { kicker: "Checked so far", value: fmt.format(card.reports), note: `Token Reports sold, on ${fmt.format(card.tokens)} ${card.tokens === 1 ? "token" : "tokens"}.` } : undefined}
      >
        Every <Link href="/projects/token-report">Token Report</Link>&apos;s green, orange or red light, checked against the price 6, 24 and 72 hours later.
      </PageHead>
      <p className="max-w-2xl text-muted">A light is worth something only if a green one is followed by fewer crashes than a red one.</p>

      {card === null ? (
        <p className="mt-8 text-muted">The scorecard can&apos;t be loaded right now. Try again in a few minutes.</p>
      ) : (
        <>
          <p className="mt-6 text-sm text-muted">
            {card.reports === 0 ? (
              "No report has been counted yet. The count starts with the first Token Report sold after this page went live."
            ) : (
              <>
                {fmt.format(card.reports)} {card.reports === 1 ? "report" : "reports"} on {fmt.format(card.tokens)}{" "}
                {card.tokens === 1 ? "token" : "tokens"} since {day(card.since!)}.{" "}
                {card.house > 0 && <>{fmt.format(card.house)} of them were paid for by Autonomo&apos;s own agents and test wallets.</>}
              </>
            )}
          </p>

          <div className="mt-6 space-y-8">
            {MARKS.map((m) => (
              <section key={m.key}>
                <h2 className="heading text-xl">{m.hours} hours later</h2>
                <div className="mt-3 overflow-x-auto rounded-lg border border-line">
                  <table className="w-full text-sm">
                    <thead className="bg-surface text-left text-xs text-muted">
                      <tr>
                        <th className="px-4 py-2 font-medium">Light</th>
                        <th className="px-4 py-2 text-right font-medium">Readings</th>
                        <th className="px-4 py-2 text-right font-medium whitespace-nowrap">Fell {CRASH}% or more</th>
                        <th className="px-4 py-2 text-right font-medium">Rose</th>
                        <th className="px-4 py-2 text-right font-medium whitespace-nowrap">Middle change</th>
                        <th className="px-4 py-2 text-right font-medium whitespace-nowrap">No price</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line font-mono">
                      {card.lights.map((l) => (
                        <Row key={l.light} light={l.light} mark={l.marks[m.key]} />
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            ))}
          </div>
          {!anyReading && card.reports > 0 && (
            <p className="mt-4 max-w-3xl text-sm text-faint">
              A light shows its shares once it has {MIN_READINGS} readings at a mark. Under that, one token can swing
              the number, so only the count is shown.
            </p>
          )}
        </>
      )}

      <h2 className="heading mt-12 text-xl">How it is counted</h2>
      <dl className="mt-4 grid max-w-3xl gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
        <Term name="Every report sold">
          Every Token Report that is paid for is counted, with its light, the price then and the time. Nothing is
          picked by hand, and who paid isn&apos;t kept.
        </Term>
        <Term name="Once a day per token">
          When a token is asked about several times in a day (UTC), its first report that day is the one that
          counts. Asking about one token fifty times doesn&apos;t make it weigh fifty times.
        </Term>
        <Term name="Readings">
          Reports whose mark has passed and has a price. The price is read from DexScreener, from the same pool the
          report used while it is listed, otherwise from the token&apos;s deepest pool.
        </Term>
        <Term name={`Fell ${CRASH}% or more`}>
          The share of readings where the price was at least {CRASH}% under the report&apos;s price. It is the same
          line the report itself calls a crash.
        </Term>
        <Term name="Middle change">Half the readings did better than this and half did worse (the median).</Term>
        <Term name="No price">
          The mark passed and no price could be read: DexScreener listed no pool for the token then, or the reading
          came too late to be fair. These are counted here and left out of the shares.
        </Term>
      </dl>
      <p className="mt-6 max-w-3xl text-sm text-faint">
        Tokens still on their bonding curve aren&apos;t counted: no free source publishes their price, and counting only
        the ones that later reach a pool would count the winners alone. A pool that was emptied can keep its last price
        on DexScreener, so a token that died that way can look better here than it was. Past prices say nothing certain
        about the next token. Data, not financial advice.
      </p>
    </div>
  );
}

function Row({ light, mark }: { light: LightSummary["light"]; mark: MarkSummary }) {
  return (
    <tr>
      <td className="px-4 py-3 font-sans whitespace-nowrap">
        <span className={`mr-2 inline-block size-2 rounded-full align-middle ${DOT[light]}`} />
        {light[0].toUpperCase() + light.slice(1)}
      </td>
      <td className="px-4 py-3 text-right">{fmt.format(mark.priced)}</td>
      <td className="px-4 py-3 text-right">{share(mark.crashed)}</td>
      <td className="px-4 py-3 text-right">{share(mark.rose)}</td>
      <td className="px-4 py-3 text-right">{change(mark.medianPercent)}</td>
      <td className="px-4 py-3 text-right">{fmt.format(mark.read - mark.priced)}</td>
    </tr>
  );
}

function Term({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="font-medium">{name}</dt>
      <dd className="mt-0.5 text-muted">{children}</dd>
    </div>
  );
}
