"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

// The moving part of <Term>: a mouse opens the meaning on hover, a keyboard on focus, a finger on tap (tap again, tap
// elsewhere, scroll or Escape closes it). Screen readers get the meaning as the word's description, open or not.

export function TermTip({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const hovering = useRef(false);
  const id = useId();

  // Under the word, or over it when there's no room below, and always inside the window.
  useLayoutEffect(() => {
    const b = button.current;
    const t = tip.current;
    if (!open || !b || !t) return;
    const r = b.getBoundingClientRect();
    const left = Math.max(10, Math.min(r.left + r.width / 2 - t.offsetWidth / 2, window.innerWidth - t.offsetWidth - 10));
    const top = r.bottom + t.offsetHeight + 16 > window.innerHeight ? r.top - t.offsetHeight - 8 : r.bottom + 8;
    t.style.left = `${left}px`;
    t.style.top = `${top}px`;
    t.dataset.on = "";
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    const onDown = (e: PointerEvent) => !button.current?.contains(e.target as Node) && close();
    window.addEventListener("scroll", close, { passive: true, capture: true });
    window.addEventListener("resize", close);
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("scroll", close, { capture: true });
      window.removeEventListener("resize", close);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  return (
    <>
      <button
        ref={button}
        type="button"
        className="term"
        aria-describedby={id}
        onPointerEnter={(e) => {
          if (e.pointerType !== "mouse") return;
          hovering.current = true;
          setOpen(true);
        }}
        onPointerLeave={(e) => {
          if (e.pointerType !== "mouse") return;
          hovering.current = false;
          setOpen(false);
        }}
        onFocus={(e) => e.currentTarget.matches(":focus-visible") && setOpen(true)}
        onBlur={() => !hovering.current && setOpen(false)}
        onClick={() => setOpen((o) => hovering.current || !o)}
      >
        {children}
      </button>
      <span id={id} hidden>
        {text}
      </span>
      {open &&
        createPortal(
          <span ref={tip} aria-hidden className="term-tip">
            <b>{title}</b>
            {text}
          </span>,
          document.body,
        )}
    </>
  );
}
