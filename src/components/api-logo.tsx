import { apiInfo } from "@/lib/directory/api-jobs";

// The square picture in front of an API's name in the directory: its own logo, Autonomo's drawing for an API of ours,
// or its first letter on a tinted square.
//
// The logos are small pictures in src/assets/api-logos, named by host (scripts/api-logos.mjs collects them). Import them,
// don't move them to public/: this way a browser keeps each one for good instead of asking about it on every visit.

type Picture = { default: { src: string } };
type Folder = { keys(): string[]; (file: string): Picture };
// Webpack and Turbopack both fill this in when they build; it isn't in TypeScript's own types.
const folder = (require as unknown as { context(dir: string, deep: boolean, files: RegExp): Folder }).context("../assets/api-logos", false, /\.webp$/);
const LOGOS = new Map(folder.keys().map((file) => [file.replace(/^\.\//, "").replace(/\.webp$/, ""), folder(file).default.src]));

/** The address of a host's logo, when there is one. */
export const hostLogo = (host: string | null): string | null => (host && LOGOS.get(host)) || null;

const BOX = "grid shrink-0 place-items-center overflow-hidden";

export function ApiLogo({ name, host, src, autonomo, className = "size-[46px] rounded-[11px]" }: {
  name: string;
  host?: string | null;
  /** A logo set in /admin comes before the collected one. */
  src?: string | null;
  /** The gateway's slug, for one of Autonomo's own APIs. */
  autonomo?: string;
  className?: string;
}) {
  const logo = src || hostLogo(host ?? null);
  if (logo) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={logo} alt="" loading="lazy" decoding="async" className={`shrink-0 bg-[#0f0f11] object-contain ${className}`} />;
  }
  const icon = autonomo && apiInfo(autonomo)?.icon;
  if (icon) {
    return (
      <span aria-hidden className={`${BOX} bg-accent-soft text-accent ${className}`}>
        <Drawing d={icon} className="size-[54%]" />
      </span>
    );
  }
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = hash % 360;
  return (
    <span aria-hidden style={{ backgroundColor: `hsl(${hue} 55% 50% / 0.16)`, color: `hsl(${hue} 62% var(--avatar-text-l))` }} className={`${BOX} font-mono text-lg font-semibold ${className}`}>
      {(name.match(/[a-z0-9]/i)?.[0] ?? "?").toUpperCase()}
    </span>
  );
}

/** A 24 by 24 line drawing. */
export function Drawing({ d, className }: { d: string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}
