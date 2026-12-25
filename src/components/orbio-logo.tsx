/* eslint-disable @next/next/no-img-element */

// Orbio's own mark, the image the team gave us, next to its name. The mark has a light background of its own, so it
// reads the same on light and dark pages.
export function OrbioLogo({ className = "" }: { className?: string }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span className={`inline-flex shrink-0 ${className}`}>
        <img loading="lazy" decoding="async" src="/orbio-logo.jpg" alt="" width={192} height={192} className="aspect-square h-full w-auto rounded-md ring-1 ring-line" />
      </span>
      <span className="text-[1.15em] leading-none font-medium tracking-tight text-ink">Orbio</span>
    </span>
  );
}
