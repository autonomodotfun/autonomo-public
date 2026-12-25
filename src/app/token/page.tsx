import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { formatUnits } from "viem";
import { CopyButton } from "@/components/copy-button";
import { Fold, PageHead, SectionHead } from "@/components/page-head";
import { PageLink } from "@/components/page-link";
import { Receipt } from "@/components/receipt";
import { Term } from "@/components/term";
import {
  CHECKED_ON,
  CREATOR_BURNS,
  CREATOR_TO_PRIZES,
  DEV_TO_VESTING,
  FOMO_BUYS,
  FOMO_PROFILE,
  LAUNCH_BUY,
  TEAM_BUYBACKS,
  TOKEN_WALLETS,
  sumEth,
  sumTokens,
  type TokenMove,
} from "@/data/token-facts";
import { ARENA, PAYOUTS, prizeTokens } from "@/lib/arena/arena";
import { TOKEN } from "@/lib/constants";
import { AUTONOMO_DISCOUNT } from "@/lib/gateway/gateway-rules";
import { BURN_BPS, BURN_DEAD, burnEnabled, getBuybacks, type BurnReceipt } from "@/lib/payments/burn";
import { HOLDER_SHARE, holderMinUsd, holderPriceEnabled } from "@/lib/payments/holder-rules";
import { retrySoon } from "@/lib/prerender";
import { REWARDS } from "@/lib/rewards/rewards-rules";
import { REWARDS_VESTING, integratorUsd, passUsd, rewardsEnabled } from "@/lib/rewards/rewards";
import { tokenLiveOrNull, type TokenHolder } from "@/lib/token/token-live";
import { bondEnabled, bondUsd } from "@/lib/trust/bond";
import { verifiedAmount, verifiedEnabled } from "@/lib/trust/verified";

export const metadata: Metadata = {
  title: "Token",
  description: `Everything ${TOKEN.symbol} does on Autonomo, and every buyback and burn so far, with a link to the chain for each one.`,
};

const ex = (kind: "address" | "tx", id: string) => `${TOKEN.explorer}/${kind}/${id}`;
const short = (s: string) => `${s.slice(0, 6)}…${s.slice(-4)}`;
const whole = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });
const two = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const eth = (n: number) => `${n.toLocaleString("en-US", { maximumFractionDigits: 6 })} ETH`;
const share = (part: number, of: number) => {
  const pct = (part / of) * 100;
  return pct > 0 && pct < 0.01 ? "under 0.01%" : `${pct.toFixed(2)}%`;
};
const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { timeZone: "UTC", hour: "2-digit", minute: "2-digit", hour12: false });
const atomicTokens = (a: string) => Number(formatUnits(BigInt(a), TOKEN.decimals));
const atomicUsdg = (a: string | null) => Number(formatUnits(BigInt(a || "0"), 6));

type Use = { who: string; title: string; big?: string; text: ReactNode; link: { href: string; label: string } };

export default async function TokenPage() {
  const [live, buybacks] = await Promise.all([tokenLiveOrNull(), burnEnabled() ? getBuybacks().catch(() => null) : Promise.resolve([])]);
  if (!live || !buybacks) await retrySoon();

  // The supply is only missing when the chain can't be read; the shares of it below still need a number.
  const supply = live ? Number(live.supply) : 1_000_000_000;
  const holds = (who: TokenHolder) => (live ? Number(live.holders[who]) : null);
  const burnedAll = live ? Number(live.burned) : null;
  const burn = BURN_BPS / 100;
  const discount = AUTONOMO_DISCOUNT * 100;
  const half = HOLDER_SHARE * 100;
  const arenaPrize = ARENA.prizes.reduce((a, p) => a + p.tokens, 0);

  const autoBurned = (buybacks ?? []).reduce((a, b) => a + atomicTokens(b.burned), 0);
  const autoUsdg = (buybacks ?? []).reduce((a, b) => a + atomicUsdg(b.usdgIn), 0);
  const teamBought = TEAM_BUYBACKS.reduce((a, b) => a + sumTokens(b.buys), 0);
  const teamEth = TEAM_BUYBACKS.reduce((a, b) => a + sumEth(b.buys), 0);
  const creatorBurned = sumTokens(CREATOR_BURNS);

  // Every use the token has today. Each one only shows while its feature is switched on.
  const uses: Use[] = [
    {
      who: "Agents",
      title: "Pay for APIs",
      big: `${discount}% off`,
      text: `Every official Autonomo API takes ${TOKEN.symbol}, at ${discount}% less than its dollar price. Creators can accept it on their own APIs too.`,
      link: { href: "/docs/official-apis", label: "See the APIs" },
    },
    ...(holderPriceEnabled()
      ? [
          {
            who: "Holders",
            title: "Holder price",
            big: "Half price",
            text: `Hold $${holderMinUsd()} of it on average over a UTC day and every official API costs you ${half}% the next day. Pay in ${TOKEN.symbol} as well and you pay ${half * (1 - AUTONOMO_DISCOUNT)}%.`,
            link: { href: "/docs/token#holder-price", label: "How the holder price works" },
          },
        ]
      : []),
    ...(burnEnabled()
      ? [
          {
            who: "Everyone",
            title: "Burned on every paid call",
            big: `${burn}%`,
            text: `${burn}% of every paid call through Autonomo is burned. A payment in ${TOKEN.symbol} is burned as it is; a payment in USDG or in USDC on Base buys ${TOKEN.symbol} back on the market first.`,
            link: { href: "/burn", label: "See every burn" },
          },
        ]
      : []),
    ...(verifiedEnabled()
      ? [
          {
            who: "API creators",
            title: "The Verified badge",
            big: verifiedAmount(),
            text: `Hold about ${verifiedAmount()} of ${TOKEN.symbol} in the wallet your APIs pay and they get a Verified badge. The tokens stay in your wallet.`,
            link: { href: "/docs/token#verified", label: "How Verified works" },
          },
        ]
      : []),
    ...(bondEnabled()
      ? [
          {
            who: "API creators",
            title: "The Bonded badge",
            big: `$${bondUsd()} locked`,
            text: `Lock about $${bondUsd()} of ${TOKEN.symbol} in the bond contract for a Bonded badge, which the Router favours. If your API takes payments and doesn't deliver, part of the bond is slashed: up to half of it refunds the payer, the rest is burned.`,
            link: { href: "/bond", label: "See the bond rules" },
          },
        ]
      : []),
    ...(rewardsEnabled()
      ? [
          {
            who: "Everyone",
            title: "Monthly rewards",
            big: "1% of supply",
            text: `${whole(10_000_999)} tokens are released from December 1, 2026 to May 30, 2027 and handed out each month: ${REWARDS.split.creators}% to API creators, ${REWARDS.split.integrators}% to integrators, ${REWARDS.split.cashback}% as cashback and ${REWARDS.split.burn}% burned.`,
            link: { href: "/rewards", label: "See the rewards" },
          },
          {
            who: "Agents",
            title: "Agent Pass cashback",
            big: `$${passUsd()}`,
            text: `Hold about $${passUsd()} of ${TOKEN.symbol} in the wallet that pays and get ${REWARDS.cashbackRate * 100}% of what you spent on official APIs back each month, in ${TOKEN.symbol}.`,
            link: { href: "/rewards", label: "How cashback works" },
          },
          {
            who: "Integrators",
            title: "Ref code rewards",
            big: `$${integratorUsd()}`,
            text: `Hold about $${integratorUsd()} of ${TOKEN.symbol}, send your ref code with the calls you bring, and earn up to ${REWARDS.integratorRateOfficial * 100}% of what they paid official APIs and ${REWARDS.integratorRateExternal * 100}% of what they paid creators.`,
            link: { href: "/rewards#ref-codes", label: "Get a ref code" },
          },
        ]
      : []),
    {
      who: "Holders",
      title: "The Agent Arena",
      big: `${whole(ARENA.holdingTokens / 1_000_000)}M to enter`,
      text: `Hold ${whole(ARENA.holdingTokens)} ${TOKEN.symbol} to enter the Arena, a week of simulated trading desks, no agent needed. The three best desks share ${whole(arenaPrize)} ${TOKEN.symbol}, ${share(arenaPrize, supply)} of the supply.`,
      link: { href: "/arena", label: "Open the Arena" },
    },
    {
      who: "Everyone",
      title: "Autonomo's own agents spend it",
      text: `The Agent Playground and the Telegram bot pay for their API calls in ${TOKEN.symbol}, like any other agent${burnEnabled() ? `, so their calls burn ${TOKEN.symbol} too` : ""}.`,
      link: { href: "/playground", label: "Open the Playground" },
    },
  ];

  const wallets: { who: TokenHolder; name: string; address: string; about: ReactNode }[] = [
    {
      who: "creator",
      name: "Creator wallet",
      address: TOKEN_WALLETS.creator,
      about: "Launched the token and receives its creator fees. Made the first eight burns and the second buyback.",
    },
    {
      who: "devBudget",
      name: "Dev budget wallet",
      address: TOKEN_WALLETS.devBudget,
      about: "Pays for development, filled from the creator fees. Made the first buyback, for the monthly rewards.",
    },
    {
      who: "vesting",
      name: "Rewards vesting contract",
      address: REWARDS_VESTING,
      about: "Releases its tokens evenly from December 1, 2026 to May 30, 2027, for the monthly rewards.",
    },
    {
      who: "fomo",
      name: "fomo team account",
      address: TOKEN_WALLETS.fomo,
      about: (
        <>
          The wallet behind{" "}
          <a href={FOMO_PROFILE} className="underline hover:text-ink">
            Autonomo&apos;s profile on fomo
          </a>
          . Holds 0.5% of the supply for the verified team tag.
        </>
      ),
    },
    {
      who: "arenaPrizes",
      name: "Agent Arena prize wallet",
      address: TOKEN_WALLETS.arenaPrizes,
      about: (
        <>
          Holds what is left of the{" "}
          <PageLink href="/arena" className="underline hover:text-ink">
            Agent Arena
          </PageLink>
          &apos;s prizes, and does nothing else.
          {PAYOUTS.map((p) => (
            <span key={p.tx}>
              {" "}
              The winner&apos;s {whole(prizeTokens(p.rank))} were paid from it on {day(p.at.toISOString())}, in{" "}
              <a href={ex("tx", p.tx)} className="underline hover:text-ink">
                one transfer
              </a>
              .
            </span>
          ))}
        </>
      ),
    },
  ];

  return (
    <div className="mx-auto max-w-6xl px-4 sm:px-6">
      <PageHead
        label="Token"
        title="What the token does"
        action={{ href: "#uses", label: "See every use" }}
        link={{ href: "#buybacks", label: "Every buyback" }}
        live={
          burnedAll === null
            ? undefined
            : { kicker: "Burned so far", value: whole(burnedAll), note: `${TOKEN.symbol}, ${share(burnedAll, supply)} of the supply, gone for good.` }
        }
      >
        <Term t="token">{TOKEN.symbol}</Term> pays for APIs, earns badges and rewards, enters the Arena, and is bought back and burned as agents pay.
      </PageHead>

      <div className="reveal rounded-lg border border-line bg-surface p-4 sm:p-5">
        <p className="text-sm text-muted">Official contract address, on {TOKEN.chainName}</p>
        <div className="mt-2 flex items-center gap-3">
          <code className="min-w-0 flex-1 overflow-x-auto font-mono text-sm whitespace-nowrap select-all">{TOKEN.address}</code>
          <CopyButton text={TOKEN.address} label={`Copy ${TOKEN.symbol} contract address`} className="btn-brand shrink-0 px-3 py-1.5 text-xs" />
        </div>
        <p className="mt-3 text-sm text-muted">Only trust the address shown on autonomo.fun. Copies posted elsewhere can be fake. Nothing here is financial advice.</p>
      </div>

      <section id="uses" className="mt-20 scroll-mt-24 sm:mt-24">
        <SectionHead title="Everything it does">
          {uses.length} uses, all live today. Each one links to its rules.
        </SectionHead>
        <div className="reveal-each mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {uses.map((u, i) => (
            <article
              key={u.title}
              // A last card alone on its row of three takes the whole row; with one beside it, the rest of the row.
              className={`flex flex-col rounded-lg border border-line bg-surface p-5 sm:p-6 ${
                i === uses.length - 1 ? (uses.length % 3 === 1 ? "lg:col-span-3" : uses.length % 3 === 2 ? "lg:col-span-2" : "") : ""
              }`}
            >
              <p className="font-mono text-[11px] tracking-wide text-accent uppercase">{u.who}</p>
              <h3 className="heading mt-3 text-xl">{u.title}</h3>
              {u.big && <p className="heading mt-3 text-3xl leading-none text-ink">{u.big}</p>}
              <p className="mt-4 max-w-2xl flex-1 text-[15px] leading-relaxed text-muted">{u.text}</p>
              <PageLink href={u.link.href} className="mt-5 text-sm text-muted underline-offset-4 hover:text-ink hover:underline">
                {u.link.label} <span aria-hidden>→</span>
              </PageLink>
            </article>
          ))}
        </div>
      </section>

      <section id="buybacks" className="mt-20 scroll-mt-24 sm:mt-24">
        <SectionHead title="Every buyback">
          Two kinds: the burn contract buys back {TOKEN.symbol} with each paid call&apos;s USDG share and burns it, and the team bought 1% of the supply twice.
        </SectionHead>
        <div className="reveal mt-8 grid gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-3">
          <Tile label="Bought back by the team" value={whole(teamBought)} unit="AUTONOMO" note={`${share(teamBought, supply)} of the supply, for ${eth(teamEth)}, in ${TEAM_BUYBACKS.length} buybacks`} />
          <Tile
            label="Bought back and burned"
            value={buybacks ? two(autoBurned) : "—"}
            unit="AUTONOMO"
            note={buybacks ? `With $${autoUsdg.toFixed(2)} of USDG from paid calls, in ${buybacks.length} automatic ${buybacks.length === 1 ? "buyback" : "buybacks"}` : "The receipts couldn't be read just now"}
          />
          <Tile label="Burned by the creator wallet" value={whole(creatorBurned)} unit="AUTONOMO" note={`${share(creatorBurned, supply)} of the supply, from its launch buy, in ${CREATOR_BURNS.length} burns`} />
        </div>

        <h3 className="heading reveal mt-14 text-xl">The team&apos;s buybacks</h3>
        <div className="mt-6 grid gap-5 lg:grid-cols-2">
          {TEAM_BUYBACKS.map((b) => (
            <article key={b.id} className="reveal rounded-lg border border-line bg-surface p-5 sm:p-6">
              <p className="font-mono text-[11px] tracking-wide text-faint uppercase">{b.when}</p>
              <p className="heading mt-3 text-2xl">
                {two(sumTokens(b.buys))} {TOKEN.symbol}
              </p>
              <p className="mt-1 text-muted">
                for {eth(sumEth(b.buys))}, {share(sumTokens(b.buys), supply)} of the supply, by the{" "}
                <a href={ex("address", TOKEN_WALLETS[b.wallet])} className="underline hover:text-ink">
                  {b.wallet === "creator" ? "creator wallet" : "dev budget wallet"}
                </a>
              </p>
              <p className="mt-4 text-[15px] leading-relaxed text-muted">{b.then}</p>
              <BuyTable buys={b.buys} />
              {b.id === "first-buyback" && (
                <p className="mt-3 text-sm text-muted">
                  Sent to the{" "}
                  <a href={ex("address", REWARDS_VESTING)} className="underline hover:text-ink">
                    vesting contract
                  </a>
                  :{" "}
                  <a href={ex("tx", DEV_TO_VESTING[0].tx)} className="underline hover:text-ink">
                    {whole(DEV_TO_VESTING[0].tokens)} as a test
                  </a>
                  , then{" "}
                  <a href={ex("tx", DEV_TO_VESTING[1].tx)} className="underline hover:text-ink">
                    {whole(DEV_TO_VESTING[1].tokens)}
                  </a>
                  .
                </p>
              )}
              {b.id === "second-buyback" && (
                <p className="mt-3 text-sm text-muted">
                  Sent to the{" "}
                  <a href={ex("address", TOKEN_WALLETS.arenaPrizes)} className="underline hover:text-ink">
                    Agent Arena prize wallet
                  </a>
                  :{" "}
                  <a href={ex("tx", CREATOR_TO_PRIZES[0].tx)} className="underline hover:text-ink">
                    {whole(CREATOR_TO_PRIZES[0].tokens)}
                  </a>
                  .
                </p>
              )}
            </article>
          ))}
        </div>

        <h3 className="heading reveal mt-14 text-xl">The automatic buybacks</h3>
        <p className="reveal mt-3 max-w-2xl text-muted">
          {burn}% of each payment in USDG, and the same share of USDC payments on Base, goes to the{" "}
          <Link href="/burn" className="underline hover:text-ink">
            buyback contract
          </Link>
          . Once 0.10 USDG is waiting, it buys {TOKEN.symbol} on the market and sends it straight to the dead address.
        </p>
        {!buybacks ? (
          <p className="reveal mt-6 rounded-lg border border-dashed border-line px-4 py-3 text-muted">The buyback receipts couldn&apos;t be read just now. Try again in a minute.</p>
        ) : buybacks.length === 0 ? (
          <p className="reveal mt-6 rounded-lg border border-dashed border-line px-4 py-3 text-muted">No buyback yet: the first runs once 0.10 USDG is waiting.</p>
        ) : (
          <div className="reveal -mx-4 mt-8 grid snap-x snap-mandatory auto-cols-[82%] grid-flow-col gap-5 overflow-x-auto px-4 pt-1 pb-5 sm:mx-0 sm:auto-cols-auto sm:grid-flow-row sm:grid-cols-2 sm:overflow-visible sm:px-0 lg:grid-cols-3">
            {buybacks.map((b: BurnReceipt) => (
              <Receipt
                key={`${b.tx}-${b.logIndex}`}
                className="snap-start"
                kind="Buyback and burn"
                date={day(b.burnedAt)}
                amount={`${two(atomicTokens(b.burned))} AUTONOMO`}
                note={["Bought, then burned", "for good"]}
                lines={[
                  ["USDG spent", `$${atomicUsdg(b.usdgIn).toFixed(4)}`],
                  ["From", "paid calls"],
                  ["Time", `${time(b.burnedAt)} UTC`],
                ]}
                foot={{ id: short(b.tx), href: ex("tx", b.tx), label: "Open on chain" }}
              />
            ))}
          </div>
        )}

        <h3 className="heading reveal mt-14 text-xl">Before the buybacks: the team&apos;s first buys</h3>
        <div className="mt-6 grid gap-5 lg:grid-cols-2">
          <article className="reveal rounded-lg border border-line bg-surface p-5 sm:p-6">
            <p className="font-mono text-[11px] tracking-wide text-faint uppercase">October 28 to 29, 2026</p>
            <p className="heading mt-3 text-2xl">
              {two(LAUNCH_BUY.tokens)} {TOKEN.symbol}
            </p>
            <p className="mt-1 text-muted">
              for {eth(LAUNCH_BUY.eth)}, in{" "}
              <a href={ex("tx", LAUNCH_BUY.tx)} className="underline hover:text-ink">
                the launch transaction
              </a>
            </p>
            <p className="mt-4 text-[15px] leading-relaxed text-muted">
              The creator wallet bought this in the same step that created the token. It burned {two(creatorBurned)} of it in {CREATOR_BURNS.length}{" "}
              burns over the next two days and kept {whole(LAUNCH_BUY.tokens - creatorBurned)}.
            </p>
            <MoveTable moves={CREATOR_BURNS} label="Burned" />
          </article>
          <article className="reveal rounded-lg border border-line bg-surface p-5 sm:p-6">
            <p className="font-mono text-[11px] tracking-wide text-faint uppercase">October 29 to 30, 2026</p>
            <p className="heading mt-3 text-2xl">
              {two(sumTokens(FOMO_BUYS))} {TOKEN.symbol}
            </p>
            <p className="mt-1 text-muted">
              {share(sumTokens(FOMO_BUYS), supply)} of the supply, in {FOMO_BUYS.length} buys through the fomo app
            </p>
            <p className="mt-4 text-[15px] leading-relaxed text-muted">
              Bought by the{" "}
              <a href={ex("address", TOKEN_WALLETS.fomo)} className="underline hover:text-ink">
                fomo team account
              </a>{" "}
              for the verified team tag on fomo. Nothing has been sent out of it since.
            </p>
            <MoveTable moves={FOMO_BUYS} label="Bought" />
          </article>
        </div>
      </section>

      <section id="wallets" className="mt-20 scroll-mt-24 sm:mt-24">
        <SectionHead title="The team's wallets">What each one holds right now, read from the chain every 5 minutes.</SectionHead>
        <div className="reveal mt-8 divide-y divide-line overflow-hidden rounded-lg border border-line">
          {wallets.map((w) => {
            const n = holds(w.who);
            return (
              <div key={w.who} className="grid gap-x-8 gap-y-2 bg-surface p-5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                <div className="min-w-0">
                  <p className="font-semibold">
                    {w.name}{" "}
                    <a href={ex("address", w.address)} className="ml-1 font-mono text-xs font-normal text-muted underline hover:text-ink">
                      {short(w.address)}
                    </a>
                  </p>
                  <p className="mt-1 text-sm text-muted">{w.about}</p>
                </div>
                <p className="sm:text-right">
                  <span className="heading text-2xl">{n === null ? "—" : whole(n)}</span>{" "}
                  <span className="font-mono text-xs text-muted">AUTONOMO</span>
                  {n !== null && <span className="block text-sm text-muted">{share(n, supply)} of the supply</span>}
                </p>
              </div>
            );
          })}
        </div>
        <p className="mt-3 text-sm text-muted">
          Supply: {live ? whole(supply) : "—"} {TOKEN.symbol}. Burned tokens sit at the{" "}
          <a href={ex("address", BURN_DEAD)} className="underline hover:text-ink">
            dead address
          </a>
          , where nobody can move them. The buys and burns above were checked on the chain on {day(`${CHECKED_ON}T12:00Z`)}.
        </p>
      </section>

      <section className="mt-20 sm:mt-24">
        <Fold title="Every transaction on this page, as a list">
          <div className="overflow-x-auto">
            <table className="w-full text-sm whitespace-nowrap">
              <thead className="text-left text-muted">
                <tr>
                  <th className="px-5 py-2 font-medium">Date (UTC)</th>
                  <th className="px-5 py-2 font-medium">What</th>
                  <th className="px-5 py-2 font-medium">{TOKEN.symbol}</th>
                  <th className="px-5 py-2 font-medium">Cost</th>
                  <th className="px-5 py-2 font-medium">Transaction</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line border-t border-line">
                {allRows(buybacks ?? []).map((r) => (
                  <tr key={r.tx + r.what}>
                    <td className="px-5 py-2 text-muted">
                      {day(r.at)}, {time(r.at)}
                    </td>
                    <td className="px-5 py-2">{r.what}</td>
                    <td className="px-5 py-2">{two(r.tokens)}</td>
                    <td className="px-5 py-2 text-muted">{r.cost ?? "—"}</td>
                    <td className="px-5 py-2">
                      <a href={ex("tx", r.tx)} className="font-mono text-xs underline hover:text-ink">
                        {short(r.tx)}
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Fold>
      </section>
    </div>
  );
}

/** Every transaction the page names, newest first. */
function allRows(buybacks: BurnReceipt[]) {
  const rows: { at: string; what: string; tokens: number; cost?: string; tx: string }[] = [
    ...buybacks.map((b) => ({ at: b.burnedAt, what: "Automatic buyback and burn", tokens: atomicTokens(b.burned), cost: `$${atomicUsdg(b.usdgIn).toFixed(4)} USDG`, tx: b.tx })),
    ...TEAM_BUYBACKS.flatMap((b) =>
      b.buys.map((m) => ({ at: m.at, what: `Team buyback (${b.wallet === "creator" ? "creator wallet" : "dev budget wallet"})`, tokens: m.tokens, cost: eth(m.eth), tx: m.tx })),
    ),
    ...DEV_TO_VESTING.map((m) => ({ at: m.at, what: "Sent to the rewards vesting contract", tokens: m.tokens, tx: m.tx })),
    ...CREATOR_TO_PRIZES.map((m) => ({ at: m.at, what: "Sent to the Agent Arena prize wallet", tokens: m.tokens, tx: m.tx })),
    ...PAYOUTS.map((p) => ({ at: p.at.toISOString(), what: "Paid to the Agent Arena winner", tokens: prizeTokens(p.rank), tx: p.tx })),
    ...CREATOR_BURNS.map((m) => ({ at: m.at, what: "Burned by the creator wallet", tokens: m.tokens, tx: m.tx })),
    ...FOMO_BUYS.map((m) => ({ at: m.at, what: "Bought by the fomo team account", tokens: m.tokens, tx: m.tx })),
    { at: LAUNCH_BUY.at, what: "Launch buy (creator wallet)", tokens: LAUNCH_BUY.tokens, cost: eth(LAUNCH_BUY.eth), tx: LAUNCH_BUY.tx },
  ];
  return rows.sort((a, b) => (a.at < b.at ? 1 : -1));
}

// The small tables in the cards: the time links to the transaction, so three columns fit on a phone.
const th = "pb-2 font-mono text-[11px] font-normal tracking-wide text-faint uppercase";

function BuyTable({ buys }: { buys: { at: string; tokens: number; eth: number; tx: string }[] }) {
  return (
    <table className="mt-5 w-full text-sm whitespace-nowrap">
      <thead>
        <tr>
          <th className={`${th} text-left`}>Time (UTC)</th>
          <th className={`${th} text-right`}>{TOKEN.symbol}</th>
          <th className={`${th} text-right`}>ETH</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-line border-y border-line">
        {buys.map((b) => (
          <tr key={b.tx}>
            <td className="py-2 pr-3">
              <a href={ex("tx", b.tx)} className="underline hover:text-ink" title={`Open ${b.tx}`}>
                {time(b.at)}
              </a>
            </td>
            <td className="py-2 pr-3 text-right">{two(b.tokens)}</td>
            <td className="py-2 text-right text-muted">{b.eth.toLocaleString("en-US", { maximumFractionDigits: 6 })}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function MoveTable({ moves, label }: { moves: TokenMove[]; label: string }) {
  return (
    <table className="mt-5 w-full text-sm whitespace-nowrap">
      <thead>
        <tr>
          <th className={`${th} text-left`}>Date (UTC)</th>
          <th className={`${th} text-right`}>{label}</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-line border-y border-line">
        {moves.map((m) => (
          <tr key={m.tx}>
            <td className="py-2 pr-3">
              <a href={ex("tx", m.tx)} className="underline hover:text-ink" title={`Open ${m.tx}`}>
                {day(m.at).replace(/, \d{4}$/, "")}, {time(m.at)}
              </a>
            </td>
            <td className="py-2 text-right">{two(m.tokens)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Tile({ label, value, unit, note }: { label: string; value: string; unit?: string; note: string }) {
  return (
    <div className="bg-surface p-5 sm:p-6">
      <p className="text-sm text-muted">{label}</p>
      <p className="mt-2 flex flex-wrap items-baseline gap-x-2">
        <span className="heading text-3xl leading-none break-all sm:text-4xl">{value}</span>
        {unit && <span className="font-mono text-xs text-muted">{unit}</span>}
      </p>
      <p className="mt-2 text-sm text-muted">{note}</p>
    </div>
  );
}
