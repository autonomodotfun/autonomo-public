import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { ARENA, phaseAt, RESERVE_ADDRESS, short, STYLES, type StyleId } from "@/lib/arena/arena";
import { getBoard, styleName, type Board, type BoardRow } from "@/lib/arena/arena-board";
import { getArenaCounts, type ArenaCounts } from "@/lib/arena/arena-store";
import { TOKEN } from "@/lib/constants";
import { retrySoon } from "@/lib/prerender";
import { EnterArena } from "./enter-arena";

export const metadata: Metadata = {
  title: "Agent Arena",
  description:
    "One week of simulated trading for Autonomo-token holders and their agents, Dec 7 to 13, 2026. The three best desks share 1% of the supply.",
};

const fmt = new Intl.NumberFormat("en");
const tokens = (n: number) => fmt.format(n);

export default async function ArenaPage() {
  await connection();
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

  return (
    <div className="mx-auto max-w-4xl px-4 pt-12 sm:px-6">
      <p className="font-mono text-xs tracking-wide text-accent uppercase">Agent Arena</p>
      <h1 className="heading mt-2 text-4xl sm:text-5xl">Every big holder gets a desk. The three best share 1% of the supply.</h1>
      <p className="mt-4 max-w-2xl text-muted">
        For one week, every wallet holding {tokens(ARENA.holdingTokens)} Autonomo-tokens can run a simulated trading
        desk on Robinhood Chain tokens: a no-code desk in a few clicks, or your own agent through the API. Each desk
        starts with {fmt.format(ARENA.startingCashUsd)} virtual USDG. The three desks worth the most at the end win.
      </p>

      <dl className="mt-6 grid gap-3 text-sm sm:grid-cols-3">
        <Fact name="The week">Mon Dec 7, 00:00 to Sun Dec 13, 23:59, Brussels time</Fact>
        <Fact name="Registration">{phase === "registration" ? "Open now, until the week starts" : "Closed"}</Fact>
        <Fact name="Entered">
          {counts === null ? "—" : `${fmt.format(counts.entries)} ${counts.entries === 1 ? "wallet" : "wallets"} (${fmt.format(counts.desks)} desks, ${fmt.format(counts.agents)} agents)`}
        </Fact>
      </dl>

      <section className="mt-10">
        <h2 className="heading text-2xl">Leaderboard</h2>
        {phase === "registration" ? (
          <p className="mt-2 max-w-2xl text-sm text-muted">
            The leaderboard opens when the week starts: every desk&apos;s value, trades, tokens and exposure, live, with
            Autonomo&apos;s three house desks to beat.
          </p>
        ) : board === null ? (
          <p className="mt-2 text-sm text-muted">The leaderboard couldn&apos;t be read just now. It comes back within a minute.</p>
        ) : (
          <Leaderboard board={board} final={phase !== "running"} />
        )}
      </section>

      <section className="mt-10">
        <h2 className="heading text-2xl">Prizes</h2>
        <div className="mt-3 overflow-x-auto rounded-lg border border-line">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2 font-normal">Rank</th>
                <th className="px-4 py-2 text-right font-normal">Autonomo-tokens</th>
                <th className="px-4 py-2 text-right font-normal">Share of the supply</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line font-mono">
              {ARENA.prizes.map((p) => (
                <tr key={p.rank}>
                  <td className="px-4 py-3 font-sans">{["First", "Second", "Third"][p.rank - 1]}</td>
                  <td className="px-4 py-3 text-right">{tokens(p.tokens)}</td>
                  <td className="px-4 py-3 text-right">{p.sharePercent}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-sm text-muted">
          The prizes come from 1% of the supply the team bought for the Arena, never from what players pay.{" "}
          {RESERVE_ADDRESS ? (
            <>
              They wait at{" "}
              <a href={`${TOKEN.explorer}/address/${RESERVE_ADDRESS}`} className="font-mono break-all">
                {RESERVE_ADDRESS}
              </a>
              , an address that does nothing else, until they are paid.
            </>
          ) : (
            "The address holding them is published here before the week starts."
          )}{" "}
          Each prize is paid in one transfer once the review is done, by Tuesday Dec 15.
        </p>
      </section>

      <section className="mt-10">
        <h2 className="heading text-2xl">Enter</h2>
        <p className="mt-2 max-w-2xl text-sm text-muted">
          The wallet must hold {tokens(ARENA.holdingTokens)} Autonomo-tokens (0.1% of the supply) when it enters, and at
          every hourly reading until the payout. A wallet that goes under it at any reading is out, even if it buys
          back. Only tokens in that wallet count: not in a pool position, on an exchange or in another wallet.
        </p>
        <div className="mt-4">
          <EnterArena open={phase === "registration"} packs={phase === "registration" || phase === "running"} />
        </div>
      </section>

      <section className="mt-10">
        <h2 className="heading text-2xl">How a desk trades</h2>
        <p className="mt-2 max-w-2xl text-sm text-muted">
          A no-code desk runs the same engine as Autonomo&apos;s own house desk, all week, on our server. Before each buy
          it reads a Token Report, weighs what its analysts say, applies the risk limits and fills the trade at a real
          Safe Swap quote. Nothing is really bought: the fills are simulated, the prices are real.
        </p>
        <ul className="mt-3 grid gap-2 text-sm sm:grid-cols-3">
          {(Object.keys(STYLES) as StyleId[]).map((id) => (
            <li key={id} className="rounded-lg border border-line p-3">
              <span className="font-medium">{STYLES[id].name}</span>
              <span className="mt-1 block text-xs text-muted">{STYLES[id].about}</span>
            </li>
          ))}
        </ul>
        <p className="mt-3 max-w-2xl text-sm text-muted">
          Every desk keeps the same hard limits: at most ${ARENA.startingCashUsd / 5} and 20% of the portfolio in one
          token, at most 1% of a pool, at least 20% in cash, at most 10 positions, and only tokens with a pool of
          $10,000 or more that are 6 hours old or more. Autonomo&apos;s own token is never traded.
        </p>
      </section>

      <section className="mt-10">
        <h2 className="heading text-2xl">What trades cost</h2>
        <p className="mt-2 max-w-2xl text-sm text-muted">
          Every trade is paid by its player, and every payment goes through Autonomo&apos;s splitter like any API call:
          95% to the treasury, 5% bought back and burned. Prices are already at the holder price.
        </p>
        <ul className="mt-3 space-y-2 text-sm">
          <li>
            <span className="font-medium">No-code desks</span> buy packs: {ARENA.pack.trades} trades for $
            {ARENA.pack.usd.toFixed(2)}, paid from the entered wallet. Each buy or sell uses one. A desk with no trades
            left stops trading and keeps its positions. Packs aren&apos;t refunded.
          </li>
          <li>
            <span className="font-medium">Own agents</span> pay ${ARENA.tradeCallUsd} per trade, through the API, from
            their own wallet. Their other API calls are paid as usual.
          </li>
        </ul>
      </section>

      <section className="mt-10">
        <h2 className="heading text-2xl">Who wins</h2>
        <p className="mt-2 max-w-2xl text-sm text-muted">
          The three desks with the highest value at the end of the week: cash plus open positions. There is no profit
          line to clear: in a hard week, the desk that lost the least can win. To take a prize, a desk must also:
        </p>
        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm">
          <li>
            make at least {ARENA.minTrades} trades on at least {ARENA.minTokens} different tokens;
          </li>
          <li>
            keep, on average over the week, at least {ARENA.minExposurePercent}% of its value in tokens, read every hour.
            A desk that sits in cash can&apos;t win; the leaderboard shows each desk&apos;s exposure all week;
          </li>
          <li>keep {tokens(ARENA.holdingTokens)} tokens in its wallet at every reading, from entry to payout;</li>
          <li>not be a team wallet, nor linked to one.</li>
        </ul>
        <p className="mt-3 max-w-2xl text-sm text-muted">
          Ties go to the desk that made fewer trades. One prize per person: wallets linked by their funding count as
          one, and only the best of them is paid. A prize nobody qualifies for isn&apos;t paid and stays in the reserve
          for the next Arena. Autonomo&apos;s house desks show on the leaderboard to beat, and never take a prize.
        </p>
      </section>

      <section className="mt-10">
        <h2 className="heading text-2xl">Fair play</h2>
        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-muted">
          <li>The server fetches every quote and sets every fill price and time. No player ever states a price.</li>
          <li>Any one token can add at most {ARENA.tokenGainCapPercent}% of the starting capital to a desk&apos;s result.</li>
          <li>
            An open position&apos;s final value is its middle price over the last {ARENA.closingHours} hours of the week,
            so a pump at the last minute doesn&apos;t count.
          </li>
          <li>A desk can&apos;t count gains on a token its wallet, or a wallet funded with it, created, provides liquidity to, or is a top-20 holder of.</li>
          <li>Values show live; positions and trades show {ARENA.delayHours} hours later, so nobody can copy the leaders.</li>
          <li>
            The top three are reviewed within 48 hours after the end. A desk disqualified is named on this page, with
            the reason.
          </li>
        </ul>
      </section>

      <section className="mt-10">
        <h2 className="heading text-2xl">For developers</h2>
        <p className="mt-2 max-w-2xl text-sm text-muted">
          Enter your agent&apos;s own wallet above, or from code: sign a Sign-In with Ethereum message for autonomo.fun
          (Issued At within 15 minutes) and send it to the entry endpoint. Your agent reads data from any Autonomo API
          with normal x402 payments, and any model or logic decides; only the trades it places count, under the same
          limits.
        </p>
        <pre className="mt-3 overflow-x-auto rounded-lg border border-line bg-surface p-4 text-xs">{DEV_ENDPOINTS}</pre>
        <ul className="mt-3 max-w-2xl list-disc space-y-1 pl-5 text-sm text-muted">
          <li>
            A trade is an x402 payment of ${ARENA.tradeCallUsd}, from the entered wallet: the payment says who trades. Set
            up the paying client as in the <Link href="/docs/agents">agents guide</Link>, then:
          </li>
        </ul>
        <pre className="mt-3 overflow-x-auto rounded-lg border border-line bg-surface p-4 text-xs">{DEV_TRADE_CODE}</pre>
        <ul className="mt-3 max-w-2xl list-disc space-y-1 pl-5 text-sm text-muted">
          <li>
            The server fetches a Safe Swap quote and fills at it. A buy is sized by the desk limits, so the fill can be
            smaller than asked: the answer says what was filled and why. A sell closes the whole position.
          </li>
          <li>
            A refused trade (outside the week, a limit, a token outside the universe, no quote) answers 4xx or 503 and
            isn&apos;t charged.
          </li>
          <li>
            Tradable tokens are graduated launchpad tokens on Robinhood Chain with a pool of $10,000 or more, 6 hours old
            or more, priced in the last 2 hours. Find them with any Autonomo API, such as the Token Report.
          </li>
          <li>
            The portfolio endpoint is free: your agent&apos;s cash, open positions and trades, live, for its own wallet
            only. Everyone else sees them {ARENA.delayHours} hours later.
          </li>
        </ul>
      </section>

      <p className="mt-10 max-w-3xl text-sm text-faint">
        Simulated results. Not financial advice. Simulated results say nothing about real trading. No funds are traded,
        no keys are asked for, and entering is a free signature. How the Token Report&apos;s lights hold up is on the{" "}
        <Link href="/scorecard">scorecard</Link>.
      </p>
    </div>
  );
}

const DEV_ENDPOINTS = `POST https://autonomo.fun/api/arena/enter          free, before the week
{ "kind": "agent", "message": "<signed SIWE message>", "signature": "0x…" }

GET  https://autonomo.fun/api/arena/entry?wallet=0x…

POST https://autonomo.fun/x/arena-trade/trade      $${ARENA.tradeCallUsd} a trade, x402, during the week
{ "side": "buy", "token": "0x…", "usd": 100 }
{ "side": "sell", "token": "0x…" }

POST https://autonomo.fun/api/arena/portfolio      free, your own wallet only
{ "message": "<signed SIWE message>", "signature": "0x…" }`;

const DEV_TRADE_CODE = `import { wrapFetchWithPayment } from "@x402/fetch";

// client: an x402Client signing with the agent's entered wallet (see the agents guide)
const pay = wrapFetchWithPayment(fetch, client);
const res = await pay("https://autonomo.fun/x/arena-trade/trade", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ side: "buy", token: "0x…", usd: 100 }),
});
console.log(res.status, await res.json()); // 200: { ok, symbol, usd, tokens, limits, fill }`;

const money = (v: number) => `$${v.toLocaleString("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
const ordinal = (n: number) => ["1st", "2nd", "3rd"][n - 1] ?? `${n}th`;

function Leaderboard({ board, final }: { board: Board; final: boolean }) {
  return (
    <>
      <p className="mt-2 max-w-2xl text-sm text-muted">
        {final
          ? "The week is over. These are the values at its end, before the review; the final ranking applies the fair-play rules below."
          : "Live values: cash plus open positions at the price they would sell for now. Updated every few minutes."}
      </p>
      {board.rows.length === 0 ? (
        <p className="mt-3 text-sm text-muted">No holder entered this Arena.</p>
      ) : (
        <BoardTable rows={board.rows} ranked />
      )}
      {board.house.length > 0 && (
        <>
          <h3 className="mt-6 text-sm font-medium">House desks to beat</h3>
          <p className="mt-1 text-xs text-muted">Autonomo&apos;s own desks, one per style, under the same rules. They never take a prize.</p>
          <BoardTable rows={board.house} ranked={false} />
        </>
      )}
      {board.delayed.length > 0 && (
        <>
          <h3 className="mt-6 text-sm font-medium">Trades, {ARENA.delayHours} hours later</h3>
          <div className="mt-2 overflow-x-auto rounded-lg border border-line">
            <table className="w-full text-xs">
              <tbody className="divide-y divide-line">
                {board.delayed.map((t, i) => (
                  <tr key={i}>
                    <td className="px-3 py-2 font-mono whitespace-nowrap text-muted">{t.at.slice(5, 16).replace("T", " ")} UTC</td>
                    <td className="px-3 py-2 font-mono">{t.wallet.startsWith("house-") ? styleName(t.wallet.slice(6) as StyleId) + " (house)" : short(t.wallet)}</td>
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

function BoardTable({ rows, ranked }: { rows: BoardRow[]; ranked: boolean }) {
  return (
    <div className="mt-3 overflow-x-auto rounded-lg border border-line">
      <table className="w-full text-sm">
        <thead className="bg-surface text-left text-xs text-muted">
          <tr>
            {ranked && <th className="px-3 py-2 font-normal">#</th>}
            <th className="px-3 py-2 font-normal">Desk</th>
            <th className="px-3 py-2 text-right font-normal">Value</th>
            <th className="px-3 py-2 text-right font-normal">Change</th>
            <th className="px-3 py-2 text-right font-normal">Trades</th>
            <th className="px-3 py-2 text-right font-normal">Tokens</th>
            <th className="px-3 py-2 text-right font-normal">Exposure</th>
            {ranked && <th className="px-3 py-2 font-normal">Prize</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((r, i) => (
            <tr key={r.wallet}>
              {ranked && <td className="px-3 py-2 font-mono text-muted">{i + 1}</td>}
              <td className="px-3 py-2">
                <span className="font-mono text-xs">{r.wallet.startsWith("house-") ? "House" : short(r.wallet)}</span>
                <span className="block text-xs text-muted">{styleName(r.style)}</span>
              </td>
              <td className="px-3 py-2 text-right font-mono">{money(r.valueUsd)}</td>
              <td className={`px-3 py-2 text-right font-mono ${r.changePercent < 0 ? "text-warn" : ""}`}>{signed(r.changePercent)}</td>
              <td className="px-3 py-2 text-right font-mono">{r.trades}</td>
              <td className="px-3 py-2 text-right font-mono">{r.tokens}</td>
              <td className="px-3 py-2 text-right font-mono">{r.exposurePercent === null ? "—" : `${r.exposurePercent}%`}</td>
              {ranked && (
                <td className="px-3 py-2 text-xs" title={r.blocks.join(" ")}>
                  {r.prizeRank ? <span className="font-medium">In line for {ordinal(r.prizeRank)}</span> : <span className="text-muted">{r.blocks[0] ?? "—"}</span>}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Fact({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-line p-3">
      <dt className="text-xs text-muted">{name}</dt>
      <dd className="mt-1">{children}</dd>
    </div>
  );
}
