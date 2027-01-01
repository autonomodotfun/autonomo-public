"use client";

import { useEffect, useState } from "react";
import { since, type ReviewKind } from "@/lib/admin/review";
import { approveGateways } from "./actions";
import { useChecks, verdictFor, VerdictWord } from "./checks";
import { ActionForm, SubmitButton } from "./forms";
import type { ReviewItem } from "./items";
import { Note, Panel, Panels, Picks, pickClass, PickText, quiet } from "./panels";
import { ApiReview, PayoutReview, SubmissionReview } from "./reviews";

const KINDS: Record<ReviewKind, { one: string; many: string }> = {
  api: { one: "API", many: "APIs" },
  submission: { one: "Sent in for the directory", many: "Sent in" },
  payout: { one: "Another payout Safe", many: "Payouts" },
};

// Checked without being opened; the rest of a longer queue is checked when it's opened.
const CHECKED = 30;
// The same for the listing text the model drafts.
const DRAFTED = 10;

/** What's waiting, beside the one being looked at. Deciding one shows the next. `items` come oldest first, and
 * `hidden` is how many more were sent in than are in them. `now` is when the page was made. */
export function Inbox({ items, hidden, now }: { items: ReviewItem[]; hidden: number; now: number }) {
  const { run, started, resultOf } = useChecks();
  const [kind, setKind] = useState<ReviewKind | "all">("all");
  const [newestFirst, setNewestFirst] = useState(false);
  // Not in the address: changing that while an action is finishing has Next load the page again.
  const [chosen, setChosen] = useState<string | undefined>();
  // On a phone the list and the item take turns.
  const [open, setOpen] = useState(false);
  const [decided, setDecided] = useState<ReadonlySet<string>>(new Set());
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());

  const left = items.filter((i) => !decided.has(i.key));
  const ofKind = kind === "all" ? left : left.filter((i) => i.kind === kind);
  const shown = newestFirst ? [...ofKind].reverse() : ofKind;
  const current = shown.find((i) => i.key === chosen) ?? shown[0];
  const apis = left.filter((i) => i.kind === "api");
  const ready = apis.filter((i) => verdictFor(resultOf(i), i.steps) === "ready");
  const selected = apis.filter((i) => ticked.has(i.id));
  // What the button under the list lists: the ticked ones, or every ready one when none is.
  const listing = selected.length ? selected : ready;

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
    if (!started(current)) run(current, { path: current.kind === "api" ? current.path : undefined, draft: current.kind === "submission" });
    else if (current.kind === "submission" && result?.state === "done" && result.draft === undefined) run(current, { draft: true });
  }, [current, result, run, started]);

  function choose(key: string) {
    setChosen(key);
    setOpen(true);
    window.scrollTo(0, 0);
  }

  /** Turns the list around. The one being looked at stays open. */
  function order(newest: boolean) {
    setChosen(current?.key);
    setNewestFirst(newest);
  }

  /** Takes decided ones off the list at once, and moves on to the one after. */
  function done(keys: string[]) {
    const gone = new Set(keys);
    const at = shown.findIndex((i) => gone.has(i.key));
    const next = [...shown.slice(Math.max(at, 0)), ...shown.slice(0, Math.max(at, 0)).reverse()].find((i) => !gone.has(i.key));
    setDecided((all) => new Set([...all, ...keys]));
    setChosen(next?.key);
    setOpen(false);
    window.scrollTo(0, 0);
  }

  if (left.length === 0) {
    return (
      <Panels>
        <Panel n={1} title="Waiting">
          <p>Nothing is waiting for you.</p>
          <Note>New APIs, projects sent in for the directory and creators asking for another payout Safe show up here.</Note>
        </Panel>
        <Panel n={2} title="The details" live={false} />
        <Panel n={3} title="Your answer" live={false} />
      </Panels>
    );
  }

  const counts = (Object.keys(KINDS) as ReviewKind[]).map((k) => ({ k, n: left.filter((i) => i.kind === k).length })).filter(({ n }) => n);
  const back = (
    <button type="button" onClick={() => setOpen(false)} className={quiet}>
      ← All waiting
    </button>
  );
  const view = { result, now, away: !open, back, onDecided: () => current && done([current.key]) };
  return (
    <Panels>
      <Panel n={1} title="Waiting" list away={open}>
        {counts.length > 1 && (
          <div role="group" aria-label="Show" className="flex flex-wrap gap-x-5 gap-y-2 text-base">
            <Chip on={kind === "all"} onClick={() => setKind("all")}>
              All {left.length}
            </Chip>
            {counts.map(({ k, n }) => (
              <Chip key={k} on={kind === k} onClick={() => setKind(k)}>
                {KINDS[k].many} {n}
              </Chip>
            ))}
          </div>
        )}

        {left.length > 1 && (
          <div role="group" aria-label="Order" className="flex flex-wrap gap-x-5 gap-y-2 text-base">
            <Chip on={!newestFirst} onClick={() => order(false)}>
              Oldest first
            </Chip>
            <Chip on={newestFirst} onClick={() => order(true)}>
              Newest first
            </Chip>
          </div>
        )}
        {hidden > 0 && <Note>{hidden} more sent in {hidden === 1 ? "is" : "are"} waiting, and will show up here as you decide these.</Note>}

        {/* Made again when it's turned around, so that it starts at its top. */}
        <Picks key={newestFirst ? "newest" : "oldest"}>
          {shown.map((item) => {
            const r = resultOf(item);
            const on = item.key === current?.key;
            const tick = item.kind === "api" && apis.length > 1;
            return (
              <li key={item.key} className="relative">
                <button type="button" onClick={() => choose(item.key)} aria-current={on ? "true" : undefined} className={`cursor-pointer ${pickClass(on)} ${tick ? "pl-12!" : ""}`}>
                  <PickText
                    name={item.name}
                    about={
                      <>
                        {item.kind === "submission" && item.editSlug ? "Asks to change a listing" : KINDS[item.kind].one}
                        <br />
                        {since(item.waitingSince, now)}
                      </>
                    }
                    state={<VerdictWord verdict={verdictFor(r, item.steps)} checking={r?.state === "running"} />}
                  />
                </button>
                {tick && (
                  <label className="absolute inset-y-0 left-0 grid w-12 cursor-pointer place-items-center">
                    <input
                      type="checkbox"
                      className="size-5 accent-brand"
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
              </li>
            );
          })}
        </Picks>

        {apis.length > 1 && kind !== "submission" && kind !== "payout" && (
          <ActionForm
            action={approveGateways}
            onDone={(r) => {
              if (!r.ok) return;
              done(listing.map((i) => i.key));
              setTicked(new Set());
            }}
          >
            {listing.map((i) => (
              <input key={i.id} type="hidden" name="ids" value={i.id} />
            ))}
            <SubmitButton busy="Listing…" disabled={!listing.length} className="min-h-14 w-full px-4 disabled:cursor-default">
              {listing.length ? `List the ${named(listing.length, selected.length ? "ticked" : "ready")}` : "None is ready yet"}
            </SubmitButton>
          </ActionForm>
        )}
      </Panel>

      {current?.kind === "api" && <ApiReview key={current.key} item={current} {...view} onRun={(path) => run(current, { path })} />}
      {current?.kind === "submission" && <SubmissionReview key={current.key} item={current} {...view} onRun={() => run(current, { draft: true })} />}
      {current?.kind === "payout" && <PayoutReview key={current.key} item={current} {...view} onRun={() => run(current, {})} />}
    </Panels>
  );
}

const named = (n: number, which: string) => (n === 1 ? `${which} one` : `${n} ${which} ones`);

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on} className={`cursor-pointer border-b-2 py-1 ${on ? "border-brand font-semibold" : "border-transparent text-muted hover:text-ink"}`}>
      {children}
    </button>
  );
}
