/* eslint-disable @next/next/no-img-element */

// Kann Audits' own mark, next to its name. The mark has a dark background of its own, so it reads the same on light and
// dark pages.
export function KannLogo({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <img loading="lazy" decoding="async" src="/kann-audits-logo.jpg" alt="" width={400} height={400} className="aspect-square h-full w-auto shrink-0 rounded-md ring-1 ring-line" />
      <span className="text-[1.15em] leading-none font-medium tracking-tight whitespace-nowrap text-ink">Kann Audits</span>
    </span>
  );
}
