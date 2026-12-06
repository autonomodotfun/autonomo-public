"use client";

import { useRef, useState, type ReactNode } from "react";

// Hover and focus details for a chart drawn on the server. Any element inside with data-tip shows it in a small card
// above it, with data-tip-title in bold on top; data-tip-y, from 0 to 1, puts it that far down the element instead of
// at its top. The same words are in the chart's table or labels, so nothing is lost without it.

type Tip = { title: string; text: string; x: number; y: number };

export function TipLayer({ children, className = "" }: { children: ReactNode; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<Tip | null>(null);

  function show(target: EventTarget | null) {
    const el = target instanceof Element ? target.closest<HTMLElement | SVGElement>("[data-tip]") : null;
    if (!el || !box.current) return setTip(null);
    const r = el.getBoundingClientRect();
    const b = box.current.getBoundingClientRect();
    const down = Number(el.dataset.tipY ?? 0) || 0;
    setTip({ title: el.dataset.tipTitle ?? "", text: el.dataset.tip ?? "", x: r.left + r.width / 2 - b.left, y: r.top + r.height * down - b.top });
  }

  return (
    <div
      ref={box}
      className={`relative ${className}`}
      onPointerOver={(e) => show(e.target)}
      onPointerLeave={() => setTip(null)}
      onFocus={(e) => show(e.target)}
      onBlur={() => setTip(null)}
    >
      {children}
      {tip && (
        <div
          role="tooltip"
          className="pointer-events-none absolute z-20 w-max max-w-64 -translate-x-1/2 -translate-y-full rounded-md border border-line bg-bg px-3 py-2 text-xs leading-snug text-muted shadow-lg"
          style={{ left: `clamp(7rem, ${tip.x}px, calc(100% - 7rem))`, top: tip.y - 8 }}
        >
          {tip.title && <b className="block font-semibold text-ink">{tip.title}</b>}
          {tip.text}
        </div>
      )}
    </div>
  );
}
