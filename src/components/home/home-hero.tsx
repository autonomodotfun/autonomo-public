"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

// The tabs, in the order they show; the first is open on arrival. A link to the homepage with a tab's hash opens that
// tab, e.g. autonomo.fun/#connect.
const TABS = [
  { key: "api", label: "Launch an API", hash: "#launch" },
  { key: "agent", label: "Connect an agent", hash: "#connect" },
] as const;

/** The top of the homepage: two tabs, the API launch first and the hosted MCP server second. */
export function HomeHero(panels: Record<(typeof TABS)[number]["key"], ReactNode>) {
  const [at, setAt] = useState(0);
  const id = useId();
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    const follow = () => {
      const i = TABS.findIndex((t) => t.hash === window.location.hash);
      if (i >= 0) setAt(i);
    };
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);

  // Arrow keys, Home and End move between the tabs and open the one they land on.
  function onKeyDown(e: KeyboardEvent) {
    const last = TABS.length - 1;
    const to = { ArrowRight: at === last ? 0 : at + 1, ArrowLeft: at === 0 ? last : at - 1, Home: 0, End: last }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    setAt(to);
    tabs.current[to]?.focus();
  }

  return (
    <div className="pt-8 sm:pt-12 lg:pt-14">
      <div role="tablist" aria-label="Start here" onKeyDown={onKeyDown} className="flex gap-6 border-b border-line">
        {TABS.map((t, i) => (
          <button
            key={t.key}
            ref={(el) => {
              tabs.current[i] = el;
            }}
            id={`${id}-${t.key}-tab`}
            type="button"
            role="tab"
            aria-selected={i === at}
            aria-controls={`${id}-${t.key}`}
            tabIndex={i === at ? 0 : -1}
            onClick={() => setAt(i)}
            className="-mb-px cursor-pointer border-b-2 border-transparent py-3 text-[15px] font-medium text-muted hover:text-ink aria-selected:border-brand aria-selected:text-ink sm:text-base"
          >
            {t.label}
          </button>
        ))}
      </div>
      {TABS.map((t, i) => (
        <div key={t.key} id={`${id}-${t.key}`} role="tabpanel" aria-labelledby={`${id}-${t.key}-tab`} hidden={i !== at}>
          {panels[t.key]}
        </div>
      ))}
    </div>
  );
}
