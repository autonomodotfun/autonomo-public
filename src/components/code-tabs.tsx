"use client";

import { useId, useState } from "react";
import { CopyButton } from "@/components/copy-button";

// A few ways to do one thing, as tabs of code with a copy button. Lines starting with # are comments; the copy leaves
// them out.

export type CodeTab = { id: string; label: string; code: string };

function Line({ text }: { text: string }) {
  if (text.startsWith("#")) return <span className="text-faint">{text}</span>;
  if (text.startsWith('"')) return <span className="text-accent">{text}</span>;
  return <>{text}</>;
}

export function CodeTabs({ tabs, label }: { tabs: CodeTab[]; label: string }) {
  const [on, setOn] = useState(0);
  const id = useId();
  const tab = tabs[on];

  function onKeyDown(e: React.KeyboardEvent, i: number) {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (i + step + tabs.length) % tabs.length;
    setOn(next);
    document.getElementById(`${id}-${next}`)?.focus();
  }

  return (
    <div className="min-w-0 overflow-hidden rounded-lg border border-line bg-surface">
      <div className="flex items-center justify-between gap-3 border-b border-line pr-2">
        <div role="tablist" aria-label={label} className="flex overflow-x-auto [scrollbar-width:none]">
          {tabs.map((t, i) => (
            <button
              key={t.id}
              id={`${id}-${i}`}
              type="button"
              role="tab"
              aria-selected={i === on}
              aria-controls={`${id}-panel`}
              tabIndex={i === on ? 0 : -1}
              onClick={() => setOn(i)}
              onKeyDown={(e) => onKeyDown(e, i)}
              className={`-mb-px cursor-pointer border-b-2 px-4 py-3 text-sm whitespace-nowrap ${i === on ? "border-brand font-medium text-ink" : "border-transparent text-muted hover:text-ink"}`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <CopyButton
          text={tab.code
            .split("\n")
            .filter((l) => l && !l.startsWith("#"))
            .join("\n")}
          label={`Copy the ${tab.label} lines`}
          className="shrink-0 cursor-pointer rounded-md border border-line bg-bg px-2.5 py-1 text-xs text-muted hover:text-ink"
        />
      </div>
      <pre id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${on}`} className="overflow-x-auto px-5 py-4 font-mono text-[13px] leading-relaxed">
        {tab.code.split("\n").map((l, i) => (
          <span key={i} className="block min-h-[1lh]">
            <Line text={l} />
          </span>
        ))}
      </pre>
    </div>
  );
}
