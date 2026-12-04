"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { CopyButton } from "@/components/copy-button";

// The homepage's shop window: the APIs by job, and for the one picked, its example answer and price. Every card is in
// the page from the start. /#job-<id> opens that job, which the header's menu links to. The picked one opens under its
// card on a phone, under the cards on a tablet and beside them on a wide screen.

export type ShopApi = {
  slug: string;
  name: string;
  line: string;
  icon: string;
  price: string;
  tokens: string | null;
  /** The path after /x/<slug>. */
  usage: string;
  page: string;
  /** Pretty-printed JSON, cut to a few fields. Null when the API has no example answer. */
  example: string | null;
  isNew: boolean;
  official: boolean;
};
export type ShopJob = { id: string; title: string; about: string; apis: ShopApi[] };

function Icon({ d, className }: { d: string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

/** Keys quiet, text in the accent, everything else plain. */
function Json({ text }: { text: string }) {
  const parts = text.split(/("(?:[^"\\]|\\.)*"(?::)?)/);
  return (
    <pre className="max-h-100 overflow-auto px-5 pt-3 pb-5 font-mono text-[13px] leading-relaxed">
      {parts.map((p, i) => (i % 2 === 0 ? p : <span key={i} className={p.endsWith(":") ? "text-muted" : "text-accent"}>{p}</span>))}
    </pre>
  );
}

function Detail({ api, host, className = "" }: { api: ShopApi; host: string; className?: string }) {
  const address = `${host}/x/${api.slug}${api.usage}`;
  return (
    <div className={`min-w-0 overflow-hidden rounded-lg border border-line bg-surface ${className}`}>
      {/* On a phone it opens under its card, which already says this. */}
      <div className="px-5 pt-5 pb-4 max-sm:hidden">
        <h3 className="heading text-[1.75rem] leading-none">{api.name}</h3>
        <p className="mt-2 text-[15px] text-muted">{api.line}</p>
      </div>
      <div className="flex h-11 items-center gap-3 border-b border-line bg-bg pr-2 pl-5 sm:border-t">
        <code className="min-w-0 flex-1 overflow-x-auto font-mono text-[13px] whitespace-nowrap [scrollbar-width:none]">
          <span className="font-medium text-accent">GET</span> {address}
        </code>
        <CopyButton text={`https://${address}`} label={`Copy ${api.name}'s address`} className="shrink-0 cursor-pointer rounded-md border border-line bg-surface px-2.5 py-1 text-xs text-muted hover:text-ink" />
      </div>
      {api.example ? (
        <>
          <p className="px-5 pt-4 font-mono text-[11px] tracking-wide text-faint uppercase">Example answer, shortened</p>
          <Json text={api.example} />
        </>
      ) : (
        <p className="px-5 py-5 text-sm text-muted">Built and run by another team. Its page says what comes back.</p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-4">
        <p className="font-mono text-[15px] leading-tight font-medium">
          {api.price} a call
          {api.tokens && <span className="block text-xs font-normal text-muted">or {api.tokens}</span>}
        </p>
        <div className="flex gap-2">
          <Link href={api.page} className="flex h-10 items-center rounded-md border border-line px-4 text-sm hover:border-faint">
            Details
          </Link>
          {api.official && (
            <Link href="/playground" className="btn-brand flex h-10 items-center px-4 text-sm">
              Try it
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}

export function ApiShop({ jobs, host }: { jobs: ShopJob[]; host: string }) {
  const [job, setJob] = useState(jobs[0]?.id);
  // The API picked in each job, when it isn't the first. Null is "none", which only a phone or a tablet can do.
  const [picks, setPicks] = useState<Record<string, string | null>>({});

  useEffect(() => {
    const open = () => {
      const id = location.hash.match(/^#job-(\w+)$/)?.[1];
      if (id && jobs.some((j) => j.id === id)) setJob(id);
    };
    open();
    window.addEventListener("hashchange", open);
    return () => window.removeEventListener("hashchange", open);
  }, [jobs]);

  // Left and right arrows move between tabs, as the tab pattern expects.
  function onKeyDown(e: React.KeyboardEvent, i: number) {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = jobs[(i + step + jobs.length) % jobs.length];
    setJob(next.id);
    document.getElementById(`job-${next.id}`)?.focus();
  }

  return (
    <div>
      <div className="-mr-4 overflow-x-auto [scrollbar-width:none] sm:mr-0">
        <div role="tablist" aria-label="Jobs" className="flex border-b border-line whitespace-nowrap">
          {jobs.map((j, i) => (
            <button
              key={j.id}
              type="button"
              role="tab"
              id={`job-${j.id}`}
              aria-selected={j.id === job}
              aria-controls={`apis-${j.id}`}
              tabIndex={j.id === job ? 0 : -1}
              onClick={() => setJob(j.id)}
              onKeyDown={(e) => onKeyDown(e, i)}
              className={`heading -mb-px scroll-mt-32 cursor-pointer border-b-4 px-3.5 pt-3 pb-2.5 text-lg font-semibold first:pl-0 sm:px-5 sm:text-xl ${
                j.id === job ? "border-brand text-ink" : "border-transparent text-muted hover:text-ink"
              }`}
            >
              {j.title} <span className="ml-1 font-mono text-xs font-medium text-faint">{j.apis.length}</span>
            </button>
          ))}
        </div>
      </div>
      {jobs.map((j) => {
        const picked = j.apis.find((a) => a.slug === (picks[j.id] === undefined ? j.apis[0].slug : picks[j.id]));
        // A wide screen always shows one: the last one picked, or the first.
        const beside = picked ?? j.apis[0];
        return (
          <div key={j.id} role="tabpanel" id={`apis-${j.id}`} aria-labelledby={`job-${j.id}`} hidden={j.id !== job}>
            <p className="mt-6 text-[15px] text-muted">{j.about}</p>
            <div className="mt-6 grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_27rem]">
              <ul className="grid gap-4 sm:grid-cols-2">
                {j.apis.map((a) => (
                  <li key={a.slug} className="min-w-0 sm:last:odd:col-span-2">
                    <button
                      type="button"
                      aria-pressed={a === picked}
                      onClick={() => setPicks((p) => ({ ...p, [j.id]: a === picked && !window.matchMedia("(min-width: 64rem)").matches ? null : a.slug }))}
                      className="group grid w-full cursor-pointer grid-cols-[2.375rem_minmax(0,1fr)_auto] content-start gap-x-3.5 gap-y-3 rounded-lg border border-line bg-surface p-5 text-left hover:border-faint aria-pressed:border-ink aria-pressed:ring-1 aria-pressed:ring-ink sm:h-full"
                    >
                      <span className="grid h-9.5 w-9.5 place-items-center rounded-md bg-accent-soft text-accent group-aria-pressed:bg-brand group-aria-pressed:text-on-brand">
                        <Icon d={a.icon} className="h-5 w-5" />
                      </span>
                      <span className="col-start-2 row-start-1 min-w-0 sm:col-span-3 sm:col-start-1 sm:row-start-2">
                        <span className="block text-[17px] leading-tight font-semibold">
                          {a.name}
                          {a.isNew && <span className="ml-2 inline-block rounded-sm border border-accent px-1.5 py-0.5 align-[2px] font-mono text-[10px] leading-none font-medium text-accent uppercase">New</span>}
                        </span>
                        <span className="mt-1 block text-sm leading-snug text-muted">{a.line}</span>
                      </span>
                      <span className="col-start-3 row-start-1 font-mono text-sm font-medium sm:place-self-center sm:justify-self-end">{a.price}</span>
                    </button>
                    {a === picked && <Detail api={a} host={host} className="mt-4 sm:hidden" />}
                  </li>
                ))}
              </ul>
              {picked && <Detail api={picked} host={host} className="max-sm:hidden lg:hidden" />}
              <Detail api={beside} host={host} className="max-lg:hidden" />
            </div>
          </div>
        );
      })}
    </div>
  );
}
