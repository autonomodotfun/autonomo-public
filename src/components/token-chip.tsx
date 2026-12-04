"use client";

import { useState } from "react";
import { TOKEN } from "@/lib/constants";

/** The token's contract address as one button that copies it. */
export function TokenChip({ long = false, className = "" }: { long?: boolean; className?: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(TOKEN.address);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard can be blocked (e.g. insecure context). The full address is in the footer, as text.
    }
  }

  return (
    <button
      type="button"
      onClick={copy}
      title={TOKEN.address}
      aria-label={copied ? "Copied" : `Copy the ${TOKEN.symbol} contract address`}
      className={`items-center gap-2 rounded-md border border-line px-2.5 text-xs whitespace-nowrap hover:border-faint ${className}`}
    >
      <span className="font-semibold">{TOKEN.symbol}</span>
      <span className="font-mono text-muted">
        {TOKEN.address.slice(0, long ? 12 : 6)}…{TOKEN.address.slice(long ? -8 : -4)}
      </span>
      <svg viewBox="0 0 24 24" className="ml-auto h-3.5 w-3.5 text-muted" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {copied ? <path d="m5 12.5 4.5 4.5L19 7.5" /> : <path d="M9 9h11v11H9zM5 15H4V4h11v1" />}
      </svg>
    </button>
  );
}
