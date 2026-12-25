/* eslint-disable @next/next/no-img-element */

// Paparazzi's own mark, the image the team gave us, next to its name. The mark sits on its own light square, with a
// thin ring so its edge shows on light pages too.
export function PaparazziLogo({ className = "" }: { className?: string }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span className={`inline-flex shrink-0 ${className}`}>
        <img loading="lazy" decoding="async" src="/paparazzi-logo.jpg" alt="" width={400} height={400} className="aspect-square h-full w-auto rounded-md ring-1 ring-line" />
      </span>
      <span className="text-[1.15em] leading-none font-medium tracking-tight text-ink">Paparazzi</span>
    </span>
  );
}
