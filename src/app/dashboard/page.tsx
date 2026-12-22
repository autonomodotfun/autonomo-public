import type { Metadata } from "next";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { BondedBadge } from "@/components/bonded";
import { LaunchField } from "@/components/home/launch-field";
import { VerifiedBadge } from "@/components/verified";
import { getDb } from "@/db";
import { privyEnabled } from "@/lib/auth/privy";
import { currentOwner } from "@/lib/auth/session";
import { TOKEN } from "@/lib/constants";
import { OFFICIAL_OWNER } from "@/lib/directory/track-record";
import { addUp, apiLine, byNeed, NO_EARNINGS, type ApiEarnings, type ApiLine, type Sum, type Tone } from "@/lib/gateway/earnings";
import { listOwnerGateways, ownerEarnings, payeeOf } from "@/lib/gateway/gateway";
import { fmtDollars, fmtTokens, shortAddr } from "@/lib/gateway/gateway-format";
import { burnPercent } from "@/lib/payments/burn";
import { platform } from "@/lib/payments/payments";
import { quotaEnabled } from "@/lib/quota/quota-rules";
import { rewardsEnabled } from "@/lib/rewards/rewards";
import { refCodeOf } from "@/lib/rewards/rewards-store";
import { bondEnabled, readWalletBonds } from "@/lib/trust/bond";
import { carriedSlashesOf, earlierPayeesOf, type ApiHolder } from "@/lib/trust/bond-carry";
import { verifiedStatus } from "@/lib/trust/verified";
import { Account, PrivyAccount } from "./account";
import { BondPanel } from "./bond-panel";
import { bondWords } from "./bond-words";
import { HolderQuota } from "./holder-quota";
import { Chevron, Plus } from "./icons";
import { ResumeLaunch } from "./launch-draft";
import { lastPayToRequest, PayoutWallet } from "./payout-wallet";
import { RefCodePanel } from "./ref-code";
import { Settings, type Setting } from "./settings";
import { SignedOut } from "./signed-out";

// A signed-in creator's dashboard is one list: a row per API with its light, its numbers and the one thing worth doing
// about it, and what they all earned in its last row. Under it, what is set once (where they get paid, the
// bond, the ref code) shows how it stands and opens in a window. An API's own page has its payments, its last 14 days
// and its settings. The list needs only the database: what is read from a chain arrives after it, so a slow chain
// never holds it up.

export const metadata: Metadata = { title: "Dashboard", robots: { index: false } };

const COLS = "md:grid-cols-[minmax(0,1fr)_6.5rem_6.5rem_6.5rem_1rem]";
const DOT: Record<Tone, string> = { green: "bg-green-400", orange: "bg-orange-400", red: "bg-red-400", grey: "bg-faint" };

type Api = ApiEarnings & ApiLine & { slug: string; name: string };

export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ refCode?: string; refNote?: string }> }) {
  const owner = await currentOwner();
  if (!owner) return <SignedOut />;

  const params = await searchParams;
  const [gateways, earnings] = await Promise.all([listOwnerGateways(owner), getDb().then((db) => ownerEarnings(db, owner))]);
  const apis = gateways
    .map((g): Api => {
      const earned = earnings.get(g.id) ?? NO_EARNINGS;
      return { slug: g.slug, name: g.name, ...earned, ...apiLine(g, earned) };
    })
    .sort(byNeed);
  const paidAt = gateways.map((g) => ({ slug: g.slug, name: g.name, holder: payeeOf(g) }));
  const burn = burnPercent();
  const Who = privyEnabled() ? PrivyAccount : Account;

  return (
    <div className="mx-auto max-w-6xl px-4 sm:px-6">
      <ResumeLaunch />
      <div className="pt-7 sm:pt-11">
        <Who owner={owner} />
        <header className="mt-9 flex flex-wrap items-center justify-between gap-x-6 gap-y-5 sm:mt-13">
          <h1 className="heading page-title">Your APIs</h1>
          {apis.length > 0 && <ListMore />}
        </header>

        {!platform.robinhood && (
          <p className="mt-8 rounded-xl border border-dashed border-line px-4 py-3 text-sm text-muted md:px-5">
            Payments aren&apos;t switched on for this deployment yet, so gateways answer <code>503</code> until they are.
            You can still set everything up now.
          </p>
        )}

        {apis.length === 0 ? (
          <NoApis burn={burn} />
        ) : (
          <>
            <List apis={apis} />
            <p className="mt-3.5 text-[15px] text-pretty text-muted">
              {burn ? `What you keep after the ${burn}% burn. It usually reaches your wallet within a day.` : "What agents paid you."} Days run on UTC.
            </p>
          </>
        )}

        <Settings items={settings(owner, paidAt, params)} className="mt-10" />

        {owner === OFFICIAL_OWNER && quotaEnabled() && (
          <Suspense>
            <HolderQuota />
          </Suspense>
        )}
      </div>
    </div>
  );
}

/** Listing more. At the top, where a long list can't push it out of sight. */
function ListMore() {
  const button = "inline-flex h-11 grow items-center justify-center px-3 whitespace-nowrap sm:h-10 sm:px-4";
  return (
    <div className="flex w-full flex-wrap gap-2 sm:w-auto">
      <Link href="/dashboard/new" className={`gap-2 rounded-md bg-ink text-[15px] font-medium text-bg hover:bg-paper ${button}`}>
        <Plus /> List another API
      </Link>
      <Link href="/dashboard/bulk" className={`rounded-md border border-line text-[15px] font-medium hover:border-faint ${button}`}>
        <span className="sr-only">List </span>Several at once
      </Link>
    </div>
  );
}

// ---------- the list ----------

function List({ apis }: { apis: Api[] }) {
  // With one API its own row is the total.
  const only = apis.length === 1;
  return (
    <div className="mt-7 border-b border-line sm:mt-9">
      <div aria-hidden className={`hidden gap-4 pb-3 text-[15px] text-muted md:grid ${COLS}`}>
        <span>API</span>
        <span className="text-right">Today</span>
        <span className="text-right">7 days</span>
        <span className="text-right">All time</span>
      </div>
      <ul className="divide-y divide-line border-t border-line">
        {apis.map((a) => (
          <Row key={a.slug} api={a} only={only} />
        ))}
      </ul>
      {!only && <Total of={{ today: addUp(apis.map((a) => a.today)), week: addUp(apis.map((a) => a.week)), all: addUp(apis.map((a) => a.all)) }} />}
    </div>
  );
}

type Sums = { today: Sum; week: Sum; all: Sum };

/** Whether these earnings read in tokens: nothing was ever paid in dollars. */
const inTokens = (e: { all: Sum }) => e.all.usd === "0" && e.all.tokens !== "0";

/** The columns hold one currency, so a row in dollars says in words what the week brought in tokens. */
const plusTokens = (e: Sums) => !inTokens(e) && e.week.tokens !== "0" && `plus ${fmtTokens(e.week.tokens)} ${TOKEN.symbol}`;

/** A row's three amounts. A phone has room for the week's. */
function Amounts({ of, total = false }: { of: Sums; total?: boolean }) {
  const tokens = inTokens(of);
  const cell = (label: string, s: Sum, main = false) => {
    const nothing = (tokens ? s.tokens : s.usd) === "0";
    return (
      <p className={`text-right font-mono ${main ? "text-base" : "text-[15px] max-md:hidden"} ${nothing ? "text-faint" : main ? "font-medium" : total ? "" : "text-muted"}`}>
        <span className="sr-only">{label} </span>
        {tokens ? fmtTokens(s.tokens) : fmtDollars(s.usd)}
        {tokens && <span className="block font-sans text-sm font-normal text-muted">{TOKEN.symbol}</span>}
      </p>
    );
  };
  return (
    <>
      {cell("Today", of.today)}
      {cell("7 days", of.week, true)}
      {cell("All time", of.all)}
    </>
  );
}

/** What a phone's one number leaves out. */
function Rest({ of }: { of: Sums }) {
  const amount = (s: Sum) => (inTokens(of) ? `${fmtTokens(s.tokens)} ${TOKEN.symbol}` : fmtDollars(s.usd));
  return (
    <p className="mt-0.5 text-[15px] text-muted md:hidden">
      {amount(of.today)} today, {amount(of.all)} all time
    </p>
  );
}

const ROW = `grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 py-[18px] ${COLS}`;

/** One API. The whole row opens its page; its one thing to do, if any, has a link of its own. */
function Row({ api, only }: { api: Api; only: boolean }) {
  const also = plusTokens(api);
  return (
    <li className={`group relative ${ROW}`}>
      <div className="flex min-w-0 items-start gap-3.5">
        <span aria-hidden className={`mt-2 size-[9px] shrink-0 rounded-full ${DOT[api.tone]}`} />
        <div className="min-w-0">
          <Link href={`/dashboard/${api.slug}`} className="text-[17px] font-medium break-words underline-offset-4 group-hover:underline after:absolute after:inset-0">
            {api.name}
          </Link>
          <p className={`mt-0.5 text-[15px] ${api.tone === "red" ? "text-warn" : "text-muted"}`}>
            {api.says}
            {also && (
              <>
                <Dot />
                <span className="text-muted max-lg:block lg:whitespace-nowrap">{also}</span>
              </>
            )}
            {api.ask && (
              <>
                <Dot />
                <Link href={api.ask.href} className="relative z-10 text-accent underline-offset-4 hover:underline max-lg:block lg:whitespace-nowrap">
                  {api.ask.label}&nbsp;<span aria-hidden>→</span>
                </Link>
              </>
            )}
          </p>
          {/* With one API there is no total to say it. */}
          {only && api.all.paid > 0 && <Rest of={api} />}
        </div>
      </div>
      <Amounts of={api} />
      <span className="justify-self-end max-md:hidden">
        <Chevron />
      </span>
    </li>
  );
}

/** Between two things said on one line. On a phone or a tablet each has a line of its own. */
const Dot = () => (
  <span aria-hidden className="px-1.5 text-faint max-lg:hidden">
    ·
  </span>
);

/** All the APIs together, as the last line of the list. */
function Total({ of }: { of: Sums }) {
  const also = plusTokens(of);
  return (
    <div className={`border-t border-faint ${ROW}`}>
      <div className="min-w-0">
        <p className="text-[17px] font-medium">
          Total<span className="md:hidden"> this week</span>
        </p>
        {also && <p className="mt-0.5 text-[15px] text-muted">{also} this week</p>}
        <Rest of={of} />
      </div>
      <Amounts of={of} total />
    </div>
  );
}

/** Before the first API: what will happen, in three steps, and the field that starts it. */
function NoApis({ burn }: { burn: number | undefined }) {
  return (
    <section aria-labelledby="first" className="mt-8 rounded-xl border border-dashed border-line px-4 py-6 sm:px-7 sm:py-7">
      <h2 id="first" className="font-semibold">
        No APIs yet. Here&apos;s how it works
      </h2>
      <ol className="mt-5 grid gap-5 sm:grid-cols-3 sm:gap-6">
        <Step n={1} title="Paste your API's address">
          One you already run. There&apos;s no code to change.
        </Step>
        <Step n={2} title="Set a price per call">
          {burn ? `You keep ${100 - burn}% of each one. The other ${burn}% is burned.` : "Each payment goes straight to your wallet."}
        </Step>
        <Step n={3} title="Get a paid address">
          Give it to agents, or show it in the directory.
        </Step>
      </ol>
      <div className="mt-7 max-w-2xl">
        <LaunchField />
      </div>
      <Link href="/dashboard/bulk" className="mt-4 inline-block text-muted underline-offset-4 hover:text-ink hover:underline">
        Or list several at once <span aria-hidden>→</span>
      </Link>
    </section>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="flex min-w-0 gap-3.5 sm:block">
      <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-full border border-accent font-mono text-xs text-accent">
        {n}
      </span>
      <div className="min-w-0 sm:mt-3">
        <p className="text-sm font-medium">{title}</p>
        <p className="mt-1 text-sm leading-relaxed text-muted">{children}</p>
      </div>
    </li>
  );
}

// ---------- what is set once ----------

type Paid = ApiHolder & { name: string };

/** Who gets paid and the bond need an API. The ref code doesn't: an integrator brings calls without having one. */
function settings(owner: string, paidAt: Paid[], params: { refCode?: string; refNote?: string }): Setting[] {
  const items: Setting[] = [];
  // All of an owner's APIs pay one wallet, so the newest one's is shown. They can only differ after we moved a creator's
  // APIs to a wallet that already had some.
  const payee = paidAt[0]?.holder;
  if (payee) {
    const elsewhere = paidAt.filter((a) => a.holder !== payee);
    items.push({
      id: "payout",
      name: "Paid to",
      now: soon(<PaidNow owner={owner} payee={payee} elsewhere={elsewhere.length} />),
      children: whole(<PayoutWallet owner={owner} payee={payee} elsewhere={elsewhere} />),
    });
  }
  if (payee && bondEnabled()) {
    // A slash and a bond left behind follow the API from the wallets it was paid at before (bond-carry.ts).
    const earlier = earlierPayeesOf(paidAt)
      .then((found) => [...new Set(Object.values(found).flatMap((list) => list.map((e) => e.wallet)))].filter((w) => w !== payee.toLowerCase()))
      .catch((e) => (console.error("bond history read failed", e), null));
    const carried = carriedSlashesOf(paidAt, Math.floor(Date.now() / 1000)).catch((e) => (console.error("carried slashes read failed", e), null));
    const held = carried.then((by) => paidAt.flatMap(({ slug, name }) => (by?.[slug]?.hiddenUntil ? [{ name, until: by[slug].hiddenUntil }] : [])));
    items.push({
      id: "bond",
      name: "Bond",
      now: soon(<BondNow payee={payee} paidAt={paidAt} earlier={earlier} carried={carried} />),
      children: whole(
        <>
          <BondPanel owner={owner} payee={payee} apis={paidAt.length} held={held} />
          <EarlierBonds owner={owner} earlier={earlier} />
        </>,
      ),
    });
  }
  if (rewardsEnabled()) {
    items.push({ id: "ref-code", name: "Ref code", now: soon(<RefCodeNow owner={owner} />), children: whole(<RefCodePanel owner={owner} draft={params.refCode} note={params.refNote} />) });
  }
  return items;
}

const soon = (now: ReactNode) => <Suspense fallback={<span className="text-faint">Reading…</span>}>{now}</Suspense>;
const whole = (panel: ReactNode) => <Suspense fallback={<p className="px-5 pt-1 pb-8 text-sm text-muted sm:px-6">Reading…</p>}>{panel}</Suspense>;
const NOT_READ = <span className="text-muted">Couldn&apos;t be read just now</span>;

async function PaidNow({ owner, payee, elsewhere }: { owner: string; payee: string; elsewhere: number }) {
  const [{ verified }, request] = await Promise.all([verifiedStatus(payee), lastPayToRequest(owner)]);
  // A request moves APIs from one Safe to another. Once they pay the sign-in wallet again it no longer says anything.
  const asked = payee === owner ? null : request?.status;
  return (
    <>
      {payee === owner ? "Your wallet" : <span className="font-mono">{shortAddr(payee)}</span>} {verified && <VerifiedBadge />}
      {elsewhere > 0 && <span className="block text-sm text-muted">{elsewhere === 1 ? "1 API pays" : `${elsewhere} APIs pay`} another wallet</span>}
      {asked === "pending" && <span className="block text-sm text-muted">Change waiting for review</span>}
      {asked === "rejected" && <span className="block text-sm text-muted">Change not approved</span>}
    </>
  );
}

type Carried = Promise<Awaited<ReturnType<typeof carriedSlashesOf>> | null>;

async function BondNow({ payee, paidAt, earlier, carried }: { payee: string; paidAt: Paid[]; earlier: Promise<string[] | null>; carried: Carried }) {
  const before = await earlier;
  const wallets = [...paidAt.map((a) => a.holder), ...(before ?? [])];
  const [bonds, slashed] = await Promise.all([readWalletBonds(wallets).catch((e) => (console.error("bond read failed", e), null)), carried]);
  if (!before || !bonds || !slashed) return NOT_READ;
  const bond = bondWords({
    mine: bonds[payee.toLowerCase()],
    earlier: before.map((w) => bonds[w.toLowerCase()]),
    apis: paidAt.map((a) => ({ bonded: bonds[a.holder.toLowerCase()].bonded, hiddenUntil: slashed[a.slug]?.hiddenUntil ?? null })),
    now: Math.floor(Date.now() / 1000),
  });
  return (
    <span className={bond.warn ? "text-warn" : undefined}>
      {bond.badge && <BondedBadge />} {bond.words}
    </span>
  );
}

async function EarlierBonds({ owner, earlier }: { owner: string; earlier: Promise<string[] | null> }) {
  return (await earlier)?.map((wallet) => <BondPanel key={wallet} owner={owner} payee={wallet} earlier />);
}

async function RefCodeNow({ owner }: { owner: string }) {
  const code = await getDb()
    .then((db) => refCodeOf(db, owner))
    .catch((e) => (console.error("ref code read failed", e), undefined));
  return code === undefined ? NOT_READ : code ? <span className="font-mono">{code}</span> : "None yet";
}
