"use client";

import { useState } from "react";
import { CopyButton } from "@/components/copy-button";

/** Ways to connect an agent, one at a time, each with its command to copy. */
export function Commands({ commands }: { commands: { name: string; command: string }[] }) {
  const [at, setAt] = useState(0);
  const { command } = commands[at];
  return (
    <div className="overflow-hidden rounded-md border border-line bg-bg">
      <div role="group" aria-label="Connect with" className="flex overflow-x-auto border-b border-line px-1 text-[13.5px] whitespace-nowrap [scrollbar-width:none]">
        {commands.map((c, i) => (
          <button
            key={c.name}
            type="button"
            aria-pressed={i === at}
            onClick={() => setAt(i)}
            className="cursor-pointer border-b-2 border-transparent px-3 py-2 font-medium text-muted hover:text-ink aria-pressed:border-brand aria-pressed:text-ink"
          >
            {c.name}
          </button>
        ))}
      </div>
      <div className="flex items-start gap-3 py-3 pr-2 pl-3.5">
        {/* Breaks between words only, so a flag such as -y stays whole. */}
        <code className="min-h-16 min-w-0 flex-1 font-mono text-[13px] leading-relaxed wrap-anywhere">
          {command.split(" ").map((w, i) => (
            <span key={i}>
              {i > 0 && " "}
              <span className="inline-block">{w}</span>
            </span>
          ))}
        </code>
        <CopyButton text={command} label="Copy the command" className="shrink-0 cursor-pointer rounded-md border border-line bg-surface px-2.5 py-1 text-xs text-muted hover:text-ink" />
      </div>
    </div>
  );
}
