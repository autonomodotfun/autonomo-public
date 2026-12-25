/* eslint-disable @next/next/no-img-element */

// Gloam's own wordmark file from gloam.trade/brand, unchanged: the white one, as the site is dark.
// Their rules: don't recolour, stretch or add effects, keep clear space, and keep it at least 88 px wide.
export function GloamLogo({ className = "" }: { className?: string }) {
  return <img loading="lazy" decoding="async" src="/gloam-wordmark-white.svg" alt="Gloam" width={117} height={32} className={className} />;
}
