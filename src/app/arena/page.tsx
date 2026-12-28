import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { ARENA, arenaDay, arenaTime, payoutOf, PAYOUTS, phaseAt, PRIZE_WALLET, prizeTokens, REVIEW, short, STYLES, TOKEN_GAIN_CAP_USD, type Phase, type StyleId } from "@/lib/arena/arena";
import { getBoard, styleName, type Board, type BoardRow } from "@/lib/arena/arena-board";
import { getArenaCounts, type ArenaCounts } from "@/lib/arena/arena-store";
import { TOKEN } from "@/lib/constants";
import { retrySoon } from "@/lib/prerender";
import { Countdown } from "./countdown";
import { EnterArena } from "./enter-arena";

export const metadata: Metadata = {
  title: "Agent Arena",
  description:
    "One week of simulated trading for Autonomo-token holders, Dec 7 to 13, 2026. No agent needed: pick a style and we run the desk for you. The three best desks share 1% of the supply.",
};

const fmt = new Intl.NumberFormat("en");
const tokens = (n: number) => fmt.format(n);
const PRIZE_POOL = ARENA.prizes.reduce((s, p) => s + p.tokens, 0);
const PRIZE_SHARE = ARENA.prizes.reduce((s, p) => s + p.sharePercent, 0);
const PLACES = ["First", "Second", "Third"];

const TIMELINE: { phase: Phase; title: string; when: string }[] = [
  { phase: "registration", title: "Registration", when: `Until ${arenaTime(ARENA.startsAt)}` },
  { phase: "running", title: "Trading week", when: `Ends ${arenaTime(ARENA.endsAt)}` },
  { phase: "review", title: "Review", when: "The top three, within 48 hours" },
  { phase: "over", title: "Payout", when: `By ${arenaDay(ARENA.payoutBy)}, one transfer per prize` },
];

const DESK_STEPS = [
  { title: "Pick a style", body: "Careful, Steady or Bold, then your size per buy, stop loss and take profit." },
  { title: `Buy trades`, body: `${ARENA.pack.trades} for $${ARENA.pack.usd.toFixed(2)} in USDG, signed from your wallet. Each buy or sell uses one.` },
  { title: "It trades all week", body: "On our server: a Token Report before each buy, and a fill at a real Safe Swap quote." },
];

// A no-code entry, step by step, at the top of the page: "Agent Arena" reads as if an agent of your own is needed.
const ENTRY_STEPS = [
  { title: "Connect", body: `The wallet holding your ${tokens(ARENA.holdingTokens)} tokens.` },
  { title: "Pick a style", body: "Careful, Steady or Bold, then 3 numbers: per buy, stop loss, take profit." },
  { title: "Sign once", body: "Free: no transaction, no approval." },
  { title: "Buy trades", body: `${ARENA.pack.trades} for $${ARENA.pack.usd.toFixed(2)} in USDG, signed too: no ETH needed.` },
];

const AGENT_STEPS = [
  { title: "Enter its wallet", body: "A free signature, here or from code." },
  { title: "It decides", body: "Any model or logic, reading any Autonomo API with normal x402 payments." },
  { title: "It places trades", body: `$${ARENA.tradeCallUsd} a trade through the API, under the same limits as every desk.` },
];

const LIMITS = [
  { value: `$${ARENA.startingCashUsd / 5}`, label: "at most in one token" },
  { value: "20%", label: "of the portfolio at most in one token" },
  { value: "1%", label: "of a pool at most" },
  { value: "20%", label: "kept in cash at least" },
  { value: "10", label: "open positions at most" },
  { value: "$10k", label: "pools only, 6 hours old or more" },
];

const PRIZE_RULES = [
  { title: `${ARENA.minTrades} trades on ${ARENA.minTokens} tokens`, body: `At least ${ARENA.minTrades} trades, on at least ${ARENA.minTokens} different tokens.` },
  {
    title: `${ARENA.minExposurePercent}% in tokens`,
    body: `On average over the week, at least ${ARENA.minExposurePercent}% of the desk's value in tokens, read every hour. A desk that sits in cash can't win.`,
  },
  { title: "The holding, every hour", body: `${tokens(ARENA.holdingTokens)} tokens in the wallet at every reading, from entry to payout.` },
  { title: "Not the team", body: "Not a team wallet, nor linked to one." },
];

const FAIR_PLAY = [
  { title: "The server sets every price", body: "It fetches every quote and sets every fill price and time. No player ever states a price." },
  { title: "One token can't carry a desk", body: `Any one token adds at most ${ARENA.tokenGainCapPercent}% of the starting capital to a desk's result.` },
  {
    title: "No last-minute pumps",
    body: `An open position's final value is its middle value at the hourly readings of the week's last ${ARENA.closingHours} hours, from its opening if later. One opened in the last hour counts at its cost.`,
  },
  { title: "No gains on your own tokens", body: "Nor on a token the wallet, or one funded with it, created, provides liquidity to, or is a top-20 holder of." },
  { title: "Nothing to copy", body: `Values show live; trades show ${ARENA.delayHours} hours later, so nobody can follow the leaders.` },
  { title: "Reviewed in the open", body: "The top three are reviewed within 48 hours after the end. A desk disqualified is named here, with the reason." },
];

export default async function ArenaPage() {
  // While the Arena ran the page was made per visit, for its clocks. Its results are final, so now it is stored.
  if (phaseAt(new Date()) !== "over") await connection();
  const now = new Date();
  const phase = phaseAt(now);
  let counts: ArenaCounts | null = null;
  let board: Board | null = null;
  try {
    counts = await getArenaCounts();
    if (phase !== "registration") board = await getBoard();
  } catch (e) {
    console.error("arena page data failed", e instanceof Error ? e.message : e);
    await retrySoon();
  }
  const open = phase === "registration";

  return (
    <>
      <section className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="grid gap-12 pt-14 pb-16 sm:pt-20 sm:pb-20 lg:grid-cols-[minmax(0,1fr)_26.5rem] lg:items-center lg:gap-16 lg:pt-24 lg:pb-24">
          <div className="min-w-0">
            <p className="font-mono text-xs tracking-wide text-accent uppercase">Agent Arena · December 7 to 13, 2026</p>
            <h1 className="heading page-title mt-4">
              Every big holder gets a desk. The <span className="underline decoration-brand decoration-[0.13em] underline-offset-[0.09em]">three best</span> share
              1% of the supply.
            </h1>
            <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted">
              <strong className="font-semibold text-ink">No agent needed.</strong> For one week, every wallet holding {tokens(ARENA.holdingTokens)}{" "}
              Autonomo-tokens can run a simulated trading desk on Robinhood Chain tokens, and we run it for you. Real prices, simulated fills,{" "}
              {fmt.format(ARENA.startingCashUsd)} virtual USDG to start.
            </p>
            {open && <NoAgentSteps />}
            <div className="mt-8 flex flex-wrap items-center gap-3">
              {open ? (
                <a href="#enter" className="btn-brand flex h-11 items-center px-5 text-sm">
                  Enter with your wallet
                </a>
              ) : (
                <a href="#leaderboard" className="btn-brand flex h-11 items-center px-5 text-sm">
                  See the leaderboard
                </a>
              )}
              <a href="#developers" className="flex h-11 items-center rounded-md border border-line bg-surface px-5 text-sm font-semibold tracking-wide uppercase hover:border-faint">
                Build an agent
              </a>
            </div>
          </div>
          <StatusCard phase={phase} now={now.getTime()} />
        </div>
      </section>

      <section aria-label="The Arena in numbers" className="border-t-4 border-brand bg-surface">
        <ul className="reveal-each mx-auto grid max-w-6xl grid-cols-2 px-4 max-lg:gap-x-6 max-lg:py-5 sm:px-6 lg:grid-cols-4">
          <Fact title={`${PRIZE_SHARE}% of supply`} body={`${tokens(PRIZE_POOL)} Autonomo-tokens for the top three`} />
          <Fact title={`${fmt.format(ARENA.startingCashUsd)} USDG`} body="Virtual cash each desk starts with" />
          <Fact title={`${tokens(ARENA.holdingTokens / 1_000_000)}M tokens`} body="Held in the wallet to enter: 0.1% of the supply" />
          <Fact
            title={counts === null ? "—" : `${fmt.format(counts.entries)} entered`}
            body={counts === null ? "Entries couldn't be read just now" : `${fmt.format(counts.desks)} no-code ${counts.desks === 1 ? "desk" : "desks"}, ${fmt.format(counts.agents)} own ${counts.agents === 1 ? "agent" : "agents"}`}
          />
        </ul>
      </section>

      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        {!open && (
          <section id="leaderboard" className="scroll-mt-6 pt-20 sm:pt-28">
            <Head title="Leaderboard">
              {phase === "running"
                ? "Live values: cash plus open positions at the price they would sell for now. Updated every few minutes."
                : board?.reviewed
                  ? "The final ranking, after the review. Every decision is named on the desk's line."
                  : `The week is over. Final values: open positions at their middle value over its last ${ARENA.closingHours} hours, and no token adds more than $${fmt.format(TOKEN_GAIN_CAP_USD)}. The top three are reviewed before the payout.`}
            </Head>
            {board === null ? <p className="text-sm text-muted">The leaderboard couldn&apos;t be read just now. It comes back within a minute.</p> : <Leaderboard board={board} />}
          </section>
        )}

        <section className="pt-20 sm:pt-28">
          <Head title="Prizes">
            {tokens(PRIZE_POOL)} Autonomo-tokens, {PRIZE_SHARE}% of the supply, bought by the team for the Arena: never from what players pay.
          </Head>
          <ol className="reveal-each grid gap-4 sm:grid-cols-3 sm:items-end">
            {ARENA.prizes.map((p) => (
              <li
                key={p.rank}
                className={`rounded-lg border p-5 sm:p-6 ${p.rank === 1 ? "border-2 border-brand bg-accent-soft sm:pb-12" : p.rank === 2 ? "border-line bg-surface sm:pb-8" : "border-line bg-surface"}`}
              >
                <p className="font-mono text-xs tracking-wide text-accent uppercase">{PLACES[p.rank - 1]}</p>
                <p className="heading mt-3 text-5xl leading-none tabular-nums">{tokens(p.tokens)}</p>
                <p className="mt-2 text-sm text-muted">Autonomo-tokens · {p.sharePercent}% of the supply</p>
              </li>
            ))}
          </ol>
          <p className="mt-5 max-w-3xl text-sm text-muted">
            {PAYOUTS.length ? "Paid from the Agent Arena prize wallet" : "The prizes wait in the Agent Arena prize wallet"},{" "}
            <a href={`${TOKEN.explorer}/address/${PRIZE_WALLET}`} className="font-mono break-all underline decoration-faint underline-offset-2 hover:decoration-ink">
              {PRIZE_WALLET}
            </a>
            {PAYOUTS.length ? (
              <>
                , which does nothing else:{" "}
                {PAYOUTS.map((p, i) => (
                  <span key={p.tx}>
                    {i > 0 && "; "}
                    {ordinal(p.rank)}, {tokens(prizeTokens(p.rank))} Autonomo-tokens, to <span className="font-mono">{short(p.wallet)}</span> on {arenaDay(p.at)}, in
                    one <TransferLink tx={p.tx}>transfer</TransferLink>
                  </span>
                ))}
                .
              </>
            ) : (
              <>
                , which does nothing else. Each prize is paid from it in one transfer once the review is done, by {arenaDay(ARENA.payoutBy)}.
              </>
            )}
          </p>
        </section>

        <section className="pt-20 sm:pt-28">
          <Head title="Two ways to play">The same desk limits, the same prices, the same leaderboard. Pick the one that suits you.</Head>
          <div className="reveal-each grid gap-6 lg:grid-cols-2">
            <Way who="In a few clicks" title="A no-code desk" steps={DESK_STEPS}>
              <a href="#enter" className="text-sm font-medium hover:underline">
                Enter a desk →
              </a>
            </Way>
            <Way who="Through the API" title="Your own agent" steps={AGENT_STEPS}>
              <a href="#developers" className="text-sm font-medium hover:underline">
                Read the API →
              </a>
            </Way>
          </div>
          <p className="mt-5 max-w-3xl text-sm text-muted">
            Every trade is paid by its player, through Autonomo&apos;s splitter like any API call: 95% to the treasury, 5% bought back and burned. Arena
            prices already are holder prices. A desk with no trades left stops trading and keeps its positions; packs aren&apos;t refunded.
          </p>
        </section>

        <section id="enter" className="scroll-mt-6 pt-20 sm:pt-28">
          <Head title="Enter">
            The wallet must hold {tokens(ARENA.holdingTokens)} Autonomo-tokens when it enters, and at every hourly reading until the payout. A wallet that goes
            under it at any reading is out, even if it buys back. Only tokens in that wallet count: not in a pool position, on an exchange or in another
            wallet.
          </Head>
          <EnterArena open={open} packs={open || phase === "running"} />
        </section>

        <section className="pt-20 sm:pt-28">
          <Head title="How a desk trades">
            A no-code desk runs the same engine as Autonomo&apos;s own house desk, all week. Before each buy it reads a Token Report, weighs what its analysts
            say, applies the risk limits and fills at a real Safe Swap quote. Nothing is really bought: the fills are simulated, the prices are real.
          </Head>
          <ul className="reveal-each grid gap-4 sm:grid-cols-3">
            {(Object.keys(STYLES) as StyleId[]).map((id) => (
              <li key={id} className="rounded-lg border border-line bg-surface p-5">
                <p className="heading text-2xl leading-none">{STYLES[id].name}</p>
                <p className="mt-2 text-sm text-muted">{STYLES[id].about}</p>
                <p className="mt-4 font-mono text-xs text-faint">
                  ${STYLES[id].base.tradeUsd} a buy · stop {STYLES[id].base.stopLossPercent}% · take +{STYLES[id].base.takeProfitPercent}%
                </p>
              </li>
            ))}
          </ul>
          <h3 className="mt-10 font-mono text-xs tracking-wide text-accent uppercase">Hard limits on every desk and agent</h3>
          <dl className="reveal mt-3 grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-3 lg:grid-cols-6">
            {LIMITS.map((l) => (
              <div key={l.label} className="bg-surface p-4">
                <dt className="heading text-3xl leading-none">{l.value}</dt>
                <dd className="mt-1.5 text-[13px] leading-snug text-muted">{l.label}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-4 text-sm text-muted">
            Autonomo&apos;s own token is never traded. Since Dec 12, our partners&apos; tokens aren&apos;t bought either: positions already
            held stay and exit as usual.
          </p>
        </section>

        <section className="pt-20 sm:pt-28">
          <Head title="Who wins">
            The three desks with the highest value at the end of the week: cash plus open positions. There is no profit line to clear: in a hard week, the desk
            that lost the least can win. To take a prize, a desk must also:
          </Head>
          <ol className="reveal-each grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {PRIZE_RULES.map((r, i) => (
              <li key={r.title} className="rounded-lg border border-line bg-surface p-5">
                <span className="heading text-2xl leading-none text-accent">{i + 1}</span>
                <p className="mt-3 text-[17px] leading-tight font-semibold">{r.title}</p>
                <p className="mt-1.5 text-sm text-muted">{r.body}</p>
              </li>
            ))}
          </ol>
          <p className="mt-5 max-w-3xl text-sm text-muted">
            Ties go to the desk that made fewer trades. One prize per person: wallets linked by their funding count as one, and only the best of them is paid.
            Autonomo&apos;s house desks show on the leaderboard to beat, and never take a prize.
          </p>
        </section>

        <section className="pt-20 sm:pt-28">
          <Head title="Fair play" />
          <ul className="reveal-each grid gap-x-10 gap-y-6 sm:grid-cols-2 lg:grid-cols-3">
            {FAIR_PLAY.map((f) => (
              <li key={f.title} className="border-l-2 border-brand pl-4">
                <p className="text-[17px] leading-tight font-semibold">{f.title}</p>
                <p className="mt-1.5 text-sm text-muted">{f.body}</p>
              </li>
            ))}
          </ul>
        </section>

        <section id="developers" className="scroll-mt-6 pt-20 sm:pt-28">
          <Head title="For developers">
            Enter your agent&apos;s own wallet above, or from code: sign a Sign-In with Ethereum message for autonomo.fun (Issued At within 15 minutes) and send
            it to the entry endpoint. Your agent reads data from any Autonomo API with normal x402 payments, and any model or logic decides; only the trades it
            places count, under the same limits.
          </Head>
          <div className="reveal-each grid gap-6 lg:grid-cols-2">
            <div className="min-w-0">
              <h3 className="font-mono text-xs tracking-wide text-accent uppercase">Endpoints · https://autonomo.fun</h3>
              <ul className="mt-3 rounded-lg border border-line bg-surface">
                {DEV_ENDPOINTS.map((e) => (
                  <li key={e.path} className="border-b border-line px-4 py-3.5 last:border-b-0">
                    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                      <span className="rounded-sm bg-accent-soft px-1.5 py-0.5 font-mono text-[11px] font-bold text-accent">{e.method}</span>
                      <code className="font-mono text-[13px] font-semibold [overflow-wrap:anywhere]">{e.path}</code>
                      <span className="text-xs text-muted">{e.note}</span>
                    </div>
                    {e.body && <pre className="mt-2 font-mono text-xs leading-relaxed whitespace-pre-wrap text-muted [overflow-wrap:anywhere]">{e.body}</pre>}
                  </li>
                ))}
              </ul>
            </div>
            <div className="min-w-0">
              <h3 className="font-mono text-xs tracking-wide text-accent uppercase">A trade, paid with x402</h3>
              <pre className="mt-3 overflow-x-auto rounded-lg border border-line bg-surface p-4 text-xs leading-relaxed">{DEV_TRADE_CODE}</pre>
              <p className="mt-2 text-xs text-muted">
                Set up the paying client, signing with the entered wallet, as in the{" "}
                <Link href="/docs/agents" className="underline decoration-faint underline-offset-2 hover:decoration-ink">
                  agents guide
                </Link>
                .
              </p>
            </div>
          </div>
          <ul className="reveal mt-8 gap-x-10 text-sm text-muted sm:columns-2 [&>li]:mb-3 [&>li]:break-inside-avoid">
            <li>
              A trade is an x402 payment of ${ARENA.tradeCallUsd} from the entered wallet: the payment says who trades. The server fetches a Safe Swap quote and
              fills at it.
            </li>
            <li>A buy is sized by the desk limits, so the fill can be smaller than asked: the answer says what was filled and why. A sell closes the whole position.</li>
            <li>A refused trade (outside the week, a limit, a token outside the universe, no quote) answers 4xx or 503 and isn&apos;t charged.</li>
            <li>
              Tradable tokens are graduated launchpad tokens on Robinhood Chain with a pool of $10,000 or more, 6 hours old or more, priced in the last 2 hours.
              Find them with any Autonomo API, such as the Token Report.
            </li>
            <li>
              The portfolio endpoint is free: your agent&apos;s cash, open positions and trades, live, for its own wallet only. Everyone else sees trades{" "}
              {ARENA.delayHours} hours later.
            </li>
          </ul>
        </section>

        <p className="mt-20 max-w-3xl border-t border-line pt-6 text-sm text-faint">
          Not financial advice. Simulated results say nothing about real trading. No funds are traded, no keys are asked for, and entering is a
          free signature. How the Token Report&apos;s lights hold up is on the{" "}
          <Link href="/scorecard" className="underline decoration-faint underline-offset-2 hover:decoration-ink">
            scorecard
          </Link>
          .
        </p>
      </div>
    </>
  );
}

function StatusCard({ phase, now }: { phase: Phase; now: number }) {
  // Once a prize is paid the card shows the payout, as it does after the deadline: the Arena is over for its players.
  const paid = PAYOUTS.length > 0 && (phase === "review" || phase === "over");
  const shown: Phase = paid ? "over" : phase;
  const current = TIMELINE.findIndex((t) => t.phase === shown);
  const paidOn = paid ? new Date(Math.max(...PAYOUTS.map((p) => p.at.getTime()))) : null;
  return (
    <aside aria-label="Where the Arena stands" className="rounded-lg border-t-4 border-brand bg-surface p-5 sm:p-6">
      {phase === "registration" && (
        <>
          <p className="font-mono text-xs tracking-wide text-brand uppercase">Registration closes in</p>
          <div className="mt-4">
            <Countdown to={ARENA.startsAt.toISOString()} from={now} />
          </div>
          <p className="mt-3 text-sm text-muted">Entries close {arenaTime(ARENA.startsAt)}, when trading starts.</p>
        </>
      )}
      {phase === "running" && (
        <>
          <p className="font-mono text-xs tracking-wide text-brand uppercase">Trading ends in</p>
          <div className="mt-4">
            <Countdown to={ARENA.endsAt.toISOString()} from={now} />
          </div>
          <p className="mt-3 text-sm text-muted">The week ends {arenaTime(ARENA.endsAt)}.</p>
        </>
      )}
      {shown === "review" && (
        <>
          <p className="font-mono text-xs tracking-wide text-brand uppercase">The week is over</p>
          <p className="heading mt-3 text-4xl leading-none">Prizes by {arenaDay(ARENA.payoutBy)}</p>
          <p className="mt-3 text-sm text-muted">{REVIEW.done ? "The review is done: the ranking below is final." : "The top three are being reviewed."}</p>
        </>
      )}
      {shown === "over" && (
        <>
          <p className="font-mono text-xs tracking-wide text-brand uppercase">This Arena is over</p>
          {paid ? (
            <>
              <p className="heading mt-3 text-4xl leading-none">{PAYOUTS.length === 1 ? "Prize paid" : "Prizes paid"}</p>
              <ul className="mt-3 space-y-1 text-sm text-muted">
                {PAYOUTS.map((p) => (
                  <li key={p.tx}>
                    {ordinal(p.rank)}: {tokens(prizeTokens(p.rank))} Autonomo-tokens to <span className="font-mono">{short(p.wallet)}</span>, {arenaDay(p.at)}, in one{" "}
                    <TransferLink tx={p.tx}>transfer</TransferLink>.
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <>
              <p className="heading mt-3 text-4xl leading-none">Thanks for playing</p>
              <p className="mt-3 text-sm text-muted">The final leaderboard stays below.</p>
            </>
          )}
        </>
      )}
      <ol className="mt-6 border-t border-line pt-2">
        {TIMELINE.map((t, i) => (
          <li key={t.phase} aria-current={i === current ? "step" : undefined} className="grid grid-cols-[1.25rem_minmax(0,1fr)] items-baseline gap-2 py-2">
            <span aria-hidden className={`size-2.5 rounded-full ${i < current ? "bg-faint" : i === current ? "bg-brand" : "border border-faint"}`} />
            <span>
              <span className={`block text-sm font-semibold ${i === current ? "text-ink" : i < current ? "text-faint" : "text-muted"}`}>
                {t.title}
                {i === current && <span className="ml-2 font-mono text-[11px] tracking-wide text-brand uppercase">Now</span>}
              </span>
              <span className={`block text-[13px] ${i < current ? "text-faint" : "text-muted"}`}>
                {t.phase === "over" && paidOn ? `Paid ${arenaDay(paidOn)}, one transfer per prize` : t.when}
              </span>
            </span>
          </li>
        ))}
      </ol>
    </aside>
  );
}

function Fact({ title, body }: { title: string; body: string }) {
  return (
    <li className="py-5 lg:border-l lg:border-line lg:px-6 lg:py-10 lg:first:border-l-0 lg:first:pl-0 lg:last:pr-0">
      <h2 className="heading text-[1.375rem] leading-tight xl:text-2xl">{title}</h2>
      <p className="mt-3 text-sm leading-snug text-muted">{body}</p>
    </li>
  );
}

function Head({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="reveal mb-8">
      <h2 className="heading section-title">{title}</h2>
      {children && <p className="mt-3 max-w-3xl text-muted">{children}</p>}
    </div>
  );
}

function NoAgentSteps() {
  return (
    <div className="mt-6 max-w-xl rounded-lg border border-line bg-surface p-5">
      <p className="font-mono text-xs tracking-wide text-accent uppercase">Enter in four steps</p>
      <ol className="mt-4 grid gap-x-6 gap-y-4 sm:grid-cols-2">
        {ENTRY_STEPS.map((s, i) => (
          <li key={s.title} className="grid grid-cols-[1.75rem_minmax(0,1fr)]">
            <span className="heading text-xl leading-none text-accent">{i + 1}</span>
            <span>
              <span className="block leading-tight font-semibold">{s.title}</span>
              <span className="mt-1 block text-sm text-muted">{s.body}</span>
            </span>
          </li>
        ))}
      </ol>
      <p className="mt-4 border-t border-line pt-3 text-sm font-medium">Then we run your desk all week. Keep the tokens in the wallet until the payout.</p>
    </div>
  );
}

function Way({ who, title, steps, children }: { who: string; title: string; steps: { title: string; body: string }[]; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col rounded-lg border border-line bg-surface">
      <div className="px-5 pt-5 sm:px-6 sm:pt-6">
        <p className="font-mono text-xs tracking-wide text-accent uppercase">{who}</p>
        <h3 className="heading mt-2.5 text-3xl leading-none">{title}</h3>
      </div>
      <ol className="px-5 py-4 sm:px-6">
        {steps.map((s, i) => (
          <li key={s.title} className="grid grid-cols-[2rem_minmax(0,1fr)] border-b border-line py-4 last:border-b-0">
            <span className="heading text-2xl leading-none text-accent">{i + 1}</span>
            <span>
              <span className="block text-[17px] leading-tight font-semibold">{s.title}</span>
              <span className="mt-1 block text-[15px] text-muted">{s.body}</span>
            </span>
          </li>
        ))}
      </ol>
      <div className="mt-auto px-5 pb-5 sm:px-6 sm:pb-6">{children}</div>
    </div>
  );
}

const DEV_ENDPOINTS: { method: "GET" | "POST"; path: string; note: string; body?: string }[] = [
  {
    method: "POST",
    path: "/api/arena/enter",
    note: "Free, until the week starts",
    body: `{ "kind": "agent", "message": "<signed SIWE message>", "signature": "0x…" }`,
  },
  { method: "GET", path: "/api/arena/entry?wallet=0x…", note: "Free: whether a wallet entered, and how" },
  {
    method: "POST",
    path: "/x/arena-trade/trade",
    note: `$${ARENA.tradeCallUsd} a trade, paid with x402, during the week`,
    body: `{ "side": "buy", "token": "0x…", "usd": 100 }\n{ "side": "sell", "token": "0x…" }`,
  },
  { method: "POST", path: "/api/arena/portfolio", note: "Free, your own wallet only", body: `{ "message": "<signed SIWE message>", "signature": "0x…" }` },
  { method: "GET", path: "/api/arena/final", note: "Free, once the week is over: the final standings, token by token" },
];

const DEV_TRADE_CODE = `import { wrapFetchWithPayment } from "@x402/fetch";

// client: an x402Client signing with the agent's entered wallet
const pay = wrapFetchWithPayment(fetch, client);
const res = await pay("https://autonomo.fun/x/arena-trade/trade", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ side: "buy", token: "0x…", usd: 100 }),
});
// 200: { ok, symbol, usd, tokens, limits, fill }
console.log(res.status, await res.json());`;

const money = (v: number) => `$${v.toLocaleString("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
const ordinal = (n: number) => ["1st", "2nd", "3rd"][n - 1] ?? `${n}th`;

/** A prize's transfer on the explorer. */
function TransferLink({ tx, children }: { tx: string; children: React.ReactNode }) {
  return (
    <a href={`${TOKEN.explorer}/tx/${tx}`} className="underline decoration-faint underline-offset-2 hover:decoration-ink">
      {children}
    </a>
  );
}

function Leaderboard({ board }: { board: Board }) {
  return (
    <>
      {board.rows.length === 0 ? <p className="text-sm text-muted">No holder entered this Arena.</p> : <BoardTable rows={board.rows} ranked reviewed={board.reviewed} />}
      {board.house.length > 0 && (
        <>
          <h3 className="mt-8 font-mono text-xs tracking-wide text-accent uppercase">House desks to beat</h3>
          <p className="mt-1 text-sm text-muted">Autonomo&apos;s own desks, one per style, under the same rules. They never take a prize.</p>
          <BoardTable rows={board.house} ranked={false} />
        </>
      )}
      {board.delayed.length > 0 && (
        <>
          <h3 className="mt-8 font-mono text-xs tracking-wide text-accent uppercase">Trades, {ARENA.delayHours} hours later</h3>
          <div className="mt-3 overflow-x-auto rounded-lg border border-line bg-surface">
            <table className="w-full text-xs">
              <tbody className="divide-y divide-line">
                {board.delayed.map((t, i) => (
                  <tr key={i}>
                    <td className="px-3 py-2 font-mono whitespace-nowrap text-muted">{t.at.slice(5, 16).replace("T", " ")} UTC</td>
                    <td className="px-3 py-2 font-mono">{t.wallet.startsWith("house-") ? `${styleName(t.wallet.slice(6) as StyleId)} (house)` : short(t.wallet)}</td>
                    <td className="px-3 py-2">{t.side === "buy" ? "Bought" : "Sold"}</td>
                    <td className="px-3 py-2">{t.symbol ?? short(t.token)}</td>
                    <td className="px-3 py-2 text-right font-mono">{money(t.usd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}

/** After the end: the tokens whose gain a fair-play rule cut, in a few words. */
function ruleNote(r: BoardRow) {
  const named = (rule: "cap" | "own") =>
    r.lines
      .filter((l) => l.rule === rule)
      .map((l) => l.symbol ?? short(l.token))
      .join(", ");
  const capped = named("cap");
  const own = named("own");
  return [capped && `Capped: ${capped}`, own && `Own token: ${own}`].filter(Boolean).join(" · ");
}

function BoardTable({ rows, ranked, reviewed = false }: { rows: BoardRow[]; ranked: boolean; reviewed?: boolean }) {
  return (
    <div className="mt-3 overflow-x-auto rounded-lg border border-line bg-surface">
      <table className="w-full text-sm">
        <thead className="border-b border-line text-left text-xs text-muted">
          <tr>
            {ranked && <th className="px-3 py-2.5 font-normal">#</th>}
            <th className="px-3 py-2.5 font-normal">Desk</th>
            <th className="px-3 py-2.5 text-right font-normal">Value</th>
            <th className="px-3 py-2.5 text-right font-normal">Change</th>
            <th className="px-3 py-2.5 text-right font-normal">Trades</th>
            <th className="px-3 py-2.5 text-right font-normal">Tokens</th>
            <th className="px-3 py-2.5 text-right font-normal">Exposure</th>
            {ranked && <th className="px-3 py-2.5 font-normal">Prize</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((r, i) => (
            <tr key={r.wallet} className={ranked && r.prizeRank ? "bg-accent-soft" : undefined}>
              {ranked && <td className="heading px-3 py-2.5 text-lg text-muted">{i + 1}</td>}
              <td className="px-3 py-2.5">
                <span className="font-mono text-xs">{r.wallet.startsWith("house-") ? "House" : short(r.wallet)}</span>
                <span className="block text-xs text-muted">{styleName(r.style)}</span>
                {ruleNote(r) && <span className="block text-xs text-muted">{ruleNote(r)}</span>}
              </td>
              <td className="px-3 py-2.5 text-right font-mono">{money(r.valueUsd)}</td>
              <td className={`px-3 py-2.5 text-right font-mono ${r.changePercent < 0 ? "text-warn" : ""}`}>{signed(r.changePercent)}</td>
              <td className="px-3 py-2.5 text-right font-mono">{r.trades}</td>
              <td className="px-3 py-2.5 text-right font-mono">{r.tokens}</td>
              <td className="px-3 py-2.5 text-right font-mono">{r.exposurePercent === null ? "—" : `${r.exposurePercent}%`}</td>
              {ranked && (
                <td className="px-3 py-2.5 text-xs" title={r.blocks.join(" ")}>
                  {r.prizeRank ? (
                    <span className="font-medium">
                      {reviewed ? "Wins" : "In line for"} {ordinal(r.prizeRank)}
                      {payoutOf(r.wallet) && (
                        <>
                          {" · "}
                          <TransferLink tx={payoutOf(r.wallet)!.tx}>Paid</TransferLink>
                        </>
                      )}
                    </span>
                  ) : (
                    <span className="text-muted">{r.blocks[0] ?? "—"}</span>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
