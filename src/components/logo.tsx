// Autonomo brand: an A-shaped chevron lifting off a launch pad, plus the AUTONOMO wordmark (Barlow Bold).
// The mark is always the logo yellow with black ink; the wordmark uses currentColor.
export function Mark({ className, size }: { className?: string; size?: number }) {
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} className={className} aria-hidden>
      <rect width="64" height="64" rx="10" fill="var(--color-logo)" />
      <g fill="var(--color-on-brand)">
        <path d="M32 9 49 41h-10L32 27.5 25 41H15Z" />
        <rect x="27.5" y="33" width="9" height="8" rx="1.5" />
        <rect x="11" y="46" width="42" height="7" rx="1.5" />
      </g>
    </svg>
  );
}

// The holiday hat, on the mark's top-left corner. It reaches outside the mark's own square, so the logo's size and place
// don't change; the svg around it must not clip (overflow-visible). src/app/icon.svg has the same hat.
function SantaHat() {
  return (
    <g transform="translate(13 5) rotate(-24) scale(.95)">
      <path d="M-18-3C-17-19-8-31 5-32 17-33 26-24 28-11 23-18 18-19 14-17 16-13 18-8 18-3Z" fill="#d8232f" />
      <path d="M14-17C10-20 4-21-1-19 5-17 9-10 10-3H18C18-8 16-13 14-17Z" fill="#a81722" />
      <rect x="-22" y="-6" width="44" height="11" rx="5.5" fill="#fff" />
      <circle cx="28" cy="-9" r="6" fill="#fff" />
    </g>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 384 64" className={`overflow-visible ${className ?? ""}`} role="img" aria-label="Autonomo">
      <Mark size={64} />
      <SantaHat />
      <text
        x="82"
        y="52"
        fill="currentColor"
        fontFamily="var(--font-barlow), ui-sans-serif, system-ui, sans-serif"
        fontSize="57"
        fontWeight="700"
        letterSpacing="1"
      >
        AUTONOMO
      </text>
    </svg>
  );
}
