"use client";

import { useCallback, useEffect, useState } from "react";

// Sign in with Orbio in the Playground (src/lib/agent/orbio-connect.ts). Once the free questions or reports for the day
// are used, a visitor can connect their Orbio account and keep going: the model runs on their Orbio CREDIT balance,
// and the agent's wallet still pays for the APIs. Ask and Research share one connection, so the Playground owns it.

type Status = { enabled: boolean; connected: boolean; balanceUsd?: number | null; feePercent?: number | null };
type Notice = "connected" | "cancelled" | "failed";

export type OrbioState = {
  /** Null until the status is read, and when Sign in with Orbio is off. */
  status: Status | null;
  notice: Notice | null;
  refresh: () => void;
  disconnect: () => void;
  dismiss: () => void;
};

const NOTICES: Record<Notice, string> = {
  connected: "Orbio connected. Once your free questions and reports are used, the next ones run on your Orbio balance.",
  cancelled: "Sign in with Orbio was cancelled. Nothing was connected.",
  failed: "Sign in with Orbio didn't finish. Try again in a moment.",
};

export function useOrbio(on: boolean): OrbioState {
  const [status, setStatus] = useState<Status | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const refresh = useCallback(() => {
    if (!on) return;
    fetch("/api/orbio", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<Status>) : null))
      .then((s) => setStatus(s?.enabled ? s : null))
      .catch(() => {});
  }, [on]);

  useEffect(() => {
    if (!on) return;
    refresh();
    // Coming back from Orbio: say how it went once, then take ?orbio= out of the address.
    try {
      const url = new URL(window.location.href);
      const outcome = url.searchParams.get("orbio");
      if (outcome === "connected" || outcome === "cancelled" || outcome === "failed") setNotice(outcome);
      if (outcome !== null) {
        url.searchParams.delete("orbio");
        window.history.replaceState(null, "", url);
      }
    } catch {
      // The notice is a convenience only.
    }
  }, [on, refresh]);

  const disconnect = useCallback(() => {
    setNotice(null);
    fetch("/api/orbio", { method: "DELETE" })
      .catch(() => {})
      .finally(refresh);
  }, [refresh]);

  return { status, notice, refresh, disconnect, dismiss: () => setNotice(null) };
}

const dollars = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * The Orbio part of the Playground. `need`: today's free questions or reports are used, so the sign-in is offered in
 * full; otherwise it's a single line. `left`: how many more can run on Orbio today, once known.
 */
export function OrbioBox({ orbio, need, left, back, what }: { orbio: OrbioState; need: boolean; left: number | null; back: string; what: "questions" | "reports" }) {
  const { status, notice } = orbio;
  if (!status) return null;
  const signIn = `/api/orbio/connect?back=${encodeURIComponent(back)}`;

  const noticeLine = notice && (
    <p role="status" className={`mt-3 flex items-start justify-between gap-3 rounded-md border px-3 py-2 text-sm ${notice === "connected" ? "border-accent/40 text-ink" : "border-warn/50 text-muted"}`}>
      <span>{NOTICES[notice]}</span>
      <button type="button" onClick={orbio.dismiss} aria-label="Dismiss" className="-my-1 min-h-8 px-1 text-faint hover:text-ink">
        ✕
      </button>
    </p>
  );

  if (status.connected) {
    const parts = [
      typeof status.balanceUsd === "number" ? `${dollars(status.balanceUsd)} balance` : null,
      typeof status.feePercent === "number" && status.feePercent > 0 ? `${status.feePercent}% app fee` : null,
      left !== null ? `${left} more today` : null,
    ].filter(Boolean);
    return (
      <div className="mt-3">
        {noticeLine}
        <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs text-muted">
          <span className="inline-flex items-center gap-1.5 text-ink">
            <span className="h-1.5 w-1.5 rounded-full bg-green-500" aria-hidden />
            Orbio connected
          </span>
          {parts.map((p) => (
            <span key={p}>· {p}</span>
          ))}
          <span>·</span>
          <button type="button" onClick={orbio.disconnect} className="min-h-8 underline decoration-faint underline-offset-4 hover:text-ink">
            Disconnect
          </button>
        </p>
      </div>
    );
  }

  if (!need) {
    return (
      <div className="mt-1">
        {noticeLine}
        <p className="mt-1 font-mono text-xs text-muted">
          After the free {what}, keep going on your Orbio balance.{" "}
          <a href={signIn} className="text-ink underline decoration-faint underline-offset-4 hover:decoration-ink">
            Sign in with Orbio
          </a>
        </p>
      </div>
    );
  }

  return (
    <div className="mt-4 rounded-lg border border-accent/50 bg-surface p-5">
      {noticeLine}
      <p className="font-mono text-xs tracking-[0.14em] text-accent uppercase">Keep going with Orbio</p>
      <p className="mt-2 font-semibold">Today&apos;s free {what} are used.</p>
      <p className="mt-1 text-sm text-muted">
        Sign in with Orbio and the model runs on your Orbio CREDIT balance. The agent&apos;s wallet still pays for every API call, with
        the same on-chain receipts. You approve it on orbio.so and can disconnect any time.
      </p>
      <a href={signIn} className="btn-brand mt-4 inline-flex min-h-11 w-full items-center justify-center px-5 text-sm font-semibold sm:w-auto">
        Sign in with Orbio
      </a>
    </div>
  );
}
