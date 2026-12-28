import { connection } from "next/server";
import { bookValue, markValue } from "@/lib/desk/decide";
import { dailyBudgetUsd, deskBalanceUsd, deskWallet, spentTodayUsd } from "@/lib/desk/desk-pay";
import { deskOverview } from "@/lib/desk/desk-store";
import { activeMandate, boundsOf, LIMITS, MANDATES, type Mandate } from "@/lib/desk/mandate";
import { Fact, Facts, Note, Panel, Panels, quiet, Sub } from "../panels";
import { Wallet, when } from "../ui";

type Data = Awaited<ReturnType<typeof deskOverview>>;

const usd = (v: number | null | undefined) => (v === null || v === undefined ? "Not known" : `$${v.toLocaleString("en-US", { maximumFractionDigits: 2 })}`);
const pct = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(1)}%`;
const won = (d: Data) => d.closed.filter((p) => (p.proceedsUsd ?? 0) > p.costUsd).length;

/** A mandate's rules, one a line. */
function rules(m: Mandate) {
  const { floors, maxOpenPositions, dailyLossPercent } = boundsOf(m);
  const age = floors.ageHours >= 48 ? `${Math.round(floors.ageHours / 24)} days` : `${floors.ageHours} hours`;
  return [
    `${usd(m.tradeUsd)} a trade, up to ${maxOpenPositions} positions`,
    `No new buys once down ${-dailyLossPercent}% on the day${m.coolOffHours ? `, or for ${m.coolOffHours} hours after a stop loss` : ""}`,
    `Pools from ${usd(floors.liquidityUsd)}, ${age} old, ${floors.holders} holders`,
    ...(m.maxRoundTripPercent === null ? [] : [`A trade there and back may cost ${m.maxRoundTripPercent}% at most`]),
    `Exits at ${m.stopLossPercent}% and +${m.takeProfitPercent}%`,
  ];
}

/**
 * The desk's private run (phase 1 of AGENT_DESK_SPEC.md): the desk the cron runs (DESK_MANDATE), with its open
 * positions, the journal with each decision's signals and receipts, then its value, its rules and what it spent. Any
 * other desk that has a record keeps one line under the positions. Simulated trading: no real funds.
 */
export default async function DeskPage() {
  await connection();
  const mandate = activeMandate();
  let data: Data | null = null;
  let others: { mandate: Mandate; data: Data }[] = [];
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
  const value = data && bookValue(data.book, data.markets);

  return (
    <Panels>
      <Panel n={1} title="Open positions">
        {data === null ? (
          <Note warn>The desk&apos;s tables can&apos;t be read. Run the database update (npm run db:migrate) against this database once.</Note>
        ) : data.book.positions.length === 0 ? (
          <Note>None.</Note>
        ) : (
          <Positions data={data} />
        )}
        {others.length > 0 && (
          <div>
            <Sub>Other desks</Sub>
            <Note>Not running. Nothing checks their exits, so they hold what they have.</Note>
            <ul className="mt-2">
              {others.map(({ mandate: m, data: d }) => {
                const v = bookValue(d.book, d.markets);
                return (
                  <li key={m.id} className="border-t border-line py-3">
                    <p className="flex items-baseline justify-between gap-4">
                      <span className="font-semibold">{m.name}</span>
                      <span>
                        {usd(v)}, {pct((v / LIMITS.startingCashUsd - 1) * 100)}
                      </span>
                    </p>
                    <p className="text-base text-ink/80">
                      {d.closed.length} closed, {won(d)} won, {d.book.positions.length} still open
                    </p>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </Panel>

      <Panel n={2} title="Journal">
        {data && data.journal.length === 0 && <Note>No decisions yet.</Note>}
        {data && data.journal.length > 0 && <Journal journal={data.journal} />}
      </Panel>

      <Panel n={3} title={mandate.name}>
        <Note>
          {mandate.style} Simulated trading with {usd(LIMITS.startingCashUsd)} of virtual USDG, no real funds. Its reports and quotes are real paid calls.
        </Note>
        <Facts>
          {data && value !== null && (
            <>
              <Fact label="Value">
                {usd(value)}, {pct((value / LIMITS.startingCashUsd - 1) * 100)}
              </Fact>
              <Fact label="Cash">{usd(data.book.cashUsd)}</Fact>
              <Fact label="Trades closed">
                {data.closed.length}
                {data.closed.length ? `, ${won(data)} won` : ""}
              </Fact>
            </>
          )}
          <Fact label="Running">{enabled ? "Every 5 minutes" : "No, DESK_ENABLED isn't 1"}</Fact>
          <Fact label="Wallet">{wallet ? <Wallet address={wallet} /> : "None, so free reads only (DESK_PRIVATE_KEY isn't set)"}</Fact>
          {wallet && (
            <>
              <Fact label="Wallet USDG">{usd(balance)}</Fact>
              <Fact label="Spent today">{spent === null ? "Not known" : `${usd(spent)} of ${usd(dailyBudgetUsd())}`}</Fact>
            </>
          )}
        </Facts>
        <div>
          <Sub>Its rules</Sub>
          <ul className="mt-2 grid list-disc gap-1.5 pl-5 text-base text-ink/80">
            {rules(mandate).map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </div>
        {data?.universe && (
          <div>
            <Sub>Tokens it knows</Sub>
            <Facts>
              <Fact label="Graduated">{data.universe.tokens}</Fact>
              <Fact label="With a price">{data.universe.priced}</Fact>
              <Fact label="Deep enough">{data.universe.eligible}</Fact>
              <Fact label="Blocked">{data.universe.blocked}</Fact>
            </Facts>
          </div>
        )}
      </Panel>
    </Panels>
  );
}

function Positions({ data: { book, markets } }: { data: Data }) {
  return (
    <ul>
      {book.positions.map((p) => {
        const m = markets.get(p.token);
        const now = m ? markValue(p.tokens, m.priceUsd, m.exitUsd) : p.costUsd;
        const change = (now / p.costUsd - 1) * 100;
        return (
          <li key={p.id} className="border-t border-line py-3 first:border-0">
            <p className="flex items-baseline justify-between gap-4">
              <span className="min-w-0 font-semibold break-words">{p.symbol ?? p.token}</span>
              <span className={change < 0 ? "text-warn" : ""}>{pct(change)}</span>
            </p>
            <p className="text-base text-ink/80">
              {usd(p.costUsd)}, now {usd(now)}
              <br />
              Since {when(p.openedAt)}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

function Journal({ journal }: { journal: Data["journal"] }) {
  return (
    <ul>
      {journal.map((d) => (
        <li key={d.id} className="border-t border-line py-3.5 first:border-0 first:pt-0">
          <p className="flex items-baseline justify-between gap-4">
            <span className="min-w-0 break-words">
              <span className={`font-semibold capitalize ${d.action === "buy" ? "text-accent" : d.action === "sell" ? "text-warn" : ""}`}>{d.action}</span> {d.symbol ?? d.token}
              {d.sizeUsd ? `, ${usd(d.sizeUsd)}` : ""}
              {d.score !== null ? `, score ${d.score}` : ""}
            </span>
            <span className="shrink-0 text-base text-ink/80">{when(d.at)}</span>
          </p>
          <p className="mt-1 text-base break-words text-ink/80">{d.reasons.join(". ")}</p>
          {(d.signals || d.receipts.length > 0) && (
            <details className="mt-1 text-base">
              <summary className="cursor-pointer text-ink/80 hover:text-ink">Signals and receipts</summary>
              {d.signals && (
                <ul className="mt-1.5 text-ink/80">
                  {Object.entries(d.signals).map(([name, s]) => (
                    <li key={name}>
                      {name}: {s.signal}, {s.confidence}
                    </li>
                  ))}
                </ul>
              )}
              {d.receipts.length > 0 && (
                <ul className="mt-1.5 text-ink/80">
                  {d.receipts.map((r, i) => (
                    <li key={i}>
                      {r.tx ? (
                        <a href={r.tx} target="_blank" rel="noreferrer" className={quiet}>
                          {r.api} ${r.amount}
                        </a>
                      ) : (
                        `${r.api} $${r.amount}`
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </details>
          )}
        </li>
      ))}
    </ul>
  );
}
