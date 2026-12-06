"use client";

import { useState } from "react";

/** `label` is what a screen reader hears; `caption` is the button's own text, "Copy" unless given. */
export function CopyButton({ text, label, caption = "Copy", className }: { text: string; label: string; caption?: string; className?: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard can be blocked (e.g. insecure context); the text stays selectable.
    }
  }

  return (
    <button type="button" onClick={copy} aria-label={label} className={className}>
      {copied ? "Copied" : caption}
    </button>
  );
}
