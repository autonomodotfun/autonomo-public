"use client";

import { CopyButton } from "@/components/copy-button";
import { JsonView } from "@/components/json-view";
import { asText, readable, shortHex, type Fact, type Group, type Tone } from "@/lib/answers/readable";

// An API's answer for a person: the result, the warnings and the numbers that matter, then everything else in folds and
// the raw answer last. Nothing here scrolls sideways, on a phone either.

const DOT: Record<Tone, string> = { bad: "bg-warn", careful: "bg-accent", plain: "bg-faint" };
const BOX: Record<Tone, string> = { bad: "border-warn text-warn", careful: "border-accent text-accent", plain: "border-line text-ink" };
const WORD: Record<Tone, string> = { bad: "Serious: ", careful: "Warning: ", plain: "" };
const button = "inline-flex min-h-11 cursor-pointer items-center justify-center rounded-md border border-line px-4 text-sm text-ink hover:border-faint";
/** Few enough to read without a fold. */
const MOST_NOTES = 4;

/** An address or a hash is shown short, and pressing it copies the whole of it. */
function Value({ fact }: { fact: Fact }) {
  if (!fact.copy) return <>{fact.value}</>;
  return (
    <CopyButton
      text={fact.copy}
      label={`Copy ${fact.label.toLowerCase()} ${fact.value}`}
      caption={fact.value}
      className="-my-1 cursor-pointer py-1 text-left underline decoration-line decoration-dotted underline-offset-4 hover:decoration-faint"
    />
  );
}

/** Side by side, for the few numbers on top. */
const Figures = ({ facts }: { facts: Fact[] }) => (
  <dl className="grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-3 lg:grid-cols-4">
    {facts.map((f, i) => (
      <div key={i} className="min-w-0">
        <dt className="text-sm text-muted">{f.label}</dt>
        <dd className="mt-0.5 font-mono text-base text-ink [overflow-wrap:anywhere]">
          <Value fact={f} />
        </dd>
      </div>
    ))}
  </dl>
);

/** One under the other, for the folds: a long label and a long value both have room. */
const List = ({ facts }: { facts: Fact[] }) => (
  <dl className="divide-y divide-line text-sm">
    {facts.map((f, i) => (
      // A sentence gets the whole width, under its label.
      <div key={i} className={f.value.length > 60 ? "py-2" : "grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] gap-x-4 py-2"}>
        <dt className="text-muted [overflow-wrap:anywhere]">{f.label}</dt>
        <dd className={`text-ink [overflow-wrap:anywhere] ${f.value.length > 60 ? "mt-1" : "text-right"}`}>
          <Value fact={f} />
        </dd>
      </div>
    ))}
  </dl>
);

function Rows({ group: g }: { group: Group }) {
  return (
    <>
      <ul className="space-y-4">
        {g.rows.map((r, i) => (
          <li key={i} className="rounded-md border border-line px-4 py-3">
            <p className="text-base font-medium text-ink [overflow-wrap:anywhere]">{r.title}</p>
            {r.facts.length > 0 && (
              <div className="mt-1">
                <List facts={r.facts} />
              </div>
            )}
          </li>
        ))}
      </ul>
      {g.more > 0 && <p className="mt-3 text-sm text-faint">{g.more.toLocaleString("en-US")} more in the raw answer.</p>}
    </>
  );
}

const Fold = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <details className="group border-t border-line">
    <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-4 py-2 text-base text-ink [&::-webkit-details-marker]:hidden">
      <span className="min-w-0 [overflow-wrap:anywhere]">{title}</span>
      <span aria-hidden className="text-faint transition-transform group-open:rotate-90">
        ›
      </span>
    </summary>
    <div className="pb-5">{children}</div>
  </details>
);

/** `name`: the API's, for the text that can be copied. */
export function AnswerView({ slug, name, answer }: { slug: string; name: string; answer: unknown }) {
  const r = readable(slug, answer);
  const raw = JSON.stringify(answer, null, 2) ?? "";
  const rawView = (
    <>
      <JsonView text={raw} className="max-h-[32rem] whitespace-pre-wrap [overflow-wrap:anywhere]" />
      <CopyButton text={raw} label="Copy the raw answer" caption="Copy the raw answer" className={`${button} mt-4`} />
    </>
  );
  if (!r) return rawView;
  // With no name to go by, the address is the title, and isn't said twice.
  const named = r.address !== null && r.title !== shortHex(r.address);
  const [open, folded] = [r.groups.filter((g) => g.open), r.groups.filter((g) => !g.open)];
  const notes = (
    <div className="space-y-2 text-sm text-faint [overflow-wrap:anywhere]">
      {r.notes.map((n) => (
        <p key={n}>{n}</p>
      ))}
    </div>
  );
  return (
    <div>
      {(r.title || r.sub || r.address) && (
        <div>
          {r.title && (
            <h3 className="heading text-3xl leading-tight [overflow-wrap:anywhere]">
              <Value fact={{ label: "Address", value: r.title, copy: named ? undefined : (r.address ?? undefined) }} />
            </h3>
          )}
          {(r.sub || named) && (
            <p className="mt-1 text-base text-muted [overflow-wrap:anywhere]">
              {r.sub}
              {r.sub && named ? " · " : ""}
              {named && r.address && (
                <span className="font-mono text-sm">
                  <Value fact={{ label: "Address", value: shortHex(r.address), copy: r.address }} />
                </span>
              )}
            </p>
          )}
        </div>
      )}
      {r.result && (
        <div className={`mt-5 rounded-md border-2 px-4 py-3 ${BOX[r.result.tone]}`}>
          <p className="heading text-2xl leading-tight">{r.result.label}</p>
          {r.result.detail && <p className="mt-1 text-base">{r.result.detail}</p>}
        </div>
      )}
      {r.unchecked && <p className="mt-4 max-w-3xl text-base text-accent [overflow-wrap:anywhere]">{r.unchecked}</p>}
      {r.lines.length > 0 && (
        <div className="mt-5 max-w-3xl space-y-2 text-base text-ink [overflow-wrap:anywhere]">
          {r.lines.map((l) => (
            <p key={l}>{l}</p>
          ))}
        </div>
      )}
      {r.flags.length > 0 && (
        <ul className="mt-5 max-w-3xl space-y-2">
          {r.flags.map((f) => (
            <li key={f.text} className="flex gap-2.5 text-base">
              <span aria-hidden className={`mt-2 size-2 shrink-0 rounded-full ${DOT[f.tone]}`} />
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {WORD[f.tone] && <span className="sr-only">{WORD[f.tone]}</span>}
                {f.text}
              </span>
            </li>
          ))}
        </ul>
      )}
      {r.facts.length > 0 && (
        <div className="mt-6 border-t border-line pt-5">
          <Figures facts={r.facts} />
        </div>
      )}
      {open.map((g) => (
        <section key={g.title} className="mt-6 border-t border-line pt-5">
          <h4 className="mb-3 text-base font-medium text-ink">{g.title}</h4>
          <Rows group={g} />
        </section>
      ))}
      {r.notes.length > 0 && r.notes.length <= MOST_NOTES && <div className="mt-6 max-w-3xl border-t border-line pt-4">{notes}</div>}
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <CopyButton text={asText(name, r)} label="Copy as text" caption="Copy as text" className={button} />
        {r.link && (
          <a href={r.link} target="_blank" rel="noopener noreferrer" className={button}>
            See it on the explorer
          </a>
        )}
      </div>
      <p className="mt-4 text-sm text-faint">{r.at ? `Read on ${r.at}. ` : ""}Not financial advice.</p>
      <details className="group/all mt-6 border-t border-line">
        <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-4 py-2 text-base font-medium text-ink [&::-webkit-details-marker]:hidden">
          Everything in this answer
          <span aria-hidden className="text-faint transition-transform group-open/all:rotate-90">
            ›
          </span>
        </summary>
        <div className="pl-3 sm:pl-5">
          {folded.map((g, i) => (
            <Fold key={i} title={g.title}>
              {g.facts.length > 0 && <List facts={g.facts} />}
              {g.rows.length > 0 && <Rows group={g} />}
            </Fold>
          ))}
          {r.notes.length > MOST_NOTES && <Fold title="How to read it">{notes}</Fold>}
          <Fold title="Raw answer">{rawView}</Fold>
        </div>
      </details>
    </div>
  );
}
