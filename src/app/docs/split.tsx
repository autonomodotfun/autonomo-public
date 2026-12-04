"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { CopyButton } from "@/components/copy-button";

// Code beside the words. A guide's steps sit on the left, and what you run and what comes back for the step being
// read stay in view on the right. The panel follows the page as it scrolls, and a click on a step, or on the panel's
// arrows, shows that step. Below the xl width there is no room for two columns, so each step carries its own code
// under its text, as the other guides do, and leaves out what the step above it already showed.
//
// Use it inside <Page wide> and <Section wide>.

export type SplitItem = {
  /** A short tag above the title, such as a status: "502 with next". */
  tag?: string;
  title: string;
  body: React.ReactNode;
  /** What you run for this item, by language: `{ curl: "...", JavaScript: "..." }`. */
  run?: Record<string, string>;
  /** What comes back, or the data the step is about. */
  back?: string;
  /** What `back` is, when it isn't an answer: "The typed data to sign". */
  backLabel?: string;
  /** Lines to light up in both, each named by a piece of its text. Upper and lower case count as the same. */
  lit?: string[];
};

// The language a reader picked, kept for every guide and every visit. It lives outside React so two lists on one page
// change together.
const KEY = "autonomo-docs-language";
const watchers = new Set<() => void>();
let picked: string | null = null;

function saved() {
  if (picked === null) {
    try {
      picked = localStorage.getItem(KEY) ?? "";
    } catch {
      picked = ""; // storage can be blocked: the first language is shown
    }
  }
  return picked;
}
function pick(language: string) {
  picked = language;
  try {
    localStorage.setItem(KEY, language);
  } catch {
    // not saved: the choice still holds until the page is left
  }
  watchers.forEach((tell) => tell());
}
function watch(tell: () => void) {
  watchers.add(tell);
  return () => {
    watchers.delete(tell);
  };
}

/** One block of code, with the lines that matter for the step lit and the rest dimmed. */
function Block({ label, code, lit = [], inset = false }: { label: string; code: string; lit?: string[]; inset?: boolean }) {
  const marks = lit.map((mark) => mark.toLowerCase());
  const isLit = (line: string) => marks.some((mark) => line.toLowerCase().includes(mark));
  const lines = code.split("\n");
  const some = lines.some(isLit);
  return (
    <div className={`rounded-lg border border-line ${inset ? "bg-bg" : "bg-surface"}`}>
      <div className="flex items-center justify-between gap-3 border-b border-line px-3 py-1.5">
        <span className="font-mono text-xs text-muted">{label}</span>
        <CopyButton text={code} label={`Copy: ${label}`} className="font-mono text-xs text-muted uppercase hover:text-ink" />
      </div>
      <pre className="overflow-x-auto p-4 font-mono text-[13px] leading-relaxed">
        <code>
          {lines.map((line, i) => (
            <span key={i} className={some ? (isLit(line) ? "text-accent" : "text-muted") : undefined}>
              {line}
              {i < lines.length - 1 ? "\n" : ""}
            </span>
          ))}
        </code>
      </pre>
    </div>
  );
}

/**
 * A list of steps (`numbered`) or of cases, with the code for the chosen one beside it. `label` names one item in the
 * panel's count: "Step 2 of 4".
 */
export function Split({ items, label = "Step", numbered = false }: { items: SplitItem[]; label?: string; numbered?: boolean }) {
  const [at, setAt] = useState(0);
  const rows = useRef<HTMLDivElement>(null);
  const choice = useSyncExternalStore(watch, saved, () => "");

  // Follow the reader: the step under a line a third of the way down the screen is the one shown. Only a move to
  // another step changes it, so a step picked by hand stays until the page scrolls on to the next one.
  useEffect(() => {
    const sideBySide = window.matchMedia("(min-width: 80rem)");
    let frame = 0;
    let last = -1;
    const mark = () => {
      frame = 0;
      if (!sideBySide.matches || !rows.current) return;
      const line = window.innerHeight * 0.3;
      const now = [...rows.current.querySelectorAll("[data-item]")].findIndex((row) => {
        const box = row.getBoundingClientRect();
        return box.top <= line && box.bottom > line;
      });
      if (now >= 0 && now !== last) {
        last = now;
        setAt(now);
      }
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(mark);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
  const languages = [...new Set(items.flatMap((item) => Object.keys(item.run ?? {})))];
  const language = languages.includes(choice) ? choice : languages[0];
  /** The code an item runs, in the chosen language when it has it. */
  const runOf = (item: SplitItem) => {
    if (!item.run) return null;
    const name = language in item.run ? language : Object.keys(item.run)[0];
    return { name, code: item.run[name] };
  };

  const switcher = languages.length > 1 && (
    <div role="group" aria-label="Show the code in" className="flex gap-1">
      {languages.map((name) => (
        <button
          key={name}
          type="button"
          aria-pressed={name === language}
          onClick={() => pick(name)}
          className={`rounded-md px-2.5 py-1 font-mono text-xs ${name === language ? "bg-ink text-bg" : "text-muted hover:text-ink"}`}
        >
          {name}
        </button>
      ))}
    </div>
  );

  const List = numbered ? "ol" : "ul";
  const shown = items[at];
  const shownRun = runOf(shown);
  const arrow = "flex size-7 items-center justify-center rounded-md border border-line text-muted hover:text-ink disabled:opacity-40 disabled:hover:text-muted";

  return (
    <div data-split className="xl:grid xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] xl:items-start xl:gap-8">
      <div ref={rows} className="space-y-5">
        {switcher && (
          <div className="flex items-center gap-2 text-sm text-muted xl:hidden">
            <span>Code in</span>
            {switcher}
          </div>
        )}
        <List className="space-y-8 xl:space-y-3">
          {items.map((item, i) => {
            const on = i === at;
            const run = runOf(item);
            // Under its own text, a step doesn't print again what the step right above it just showed.
            const before = i > 0 ? items[i - 1] : null;
            const sameRun = !!before && !!run && runOf(before)?.code === run.code;
            const sameBack = !!before && before.back === item.back;
            return (
              <li
                key={item.title}
                data-item
                aria-current={on ? (numbered ? "step" : "true") : undefined}
                onClick={() => setAt(i)}
                className={`space-y-3 xl:cursor-pointer xl:rounded-lg xl:border xl:p-4 ${on ? "xl:border-accent xl:bg-surface" : "xl:border-line"}`}
              >
                <div className="flex gap-3">
                  {numbered && (
                    <span
                      aria-hidden
                      className={`mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border border-line font-mono text-xs text-muted ${on ? "xl:border-brand xl:bg-brand xl:text-on-brand" : ""}`}
                    >
                      {i + 1}
                    </span>
                  )}
                  <div className="min-w-0 space-y-2">
                    {item.tag && <p className="font-mono text-xs text-accent">{item.tag}</p>}
                    <h3 className="font-medium">
                      {/* Below xl every item shows its own code, so there is nothing to choose and the title is plain text. */}
                      <span className="xl:hidden">{item.title}</span>
                      <button type="button" aria-pressed={on} onClick={() => setAt(i)} className="hidden text-left xl:inline">
                        {item.title}
                      </button>
                    </h3>
                    <div className="space-y-2 xl:text-[15px] xl:text-muted">{item.body}</div>
                  </div>
                </div>
                <div className="space-y-3 xl:hidden">
                  {run && !sameRun && <Block label={run.name} code={run.code} lit={item.lit} />}
                  {item.back && !sameBack && <Block label={item.backLabel ?? "The answer"} code={item.back} lit={item.lit} />}
                </div>
              </li>
            );
          })}
        </List>
      </div>

      <div className="hidden rounded-lg border border-line bg-surface xl:sticky xl:top-24 xl:block xl:max-h-[calc(100vh-7.5rem)] xl:overflow-y-auto">
        <div className="flex items-center gap-2 border-b border-line px-3 py-2">
          {switcher}
          <span className="ml-auto font-mono text-xs text-muted">
            {label} {at + 1} of {items.length}
          </span>
          <button type="button" aria-label={`Previous ${label.toLowerCase()}`} disabled={at === 0} onClick={() => setAt(at - 1)} className={arrow}>
            ←
          </button>
          <button type="button" aria-label={`Next ${label.toLowerCase()}`} disabled={at === items.length - 1} onClick={() => setAt(at + 1)} className={arrow}>
            →
          </button>
        </div>
        <div className="space-y-3 p-3">
          <p className="px-1 text-sm font-medium">{shown.title}</p>
          {shownRun && <Block inset label={shownRun.name} code={shownRun.code} lit={shown.lit} />}
          {shown.back && <Block inset label={shown.backLabel ?? "The answer"} code={shown.back} lit={shown.lit} />}
        </div>
      </div>
    </div>
  );
}
