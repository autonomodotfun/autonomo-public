import type { Metadata } from "next";
import type { ReactNode } from "react";
import { formatUnits } from "viem";
import { CopyButton } from "@/components/copy-button";
import { Fold, PageHead, SectionHead } from "@/components/page-head";
import { PageLink } from "@/components/page-link";
import { Term } from "@/components/term";
import { DIARY, FEE_USES, ONGOING, automaticBuybacks, type DiaryLine } from "@/data/fee-diary";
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
  sumTokens,
} from "@/data/token-facts";
import { PAYOUTS, prizeTokens } from "@/lib/arena/arena";
import { TOKEN } from "@/lib/constants";
import { AUTONOMO_DISCOUNT } from "@/lib/gateway/gateway-rules";
import { BURN_BPS, BURN_DEAD, burnEnabled, getBurns, getBuybacks, type BurnReceipt } from "@/lib/payments/burn";
import { holderMinUsd, holderPriceEnabled } from "@/lib/payments/holder-rules";
import { retrySoon } from "@/lib/prerender";
import { QUOTA_TIERS, quotaEnabled } from "@/lib/quota/quota-rules";
import { REWARDS } from "@/lib/rewards/rewards-rules";
import { REWARDS_VESTING, integratorUsd, passUsd, rewardsEnabled } from "@/lib/rewards/rewards";
import { tokenLiveOrNull, type TokenHolder } from "@/lib/token/token-live";
import { bondEnabled, bondUsd } from "@/lib/trust/bond";
import { verifiedAmount, verifiedEnabled } from "@/lib/trust/verified";
import { FeeDiary } from "./fee-diary";

export const metadata: Metadata = {
  title: "Token",
  description: `What the 2% creator tax on ${TOKEN.symbol} pays for, by date, what the token does on Autonomo, and the team's wallets, with links to the chain.`,
};

const ex = (kind: "address" | "tx", id: string) => `${TOKEN.explorer}/${kind}/${id}`;
const short = (s: string) => `${s.slice(0, 6)}…${s.slice(-4)}`;
const whole = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });
const two = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const share = (part: number, of: number) => {
  const pct = (part / of) * 100;
  return pct > 0 && pct < 0.01 ? "under 0.01%" : `${pct.toFixed(2)}%`;
};
const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { timeZone: "UTC", hour: "2-digit", minute: "2-digit", hour12: false });
const atomicTokens = (a: string) => Number(formatUnits(BigInt(a), TOKEN.decimals));

/** The diary's lines under the name of their month, newest first, then the lines without a day. */
function byMonth(automatic: number) {
  const months: { name: string; lines: DiaryLine[] }[] = [];
  for (const line of DIARY) {
    const name = new Date(`${line.day}T12:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", year: "numeric" });
    if (months.at(-1)?.name !== name) months.push({ name, lines: [] });
    months.at(-1)!.lines.push(line);
  }
  return [...months, { name: "Ongoing", lines: automatic > 0 ? [automaticBuybacks(automatic), ...ONGOING] : ONGOING }];
}

type Use = { title: string; big: string; text: string; href: string };

export default async function TokenPage() {
  const [live, buybacks, burns] = await Promise.all([
    tokenLiveOrNull(),
    burnEnabled() ? getBuybacks().catch(() => null) : Promise.resolve([]),
    burnEnabled() ? getBurns().catch(() => null) : Promise.resolve(null),
  ]);
  if (!live || !buybacks || (burnEnabled() && !burns)) await retrySoon();

  // The supply is only missing when the chain can't be read; the shares of it below still need a number.
  const supply = live ? Number(live.supply) : 1_000_000_000;
  const holds = (who: TokenHolder) => (live ? Number(live.holders[who]) : null);
  const burnedAll = live ? Number(live.burned) : null;
  const creatorBurned = sumTokens(CREATOR_BURNS);
  const callsBurned = burns ? burns.totals.reduce((a, t) => a + atomicTokens(t.burned), 0) : null;
  const callsCount = burns ? burns.totals.reduce((a, t) => a + t.count, 0) : 0;
  const [many, few] = [QUOTA_TIERS[0], QUOTA_TIERS[QUOTA_TIERS.length - 1]];

  // Every use the token has today, in one line each: the page it links to has the rules. Each one only shows while its
  // feature is switched on.
  const uses: Use[] = [
    { title: "Pay for APIs", big: `${AUTONOMO_DISCOUNT * 100}% off`, text: `Every official API costs less when an agent pays in ${TOKEN.symbol}.`, href: "/docs/official-apis" },
    ...(holderPriceEnabled()
      ? [{ title: "Holder price", big: "Half price", text: `Hold $${holderMinUsd()} of it on average for a day, and official APIs cost half the next day.`, href: "/docs/token#holder-price" }]
      : []),
    ...(quotaEnabled()
      ? [
          {
            title: "Holder calls",
            big: `${few.calls} or ${many.calls} a day`,
            text: `Hold ${whole(few.minTokens / 1_000_000)} million or ${whole(many.minTokens / 1_000_000)} million, and the project pays for that many of your agents' official API calls.`,
            href: "/quota",
          },
        ]
      : []),
    ...(burnEnabled() ? [{ title: "Burned on every paid call", big: `${BURN_BPS / 100}%`, text: "When a call is paid in dollars, the tokens are bought on the market first.", href: "/burn" }] : []),
    ...(verifiedEnabled() ? [{ title: "Verified badge", big: verifiedAmount(), text: "For API creators who hold it in the wallet their APIs pay.", href: "/docs/token#verified" }] : []),
    ...(bondEnabled() ? [{ title: "Bonded badge", big: `$${bondUsd()} locked`, text: "If a bonded API takes payments and doesn't deliver, part of the bond is slashed.", href: "/bond" }] : []),
    ...(rewardsEnabled()
      ? [
          { title: "Monthly rewards", big: "1% of supply", text: "For API creators, integrators and agents, until May 30, 2027.", href: "/rewards" },
          { title: "Agent Pass cashback", big: `${REWARDS.cashbackRate * 100}% back`, text: `Hold $${passUsd()} of it and get part of what you spent on official APIs back each month.`, href: "/rewards" },
          { title: "Ref code rewards", big: `Up to ${REWARDS.integratorRateOfficial * 100}%`, text: `Hold $${integratorUsd()} of it and earn on the paid calls you bring.`, href: "/rewards#ref-codes" },
        ]
      : []),
    { title: "Our own agents spend it", big: "Playground", text: "The Playground and the Telegram bot pay for their API calls in it, like any other agent.", href: "/playground" },
  ];

  const wallets: { who: TokenHolder; name: string; address: string; about: ReactNode }[] = [
    {
      who: "creator",
      name: "Creator wallet",
      address: TOKEN_WALLETS.creator,
      about: "Launched the token and receives the 2%. Made the first eight burns and the second buyback.",
    },
    {
      who: "devBudget",
      name: "Dev budget wallet",
      address: TOKEN_WALLETS.devBudget,
      about: "Pays for the project, filled from the 2%. Paid for both audits and made the first buyback.",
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
        title="What the 2% paid for"
        link={{ href: "#uses", label: "What the token does" }}
        aside={
          <div className="rounded-lg border border-line bg-surface p-4">
            <p className="text-sm text-muted">Official contract address, on {TOKEN.chainName}</p>
            <div className="mt-2 flex items-center gap-3">
              <code className="min-w-0 flex-1 overflow-x-auto font-mono text-sm whitespace-nowrap select-all">{TOKEN.address}</code>
              <CopyButton text={TOKEN.address} label={`Copy ${TOKEN.symbol} contract address`} className="btn-brand shrink-0 px-3 py-1.5 text-xs" />
            </div>
            <p className="mt-3 text-sm text-muted">Only trust the address shown on autonomo.fun. Copies posted elsewhere can be fake.</p>
          </div>
        }
      >
        Every buy and sell of <Term t="token">{TOKEN.symbol}</Term> pays a 2% creator tax. It keeps Autonomo running, and mainly goes to these six things.
      </PageHead>

      <FeeDiary uses={FEE_USES} months={byMonth(buybacks?.length ?? 0)} />

      <section id="uses" className="mt-20 scroll-mt-24 sm:mt-28">
        <SectionHead title="What the token does">{uses.length} uses, all live today. Each one opens its own rules.</SectionHead>
        <ul className="reveal mt-8 grid gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-2">
          {uses.map((u) => (
            <li key={u.title} className="min-w-0 sm:last:odd:col-span-2">
              <PageLink href={u.href} className="group block h-full bg-surface p-4 hover:bg-bg sm:p-6">
                <span className="flex items-baseline justify-between gap-4">
                  <span className="font-semibold underline-offset-4 group-hover:underline sm:text-[17px]">{u.title}</span>
                  <span className="shrink-0 font-medium text-accent">{u.big}</span>
                </span>
                <span className="mt-1.5 block text-[15px] leading-relaxed text-muted">{u.text}</span>
              </PageLink>
            </li>
          ))}
        </ul>
      </section>

      <section id="burned" className="mt-20 scroll-mt-24 sm:mt-28">
        <SectionHead title="Burned for good" link={burnEnabled() ? { href: "/burn", label: "See every burn" } : undefined}>
          The 2% doesn&apos;t pay for burns, so they are counted apart.
        </SectionHead>
        <div className="reveal mt-8 grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-center lg:gap-16">
          <div>
            <p className="heading text-[2.75rem] leading-none tracking-[-0.035em] sm:text-7xl">{burnedAll === null ? "—" : whole(burnedAll)}</p>
            <p className="mt-4 text-muted">
              {TOKEN.symbol}
              {burnedAll !== null && `, ${share(burnedAll, supply)} of the supply`}
            </p>
          </div>
          <dl className="divide-y divide-line border-y border-line">
            <Burned label="By the creator wallet" value={whole(creatorBurned)} note={`From its own launch buy, in ${CREATOR_BURNS.length} burns`} />
            {burnEnabled() && (
              <Burned label="By paid API calls" value={callsBurned === null ? "—" : whole(callsBurned)} note={burns ? `In ${whole(callsCount)} burns since November 5` : "The burns couldn't be read just now"} />
            )}
          </dl>
        </div>
      </section>

      <section id="wallets" className="mt-20 scroll-mt-24 sm:mt-28">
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

      <section id="transactions" className="mt-8 scroll-mt-24">
        <Fold title="The transactions behind this page, as a list">
          <div className="overflow-x-auto">
            <table className="w-full text-sm whitespace-nowrap">
              <thead className="text-left text-muted">
                <tr>
                  <th className="px-5 py-2 font-medium">Date (UTC)</th>
                  <th className="px-5 py-2 font-medium">What</th>
                  <th className="px-5 py-2 font-medium">{TOKEN.symbol}</th>
                  <th className="px-5 py-2 font-medium">Transaction</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line border-t border-line">
                {allRows(buybacks ?? []).map((r) => (
                  <tr key={r.tx + r.what} id={r.id} className="scroll-mt-28 target:bg-accent-soft">
                    <td className="px-5 py-2 text-muted">
                      {day(r.at)}, {time(r.at)}
                    </td>
                    <td className="px-5 py-2">{r.what}</td>
                    <td className="px-5 py-2">{two(r.tokens)}</td>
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
        <p className="mt-6 text-sm text-muted">Nothing here is financial advice.</p>
      </section>
    </div>
  );
}

/** The transactions behind the page, newest first. The burns of token payments are on /burn. */
function allRows(buybacks: BurnReceipt[]) {
  // An id is a place the page links to: a browser opens the closed list to show it.
  const rows: { at: string; what: string; tokens: number; tx: string; id?: string }[] = [
    ...buybacks.map((b) => ({ at: b.burnedAt, what: "Automatic buyback and burn", tokens: atomicTokens(b.burned), tx: b.tx })),
    ...TEAM_BUYBACKS.flatMap((b) =>
      b.buys.map((m) => ({ at: m.at, what: `Team buyback (${b.wallet === "creator" ? "creator wallet" : "dev budget wallet"})`, tokens: m.tokens, tx: m.tx })),
    ),
    ...DEV_TO_VESTING.map((m) => ({ at: m.at, what: "Sent to the rewards vesting contract", tokens: m.tokens, tx: m.tx })),
    ...CREATOR_TO_PRIZES.map((m) => ({ at: m.at, what: "Sent to the Agent Arena prize wallet", tokens: m.tokens, tx: m.tx })),
    ...PAYOUTS.map((p) => ({ at: p.at.toISOString(), what: "Paid to the Agent Arena winner", tokens: prizeTokens(p.rank), tx: p.tx })),
    ...CREATOR_BURNS.map((m, i) => ({ id: i === CREATOR_BURNS.length - 1 ? "creator-burns" : undefined, at: m.at, what: "Burned by the creator wallet", tokens: m.tokens, tx: m.tx })),
    ...FOMO_BUYS.map((m) => ({ at: m.at, what: "Bought by the fomo team account", tokens: m.tokens, tx: m.tx })),
    { at: LAUNCH_BUY.at, what: "Launch buy (creator wallet)", tokens: LAUNCH_BUY.tokens, tx: LAUNCH_BUY.tx },
  ];
  return rows.sort((a, b) => (a.at < b.at ? 1 : -1));
}

function Burned({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-6 gap-y-1 py-5">
      <dt className="font-semibold">{label}</dt>
      <dd className="heading text-2xl">{value}</dd>
      <dd className="col-span-2 text-[15px] text-muted">{note}</dd>
    </div>
  );
}
