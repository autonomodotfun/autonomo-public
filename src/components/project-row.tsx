import Link from "next/link";
import { CATEGORY_INFO } from "@/lib/directory/categories";
import { formatUsd, isTestnet, networkLabel } from "@/lib/payments/networks";
import { getGatewayBonds, getVerifiedGateways, type ProjectListItem } from "@/lib/directory/queries";
import { BondedBadge } from "@/components/bonded";
import { VerifiedBadge } from "@/components/verified";

export function compact(n: number): string {
  return new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

export function NetworkChips({ networks, max = 3 }: { networks: string[]; max?: number }) {
  const mainnets = networks.filter((n) => !isTestnet(n));
  const shown = (mainnets.length ? mainnets : networks).slice(0, max);
  const rest = networks.length - shown.length;
  return (
    <span className="flex flex-wrap gap-1">
      {shown.map((n) => (
        <span key={n} className="rounded border border-line px-1.5 py-px font-mono text-[11px] text-muted">
          {networkLabel(n)}
        </span>
      ))}
      {rest > 0 && <span className="px-1 font-mono text-[11px] text-faint">+{rest}</span>}
    </span>
  );
}

/** A project's logo when it has one (set in /admin), otherwise its first letter on a tinted square. */
export function Avatar({ name, src, size = "md" }: { name: string; src?: string | null; size?: "md" | "lg" }) {
  const box = size === "lg" ? "size-14" : "size-9";
  if (src) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt="" loading="lazy" className={`${box} shrink-0 rounded-md object-cover`} />;
  }
  const letter = (name.match(/[a-z0-9]/i)?.[0] ?? "?").toUpperCase();
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = hash % 360;
  return (
    <span
      aria-hidden
      style={{ backgroundColor: `hsl(${hue} 55% 50% / 0.16)`, color: `hsl(${hue} 62% var(--avatar-text-l))` }}
      className={`grid shrink-0 place-items-center rounded-md font-mono font-semibold ${
        size === "lg" ? `${box} text-2xl` : `${box} text-sm`
      }`}
    >
      {letter}
    </span>
  );
}

export function ProjectRow({ p, verified = false, bonded = false }: { p: ProjectListItem; verified?: boolean; bonded?: boolean }) {
  const isService = p.category === "service" || p.endpointCount > 0;
  return (
    <li>
      <Link
        href={`/projects/${p.slug}`}
        className="grid grid-cols-[auto_1fr_auto] items-start gap-x-4 px-4 py-4 hover:bg-surface sm:grid-cols-[auto_1fr_7rem_6rem_5rem]"
      >
        <Avatar name={p.name} src={p.logoUrl} />
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="truncate font-medium">{p.name}</span>
            {verified && <VerifiedBadge />}
            {bonded && <BondedBadge />}
            {p.autonomo && (
              <span className="shrink-0 rounded border border-accent px-1.5 py-px text-[11px] font-medium text-accent">Autonomo</span>
            )}
            {p.featured && (
              <span className="rounded bg-accent-soft px-1.5 py-px text-[11px] font-medium text-accent">Featured</span>
            )}
            <span className="hidden shrink-0 text-xs text-faint sm:inline">{CATEGORY_INFO[p.category].label}</span>
          </div>
          {p.description && <p className="mt-0.5 line-clamp-2 text-sm text-muted sm:line-clamp-1">{p.description}</p>}
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            {p.networks.length > 0 && <NetworkChips networks={p.networks} />}
            {p.host && <span className="truncate font-mono text-[11px] text-faint">{p.host}</span>}
          </div>
        </div>
        <div className="text-right">
          {isService && (
            <>
              <div className="font-mono text-sm whitespace-nowrap">{p.minPriceUsd ? `from ${formatUsd(p.minPriceUsd)}` : "—"}</div>
              <div className="text-xs text-faint">
                {compact(p.endpointCount)} endpoint{p.endpointCount === 1 ? "" : "s"}
              </div>
            </>
          )}
        </div>
        <Stat show={isService} value={p.calls30d} label="calls / 30d" />
        <Stat show={isService} value={p.payers30d} label="payers" />
      </Link>
    </li>
  );
}

function Stat({ show, value, label }: { show: boolean; value: number; label: string }) {
  return (
    <div className="hidden text-right sm:block">
      {show && (
        <>
          <div className={`font-mono text-sm ${value ? "" : "text-faint"}`}>{value ? compact(value) : "0"}</div>
          <div className="text-xs text-faint">{label}</div>
        </>
      )}
    </div>
  );
}

export async function ProjectList({ rows }: { rows: ProjectListItem[] }) {
  const [{ projectSlugs }, bonds] = await Promise.all([getVerifiedGateways(), getGatewayBonds()]);
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-bg">
      {rows.map((p) => (
        <ProjectRow key={p.id} p={p} verified={projectSlugs.includes(p.slug)} bonded={bonds.projectSlugs.includes(p.slug)} />
      ))}
    </ul>
  );
}

/** A paid API as a card: what it does, its cheapest price, and how many different wallets paid it. */
function ServiceCard({ p, most, verified, bonded }: { p: ProjectListItem; most: number; verified: boolean; bonded: boolean }) {
  return (
    <li className="min-w-0">
      <Link href={`/projects/${p.slug}`} className="flex h-full flex-col rounded-lg border border-line bg-surface p-4 hover:border-faint">
        <span className="flex items-start gap-3">
          <Avatar name={p.name} src={p.logoUrl} />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <b className="truncate font-semibold">{p.name}</b>
              {verified && <VerifiedBadge />}
              {bonded && <BondedBadge />}
              {p.autonomo && <span className="shrink-0 rounded border border-accent px-1.5 py-px text-[11px] font-medium text-accent">Autonomo</span>}
            </span>
            {p.host && p.host !== p.name && <span className="block truncate font-mono text-[11px] text-faint">{p.host}</span>}
          </span>
        </span>
        {p.description && <span className="mt-3 line-clamp-2 text-sm leading-snug text-muted">{p.description}</span>}
        {p.networks.length > 0 && (
          <span className="mt-3">
            <NetworkChips networks={p.networks} />
          </span>
        )}
        <span className="mt-auto flex items-end justify-between gap-4 pt-4">
          <span className="font-mono text-sm whitespace-nowrap">
            {p.minPriceUsd ? (
              <>
                from {formatUsd(p.minPriceUsd)}
                <span className="block font-sans text-xs text-faint">a call</span>
              </>
            ) : (
              <span className="font-sans text-xs text-faint">Price not listed</span>
            )}
          </span>
          <span className="w-36 text-right text-xs text-muted">
            <b className="font-mono text-sm font-medium text-ink">{compact(p.payers30d)}</b> {p.payers30d === 1 ? "wallet" : "wallets"} paid
            <span aria-hidden className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-line">
              <span className="block h-full rounded-full bg-accent" style={{ width: `${p.payers30d ? Math.max(3, (p.payers30d / most) * 100) : 0}%` }} />
            </span>
          </span>
        </span>
      </Link>
    </li>
  );
}

/** Paid APIs as cards. Each meter is against the most-paid API in the list shown. */
export async function ServiceGrid({ rows }: { rows: ProjectListItem[] }) {
  const [{ projectSlugs }, bonds] = await Promise.all([getVerifiedGateways(), getGatewayBonds()]);
  const most = Math.max(1, ...rows.map((p) => p.payers30d));
  return (
    <ul className="reveal-each grid gap-3 sm:grid-cols-2">
      {rows.map((p) => (
        <ServiceCard key={p.id} p={p} most={most} verified={projectSlugs.includes(p.slug)} bonded={bonds.projectSlugs.includes(p.slug)} />
      ))}
    </ul>
  );
}
