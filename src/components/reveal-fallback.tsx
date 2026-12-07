"use client";

import { useEffect } from "react";

// The scroll reveal (globals.css) for browsers without scroll-driven animations: Firefox and Safari before 26. Chrome,
// Edge and Safari 26 run it in CSS alone, and this does nothing there. Here a part is hidden only once this script
// runs, and only when it starts below the fold, so a page without JavaScript shows everything. Parts inside a box that
// clips or scrolls are left as they are, as in the CSS.
const PARTS = ".reveal, .reveal-each > *";
const CLIPPED = '[class*="overflow-hidden"], [class*="overflow-auto"], [class*="overflow-scroll"], [class*="overflow-x-"], [class*="overflow-y-"], .truncate';

export function RevealFallback() {
  useEffect(() => {
    if (CSS.supports("animation-timeline: view()") || !("IntersectionObserver" in window)) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const seen = new WeakSet<Element>();
    // A part plays once a little of it is on screen, not the instant its top edge appears.
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          e.target.classList.replace("reveal-wait", "reveal-in");
          io.unobserve(e.target);
        }
      },
      { rootMargin: "0px 0px -10% 0px" },
    );
    const scan = () => {
      for (const el of document.querySelectorAll(PARTS)) {
        if (seen.has(el)) continue;
        seen.add(el);
        if (el.parentElement?.closest(CLIPPED) || el.getBoundingClientRect().top < innerHeight) continue;
        el.classList.add("reveal-wait");
        io.observe(el);
      }
    };
    // Pages change and stream in without a reload: look again, at most once a frame.
    let queued = 0;
    const mo = new MutationObserver(() => {
      if (!queued) queued = requestAnimationFrame(() => ((queued = 0), scan()));
    });
    scan();
    mo.observe(document.body, { childList: true, subtree: true });
    return () => {
      io.disconnect();
      mo.disconnect();
      cancelAnimationFrame(queued);
    };
  }, []);
  return null;
}
