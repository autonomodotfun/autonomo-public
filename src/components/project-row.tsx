import { isTestnet, networkLabel } from "@/lib/payments/networks";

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
