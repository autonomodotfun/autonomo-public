"use client";

import { initBotId } from "botid/client/core";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { DOCS_HISTORY_TURNS, DOCS_QUESTION_CHARS, type DocsEvent, type DocsTurn } from "@/lib/docs/docs-events";
import { searchTerms, type DocsSource, type SearchHit } from "@/lib/docs/docs-text";
import { Code } from "../ui";
import { answerBlocks } from "./answer";

// The docs search page: as the visitor types, the sections that match (/api/docs/search, free); on Enter, the docs
// agent answers from every page (/api/docs/ask) and links the sections it used. Follow-ups carry the last few turns.

type Turn = { question: string; answer: string; sources: DocsSource[]; state: "waiting" | "writing" | "done" | "fail"; detail?: string };

const SEARCH_DELAY_MS = 200;

// Vercel BotID's browser check, for questions to the agent only. It's started here rather than in
// instrumentation-client.ts, which runs on every page: it wraps fetch and XMLHttpRequest, and the rest of the site
// (wallet sign-in included) has no need for that. Its script loads with the first question, and the route turns
// away a question that didn't pass (src/app/api/docs/ask/route.ts). Off in `next dev`.
let botIdStarted = false;
function startBotId() {
  if (botIdStarted) return;
  botIdStarted = true;
  initBotId({ protect: [{ path: "/api/docs/ask", method: "POST" }] });
}

export function DocsSearch() {
  const [draft, setDraft] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [left, setLeft] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const busy = turns.some((t) => t.state === "waiting" || t.state === "writing");

  // A link from the docs home (/docs/search?q=…) starts with its words searched, not asked: asking is the visitor's call.
  useEffect(() => {
    startBotId();
    const q = new URLSearchParams(window.location.search).get("q");
    if (q) setDraft(q.slice(0, DOCS_QUESTION_CHARS));
  }, []);

  useEffect(() => {
    const q = draft.trim();
    if (!searchTerms(q).length) {
      setHits(null);
      setSearchError(null);
      return;
    }
    const stop = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/docs/search?q=${encodeURIComponent(q)}`, { signal: stop.signal });
        const body = (await res.json()) as { hits?: SearchHit[]; error?: string };
        setHits(body.hits ?? []);
        setSearchError(body.error ?? null);
      } catch (e) {
        if (!stop.signal.aborted) setSearchError("Search isn't answering. Check your connection.");
      }
    }, SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [draft]);

  const update = (i: number, change: Partial<Turn> | ((t: Turn) => Partial<Turn>)) =>
    setTurns((all) => all.map((t, j) => (j === i ? { ...t, ...(typeof change === "function" ? change(t) : change) } : t)));

  async function ask(text: string) {
    const question = text.trim();
    if (question.length < 3 || busy) return;
    const history: DocsTurn[] = turns.filter((t) => t.state === "done").slice(-DOCS_HISTORY_TURNS).map(({ question, answer }) => ({ question, answer }));
    const i = turns.length;
    setTurns((all) => [...all, { question, answer: "", sources: [], state: "waiting" }]);
    setDraft("");
    try {
      const res = await fetch("/api/docs/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question, history }) });
      if (!res.ok || !res.body) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        update(i, { state: "fail", detail: body?.error ?? "The agent isn't answering. Try again in a moment." });
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let finished = false;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const e = JSON.parse(line) as DocsEvent;
          if (e.type === "text") update(i, (t) => ({ answer: t.answer + e.delta, state: "writing" }));
          else if (e.type === "answer") {
            finished = true;
            update(i, { answer: e.text, sources: e.sources, state: "done" });
            setLeft(e.left);
          } else if (e.type === "fail") {
            finished = true;
            update(i, { state: "fail", detail: e.detail });
          }
        }
      }
      if (!finished) update(i, { state: "fail", detail: "The answer was cut off. Try again." });
    } catch {
      update(i, { state: "fail", detail: "The connection dropped before the answer finished. Try again." });
    } finally {
      input.current?.focus();
    }
  }

  const started = turns.length > 0;
  const terms = searchTerms(draft);

  return (
    <div className="space-y-6">
      {started && (
        <ol className="space-y-8" aria-live="polite">
          {turns.map((turn, i) => (
            <TurnView key={i} turn={turn} />
          ))}
        </ol>
      )}

      <form
        className={`flex gap-2 rounded-lg border bg-surface p-2 ${busy ? "border-line" : "border-accent"}`}
        onSubmit={(e) => {
          e.preventDefault();
          ask(draft);
        }}
      >
        <input
          ref={input}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          maxLength={DOCS_QUESTION_CHARS}
          disabled={busy}
          autoFocus
          placeholder={busy ? "Reading the docs…" : started ? "Ask a follow-up, or search again…" : "How do I pay for an API privately?"}
          className="min-h-12 min-w-0 flex-1 bg-transparent px-3 text-base outline-none placeholder:text-muted"
          aria-label="Search the docs or ask a question"
        />
        <button className="btn-brand inline-flex min-h-12 items-center justify-center gap-2 px-5 sm:px-7" disabled={busy || draft.trim().length < 3}>
          {busy && <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-on-brand border-t-transparent" />}
          {busy ? "Reading" : "Ask"}
        </button>
      </form>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-sm text-muted">
        <p>Type to search. Press Enter to ask the docs agent, which answers from every guide.</p>
        <p className="flex gap-4">
          {left !== null && <span>{left === 1 ? "1 question" : `${left} questions`} left today</span>}
          {started && !busy && (
            <button type="button" onClick={() => setTurns([])} className="underline hover:text-ink">
              New question
            </button>
          )}
        </p>
      </div>

      {searchError && <p className="text-sm text-muted">{searchError}</p>}
      {hits && !searchError && (
        <section aria-label="Matching sections" className="space-y-2">
          <h2 className="font-mono text-xs tracking-wide text-accent uppercase">Matching sections</h2>
          {hits.length === 0 ? (
            <p className="text-muted">No section has those words. Press Enter to ask the agent instead.</p>
          ) : (
            <ul className="divide-y divide-line border-y border-line">
              {hits.map((hit) => (
                <li key={hit.href}>
                  <Link href={hit.href} className="block py-3 no-underline hover:bg-surface">
                    <span className="font-medium text-ink">
                      {hit.page}
                      {hit.title && <span className="text-muted"> › {hit.title}</span>}
                    </span>
                    <span className="mt-1 block text-sm text-muted">
                      <Marked text={hit.snippet} terms={terms} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

function TurnView({ turn }: { turn: Turn }) {
  return (
    <li className="space-y-3">
      <p className="font-medium text-ink">{turn.question}</p>
      {turn.state === "waiting" && (
        <p className="flex items-center gap-2 text-muted">
          <span className="h-4 w-4 flex-none animate-spin rounded-full border-2 border-accent border-t-transparent" aria-hidden />
          Reading the docs…
        </p>
      )}
      {turn.answer && turn.state !== "fail" && (
        <div className="space-y-3 border-l-2 border-accent pl-4">
          <Answer text={turn.answer} />
        </div>
      )}
      {turn.state === "fail" && <p className="text-muted">{turn.detail}</p>}
      {turn.state === "done" && turn.sources.length > 0 && (
        <div className="text-sm">
          <p className="font-mono text-xs tracking-wide text-accent uppercase">From the docs</p>
          <ul className="mt-1 space-y-1">
            {turn.sources.map((s) => (
              <li key={s.href}>
                <Link href={s.href}>{s.label}</Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </li>
  );
}

/** The search words in a snippet, highlighted. */
function Marked({ text, terms }: { text: string; terms: string[] }) {
  if (!terms.length) return <>{text}</>;
  const pattern = new RegExp(`(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  return (
    <>
      {text.split(pattern).map((part, i) =>
        i % 2 ? (
          <mark key={i} className="bg-transparent font-medium text-ink">
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  );
}

/** The agent's answer (answer.ts), built as elements, never as HTML. */
function Answer({ text }: { text: string }) {
  return (
    <>
      {answerBlocks(text).map((block, i) => {
        if (block.kind === "code") return <Code key={i} code={block.code} lang={block.lang} />;
        if (block.kind === "p")
          return (
            <p key={i}>
              {block.lines.map((l, k) => (
                <span key={k}>
                  {k > 0 && <br />}
                  <Inline text={l} />
                </span>
              ))}
            </p>
          );
        const items = block.items.map((item, k) => (
          <li key={k}>
            <Inline text={item} />
          </li>
        ));
        return block.kind === "ul" ? (
          <ul key={i} className="list-disc space-y-1 pl-5">
            {items}
          </ul>
        ) : (
          <ol key={i} start={block.start} className="list-decimal space-y-1 pl-5">
            {items}
          </ol>
        );
      })}
    </>
  );
}

/** `code`, [links](/docs/…) and **bold** (shown plain) inside a line. A link goes only to the site or to https. */
function Inline({ text }: { text: string }) {
  const out: React.ReactNode[] = [];
  const pattern = /`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*/g;
  let last = 0;
  for (const m of text.matchAll(pattern)) {
    const at = m.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    if (m[1] !== undefined) out.push(<code key={at} className="rounded bg-surface px-1 font-mono text-[0.9em]">{m[1]}</code>);
    else if (m[2] !== undefined) {
      const href = m[3];
      if (href.startsWith("/") && !href.startsWith("//")) out.push(<Link key={at} href={href}>{m[2]}</Link>);
      else if (href.startsWith("https://")) out.push(<a key={at} href={href} target="_blank" rel="noopener noreferrer">{m[2]}</a>);
      else out.push(m[2]);
    } else out.push(m[4]);
    last = at + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}
