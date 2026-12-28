"use client";

import { Link } from "./link";
import { createContext, useCallback, useContext, useRef, useState } from "react";
import type { ActionResult } from "@/lib/admin/review";

// What came of a button, shown in a corner so it's seen wherever the button was. Good news leaves on its own; a
// problem stays until it's closed.

type Toast = ActionResult & { id: number };
const SHOWN_MS = 9_000;

const ToastContext = createContext<(result: ActionResult) => void>(() => {});
export const useToast = () => useContext(ToastContext);

export function Toasts({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(1);
  const close = useCallback((id: number) => setToasts((all) => all.filter((t) => t.id !== id)), []);
  const show = useCallback(
    (result: ActionResult) => {
      const id = next.current++;
      setToasts((all) => [...all.slice(-3), { ...result, id }]);
      if (result.ok) setTimeout(() => close(id), SHOWN_MS);
    },
    [close],
  );

  return (
    <ToastContext value={show}>
      {children}
      <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex flex-col items-center gap-2 p-4 sm:items-end">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-lg border border-l-4 bg-surface p-4 text-base shadow-lg ${t.ok ? "border-line border-l-green-600 dark:border-l-green-400" : "border-line border-l-warn"}`}
          >
            <p className="min-w-0 flex-1 break-words">
              {!t.ok && <span className="sr-only">Problem: </span>}
              {t.message}{" "}
              {t.href && (
                <Link href={t.href} className="underline">
                  {t.hrefLabel ?? "Open it"}
                </Link>
              )}
            </p>
            <button type="button" onClick={() => close(t.id)} aria-label="Close" className="cursor-pointer px-1 text-lg leading-none text-muted hover:text-ink">
              ×
            </button>
          </div>
        ))}
      </div>
    </ToastContext>
  );
}
