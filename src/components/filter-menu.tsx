"use client";

import { useEffect, useRef } from "react";

// A menu above the directory's list: topic, chain, price or order. It is a <details>, so it opens without scripts and
// every choice in it is a link with its own address. The script only closes it: on a choice, a click elsewhere, or Escape.

export function FilterMenu({ label, value, on = false, align = "right", sort = false, className = "", children }: {
  /** What the menu chooses, for screen readers. */
  label: string;
  /** What is chosen now, on the button. */
  value: string;
  /** Something other than the usual choice is picked. */
  on?: boolean;
  /** The side of the button the open menu lines up with on phones, where it is wider than the button. */
  align?: "left" | "right";
  /** The order of the list: on phones only its arrows fit beside the other menus. */
  sort?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  const box = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    const away = (e: PointerEvent) => {
      if (box.current?.open && !box.current.contains(e.target as Node)) box.current.open = false;
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !box.current?.open) return;
      box.current.open = false;
      box.current.querySelector("summary")?.focus();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", escape);
    };
  }, []);

  return (
    <details
      ref={box}
      name="directory-menu"
      onClick={(e) => {
        if (box.current && (e.target as HTMLElement).closest("a")) box.current.open = false;
      }}
      className={`group relative ${className}`}
    >
      <summary
        className={`flex h-11 cursor-pointer list-none items-center justify-between gap-2.5 rounded-[6px] border bg-surface text-[15px] whitespace-nowrap hover:border-faint sm:h-[38px] [&::-webkit-details-marker]:hidden ${on ? "border-brand" : "border-faint/50"} ${sort ? "max-sm:w-11 max-sm:justify-center sm:px-3" : "px-3"}`}
      >
        <span className={sort ? "max-sm:sr-only" : "min-w-0 truncate"}>
          <span className="sr-only">{label}: </span>
          {value}
        </span>
        {sort && (
          <svg viewBox="0 0 24 24" className="size-5 sm:hidden" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M8 5v14M4.5 15.5 8 19l3.5-3.5M16 19V5M12.5 8.5 16 5l3.5 3.5" />
          </svg>
        )}
        <svg viewBox="0 0 12 12" className={`size-3 shrink-0 text-muted transition-transform group-open:rotate-180 ${sort ? "max-sm:hidden" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m2 4 4 4 4-4" />
        </svg>
      </summary>
      <div
        className={`absolute top-full z-20 mt-2 max-h-[min(27rem,60vh)] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-[10px] border border-faint/50 bg-surface p-1.5 shadow-2xl shadow-black/60 ${align === "left" ? "left-0 sm:right-0 sm:left-auto" : "right-0"}`}
      >
        {children}
      </div>
    </details>
  );
}
