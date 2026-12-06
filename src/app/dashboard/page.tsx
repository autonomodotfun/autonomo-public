import type { Metadata } from "next";
import Link from "next/link";
import { BondedBadge } from "@/components/bonded";
import { VerifiedBadge } from "@/components/verified";
import { bondEnabled, readWalletBonds } from "@/lib/trust/bond";
import { carriedSlashesOf, earlierPayeesOf } from "@/lib/trust/bond-carry";
import { verifiedStatus } from "@/lib/trust/verified";
import { listOwnerGateways, payeeOf } from "@/lib/gateway/gateway";
import { fmtAutonomo, fmtUsdg, shortAddr } from "@/lib/gateway/gateway-format";
import { burnPercent } from "@/lib/payments/burn";
import { platform } from "@/lib/payments/payments";
import { privyEnabled } from "@/lib/auth/privy";
import { currentOwner } from "@/lib/auth/session";
import { rewardsEnabled } from "@/lib/rewards/rewards";
import { Badge } from "./badge";
import { BondPanel } from "./bond-panel";
import { SignOut } from "./connect-wallet";
import { ResumeLaunch } from "./launch-draft";
import { PayoutWallet } from "./payout-wallet";
import { PrivySignOut } from "./privy";
import { RefCodePanel } from "./ref-code";
import { SignedOut } from "./signed-out";

export const metadata: Metadata = { title: "Dashboard", robots: { index: false } };

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ refCode?: string; refNote?: string }>;
}) {
  const owner = await currentOwner();
  const params = await searchParams;

  if (!owner) return <SignedOut />;

  const rows = await listOwnerGateways(owner);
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

  return (
    <div className="mx-auto max-w-5xl px-4 pt-10 sm:px-6">
      <ResumeLaunch />
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-xs tracking-wide text-accent uppercase">Launch dashboard</p>
          <h1 className="heading page-title mt-1">Your APIs</h1>
          <p className="mt-1 font-mono text-xs text-muted">
            {shortAddr(owner)} · {privyEnabled() ? <PrivySignOut /> : <SignOut />}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Link href="/dashboard/bulk" className="text-sm text-muted underline hover:text-ink">
            Launch several at once
          </Link>
          <Link href="/dashboard/new" className="btn-brand px-4 py-2 text-sm">
            Launch an API
          </Link>
        </div>
      </div>

      {!platform.robinhood && (
        <p className="mt-6 rounded-lg border border-dashed border-line px-4 py-3 text-sm text-muted">
          Payments aren&apos;t switched on for this deployment yet, so gateways answer <code>503</code> until they are.
          You can still set everything up now.
        </p>
      )}

      {rows.length === 0 ? (
        <div className="mt-8 rounded-lg border border-dashed border-line p-10 text-center">
          <p className="text-muted">You haven&apos;t launched an API yet.</p>
          <Link href="/dashboard/new" className="mt-4 inline-block underline">Launch your first API</Link>
        </div>
      ) : (
        <ul className="mt-8 divide-y divide-line rounded-lg border border-line">
          {rows.map(({ gateway: g, last30 }) => (
            <li key={g.id}>
              <Link href={`/dashboard/${g.slug}`} className="flex flex-wrap items-center gap-x-6 gap-y-2 p-4 hover:bg-surface">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{g.name}</span>
                    {verified.get(payeeOf(g)) && <VerifiedBadge />}
                    {bonds[payeeOf(g).toLowerCase()]?.bonded && !carriedHidden[g.slug]?.hiddenUntil && <BondedBadge />}
                    <Badge tone={g.status === "active" ? "ok" : "muted"}>{g.status}</Badge>
                    {g.listing !== "unlisted" && <Badge tone={g.listing === "listed" ? "ok" : "muted"}>{g.listing}</Badge>}
                  </div>
                  <p className="mt-0.5 truncate font-mono text-xs text-faint">/x/{g.slug}</p>
                </div>
                <Stat label="Paid calls, 30d" value={String(last30?.settled ?? 0)} />
                <Stat label="USDG, 30d" value={fmtUsdg(last30?.usdg)} />
                <Stat label="$AUTONOMO, 30d" value={fmtAutonomo(last30?.autonomo).replace(" AUTONOMO", "")} />
              </Link>
            </li>
          ))}
        </ul>
      )}

      {rows.length > 0 && burnPercent() && <p className="mt-2 text-xs text-faint">Earnings are your share after the {burnPercent()}% burn.</p>}

      {rows.length > 0 && <PayoutWallet owner={owner} payee={payeeOf(rows[0].gateway)} />}

      {rows.length > 0 && <BondPanel owner={owner} payee={payeeOf(rows[0].gateway)} />}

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
    <div className="w-28 text-right">
      <div className="font-mono text-sm">{value}</div>
      <div className="text-xs text-faint">{label}</div>
    </div>
  );
}
