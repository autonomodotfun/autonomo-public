/* eslint-disable @next/next/no-img-element */

// HEY Research Lab's own mark, the icon from their site, next to its name. The mark has a light background of its own,
// so it reads the same on light and dark pages. Their name is always written in full, so where a cell is too narrow for
// it on one line (the homepage grid on phones and small laptops), it takes two: "HEY" over "Research Lab". The size the
// caller asks for goes on the mark only, so the name's second line can't spill out of it.
export function HeyLogo({ className = "" }: { className?: string }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span className={`inline-flex shrink-0 ${className}`}>
        <img loading="lazy" decoding="async" src="/hey-research-logo.png" alt="" width={192} height={192} className="aspect-square h-full w-auto rounded-md ring-1 ring-line" />
      </span>
      <span className="text-[1.15em] leading-[1.05] font-medium tracking-tight text-ink @max-[9.5rem]:text-[0.95em]">HEY Research&nbsp;Lab</span>
    </span>
  );
}
