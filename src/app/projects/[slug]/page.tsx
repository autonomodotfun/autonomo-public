import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CATEGORY_INFO } from "@/lib/directory/categories";
import { TOKEN } from "@/lib/constants";
import { formatUsd, isTestnet, networkLabel } from "@/lib/payments/networks";
import { retrySoon } from "@/lib/prerender";
import { bondRefundWallet, slashesOrNull } from "@/lib/trust/bond";
import { getGatewayBonds, getLatestPaidCalls, getProject, getTrackRecords, getVerifiedGateways, listAutonomoGateways } from "@/lib/directory/queries";
import type { AutonomoApi } from "@/components/api-card";
import { ApiProduct } from "@/components/api-product";
import { BondBlock, BondedBadge } from "@/components/bonded";
import { VerifiedBadge } from "@/components/verified";
import { ApiLogo } from "@/components/api-logo";
import { compact, NetworkChips } from "@/components/project-row";
import { TrackRecordBlock } from "@/components/track-record";

type Props = { params: Promise<{ slug: string }> };

// None of the ~4,700 listings is built ahead of time: each page is rendered on its first visit, then served from
// the cache and rebuilt in the background when its data changes.
export function generateStaticParams(): { slug: string }[] {
  return [];
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const data = await getProject((await params).slug);
  if (!data) return {};
  const { project } = data;
  return {
    title: project.name,
    description: project.description || `${project.name}: x402 ${CATEGORY_INFO[project.category].label.toLowerCase()}`,
    alternates: { canonical: `/projects/${project.slug}` },
  };
}

// "direct": read from the endpoint's own 402 when it was added to the listing, not from a facilitator's catalog.
const FACILITATOR_LABELS: Record<string, string> = { cdp: "Coinbase CDP", payai: "PayAI", direct: "—" };

export default async function ProjectPage({ params }: Props) {
  const data = await getProject((await params).slug);
  if (!data) notFound();
  const { project: p, endpoints } = data;
  const [{ projectSlugs }, records, bonds, apis] = await Promise.all([
    getVerifiedGateways(),
    trackRecordsOrNone(),
    getGatewayBonds(),
    // A failed read only falls back to the plain listing page.
    listAutonomoGateways().catch(() => [] as AutonomoApi[]),
  ]);
  const record = Object.values(records).find((r) => r.projectSlug === p.slug);
  const verified = projectSlugs.includes(p.slug);
  const bonded = bonds.projectSlugs.includes(p.slug);
  // Only an API whose paid wallet has a bond, or had one slashed, reads the slash list.
  const bond = bonds.byProject[p.slug];
  const slashes = bond ? await slashesOrNull() : null;
  const bondBlock = bond && <BondBlock bond={bond} slashes={slashes} now={Math.floor(Date.now() / 1000)} refundWallet={bondRefundWallet()} carried={bonds.carried[p.slug]} />;

  // An API on an Autonomo gateway gets its product page: its price, numbers and receipts come from the gateway itself.
  const api = apis.find((a) => a.projectSlug === p.slug);
  if (api) {
    const calls = await getLatestPaidCalls(api.slug, 4).catch((e) => (console.error("latest paid calls failed", e), []));
    return <ApiProduct project={p} api={api} record={record} apis={apis} calls={calls} verified={verified} bonded={bonded} bond={bondBlock} />;
  }

  const links = [
    { label: "Website", url: p.website },
    { label: "Docs", url: p.docs },
    { label: "GitHub", url: p.github },
    { label: "X", url: p.twitter ? `https://x.com/${p.twitter.replace(/^@/, "")}` : null },
  ].filter((l): l is { label: string; url: string } => !!l.url);

  return (
    <article className="mx-auto max-w-6xl px-4 pt-10 sm:px-6">
      <nav className="text-sm text-muted">
        <Link href="/projects" className="hover:text-ink">Explore</Link>
        <span className="mx-2 text-faint">/</span>
        <Link href={`/projects?category=${p.category}`} className="hover:text-ink">
          {CATEGORY_INFO[p.category].plural}
        </Link>
      </nav>

      <header className="mt-6 grid gap-8 border-b border-line pb-8 lg:grid-cols-[1fr_auto]">
        <div className="min-w-0">
          <div className="flex items-center gap-4">
            <ApiLogo name={p.name} host={p.host} src={p.logoUrl} className="size-14 rounded-[13px]" />
            <h1 className="heading page-title min-w-0 break-words">{p.name}</h1>
          </div>
          {(verified || bonded) && (
            <p className="mt-2 flex flex-wrap items-center gap-2">
              {verified && <VerifiedBadge />}
              {bonded && <BondedBadge />}
            </p>
          )}
          {p.host && <p className="mt-1 font-mono text-sm text-faint">{p.host}</p>}
          {p.description && <p className="mt-4 max-w-2xl text-lg text-muted">{p.description}</p>}
          <div className="mt-5 flex flex-wrap gap-2">
            {links.map((l) => (
              <a
                key={l.label}
                href={l.url}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="rounded-md border border-line px-3 py-1.5 text-sm hover:bg-surface"
              >
                {l.label} ↗
              </a>
            ))}
          </div>
          {p.tags.length > 0 && (
            <div className="mt-5 flex flex-wrap gap-1.5">
              {p.tags.map((t) => (
                <Link key={t} href={`/projects?q=${encodeURIComponent(t)}`} className="text-sm text-muted hover:text-ink">
                  #{t}
                </Link>
              ))}
            </div>
          )}
        </div>
        <dl className="grid grid-cols-2 gap-x-10 gap-y-4 self-start text-sm lg:grid-cols-1">
          <Fact label="Category" value={CATEGORY_INFO[p.category].label} />
          {p.networks.length > 0 && <Fact label="Networks" value={<NetworkChips networks={p.networks} max={8} />} />}
          {p.endpointCount > 0 && (
            <>
              <Fact label="Starting price" value={<span className="font-mono">{formatUsd(p.minPriceUsd)}</span>} />
              <Fact label="Paid calls, 30 days" value={<span className="font-mono">{compact(p.calls30d)}</span>} />
              <Fact label="Payers, 30 days" value={<span className="font-mono">{compact(p.payers30d)}</span>} />
            </>
          )}
        </dl>
      </header>

      {record && <TrackRecordBlock record={record} />}

      {bondBlock}

      {endpoints.length > 0 && <HowToPay onAutonomo={!!record} networks={p.networks} />}

      {endpoints.length > 0 && (
        <section className="mt-10">
          <h2 className="heading mb-1 text-xl">Paid endpoints</h2>
          <p className="mb-4 text-sm text-muted">
            {endpoints.length === p.endpointCount
              ? `${endpoints.length} endpoint${endpoints.length === 1 ? "" : "s"}`
              : `Top ${endpoints.length} of ${p.endpointCount} endpoints`}
            , sorted by usage. Prices are per request.
          </p>
          <div className="overflow-x-auto rounded-lg border border-line">
            <table className="w-full text-sm">
              <thead className="bg-surface text-left text-xs text-muted">
                <tr>
                  <th className="px-4 py-2 font-medium">Endpoint</th>
                  <th className="px-4 py-2 text-right font-medium">Price</th>
                  <th className="px-4 py-2 font-medium">Network</th>
                  <th className="hidden px-4 py-2 font-medium md:table-cell">Facilitator</th>
                  <th className="px-4 py-2 text-right font-medium">Calls / 30d</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {endpoints.map((e) => (
                  <tr key={e.id} className="align-top">
                    <td className="max-w-md px-4 py-3">
                      <div className="flex items-baseline gap-2 font-mono text-xs">
                        <span className="shrink-0 text-accent">{e.method}</span>
                        <span className="break-all">{pathOf(e.url, p.host)}</span>
                      </div>
                      {e.description && <p className="mt-1 line-clamp-2 text-xs text-muted">{e.description}</p>}
                    </td>
                    <td className="px-4 py-3 text-right font-mono whitespace-nowrap">{formatUsd(e.priceUsd)}</td>
                    <td className="px-4 py-3 whitespace-nowrap text-muted">
                      {/* An Autonomo gateway is one address paid on every chain its entry is filed under. */}
                      {p.source === "gateway" ? p.networks.map(networkLabel).join(", ") : e.network ? networkLabel(e.network) : "—"}
                    </td>
                    <td className="hidden px-4 py-3 text-muted md:table-cell">
                      {FACILITATOR_LABELS[e.facilitator] ?? e.facilitator}
                    </td>
                    <td className="px-4 py-3 text-right font-mono">{compact(e.calls30d)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <p className="mt-10 text-sm text-faint">
        Is this your project?{" "}
        <Link href={`/submit?claim=${p.slug}`} rel="nofollow" className="underline hover:text-ink">
          Suggest an edit
        </Link>
        .
      </p>
    </article>
  );
}

/** A failed read only hides the block, so the page still renders. */
async function trackRecordsOrNone() {
  try {
    return await getTrackRecords();
  } catch (e) {
    console.error("track records failed", e);
    await retrySoon();
    return {};
  }
}

function pathOf(url: string, host: string | null) {
  try {
    const u = new URL(url);
    return host && u.hostname === host ? `${u.pathname}${u.search}` : url;
  } catch {
    return url;
  }
}

/** How an agent pays this API: through Autonomo's gateway, or straight to the provider on its own chain. */
function HowToPay({ onAutonomo, networks }: { onAutonomo: boolean; networks: string[] }) {
  const chains = networks.filter((n) => !isTestnet(n)).map(networkLabel);
  return (
    <section className="mt-10 rounded-lg border border-line bg-surface p-5">
      <h2 className="heading text-xl">How to pay</h2>
      {onAutonomo ? (
        <p className="mt-2 max-w-3xl text-sm text-muted">
          This API runs on an Autonomo gateway. Call an endpoint, read the price in the <code>402</code> answer, and pay
          per call in USDG or {TOKEN.symbol} on {TOKEN.chainName}
          {networks.includes("base") ? ", or USDC on Base at the same dollar price" : ""}, with no account or key. See{" "}
          <Link href="/docs/agents" className="underline hover:text-ink">Use Autonomo from your agent</Link>.
        </p>
      ) : (
        <p className="mt-2 max-w-3xl text-sm text-muted">
          Call an endpoint, read the price in the <code>402</code> answer, and pay from your own wallet with any x402
          client{chains.length ? <> on {listOf(chains)}</> : null}. The payment goes straight to the provider: Autonomo
          lists this API but isn&apos;t part of the payment. See{" "}
          <Link href="/docs/directory" className="underline hover:text-ink">The x402 directory</Link>.
        </p>
      )}
    </section>
  );
}

function listOf(items: string[]) {
  return items.length < 3 ? items.join(" or ") : `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`;
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-faint">{label}</dt>
      <dd className="mt-1">{value}</dd>
    </div>
  );
}
