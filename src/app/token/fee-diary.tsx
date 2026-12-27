"use client";

import { useRef, useState } from "react";
import { PageLink } from "@/components/page-link";
import type { DiaryLine, FeeUse } from "@/data/fee-diary";

// Where the 2% goes: a card for each use, and under them the diary. A card says what the use is, and pressing it leaves
// only its lines in the diary. Without scripts every line shows.

type Use = { id: FeeUse; name: string; fact: string; text: string };
type Month = { name: string; lines: DiaryLine[] };

const dayOf = (iso: string) => new Date(`${iso}T12:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
const inner = "text-ink underline decoration-faint underline-offset-4 hover:decoration-ink";

export function FeeDiary({ uses, months }: { uses: readonly Use[]; months: Month[] }) {
  const [only, setOnly] = useState<FeeUse | null>(null);
  const diary = useRef<HTMLElement>(null);
  const names = new Map(uses.map((u) => [u.id, u.name]));
  const shown = months.map((m) => ({ ...m, lines: m.lines.filter((l) => !only || l.use === only) })).filter((m) => m.lines.length > 0);

  function press(id: FeeUse) {
    setOnly(only === id ? null : id);
    // On a phone, and on a short screen, the diary starts under the fold: bring it up, or the press seems to do nothing.
    const at = diary.current?.getBoundingClientRect().top ?? 0;
    if (only !== id && at > window.innerHeight * 0.6) {
      diary.current?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }
  }

  return (
    <>
      <ul id="fees" className="grid scroll-mt-24 gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3">
        {uses.map((u) => (
          <li key={u.id} className="min-w-0">
            <button
              type="button"
              aria-pressed={only === u.id}
              onClick={() => press(u.id)}
              className="flex h-full w-full cursor-pointer flex-wrap items-baseline justify-between gap-x-4 rounded-lg border border-line bg-surface p-4 text-left hover:border-faint aria-pressed:border-accent aria-pressed:ring-1 aria-pressed:ring-accent sm:flex-col sm:flex-nowrap sm:justify-start sm:p-6"
            >
              <span className="font-semibold sm:text-[15px] sm:font-medium sm:text-muted">{u.name}</span>
              <span className="text-[15px] font-medium text-accent sm:mt-2 sm:text-[1.625rem] sm:leading-tight sm:font-semibold sm:tracking-[-0.02em] sm:text-ink">{u.fact}</span>
              <span className="mt-1.5 w-full text-[15px] leading-snug text-muted sm:mt-3 sm:leading-relaxed">{u.text}</span>
            </button>
          </li>
        ))}
      </ul>

      <section id="buybacks" ref={diary} className="mt-16 scroll-mt-24 sm:mt-20">
        <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
          <div>
            <h2 className="heading section-title">{only ? names.get(only) : "By date"}</h2>
            <p className="mt-3 text-muted" aria-live="polite">
              {only ? "Showing only this card's lines." : "The day each thing was paid or went live, newest first. Press a card above to see only its lines."}
            </p>
          </div>
          {only && (
            <button type="button" onClick={() => setOnly(null)} className={`cursor-pointer text-sm ${inner}`}>
              Show everything
            </button>
          )}
        </div>

        <div className="mt-8 border-b border-line">
          {shown.map((m) => (
            <div key={m.name} className="border-t border-line pt-5 pb-3 lg:grid lg:grid-cols-[11.5rem_minmax(0,1fr)] lg:pt-0 lg:pb-0">
              <h3 className="heading text-xl lg:sticky lg:top-24 lg:self-start lg:py-5 lg:text-[1.375rem] lg:leading-[1.2]">{m.name}</h3>
              <ol className="divide-y divide-line">
                {m.lines.map((l) => (
                  <li key={l.text} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1.5 py-4 text-[15px] leading-relaxed sm:grid-cols-[3.75rem_10.5rem_minmax(0,1fr)_auto] sm:gap-x-4 sm:py-5">
                    {l.day ? (
                      <time dateTime={l.day} className="font-mono text-sm text-muted">
                        {dayOf(l.day)}
                      </time>
                    ) : (
                      <span className="hidden sm:block" />
                    )}
                    <span className={`font-medium text-accent ${l.day ? "" : "max-sm:col-span-2"}`}>{l.use ? names.get(l.use) : "Launch"}</span>
                    <div className="col-span-3 row-start-2 sm:col-span-1 sm:row-start-auto">
                      <p>{l.text}</p>
                      {l.links && (
                        <p className="mt-1.5 flex flex-wrap gap-x-5 gap-y-1 text-sm">
                          {l.links.map((k) => (
                            <a key={k.href} href={k.href} className={inner}>
                              {k.label}
                            </a>
                          ))}
                        </p>
                      )}
                      {l.parts && (
                        <dl className="mt-3 grid gap-x-6 gap-y-2.5 sm:grid-cols-[auto_minmax(0,1fr)]">
                          {l.parts.map((p) => (
                            <div key={p.name} className="sm:contents">
                              <dt className="font-medium">{p.name}</dt>
                              <dd className="text-muted">{p.does}</dd>
                            </div>
                          ))}
                        </dl>
                      )}
                    </div>
                    {l.link &&
                      (l.link.href.startsWith("/") ? (
                        <PageLink href={l.link.href} aria-label={`${l.link.label}: ${l.text}`} className={`col-start-3 row-start-1 text-sm sm:col-start-4 ${inner}`}>
                          {l.link.label}
                        </PageLink>
                      ) : (
                        <a href={l.link.href} aria-label={`${l.link.label}: ${l.text}`} className={`col-start-3 row-start-1 text-sm sm:col-start-4 ${inner}`}>
                          {l.link.label}
                        </a>
                      ))}
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}
