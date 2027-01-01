"use client";

import { useState } from "react";
import { CopyButton } from "@/components/copy-button";

// Under a finished report: makes its public page, only when pressed (src/lib/agent/report-share.ts), then offers the link.

type Share = { kind: "idle" } | { kind: "working" } | { kind: "done"; url: string; post: string } | { kind: "error"; message: string };

const button = "inline-flex min-h-11 items-center justify-center rounded-md border border-line px-4 text-base hover:border-accent hover:text-accent";

/** `note`: what pressing the button tells this site, for a report that was asked privately. The request then carries no
 * cookie, which could name a wallet, and no referrer. */
export function ShareReport({ ticket, name, note }: { ticket: string; name: string; note?: string }) {
  const [share, setShare] = useState<Share>({ kind: "idle" });

  async function make() {
    if (share.kind === "working") return;
    setShare({ kind: "working" });
    try {
      const res = await fetch("/api/research/share", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ticket }), ...(note ? { credentials: "omit" as const, referrerPolicy: "no-referrer" as const, cache: "no-store" as const } : {}) });
      const body = await res.json().catch(() => null);
      if (res.ok && typeof body?.path === "string") setShare({ kind: "done", url: new URL(body.path, window.location.origin).href, post: String(body.post ?? "") });
      else setShare({ kind: "error", message: body?.error ?? "The link couldn't be made. Try again in a moment." });
    } catch {
      setShare({ kind: "error", message: "Couldn't reach Autonomo. Check your connection and try again." });
    }
  }

  return (
    <section aria-label="Share this report" className="mt-6 rounded-lg border border-line bg-surface p-5 sm:p-6">
      <h3 className="heading text-xl">Share this report</h3>
      {share.kind === "done" ? (
        <div role="status">
          <p className="mt-2 text-base text-muted">Anyone with this link sees the short version for 30 days.</p>
          <p className="mt-3 font-mono text-base break-all">{share.url}</p>
          <div className="mt-4 flex flex-wrap gap-3">
            <a
              href={`https://x.com/intent/post?text=${encodeURIComponent(share.post)}&url=${encodeURIComponent(share.url)}`}
              target="_blank"
              rel="noreferrer"
              className="btn-brand inline-flex min-h-11 items-center px-5 text-base"
            >
              Post on X
            </a>
            <CopyButton text={share.url} label="Copy the link" caption="Copy link" className={button} />
            <a href={share.url} target="_blank" rel="noreferrer" className={button}>
              See the page
            </a>
          </div>
        </div>
      ) : (
        <>
          <p className="mt-2 max-w-3xl text-base text-muted">
            Makes a public page for {name} with the result, the score and the main warnings. The details stay here, and nothing says who made it.
          </p>
          {note && <p className="mt-2 max-w-3xl text-base text-accent">{note}</p>}
          <button type="button" onClick={make} disabled={share.kind === "working"} className={`${button} mt-4 disabled:opacity-60`}>
            {share.kind === "working" ? "Making the link…" : "Create a public link"}
          </button>
          {share.kind === "error" && (
            <p role="alert" className="mt-3 text-base text-warn">
              {share.message}
            </p>
          )}
        </>
      )}
    </section>
  );
}
