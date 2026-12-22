"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Chevron, Cross } from "./icons";

// What a creator sets once (where they're paid, their bond, their ref code) sits in one row under their APIs: how it
// stands now, and a window behind it. A link from another page opens a window by its hash, such as /dashboard#bond.
//
// The window is a plain element, not the browser's own modal <dialog>: that one lies above everything and switches the
// rest of the page off, so someone who signed in by email couldn't reach Privy's pop-up, where they confirm what they
// sign in here. What is typed in a window stays when it's closed, since its form is hidden, not thrown away.

export type Setting = {
  /** The hash that opens it, which is its cell's id too: closing the window leaves you at the cell. */
  id: string;
  name: string;
  /** How it stands, in a few words. */
  now: ReactNode;
  /** What is in the window. */
  children: ReactNode;
};

/** What the keyboard can stop at in the window. Some of it may be folded away or switched off at the moment. */
const STOPS = "a[href], button:enabled, input:enabled, summary";

export function Settings({ items, className = "" }: { items: Setting[]; className?: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const cells = useRef<Record<string, HTMLButtonElement | null>>({});
  /** A press that started on the dimmed page, so a click there closes the window (a drag out of a field doesn't). */
  const pressedOutside = useRef(false);
  const ids = items.map((i) => i.id).join(" ");

  // Before anything is painted: a form's answer can draw the whole page anew, and its window shouldn't blink.
  useLayoutEffect(() => {
    function read() {
      const id = location.hash.slice(1);
      if (id && ids.split(" ").includes(id)) setOpen(id);
    }
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [ids]);

  function close() {
    setOpen(null);
    // The hash that opened it, and the note a form left in the address, go with it: a reload doesn't bring them back.
    if (location.hash || location.search) window.history.replaceState(null, "", location.pathname);
  }

  // The window has the keyboard while it's open, and gives it back to the cell it belongs to.
  useEffect(() => {
    if (!open) return;
    const cell = cells.current[open];
    sheet.current?.scrollTo(0, 0);
    sheet.current?.focus();
    return () => cell?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      const box = sheet.current;
      const at = document.activeElement;
      // With the focus somewhere else, a pop-up over the window has the keyboard. With it nowhere (a button that was
      // pressed and then switched off drops it), it's still the window's.
      if (!box || e.defaultPrevented || (at && at !== document.body && !box.contains(at))) return;
      if (e.key === "Escape") return close();
      if (e.key !== "Tab") return;
      const stops = [...box.querySelectorAll<HTMLElement>(STOPS)].filter((el) => (el.checkVisibility ? el.checkVisibility() : el.getClientRects().length > 0));
      const edge = e.shiftKey ? stops[0] : stops.at(-1);
      if (at === edge || !box.contains(at) || (e.shiftKey && at === box)) {
        e.preventDefault();
        (e.shiftKey ? stops.at(-1) : stops[0])?.focus();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  if (items.length === 0) return null;
  return (
    <>
      <ul className={`grid gap-px overflow-hidden rounded-xl border border-line bg-line sm:auto-cols-fr sm:grid-flow-col ${className}`}>
        {items.map((i) => (
          <li key={i.id} id={i.id} className="min-w-0 scroll-mt-[50vh] bg-bg">
            <button
              type="button"
              ref={(el) => void (cells.current[i.id] = el)}
              aria-haspopup="dialog"
              onClick={() => setOpen(i.id)}
              className="group flex h-full w-full cursor-pointer items-center justify-between gap-4 px-4 py-3.5 text-left hover:bg-surface focus-visible:-outline-offset-2! md:px-5"
            >
              <span className="min-w-0">
                <span className="block text-sm text-muted">{i.name}</span>
                <span className="mt-0.5 block text-base">{i.now}</span>
              </span>
              <Chevron />
            </button>
          </li>
        ))}
      </ul>

      {/* A sheet from the bottom on phones. globals.css keeps the page behind it still. */}
      <div
        hidden={!open}
        onPointerDown={(e) => (pressedOutside.current = e.target === e.currentTarget)}
        onClick={(e) => {
          if (e.target === e.currentTarget && pressedOutside.current) close();
        }}
        className="settings-window fixed inset-0 z-50 grid place-items-end bg-black/60 sm:place-items-center"
      >
        <div
          ref={sheet}
          role="dialog"
          aria-modal="true"
          aria-label={items.find((i) => i.id === open)?.name}
          tabIndex={-1}
          className="max-h-[92dvh] w-full overflow-y-auto overscroll-contain rounded-t-xl border-t border-line bg-surface outline-none sm:w-[44rem] sm:max-w-[calc(100%-2rem)] sm:rounded-xl sm:border"
        >
          <div className="sticky top-0 z-10 flex justify-end bg-surface px-3 pt-3">
            <button type="button" aria-label="Close" onClick={close} className="grid size-9 cursor-pointer place-items-center rounded-md text-muted hover:bg-line hover:text-ink">
              <Cross />
            </button>
          </div>
          {items.map((i) => (
            <div key={i.id} hidden={i.id !== open}>
              {i.children}
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
