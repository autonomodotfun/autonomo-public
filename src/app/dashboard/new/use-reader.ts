"use client";

import { useEffect, useRef, useState } from "react";
import type { ListingEvent, ListingRequest } from "@/lib/gateway/listing-events";

type Step = Extract<ListingEvent, { type: "step" }>["step"];

/** Has an API read by /api/listing/read and passes on what it finds, one event at a time. */
export function useReader() {
  // What it's doing now, or null when it's done.
  const [step, setStep] = useState<Step | null>(null);
  const running = useRef<AbortController | null>(null);

  function stop() {
    running.current?.abort();
    running.current = null;
    setStep(null);
  }
  useEffect(() => () => running.current?.abort(), []);

  /** `fail` gets what went wrong when the reading itself broke off. A new reading ends the one before it. */
  async function read(ask: ListingRequest, on: (e: ListingEvent) => void, fail: (text: string) => void) {
    running.current?.abort();
    const run = new AbortController();
    running.current = run;
    setStep("call");
    let finished = false;
    try {
      const res = await fetch("/api/listing/read", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(ask), signal: run.signal });
      if (!res.ok || !res.body) {
        finished = true;
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        return fail(body?.error ?? "That didn't work. Try again in a moment.");
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim() || run.signal.aborted) continue;
          const e = JSON.parse(line) as ListingEvent;
          if (e.type === "step") setStep(e.step);
          else if (e.type === "done") finished = true;
          on(e);
        }
      }
    } catch {
      // Left out when it was stopped on purpose, below.
    } finally {
      if (running.current === run) {
        running.current = null;
        setStep(null);
        if (!finished && !run.signal.aborted) fail("The connection broke off. Try again.");
      }
    }
  }

  return { step, read, stop };
}
