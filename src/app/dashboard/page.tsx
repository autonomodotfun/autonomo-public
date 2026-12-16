import type { Metadata } from "next";
import { formatUnits } from "viem";
import Link from "next/link";
import { BondedBadge } from "@/components/bonded";
import { PageHead, SectionHead } from "@/components/page-head";
import { Receipt } from "@/components/receipt";
import { VerifiedBadge } from "@/components/verified";
import { TOKEN } from "@/lib/constants";
import { bondEnabled, readWalletBonds } from "@/lib/trust/bond";
import { carriedSlashesOf, earlierPayeesOf } from "@/lib/trust/bond-carry";
import { verifiedStatus } from "@/lib/trust/verified";
import { addUp, apiLight, lastDays, nextStep, type Light } from "@/lib/gateway/earnings";
import { listOwnerGateways, ownerEarnings, payeeOf } from "@/lib/gateway/gateway";
import { afterBurn, fmtAutonomo, fmtRail, shortAddr, txUrl } from "@/lib/gateway/gateway-format";
import { burnPercent } from "@/lib/payments/burn";
import { platform } from "@/lib/payments/payments";
import { privyEnabled } from "@/lib/auth/privy";
import { currentOwner } from "@/lib/auth/session";
import { rewardsEnabled } from "@/lib/rewards/rewards";
import { getDb } from "@/db";
import { OFFICIAL_OWNER } from "@/lib/directory/track-record";
import { dayName, dayOf } from "@/lib/payments/holder-rules";
import { quotaEnabled } from "@/lib/quota/quota-rules";
import { quotaSummary } from "@/lib/quota/quota-store";
import { Badge } from "./badge";
import { BondPanel } from "./bond-panel";
import { SignOut } from "./connect-wallet";
import { EarningsChart, money } from "./earnings-chart";
import { ResumeLaunch } from "./launch-draft";
import { PayoutWallet } from "./payout-wallet";
import { PrivySignOut } from "./privy";
import { RefCodePanel } from "./ref-code";
import { SignedOut } from "./signed-out";

// A signed-in creator's dashboard opens with what their APIs earned: today, this week and all time, each of the last
// 30 days, the one next step worth taking, a light per API and the latest paid calls as receipts. Where they get
// paid, the bond and the ref code follow.

export const metadata: Metadata = { title: "Dashboard", robots: { index: false } };

const when = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" });
const LIGHT_DOT: Record<Light["tone"], string> = {
  green: "bg-green-600 dark:bg-green-400",
  orange: "bg-orange-500 dark:bg-orange-400",
  red: "bg-red-600 dark:bg-red-400",
  grey: "bg-faint",
};
const LIGHT_ORDER: Record<Light["tone"], number> = { red: 0, green: 1, orange: 2, grey: 3 };
const tokens = (atomic: string) => fmtAutonomo(atomic).replace(" AUTONOMO", ` ${TOKEN.symbol}`);
/** Totals in dollars, written as money() writes them: $4.01, $0.30, $0.0095. */
const dollars = (atomic: string) => money(Number(formatUnits(BigInt(atomic), 6)));
const speed = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ refCode?: string; refNote?: string }>;
}) {
  const owner = await currentOwner();
  const params = await searchParams;

  if (!owner) return <SignedOut />;

  const [rows, earnings] = await Promise.all([listOwnerGateways(owner), ownerEarnings(owner)]);
  const holders = [...new Set(rows.map((r) => payeeOf(r.gateway)))];
  const verified = new Map(await Promise.all(holders.map(async (h) => [h, (await verifiedStatus(h)).verified] as const)));
  // A failed read only hides the badges here; the bond panel below says so itself.
  const bonds = await readWalletBonds(holders).catch((e) => (console.error("bond read failed", e), {} as Awaited<ReturnType<typeof readWalletBonds>>));
  // A slash follows the API (src/lib/trust/bond-carry.ts): one carried from an earlier wallet hides the badge here as
  // it does in public, and a bond left on an earlier wallet stays in view below until it is taken out.
  const paidAt = rows.map((r) => ({ slug: r.gateway.slug, holder: payeeOf(r.gateway) }));
  type BondHistory = [Awaited<ReturnType<typeof carriedSlashesOf>>, Awaited<ReturnType<typeof earlierPayeesOf>>];
  const [carriedHidden, earlier]: BondHistory = bondEnabled()
    ? await Promise.all([carriedSlashesOf(paidAt, Math.floor(Date.now() / 1000)), earlierPayeesOf(paidAt)]).catch((e): BondHistory => (console.error("bond history read failed", e), [{}, {}]))
    : [{}, {}];
  const earlierWallets = [...new Set(Object.values(earlier).flat().map((e) => e.wallet))];
  // The holder quota's calls, for the official APIs' owner only, and never added to the paid calls above.
  const quota =
    owner === OFFICIAL_OWNER && quotaEnabled()
      ? await quotaSummary(await getDb(), dayName(dayOf(Date.now() / 1000))).catch((e) => (console.error("quota summary failed", e), null))
      : null;

  const now = Date.now();
  const burn = burnPercent();
  const days = lastDays(earnings.daily, now);
  const periods = [
    { label: "Today", note: "Since 00:00 UTC", ...addUp(days.slice(-1)) },
    { label: "Last 7 days", note: "Today and the 6 days before", ...addUp(days.slice(-7)) },
    { label: "All time", note: "Since your first paid call", ...earnings.allTime },
  ];
  const apis = rows.map(({ gateway: g, last30 }) => {
    const week = earnings.apis.get(g.id);
    const light = apiLight({ status: g.status, paid: week?.paid ?? 0, attempts: week?.attempts ?? 0, failed: week?.failed ?? 0, lastPaidAt: week?.lastPaidAt ?? null }, now);
    return { g, last30, light, everPaid: Boolean(week?.lastPaidAt) };
  });
  // Failing first, then the ones earning (busiest first), then the quiet ones, then the paused.
  apis.sort((a, b) => LIGHT_ORDER[a.light.tone] - LIGHT_ORDER[b.light.tone] || (b.last30?.settled ?? 0) - (a.last30?.settled ?? 0));
  const payee = rows.length ? payeeOf(rows[0].gateway) : null;
  const step = nextStep(
    apis.map(({ g, light, everPaid }) => ({ slug: g.slug, name: g.name, listing: g.listing, light, everPaid })),
    { on: bondEnabled(), bonded: Boolean(payee && bonds[payee.toLowerCase()]?.bonded) },
  );
  const signedIn = (
    <p className="font-mono text-xs text-muted">
      Signed in as {shortAddr(owner)} · {privyEnabled() ? <PrivySignOut /> : <SignOut />}
    </p>
  );

  return (
    <div className="mx-auto max-w-6xl px-4 sm:px-6">
      <ResumeLaunch />
      {rows.length === 0 ? (
        <PageHead label="Your dashboard" title="List your first API" action={{ href: "/dashboard/new", label: "List your API" }} link={{ href: "/dashboard/bulk", label: "Launch several at once" }} below={signedIn}>
          Paste the address of an API you run and set a price. Agents then pay your wallet for each call.
        </PageHead>
      ) : (
        <PageHead label="Your dashboard" title="What your APIs earned" action={{ href: "/dashboard/new", label: "List your API" }} link={{ href: "/dashboard/bulk", label: "Launch several at once" }} below={signedIn}>
          {burn ? `Your share after the ${burn}% burn, ` : "What agents paid you, "}in dollars and {TOKEN.symbol}. Days run on UTC.
        </PageHead>
      )}

      {!platform.robinhood && (
        <p className="mb-8 rounded-lg border border-dashed border-line px-4 py-3 text-sm text-muted">
          Payments aren&apos;t switched on for this deployment yet, so gateways answer <code>503</code> until they are.
          You can still set everything up now.
        </p>
      )}

      {rows.length > 0 && (
        <>
          <ul aria-label="Earnings" className="reveal grid gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-3">
            {periods.map((p) => {
              const usd = BigInt(p.usd) > 0n || BigInt(p.tokens) === 0n;
              return (
                <li key={p.label} className="bg-bg px-5 py-6 sm:px-6">
                  <p className="font-mono text-xs tracking-wide text-faint uppercase">{p.label}</p>
                  <p className="heading mt-3 text-4xl leading-none break-words sm:text-5xl">{usd ? dollars(p.usd) : tokens(p.tokens)}</p>
                  {usd && BigInt(p.tokens) > 0n && <p className="mt-2 font-mono text-sm">+ {tokens(p.tokens)}</p>}
                  <p className="mt-3 text-sm text-muted">
                    {p.paid.toLocaleString("en")} paid {p.paid === 1 ? "call" : "calls"} · <span className="text-faint">{p.note}</span>
                  </p>
                </li>
              );
            })}
          </ul>
          {burn && (
            <p className="mt-3 text-xs text-faint">New payments reach your wallet through your splitter contract, usually within a day.</p>
          )}
          {quota && (
            <section aria-label="Holder quota" className="reveal mt-5 rounded-lg border border-line p-5 sm:p-6">
              <p className="font-mono text-xs tracking-wide text-faint uppercase">Holder quota · paid by the project</p>
              <p className="mt-2 text-sm text-muted">
                Calls holders made without paying, which the project pays for once a day. Not part of the paid calls above.
              </p>
              <dl className="mt-4 grid gap-4 font-mono text-sm sm:grid-cols-4">
                <div>
                  <dt className="text-xs text-faint">Today</dt>
                  <dd className="mt-1">{quota.todayCalls.toLocaleString("en")} calls</dd>
                </div>
                <div>
                  <dt className="text-xs text-faint">Last 30 days</dt>
                  <dd className="mt-1">
                    {quota.calls30.toLocaleString("en")} calls · {quota.holders30.toLocaleString("en")} {quota.holders30 === 1 ? "holder" : "holders"}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-faint">Worth, at holder prices</dt>
                  <dd className="mt-1">${formatUnits(quota.value30, 6)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-faint">Paid by the project</dt>
                  <dd className="mt-1">
                    ${formatUnits(quota.paid30, 6)}
                    {quota.open > 0 && <span className="text-faint"> · {quota.open} API-days open</span>}
                  </dd>
                </div>
              </dl>
            </section>
          )}

          <div className="mt-8 grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
            <section className="reveal min-w-0 rounded-lg border border-line bg-surface p-5 sm:p-6">
              <h2 className="heading text-xl">The last 30 days</h2>
              <p className="mt-1.5 text-sm text-muted">Each bar is a day. Point at one for what it brought in.</p>
              <EarningsChart days={days} />
            </section>
            <section aria-label="Your next step" className="reveal rounded-lg border-2 border-brand p-5 sm:p-6">
              <p className="font-mono text-xs tracking-wide text-accent uppercase">Your next step</p>
              <h2 className="heading mt-3 text-2xl leading-tight">{step.title}</h2>
              <p className="mt-2 text-[15px] leading-relaxed text-muted">{step.body}</p>
              <Link href={step.href} className="btn-brand mt-5 inline-flex h-10 items-center px-4 text-sm">
                {step.label}
              </Link>
            </section>
          </div>

          <section className="mt-16 sm:mt-20">
            <SectionHead title="Your APIs" link={{ href: "/dashboard/new", label: "List another" }}>
              A light for each: green earns, orange waits for calls, red fails, grey is paused. Numbers cover the last 30 days.
            </SectionHead>
            <ul className="reveal mt-6 divide-y divide-line overflow-hidden rounded-lg border border-line">
              {apis.map(({ g, last30, light }) => (
                <li key={g.id}>
                  <Link href={`/dashboard/${g.slug}`} className="grid gap-x-6 gap-y-3 p-4 hover:bg-surface sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:p-5">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{g.name}</span>
                        {verified.get(payeeOf(g)) && <VerifiedBadge />}
                        {bonds[payeeOf(g).toLowerCase()]?.bonded && !carriedHidden[g.slug]?.hiddenUntil && <BondedBadge />}
                        {g.listing !== "unlisted" && <Badge tone={g.listing === "listed" ? "ok" : g.listing === "rejected" ? "warn" : "muted"}>{g.listing === "listed" ? "in the directory" : g.listing}</Badge>}
                      </div>
                      <p className="mt-1.5 flex items-start gap-2 text-sm">
                        <span aria-hidden className={`mt-1.5 size-2 shrink-0 rounded-full ${LIGHT_DOT[light.tone]}`} />
                        <span>
                          <b className="font-medium">{light.label}.</b> <span className="text-muted">{light.note}</span>
                        </span>
                      </p>
                    </div>
                    <dl className="grid grid-cols-3 gap-4 text-right max-sm:text-left sm:w-80">
                      <Stat label="Paid calls" value={(last30?.settled ?? 0).toLocaleString("en")} />
                      <Stat label="Dollars" value={dollars((BigInt(last30?.usdg ?? "0") + BigInt(last30?.usdcBase ?? "0")).toString())} />
                      <Stat label={TOKEN.symbol} value={fmtAutonomo(last30?.autonomo).replace(" AUTONOMO", "")} />
                    </dl>
                  </Link>
                </li>
              ))}
            </ul>
          </section>

          {earnings.latest.length > 0 && (
            <section className="mt-16 sm:mt-20">
              <SectionHead title="Latest paid calls">What you earned from each, after the burn. Every one is a payment anyone can open on chain.</SectionHead>
              <div className="reveal -mx-4 mt-8 grid snap-x snap-mandatory auto-cols-[82%] grid-flow-col gap-5 overflow-x-auto px-4 pt-1 pb-5 sm:mx-0 sm:auto-cols-auto sm:grid-flow-row sm:grid-cols-2 sm:overflow-visible sm:px-0 lg:grid-cols-4">
                {earnings.latest.map(({ call: c, name }) => (
                  <Receipt
                    key={c.id}
                    className="snap-start"
                    kind="Paid call"
                    date={`${when.format(c.createdAt)} UTC`}
                    amount={fmtRail(c.rail, afterBurn(c.amount, c.burnBps))}
                    note={["For", name]}
                    lines={[
                      ["From", shortAddr(c.payer)],
                      ["Answered in", speed(c.latencyMs)],
                      ["Paid on", c.rail === "usdc_base" ? "Base" : TOKEN.chainName],
                    ]}
                    foot={c.tx ? { id: shortAddr(c.tx), href: txUrl(c.rail, c.tx), label: "Open on chain" } : undefined}
                  />
                ))}
              </div>
            </section>
          )}
        </>
      )}

      {payee && <PayoutWallet owner={owner} payee={payee} />}

      {payee && <BondPanel owner={owner} payee={payee} />}

      {earlierWallets.map((wallet) => (
        <BondPanel key={wallet} owner={owner} payee={wallet} earlier />
      ))}

      {/* For every signed-in wallet: an integrator brings calls without having an API of its own. */}
      {rewardsEnabled() && <RefCodePanel owner={owner} draft={params.refCode} note={params.refNote} />}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col-reverse">
      <dt className="mt-0.5 text-xs text-faint">{label}</dt>
      <dd className="truncate font-mono text-sm">{value}</dd>
    </div>
  );
}
