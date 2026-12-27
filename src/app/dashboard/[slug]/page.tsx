import type { Metadata } from "next";
import Link from "next/link";
import { BondedBadge } from "@/components/bonded";
import { VerifiedBadge, VerifiedPanel } from "@/components/verified";
import { readWalletBonds } from "@/lib/trust/bond";
import { verifiedStatus } from "@/lib/trust/verified";
import { lastRejectionNote } from "@/lib/admin/admin-log";
import { notFound, redirect } from "next/navigation";
import { CopyButton } from "@/components/copy-button";
import { TOKEN } from "@/lib/constants";
import { BASE_OFF_TEXT, baseStatus } from "@/lib/payments/base-pay";
import { baseCoverage, gatewayOffers, gatewayStats, getOwnedGateway, isOfficial, payeeOf, secretsEnabled } from "@/lib/gateway/gateway";
import { afterBurn, fmtAutonomo, fmtRail, fmtUsdg, shortAddr, txUrl } from "@/lib/gateway/gateway-format";
import { burnPercent } from "@/lib/payments/burn";
import { dayPriceOrNull } from "@/lib/payments/pool-price";
import { platform } from "@/lib/payments/payments";
import { currentOwner } from "@/lib/auth/session";
import { getDb } from "@/db";
import { feedbackEnabled } from "@/lib/feedback/feedback-rules";
import { feedbackForOwner } from "@/lib/feedback/feedback-store";
import { deleteGateway, requestListing, setGatewayStatus } from "../actions";
import { Badge } from "../badge";
import { GatewayForm } from "../gateway-form";

export const metadata: Metadata = { title: "API dashboard", robots: { index: false } };

const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "";

export default async function GatewayDashboard({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ saved?: string; launched?: string }>;
}) {
  const flags = await searchParams;
  const owner = await currentOwner();
  if (!owner) redirect("/dashboard");
  const g = await getOwnedGateway((await params).slug, owner);
  if (!g) notFound();
  const [stats, { verified }, bonds, rejectionNote, feedback] = await Promise.all([
    gatewayStats(g.id),
    verifiedStatus(payeeOf(g)),
    // A failed read only hides the badge.
    readWalletBonds([payeeOf(g)]).catch((e) => (console.error("bond read failed", e), {} as Awaited<ReturnType<typeof readWalletBonds>>)),
    g.listing === "rejected" ? lastRejectionNote(g.id) : null,
    // Null while feedback is off, or when it can't be read: the section is left out and the page still opens.
    feedbackEnabled() ? getDb().then((db) => feedbackForOwner(db, g.id, 20)).catch((e) => (console.error("feedback read failed", e), null)) : null,
  ]);
  const live = gatewayOffers(g);
  const base = await baseStatus(g);
  const url = `${SITE}/x/${g.slug}`;

  const days = Array.from({ length: 14 }, (_, i) => {
    const d = new Date(Date.now() - (13 - i) * 86_400_000).toISOString().slice(0, 10);
    const row = stats.daily.find((r) => r.day === d);
    return { day: d, calls: row?.calls ?? 0, settled: row?.settled ?? 0 };
  });
  const peak = Math.max(1, ...days.map((d) => d.calls));
  const successRate = stats.last30.calls ? Math.round((stats.last30.settled / stats.last30.calls) * 100) : null;

  return (
    <div className="mx-auto max-w-6xl px-4 pt-10 sm:px-6">
      <Link href="/dashboard" className="text-sm text-muted hover:text-ink">← Your APIs</Link>
      {flags.saved === "1" && (
        <div role="status" className="mt-4 rounded-lg border border-accent bg-accent-soft px-4 py-3 text-sm font-medium text-accent">
          ✓ Changes saved. They apply to the very next call.
        </div>
      )}
      {flags.launched === "1" && (
        <section role="status" aria-label="Your API is live" className="mt-4 rounded-lg border border-accent p-5">
          <p className="font-mono text-xs tracking-wide text-accent uppercase">Done</p>
          <h2 className="heading mt-1 text-3xl">Your API is live</h2>
          <p className="mt-2 text-sm text-muted">
            Agents can pay for it right now at your paid address.{" "}
            {g.listing === "pending"
              ? "It goes into the directory once we've checked it by hand. Until then, only people you give the address to can find it."
              : "It's hidden for now, so only people you give the address to can find it."}
          </p>

          <div className="mt-4 flex items-center gap-3 rounded-lg border border-line bg-surface px-4 py-3">
            <code className="min-w-0 flex-1 overflow-x-auto font-mono text-sm whitespace-nowrap select-all">{url}</code>
            <CopyButton text={url} label="Copy paid address" className="btn-brand shrink-0 px-3 py-1.5 text-xs" />
          </div>
          {live.length > 0 && (
            <p className="mt-3 text-sm">
              <span className="text-muted">What you earn: </span>
              {live.map((o) => earns(o, burnPercent())).join(", or ")}.
              {burnPercent() ? <span className="text-muted"> The other {burnPercent()}% is burned, and Autonomo keeps none of it.</span> : null}
            </p>
          )}

          <h3 className="mt-6 font-medium">Three things to do next</h3>
          <ol className="mt-3 grid gap-3 md:grid-cols-3">
            <li className="rounded-lg border border-line p-4">
              <p className="font-mono text-xs text-accent">1</p>
              <p className="mt-1 font-medium">See what an agent sees</p>
              <p className="mt-1 text-sm text-muted">
                Call your paid address without paying. It answers with the price, which is how an agent learns what a
                call costs.
              </p>
              <a href="#try" className="mt-3 inline-block text-sm underline hover:text-ink">Show me the command</a>
            </li>
            <li className="rounded-lg border border-line p-4">
              <p className="font-mono text-xs text-accent">2</p>
              <p className="mt-1 font-medium">Show it in the directory</p>
              <p className="mt-1 text-sm text-muted">
                {g.listing === "pending"
                  ? "You've asked. We review each API by hand, and it appears in the directory once approved."
                  : g.listing === "listed"
                    ? "Your API is in the directory, where agents search for APIs to pay for."
                    : "Put your API in the directory, where agents search for APIs to pay for. We review each one by hand."}
              </p>
              {(g.listing === "unlisted" || g.listing === "rejected") && (
                <form action={requestListing} className="mt-3">
                  <input type="hidden" name="id" value={g.id} />
                  <button className="btn-brand px-3 py-1.5 text-xs">Ask to show it</button>
                </form>
              )}
            </li>
            <li className="rounded-lg border border-line p-4">
              <p className="font-mono text-xs text-accent">3</p>
              <p className="mt-1 font-medium">Choose where you get paid</p>
              <p className="mt-1 text-sm text-muted">
                Payments go to <span className="font-mono">{shortAddr(payeeOf(g))}</span>. For real earnings, get paid at a
                Safe, a wallet that needs more than one signature to move money.
              </p>
              <Link href="/docs/safe" className="mt-3 inline-block text-sm underline hover:text-ink">How to get paid at a Safe</Link>
            </li>
          </ol>
          {/* Optional, so it comes after the three things: an API is listed and paid without it. */}
          {!verified && <VerifiedPanel owner={payeeOf(g)} className="mt-3" />}
        </section>
      )}
      <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="heading page-title">{g.name}</h1>
            {verified && <VerifiedBadge />}
            {bonds[payeeOf(g).toLowerCase()]?.bonded && <BondedBadge />}
            <Badge tone={g.status === "active" ? "ok" : "muted"}>{g.status}</Badge>
            {g.listing !== "unlisted" && <Badge tone={g.listing === "listed" ? "ok" : g.listing === "rejected" ? "warn" : "muted"}>{g.listing === "listed" ? "in the directory" : g.listing}</Badge>}
          </div>
          {g.description && <p className="mt-1 text-muted">{g.description}</p>}
        </div>
        <form action={setGatewayStatus}>
          <input type="hidden" name="id" value={g.id} />
          <button className="rounded-md border border-line px-3 py-1.5 text-sm hover:bg-surface">
            {g.status === "active" ? "Pause" : "Resume"}
          </button>
        </form>
      </div>

      <div className="mt-6 flex items-center gap-3 rounded-lg border border-line bg-surface px-4 py-3">
        <code className="min-w-0 flex-1 overflow-x-auto font-mono text-sm whitespace-nowrap select-all">{url}</code>
        <CopyButton text={url} label="Copy gateway URL" className="btn-brand shrink-0 px-3 py-1.5 text-xs" />
      </div>
      <p className="mt-2 text-xs text-faint">
        Forwards to <span className="font-mono">{g.upstreamUrl}</span> · pays {shortAddr(payeeOf(g))} ·{" "}
        {live.length
          ? live.map((o) => (o.kind === "autonomo" ? `${o.amount} AUTONOMO` : `$${o.priceUsd} ${o.kind.toUpperCase()}`)).join(" or ")
          : "no payment option available"}{" "}
        per call
      </p>
      {base.off !== "not_available" && (
        <p className="mt-1 text-xs text-faint">
          USDC on Base:{" "}
          {base.off === undefined ? (
            <>
              on, ${Number(g.priceUsd)} per call, paid to{" "}
              <a href={`https://basescan.org/address/${base.payTo}`} className="font-mono underline hover:text-ink">
                {shortAddr(base.payTo)}
              </a>
              {base.payTo.toLowerCase() !== payeeOf(g).toLowerCase() ? ", your splitter on Base" : ""}
            </>
          ) : (
            <>off. {BASE_OFF_TEXT[base.off]}</>
          )}
        </p>
      )}
      {!platform.robinhood && (
        <p className="mt-3 rounded-lg border border-dashed border-line px-4 py-3 text-sm text-muted">
          Payments aren&apos;t switched on for this deployment yet, so this gateway answers <code>503</code> for now.
        </p>
      )}

      <section className="mt-10 grid gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-4">
        <Card label="Paid calls, 30 days" value={String(stats.last30.settled)} />
        <Card label="USDG earned, 30 days" value={fmtUsdg(stats.last30.usdg)} />
        <Card label="$AUTONOMO earned, 30 days" value={fmtAutonomo(stats.last30.autonomo).replace(" AUTONOMO", "")} />
        <Card label="Settled, 30 days" value={successRate === null ? "—" : `${successRate}%`} hint={`${stats.last30.calls} paid attempts`} />
      </section>
      <p className="mt-2 text-xs text-faint">
        All time: {stats.allTime.settled} paid calls · {fmtUsdg(stats.allTime.usdg)} USDG · {fmtAutonomo(stats.allTime.autonomo)}
        {stats.allTime.usdcBase !== "0" && <> · {fmtUsdg(stats.allTime.usdcBase)} USDC on Base</>}
      </p>
      {burnPercent() && (
        <p className="mt-1 text-xs text-faint">
          Earnings are your share after the {burnPercent()}% burn. New payments reach your wallet through your splitter contract, usually within a day.
        </p>
      )}

      <section className="mt-8">
        <h2 className="heading text-xl">Last 14 days</h2>
        <div className="mt-4 flex h-32 items-end gap-1.5" role="img" aria-label="Paid calls per day for the last 14 days">
          {days.map((d) => (
            <div key={d.day} className="flex h-full flex-1 flex-col justify-end" title={`${d.day}: ${d.settled} settled of ${d.calls}`}>
              <div className="rounded-t-sm bg-line" style={{ height: `${((d.calls - d.settled) / peak) * 100}%` }} />
              <div className="bg-brand" style={{ height: `${(d.settled / peak) * 100}%`, minHeight: d.settled ? 2 : 0 }} />
            </div>
          ))}
        </div>
        <div className="mt-1 flex justify-between font-mono text-[10px] text-faint">
          <span>{days[0].day.slice(5)}</span>
          <span>yellow = settled, grey = not settled</span>
          <span>{days[13].day.slice(5)}</span>
        </div>
      </section>

      <section className="mt-10">
        <h2 className="heading text-xl">Recent payments</h2>
        {stats.recent.length === 0 ? (
          <p className="mt-3 text-sm text-muted">No paid calls yet. Try the command below to see the 402.</p>
        ) : (
          <div className="mt-3 overflow-x-auto rounded-lg border border-line">
            <table className="w-full text-sm">
              <thead className="border-b border-line text-left text-xs text-faint">
                <tr>
                  {["Time (UTC)", "Request", "Status", "You earned", "Payer", "Tx"].map((h) => (
                    <th key={h} className="px-3 py-2 font-medium">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line font-mono text-xs">
                {stats.recent.map((c) => (
                  <tr key={c.id}>
                    <td className="px-3 py-2 whitespace-nowrap">{c.createdAt.toISOString().slice(5, 19).replace("T", " ")}</td>
                    <td className="max-w-56 truncate px-3 py-2">{c.method} {c.path}</td>
                    <td className={`px-3 py-2 ${c.status < 400 ? "" : "text-warn"}`}>{c.status}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{c.settled ? <>{fmtRail(c.rail, afterBurn(c.amount, c.burnBps))}{c.burnBps > 0 && <span className="text-faint"> · {c.burnBps / 100}% burned</span>}</> : <span className="text-faint">not settled</span>}</td>
                    <td className="px-3 py-2">{shortAddr(c.payer)}</td>
                    <td className="px-3 py-2">
                      {c.tx ? (
                        <a href={txUrl(c.rail, c.tx)} target="_blank" rel="noreferrer" className="underline hover:text-ink">
                          {shortAddr(c.tx)}
                        </a>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {feedback && (
        <section className="mt-10">
          <h2 className="heading text-xl">What payers said</h2>
          <p className="mt-2 text-sm text-muted">
            Whoever paid for a call can say once, within a day, whether the answer was right. Only you see what they wrote.
          </p>
          {feedback.length === 0 ? (
            <p className="mt-3 text-sm text-muted">No feedback yet.</p>
          ) : (
            <ul className="mt-3 divide-y divide-line rounded-lg border border-line">
              {feedback.map((f) => (
                <li key={f.code} className="px-4 py-3 text-sm">
                  <p>
                    <span className={f.ok ? "font-medium" : "font-medium text-warn"}>{f.ok ? "Right" : "Not right"}</span>
                    {/* A stranger's words: shown as plain text. */}
                    {f.why && <span className="break-words"> · “{f.why}”</span>}
                  </p>
                  <p className="mt-1 font-mono text-xs break-all text-faint">
                    {f.ratedAt?.toISOString().slice(0, 16).replace("T", " ")} UTC · {f.path ? `${f.method} ${f.path} · ` : ""}
                    {shortAddr(f.payer)} ·{" "}
                    {f.rail ? (
                      <a href={txUrl(f.rail, f.tx)} target="_blank" rel="noreferrer" className="underline hover:text-ink">
                        {shortAddr(f.tx)}
                      </a>
                    ) : (
                      shortAddr(f.tx)
                    )}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section id="try" className="mt-10 scroll-mt-24">
        <h2 className="heading text-xl">Try it</h2>
        <p className="mt-2 text-sm text-muted">
          Without payment, the gateway answers <code>402 Payment Required</code> with the price. An x402 client (see the{" "}
          <Link href="/docs/agents#code" className="underline">docs</Link>) pays and retries automatically.
        </p>
        <pre className="mt-3 overflow-x-auto rounded-lg border border-line bg-surface p-4 font-mono text-[13px]">curl -i {url}/</pre>
      </section>

      <section className="mt-10 grid gap-10 lg:grid-cols-[1fr_18rem]">
        <div>
          <h2 className="heading text-xl">Settings</h2>
          <div className="mt-4">
            <GatewayForm
              burnPercent={burnPercent()}
              tokenUsd={await dayPriceOrNull()}
              site={SITE}
              secretsEnabled={secretsEnabled()}
              secretSet={Boolean(g.upstreamAuthSecret)}
              baseOffered={baseCoverage() === "all" || (baseCoverage() === "official" && isOfficial(g))}
              defaults={{
                id: g.id,
                name: g.name,
                slug: g.slug,
                description: g.description,
                upstreamUrl: g.upstreamUrl,
                authHeader: g.upstreamAuthHeader ?? "",
                priceUsd: Number(g.priceUsd) > 0 ? String(Number(g.priceUsd)) : "0.01",
                acceptUsdg: g.acceptUsdg,
                acceptAutonomo: g.autonomoAmount !== null,
                acceptBase: g.acceptBase,
              }}
            />
          </div>
        </div>
        <aside className="space-y-6">
          <div className="rounded-lg border border-line p-4">
            <h3 className="font-medium">Directory</h3>
            <p className="mt-1 text-sm text-muted">
              {
                {
                  unlisted: "Show this API in the directory so agents can find it.",
                  pending: "Waiting for review.",
                  listed: "In the directory.",
                  rejected: "It wasn't approved for the directory. Update the details and ask again.",
                }[g.listing]
              }
            </p>
            {g.listing === "rejected" && rejectionNote && (
              <p className="mt-2 rounded-md border border-warn p-2 text-sm">
                <span className="font-medium">Why:</span> {rejectionNote}
              </p>
            )}
            {(g.listing === "unlisted" || g.listing === "rejected") && (
              <form action={requestListing} className="mt-3">
                <input type="hidden" name="id" value={g.id} />
                <button className="btn-brand px-3 py-1.5 text-xs">Ask to show it</button>
              </form>
            )}
          </div>
          <div className="rounded-lg border border-line p-4">
            <h3 className="font-medium">How agents pay</h3>
            <p className="mt-1 text-sm text-muted">
              USDG payments are a single signature. {TOKEN.symbol} payments use Permit2, so a payer approves it once before
              their first call. Settlement happens on {TOKEN.chainName}.
            </p>
          </div>
          <form action={deleteGateway} className="rounded-lg border border-line p-4">
            <h3 className="font-medium text-warn">Delete this API</h3>
            <p className="mt-1 text-sm text-muted">
              The gateway URL stops working immediately. Type <span className="font-mono">{g.slug}</span> to confirm.
            </p>
            <input type="hidden" name="id" value={g.id} />
            <input name="confirm" aria-label="Type the gateway name to confirm" className="field mt-3" autoComplete="off" />
            <button className="mt-3 rounded-md border border-line px-3 py-1.5 text-xs text-warn hover:bg-surface">Delete</button>
          </form>
        </aside>
      </section>
    </div>
  );
}

/** What the creator keeps from one call in a given coin: "$0.0095 of each $0.01 call in USDG". */
function earns(o: { kind: string; priceUsd?: string | number | null; amount?: string | number | null }, burn?: number) {
  const keep = (100 - (burn ?? 0)) / 100;
  const tidy = (n: number) => String(Number(n.toFixed(6)));
  if (o.kind === "autonomo") {
    const amount = Number(o.amount);
    return burn ? `${tidy(amount * keep)} of each ${tidy(amount)} $AUTONOMO call` : `${tidy(amount)} $AUTONOMO a call`;
  }
  const price = Number(o.priceUsd);
  const coin = o.kind.toUpperCase();
  return burn ? `$${tidy(price * keep)} of each $${tidy(price)} call in ${coin}` : `$${tidy(price)} a call in ${coin}`;
}

function Card({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="bg-bg p-4">
      <div className="font-mono text-2xl">{value}</div>
      <div className="mt-1 text-xs text-muted">{label}</div>
      {hint && <div className="text-xs text-faint">{hint}</div>}
    </div>
  );
}
