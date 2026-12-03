"use client";

import { useEffect, useState } from "react";
import { since, type ReviewKind } from "@/lib/admin/review";
import { approveGateways } from "./actions";
import { useChecks, VerdictPill, verdictFor } from "./checks";
import { ActionForm, SubmitButton } from "./forms";
import type { ReviewItem } from "./items";
import { ApiReview, PayoutReview, SubmissionReview } from "./reviews";

const KINDS: Record<ReviewKind, { one: string; many: string }> = {
  api: { one: "API", many: "APIs" },
  submission: { one: "Submission", many: "Submissions" },
  payout: { one: "Payout", many: "Payouts" },
};

// Checked without being opened; the rest of a longer queue is checked when it's opened.
const CHECKED = 30;
// The same for the listing text the model drafts.
const DRAFTED = 10;

/** What's waiting, beside the one being looked at. Deciding one shows the next. `now` is when the page was made. */
export function Inbox({ items, now }: { items: ReviewItem[]; now: number }) {
  const { run, started, resultOf } = useChecks();
  const [kind, setKind] = useState<ReviewKind | "all">("all");
  // Not in the address: changing that while an action is finishing has Next load the page again.
  const [chosen, setChosen] = useState<string | undefined>();
  // On a phone the list and the item take turns.
  const [open, setOpen] = useState(false);
  const [decided, setDecided] = useState<ReadonlySet<string>>(new Set());
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());

  const left = items.filter((i) => !decided.has(i.key));
  const shown = kind === "all" ? left : left.filter((i) => i.kind === kind);
  const current = shown.find((i) => i.key === chosen) ?? shown[0];
  const apis = left.filter((i) => i.kind === "api");
  const ready = apis.filter((i) => verdictFor(resultOf(i), i.steps) === "ready");
  const selected = apis.filter((i) => ticked.has(i.id));

  useEffect(() => {
    let drafts = 0;
    items.slice(0, CHECKED).forEach((item) => {
      const draft = item.kind === "submission" && drafts++ < DRAFTED;
      if (!started(item)) run(item, { path: item.kind === "api" ? item.path : undefined, draft });
    });
  }, [items, run, started]);

  // Opening one further down the queue checks it, and has its text drafted.
  const result = current && resultOf(current);
  useEffect(() => {
    if (!current) return;
    if (!started(current)) run(current, { path: current.kind === "api" ? current.path : undefined, draft: current.kind === "submission" }, true);
    else if (current.kind === "submission" && result?.state === "done" && result.draft === undefined) run(current, { draft: true }, true);
  }, [current, result, run, started]);

  function choose(key: string) {
    setChosen(key);
    setOpen(true);
  }

  /** Takes decided ones off the list at once, and moves on to the one after. */
  function done(keys: string[]) {
    const gone = new Set(keys);
    const at = shown.findIndex((i) => gone.has(i.key));
    const next = [...shown.slice(Math.max(at, 0)), ...shown.slice(0, Math.max(at, 0)).reverse()].find((i) => !gone.has(i.key));
    setDecided((all) => new Set([...all, ...keys]));
    setChosen(next?.key);
    setOpen(false);
  }

  if (left.length === 0) {
    return (
      <div className="mt-8 rounded-lg border border-dashed border-line p-10 text-center">
        <p className="font-medium">Nothing is waiting for you.</p>
        <p className="mx-auto mt-1 max-w-md text-sm text-muted">APIs asking to be listed, projects sent through the listing form and creators asking for another payout Safe show up here.</p>
      </div>
    );
  }

  const counts = (Object.keys(KINDS) as ReviewKind[]).map((k) => ({ k, n: left.filter((i) => i.kind === k).length }));
  return (
    <div className="mt-6 grid items-start gap-6 lg:grid-cols-[19rem_minmax(0,1fr)]">
      <section aria-label="Waiting" className={open ? "hidden lg:block" : ""}>
        <div role="group" aria-label="Show" className="flex flex-wrap gap-1 text-sm">
          <Chip on={kind === "all"} onClick={() => setKind("all")}>
            All {left.length}
          </Chip>
          {counts.map(({ k, n }) =>
            n ? (
              <Chip key={k} on={kind === k} onClick={() => setKind(k)}>
                {KINDS[k].many} {n}
              </Chip>
            ) : null,
          )}
        </div>

        {apis.length > 1 && kind !== "submission" && kind !== "payout" && (
          <ActionForm
            action={approveGateways}
            onDone={(r) => {
              if (!r.ok) return;
              done(selected.map((i) => i.key));
              setTicked(new Set());
            }}
            className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-line p-2 text-sm"
          >
            {selected.map((i) => (
              <input key={i.id} type="hidden" name="ids" value={i.id} />
            ))}
            <button
              type="button"
              disabled={!ready.length}
              onClick={() => setTicked(new Set(ready.map((i) => i.id)))}
              className="cursor-pointer rounded-md px-2 py-1 text-muted hover:text-ink disabled:cursor-default disabled:opacity-50"
            >
              Tick the ready ones ({ready.length})
            </button>
            <SubmitButton look="brand" busy="Listing…" disabled={!selected.length} className="ml-auto px-3 py-1 text-sm">
              List {selected.length || ""} ticked
            </SubmitButton>
          </ActionForm>
        )}

        <ul className="mt-3 divide-y divide-line overflow-hidden rounded-lg border border-line">
          {shown.map((item) => {
            const r = resultOf(item);
            const on = item.key === current?.key;
            return (
              <li key={item.key} className={`flex items-stretch ${on ? "bg-surface shadow-[inset_3px_0_0_var(--color-brand)]" : ""}`}>
                {item.kind === "api" && apis.length > 1 && (
                  <label className="flex cursor-pointer items-center pl-3">
                    <input
                      type="checkbox"
                      checked={ticked.has(item.id)}
                      aria-label={`Tick ${item.name}`}
                      onChange={(e) =>
                        setTicked((all) => {
                          const next = new Set(all);
                          if (e.target.checked) next.add(item.id);
                          else next.delete(item.id);
                          return next;
                        })
                      }
                    />
                  </label>
                )}
                <button type="button" onClick={() => choose(item.key)} aria-current={on ? "true" : undefined} className="min-w-0 flex-1 cursor-pointer p-3 text-left hover:bg-surface">
                  <span className="flex items-start justify-between gap-2">
                    <span className="min-w-0 text-sm font-medium break-words">{item.name}</span>
                    <VerdictPill verdict={verdictFor(r, item.steps)} checking={r?.state === "running"} />
                  </span>
                  <span className="mt-1 block text-xs text-muted">
                    {KINDS[item.kind].one}
                    {item.kind === "submission" && item.editSlug ? ", edit request" : ""} · {item.kind === "api" ? "changed " : ""}{since(item.waitingSince, now)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      {current && (
        <section aria-label={current.name} className={`min-w-0 ${open ? "" : "hidden lg:block"}`}>
          <button type="button" onClick={() => setOpen(false)} className="mb-3 cursor-pointer text-sm text-muted hover:text-ink lg:hidden">
            ← All waiting
          </button>
          {current.kind === "api" && (
            <ApiReview key={current.key} item={current} result={result} now={now} onRun={(path) => run(current, { path }, true)} onDecided={() => done([current.key])} />
          )}
          {current.kind === "submission" && (
            <SubmissionReview key={current.key} item={current} result={result} now={now} onRun={() => run(current, { draft: true }, true)} onDecided={() => done([current.key])} />
          )}
          {current.kind === "payout" && (
            <PayoutReview key={current.key} item={current} result={result} now={now} onRun={() => run(current, {}, true)} onDecided={() => done([current.key])} />
          )}
        </section>
      )}
    </div>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on} className={`cursor-pointer rounded-md px-2.5 py-1 ${on ? "bg-surface font-medium text-ink" : "text-muted hover:text-ink"}`}>
      {children}
    </button>
  );
}
