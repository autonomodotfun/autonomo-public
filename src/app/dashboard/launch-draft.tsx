"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { clearDraft, dollars, readDraft, type LaunchDraft } from "@/lib/launch-draft";

/** Signed out, with a launch started on the homepage: says it's kept, and lets the visitor drop it. */
export function DraftWaiting() {
  const [draft, setDraft] = useState<LaunchDraft | null>(null);
  useEffect(() => setDraft(readDraft()), []);
  if (!draft) return null;
  return (
    <div className="mt-6 rounded-lg border border-accent bg-accent-soft p-4 text-sm" role="status">
      <p className="font-medium">Sign in and this is filled in for you.</p>
      <p className="mt-1 font-mono text-xs break-all text-muted">
        {draft.url} · {dollars(Number(draft.priceUsd))} a call
      </p>
      <button
        type="button"
        onClick={() => {
          clearDraft();
          setDraft(null);
        }}
        className="mt-2 text-xs text-muted underline hover:text-ink"
      >
        Start over
      </button>
    </div>
  );
}

/** Signed in, with a launch started on the homepage: goes on to the form. */
export function ResumeLaunch() {
  const router = useRouter();
  useEffect(() => {
    if (readDraft()) router.replace("/dashboard/new");
  }, [router]);
  return null;
}
