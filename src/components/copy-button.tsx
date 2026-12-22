"use client";

import { useState, type ReactNode } from "react";

type Props = { text: string; label: string; caption?: ReactNode; done?: ReactNode; className?: string };

/** `label` is what a screen reader hears; `caption` is what the button shows, and `done` what it shows once copied. */
export function CopyButton({ text, label, caption = "Copy", done = "Copied", className }: Props) {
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
      {copied ? done : caption}
    </button>
  );
}
