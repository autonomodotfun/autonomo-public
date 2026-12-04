import { bookValue, markValue } from "@/lib/desk/decide";
import { dailyBudgetUsd, deskBalanceUsd, deskWallet, spentTodayUsd } from "@/lib/desk/desk-pay";
import { deskOverview } from "@/lib/desk/desk-store";
import { activeMandate, boundsOf, LIMITS, MANDATES, type Mandate } from "@/lib/desk/mandate";
import { connection } from "next/server";
import { Title, when } from "../ui";

const usd = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `$${v.toLocaleString("en-US", { maximumFractionDigits: 2 })}`);
const pct = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(1)}%`;

/** A mandate's rules in one line, for the page. */
function rules(m: Mandate) {
  const { floors, maxOpenPositions, dailyLossPercent } = boundsOf(m);
  const age = floors.ageHours >= 48 ? `${Math.round(floors.ageHours / 24)} days` : `${floors.ageHours} hours`;
  return [
    `${usd(m.tradeUsd)} a trade, up to ${maxOpenPositions} positions`,
    `no new buys once down ${-dailyLossPercent}% on the day${m.coolOffHours ? ` or for ${m.coolOffHours} hours after a stop loss` : ""}`,
    `pools from ${usd(floors.liquidityUsd)}, ${age} old, ${floors.holders} holders`,
    ...(m.maxRoundTripPercent === null ? [] : [`a trade there and back may cost ${m.maxRoundTripPercent}% at most`]),
    `exits at ${m.stopLossPercent}% and +${m.takeProfitPercent}%`,
  ].join(" · ");
}

/**
 * The desk's private run (phase 1 of AGENT_DESK_SPEC.md): the desk the cron runs (DESK_MANDATE), with its value, open
 * positions, the journal with each decision's signals and receipts, and what it spent. Any other desk that has a
 * record keeps one line at the foot. Simulated trading: no real funds.
 */
export default async function DeskPage() {
  await connection();
  const mandate = activeMandate();
  let data: Awaited<ReturnType<typeof deskOverview>> | null = null;
  let others: { mandate: Mandate; data: Awaited<ReturnType<typeof deskOverview>> }[] = [];
  try {
    data = await deskOverview(mandate);
    const rest = Object.values(MANDATES).filter((m) => m.id !== mandate.id);
    others = (await Promise.all(rest.map(async (m) => ({ mandate: m, data: await deskOverview(m, 1) })))).filter((o) => o.data.book.positions.length + o.data.closed.length > 0);
  } catch (e) {
    console.error("desk overview failed", e);
  }
  const wallet = deskWallet();
  const [balance, spent] = wallet ? await Promise.all([deskBalanceUsd().catch(() => null), spentTodayUsd(wallet).catch(() => null)]) : [null, null];
  const enabled = process.env.DESK_ENABLED?.trim() === "1";

  return (
    <section className="mt-8">
      <Title
        about={`${mandate.style} Simulated trading with ${usd(LIMITS.startingCashUsd)} of virtual USDG: no real funds. The reports and quotes behind each decision are real paid calls from the desk's wallet.`}
      >
        Agent Desk: {mandate.name}
      </Title>
      <dl className="mt-3 grid gap-1 rounded-lg border border-line p-3 text-sm sm:grid-cols-2">
        <Line label="Running">{enabled ? "yes, every 5 minutes" : "no (DESK_ENABLED isn't 1)"}</Line>
        <Line label="Wallet">{wallet ?? "none (DESK_PRIVATE_KEY isn't set): free reads only"}</Line>
        <Line label="Wallet USDG">{usd(balance)}</Line>
        <Line label="Spent today">{spent === null ? "—" : `${usd(spent)} of ${usd(dailyBudgetUsd())}`}</Line>
      </dl>
      <p className="mt-3 text-sm text-muted">{rules(mandate)}</p>

      {data === null ? (
        <p className="mt-6 rounded-lg border border-warn p-4 text-sm">
          <span className="font-medium text-warn">The desk&apos;s tables can&apos;t be read.</span> Run the database update (<code>npm run db:migrate</code>) against this database once.
        </p>
      ) : (
        <Overview data={data} />
      )}

      {others.length > 0 && (
        <>
          <h3 className="mt-6 font-medium">Other desks</h3>
          <p className="mt-1 text-sm text-muted">Not running: nothing checks their exits, so their open positions are held whatever the price does.</p>
          <ul className="mt-2 divide-y divide-line rounded-lg border border-line text-sm">
            {others.map(({ mandate: m, data: d }) => {
              const value = bookValue(d.book, d.markets);
              const wins = d.closed.filter((p) => (p.proceedsUsd ?? 0) > p.costUsd).length;
              return (
                <li key={m.id} className="flex flex-wrap justify-between gap-2 p-3">
                  <span className="font-medium">{m.name}</span>
                  <span className="text-muted">
                    {usd(LIMITS.startingCashUsd)} → {usd(value)} ({pct((value / LIMITS.startingCashUsd - 1) * 100)}) · {d.closed.length} trades closed, {wins} won · {d.book.positions.length} still open
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

function Overview({ data }: { data: NonNullable<Awaited<ReturnType<typeof deskOverview>>> }) {
  const { book, journal, closed, universe, markets } = data;
  const value = bookValue(book, markets);
  const wins = closed.filter((p) => (p.proceedsUsd ?? 0) > p.costUsd).length;
  return (
    <>
      <dl className="mt-4 grid gap-1 rounded-lg border border-line p-3 text-sm sm:grid-cols-2">
        <Line label="Value">{`${usd(value)} (${pct((value / LIMITS.startingCashUsd - 1) * 100)})`}</Line>
        <Line label="Cash">{usd(book.cashUsd)}</Line>
        <Line label="Trades closed">{`${closed.length}${closed.length ? `, ${wins} won` : ""}`}</Line>
        <Line label="Universe">{`${universe?.tokens ?? 0} graduated tokens, ${universe?.priced ?? 0} priced, ${universe?.eligible ?? 0} over the liquidity floor, ${universe?.blocked ?? 0} blocked`}</Line>
      </dl>

      <h3 className="mt-6 font-medium">Open positions</h3>
      {book.positions.length === 0 ? (
        <p className="mt-2 text-sm text-muted">None.</p>
      ) : (
        <ul className="mt-2 divide-y divide-line rounded-lg border border-line text-sm">
          {book.positions.map((p) => {
            const m = markets.get(p.token);
            const now = m ? markValue(p.tokens, m.priceUsd, m.exitUsd) : p.costUsd;
            return (
              <li key={p.id} className="flex flex-wrap justify-between gap-2 p-3">
                <span className="font-medium">{p.symbol ?? p.token}</span>
                <span className="text-muted">
                  {usd(p.costUsd)} → {usd(now)} ({pct((now / p.costUsd - 1) * 100)}) · since {when(p.openedAt)}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      <h3 className="mt-6 font-medium">Journal</h3>
      {journal.length === 0 ? (
        <p className="mt-2 text-sm text-muted">No decisions yet.</p>
      ) : (
        <ul className="mt-2 divide-y divide-line rounded-lg border border-line text-sm">
          {journal.map((d) => (
            <li key={d.id} className="space-y-1 p-3">
              <p className="flex flex-wrap justify-between gap-2">
                <span>
                  <span className={`font-medium ${d.action === "buy" ? "text-accent" : d.action === "sell" ? "text-warn" : ""}`}>{d.action}</span>{" "}
                  {d.symbol ?? d.token}
                  {d.sizeUsd ? ` · ${usd(d.sizeUsd)}` : ""}
                  {d.score !== null ? ` · score ${d.score}` : ""}
                </span>
                <span className="text-faint">{when(d.at)} UTC</span>
              </p>
              <p className="text-muted">{d.reasons.join(" · ")}</p>
              {d.signals && (
                <p className="text-xs text-faint">
                  {Object.entries(d.signals)
                    .map(([name, s]) => `${name} ${s.signal} ${s.confidence}`)
                    .join(" · ")}
                </p>
              )}
              {d.receipts.length > 0 && (
                <p className="text-xs text-faint">
                  {d.receipts.map((r, i) => (
                    <span key={i}>
                      {i > 0 && " · "}
                      {r.tx ? <a href={r.tx}>{`${r.api} $${r.amount}`}</a> : `${r.api} $${r.amount}`}
                    </span>
                  ))}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Line({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-2">
      <dt className="w-28 shrink-0 text-faint">{label}</dt>
      <dd className="break-all">{children}</dd>
    </div>
  );
}
