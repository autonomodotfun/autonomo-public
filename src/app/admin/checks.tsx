"use client";

import { useCallback, useRef, useState } from "react";
import { checkKey, CHECKS_MAX, verdictOf, type BatchLine, type Check, type CheckRequest, type DraftText, type ReviewKind, type Step, type SubmissionFacts, type Verdict } from "@/lib/admin/review";
import { codeBox } from "./panels";
import { Spinner } from "./spinner";

// Runs the live checks from the page (/admin/check) and shows each one as it comes in. A button pressed meanwhile
// doesn't wait for them, and a decision doesn't run the others again.

/** What can be checked: `version` changes when the thing itself does, so it's checked again. */
export type Checkable = { kind: ReviewKind; id: number; key: string; version: string; steps: Step[] };

export type Result = {
  state: "running" | "done" | "failed";
  /** Why it failed. */
  error?: string;
  path: string;
  checks: Record<string, Check>;
  facts?: SubmissionFacts;
  /** Undefined until it's in; null when there's none. */
  draft?: DraftText | null;
  drafting: boolean;
};

type Options = { path?: string; draft?: boolean };
type Job = { item: Checkable; options: Options; run: number };

const resultKey = (item: Checkable) => `${item.key}@${item.version}`;

export function useChecks() {
  const [results, setResults] = useState<Record<string, Result>>({});
  const waiting = useRef<Job[]>([]);
  const runs = useRef(new Map<string, number>());

  /** Changes one job's result, unless it has been started again since. */
  const update = useCallback((job: Job, change: (r: Result) => Result) => {
    const key = resultKey(job.item);
    if (runs.current.get(key) === job.run) setResults((all) => (all[key] ? { ...all, [key]: change(all[key]) } : all));
  }, []);

  const send = useCallback(
    async (jobs: Job[]) => {
      const byKey = new Map(jobs.map((job) => [checkKey(job.item), job]));
      const finish = (job: Job, error?: string) => {
        byKey.delete(checkKey(job.item));
        // A draft that never came is none, so it isn't asked for over and over.
        update(job, (r) => ({ ...r, state: error ? "failed" : "done", error, drafting: false, draft: r.drafting ? (r.draft ?? null) : r.draft }));
      };
      // The server stops starting new ones when a request gets long, so what's left is asked for again.
      while (byKey.size) {
        const before = byKey.size;
        // Not one that has been started again since: that one is in a request of its own.
        const left = [...byKey.values()].filter((job) => runs.current.get(resultKey(job.item)) === job.run);
        if (!left.length) return;
        for (const job of left) update(job, (r) => ({ ...r, checks: {} }));
        const error = await check(left.slice(0, CHECKS_MAX), (line) => {
          const job = byKey.get(line.key);
          if (!job) return;
          if ("done" in line) return finish(job, line.gone ? "It isn't waiting any more. Refresh the page." : undefined);
          update(job, (r) => {
            if ("check" in line) return { ...r, checks: { ...r.checks, [line.check.id]: line.check } };
            if ("facts" in line) return { ...r, facts: line.facts };
            return { ...r, draft: line.draft, drafting: false };
          });
        });
        if (error || byKey.size === before) for (const job of [...byKey.values()]) finish(job, error ?? CUT_OFF);
      }
    },
    [update],
  );

  /** Checks one thing. Those started together go out in one request. */
  const run = useCallback(
    (item: Checkable, options: Options = {}) => {
      const key = resultKey(item);
      const id = (runs.current.get(key) ?? 0) + 1;
      runs.current.set(key, id);
      setResults((all) => ({
        ...all,
        // The form a submission is published with stays while it's checked again.
        [key]: { state: "running", path: options.path ?? "", checks: {}, facts: all[key]?.facts, draft: all[key]?.draft, drafting: Boolean(options.draft) },
      }));
      waiting.current.push({ item, options, run: id });
      if (waiting.current.length === 1) queueMicrotask(() => void send(waiting.current.splice(0)));
    },
    [send],
  );

  const started = useCallback((item: Checkable) => runs.current.has(resultKey(item)), []);
  return { run, started, resultOf: (item: Checkable): Result | undefined => results[resultKey(item)] };
}

const CUT_OFF = "The checks were cut off. Check again.";

/** Reads several things' checks, line by line. Answers why it stopped, or nothing when it got to the end. */
async function check(jobs: Job[], onLine: (line: BatchLine) => void): Promise<string | undefined> {
  const items: CheckRequest[] = jobs.map(({ item, options }) => ({ kind: item.kind, id: item.id, path: options.path, draft: options.draft }));
  try {
    const res = await fetch("/admin/check", {
      method: "POST",
      headers: { "x-autonomo-admin": "1", "content-type": "application/json" },
      body: JSON.stringify({ items }),
      cache: "no-store",
    });
    if (res.status === 429) return "Too many requests from here in the last minute. Wait a minute, then check again.";
    if (!res.ok || !res.body) return `The checks answered ${res.status}. Reload the page.`;
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let rest = "";
    for (;;) {
      const { done, value } = await reader.read();
      rest += value ?? "";
      const lines = rest.split("\n");
      rest = lines.pop()!;
      for (const line of lines) if (line) onLine(JSON.parse(line) as BatchLine);
      if (done) return undefined;
    }
  } catch {
    return CUT_OFF;
  }
}

// ---------- showing them ----------

const NO_ANSWER: Pick<Check, "state" | "text"> = { state: "look", text: "No answer. Check again." };

/** The verdict so far, or null while it's being checked. */
export function verdictFor(result: Result | undefined, steps: Step[]): Verdict | null {
  if (!result || result.state === "running") {
    // The text can still be on its way with every check in.
    if (!result || steps.some((s) => !result.checks[s.id])) return null;
  }
  return verdictOf(steps.map((s) => result.checks[s.id] ?? NO_ANSWER));
}

const VERDICTS: Record<Verdict, { text: string; color: string }> = {
  ready: { text: "Ready", color: "text-green-700 dark:text-green-400" },
  look: { text: "Look closer", color: "text-accent" },
  problem: { text: "Problem", color: "text-warn" },
};

export function VerdictWord({ verdict, checking }: { verdict: Verdict | null; checking: boolean }) {
  if (!verdict) {
    return (
      <span className="inline-flex items-center gap-2 whitespace-nowrap text-muted">
        {checking && <Spinner />}
        {checking ? "Checking" : "Not checked"}
      </span>
    );
  }
  return <span className={`whitespace-nowrap ${VERDICTS[verdict].color}`}>{VERDICTS[verdict].text}</span>;
}

const MARKS: Record<Check["state"], { mark: string; color: string; said: string }> = {
  pass: { mark: "✓", color: "text-green-700 dark:text-green-400", said: "Good" },
  look: { mark: "!", color: "text-accent", said: "Look closer" },
  fail: { mark: "✕", color: "text-warn", said: "Problem" },
  info: { mark: "i", color: "text-muted", said: "Note" },
};

/** Every check of one thing, in order: turning until its answer is in. What was found opens under it, and is open
 * already when it needs a look. */
export function CheckList({ result, steps }: { result: Result | undefined; steps: Step[] }) {
  const running = result?.state === "running";
  return (
    <ul className="-my-1">
      {steps.map((s) => {
        const found = result?.checks[s.id];
        const c = found ?? (result && !running ? NO_ANSWER : null);
        const m = c && MARKS[c.state];
        const line = (
          <>
            <span className={`w-5 shrink-0 text-center font-bold ${m?.color ?? "text-muted"}`}>
              {m ? (
                <>
                  <span aria-hidden>{m.mark}</span>
                  <span className="sr-only">{m.said}:</span>
                </>
              ) : running ? (
                <Spinner className="inline size-4" />
              ) : (
                <span aria-hidden>·</span>
              )}
            </span>
            <span className="min-w-0 flex-1">{s.label}</span>
          </>
        );
        if (!c || !m) {
          return (
            <li key={s.id} className="flex items-baseline gap-3 py-1.5">
              {line}
            </li>
          );
        }
        return (
          <li key={s.id}>
            <details key={c.state} open={c.state === "look" || c.state === "fail"} className="group">
              <summary className="flex cursor-pointer list-none items-baseline gap-3 py-1.5 [&::-webkit-details-marker]:hidden">
                {line}
                <span aria-hidden className="shrink-0 self-center text-muted transition-transform group-open:rotate-90">
                  ›
                </span>
              </summary>
              <div className="pb-2 pl-8 text-base">
                <p className={`break-words ${c.state === "pass" || c.state === "info" ? "text-ink/80" : m.color}`}>{c.text}</p>
                {found?.lines && found.lines.length > 0 && (
                  <ul className="mt-1.5 grid gap-1 break-words text-ink/80">
                    {found.lines.map((l) => (
                      <li key={l}>{l}</li>
                    ))}
                  </ul>
                )}
                {found?.preview && (
                  <>
                    <p className="mt-2">What it answered</p>
                    <pre className="mt-1.5 max-h-56 overflow-auto rounded-md border border-line bg-surface p-3 font-mono text-[15px] break-all whitespace-pre-wrap">{found.preview}</pre>
                  </>
                )}
              </div>
            </details>
          </li>
        );
      })}
    </ul>
  );
}

/** Runs a thing's checks again: for an API, at a path of its own that really answers. */
export function CheckAgain({ result, withPath, initialPath = "", onRun }: { result: Result | undefined; withPath: boolean; initialPath?: string; onRun: (path: string) => void }) {
  const [path, setPath] = useState(initialPath);
  const running = result?.state === "running";
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!running) onRun(path.trim());
      }}
    >
      <div className="flex flex-wrap items-end gap-2.5">
        {withPath && (
          <label className="min-w-44 flex-[999_1_11rem]">
            <span className="mb-1.5 block text-base text-ink/90">Test call to this path</span>
            <input value={path} onChange={(e) => setPath(e.target.value)} placeholder="/forecast?city=Lisbon" spellCheck={false} autoComplete="off" className={codeBox} />
          </label>
        )}
        <button disabled={running} className={`inline-flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-md border border-faint/60 px-4 font-medium hover:border-faint disabled:cursor-wait disabled:opacity-60 ${withPath ? "grow" : "w-full"}`}>
          {running && <Spinner />}
          {running ? "Checking" : result ? "Check again" : "Check it now"}
        </button>
      </div>
      {result?.state === "failed" && (
        <p role="alert" className="mt-2 text-base text-warn">
          {result.error}
        </p>
      )}
    </form>
  );
}
