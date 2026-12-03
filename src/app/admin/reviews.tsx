"use client";

import { Link } from "./link";
import { useState } from "react";
import { CopyButton } from "@/components/copy-button";
import type { ActionResult, FoundDuplicate, SubmissionFacts } from "@/lib/admin/review";
import { since } from "@/lib/admin/review";
import { CATEGORIES, TOKEN, type Category } from "@/lib/constants";
import { CATEGORY_INFO } from "@/lib/directory/categories";
import { approveGateway, approvePayToRequest, approveSubmission, rejectGateway, rejectPayToRequest, rejectSubmission } from "./actions";
import { CheckAgain, CheckList, VerdictPill, verdictFor, type Result } from "./checks";
import { ActionForm, SubmitButton, type AdminAction } from "./forms";
import type { ApiItem, PayoutItem, SubmissionItem } from "./items";
import { Spinner } from "./spinner";
import { Fact } from "./ui";

// One thing from the review inbox: what it is, what the checks found, and the decision.

type Props<T> = { item: T; result: Result | undefined; now: number; onRun: (path: string) => void; onDecided: () => void };

function Head({ title, about, pill }: { title: React.ReactNode; about: React.ReactNode; pill: React.ReactNode }) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line p-5">
      <div className="min-w-0">
        <h2 className="text-lg font-semibold break-words">{title}</h2>
        <p className="mt-0.5 text-sm text-muted">{about}</p>
      </div>
      {pill}
    </header>
  );
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="border-b border-line p-5">
      <h3 className="font-mono text-xs tracking-wide text-faint uppercase">{title}</h3>
      <div className="mt-2">{children}</div>
    </div>
  );
}

/** A wallet, with what's needed to look it up. */
function Wallet({ address }: { address: string }) {
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-2">
      <a href={`${TOKEN.explorer}/address/${address}`} target="_blank" rel="noreferrer" className="underline decoration-faint underline-offset-2 hover:decoration-ink">
        {address}
      </a>
      <CopyButton text={address} label="Copy the address" className="cursor-pointer font-sans text-muted hover:text-ink" />
    </span>
  );
}

function Out({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="break-all underline decoration-faint underline-offset-2 hover:decoration-ink">
      {children}
    </a>
  );
}

/** The buttons that decide, kept in view. */
function Decide({ children }: { children: React.ReactNode }) {
  return <div className="sticky bottom-0 -mt-px flex flex-wrap items-start gap-3 rounded-b-lg border-t border-line bg-surface p-4">{children}</div>;
}

/** Asks for the reason before rejecting. */
function Reject({ id, name, action, reasons, shownTo, onDone }: { id: number; name: string; action: AdminAction; reasons: string[]; shownTo: string; onDone: (r: ActionResult) => void }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="cursor-pointer rounded-md border border-line px-4 py-2 text-sm hover:border-faint">
        Reject…
      </button>
    );
  }
  return (
    <ActionForm action={action} onDone={onDone} className="grid w-full gap-2 text-sm">
      <input type="hidden" name="id" value={id} />
      <label className="grid gap-1">
        <span>
          Why reject {name}? <span className="text-faint">{shownTo}</span>
        </span>
        <input name="note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} autoFocus autoComplete="off" className="field" />
      </label>
      {reasons.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {reasons.map((r) => (
            <button key={r} type="button" onClick={() => setNote(r)} className="cursor-pointer rounded-full border border-line px-2.5 py-1 text-left text-xs text-muted hover:border-faint hover:text-ink">
              {r}
            </button>
          ))}
        </div>
      )}
      <div className="flex gap-2">
        <SubmitButton busy="Rejecting…" className="border-warn px-4 py-2 text-sm text-warn">
          Reject it
        </SubmitButton>
        <button type="button" onClick={() => setOpen(false)} className="cursor-pointer px-2 py-2 text-muted hover:text-ink">
          Cancel
        </button>
      </div>
    </ActionForm>
  );
}

// ---------- an API asking to be listed ----------

const API_REASONS = [
  "Your API didn't answer our test call.",
  "Please add a description that says what it does, what to send and what comes back.",
  "It looks like a copy of an API that's already listed.",
];

export function ApiReview({ item, result, now, onRun, onDecided }: Props<ApiItem>) {
  const verdict = verdictFor(result, item.steps);
  return (
    <article className="rounded-lg border border-line bg-surface">
      <Head
        title={item.name}
        about={
          <>
            {item.official ? "Official API" : "API"} at <Out href={`/x/${item.slug}`}>/x/{item.slug}</Out>, last changed {since(item.waitingSince, now)}. Agents can already pay for it.
          </>
        }
        pill={<VerdictPill verdict={verdict} checking={result?.state === "running"} />}
      />
      <div className="border-b border-line px-5 pt-2 pb-5">
        <CheckList result={result} steps={item.steps} />
        <div className="mt-3">
          <CheckAgain result={result} withPath initialPath={item.path} onRun={onRun} />
        </div>
      </div>
      <Block title="What agents read">
        <p className={`text-sm break-words ${item.description ? "" : "text-warn"}`}>{item.description || "No description."}</p>
        <p className="mt-2 text-sm text-muted">{item.prices.join(" or ") || "No price"} a call</p>
      </Block>
      <Block title="Who and where">
        <dl className="grid gap-1.5 text-xs text-muted">
          <Fact label="API address">
            <Out href={item.upstreamUrl}>{item.upstreamUrl}</Out>
            {item.keyed ? " (with a saved key)" : ""}
          </Fact>
          <Fact label="Creator">
            <Wallet address={item.owner} />
          </Fact>
          <Fact label="Gets paid at">{item.payee === item.owner ? "the same wallet" : <Wallet address={item.payee} />}</Fact>
          <Fact label="Creator has">
            <Link href={`/admin/apis?q=${item.owner}`} className="underline decoration-faint underline-offset-2 hover:decoration-ink">
              {item.ownerApis} {item.ownerApis === 1 ? "API" : "APIs"}
            </Link>
            , {item.ownerListed} listed
          </Fact>
          <Fact label="Paid calls">{item.calls ? `${item.calls} so far, ${item.settled} settled` : "none yet"}</Fact>
        </dl>
      </Block>
      <Decide>
        <ActionForm action={approveGateway} onDone={(r) => r.ok && onDecided()} className="grid gap-2">
          <input type="hidden" name="id" value={item.id} />
          <SubmitButton look={verdict === "problem" ? "plain" : "brand"} busy="Listing…" className="px-5 py-2 text-sm">
            {verdict === "problem" ? "List it anyway" : "List it"}
          </SubmitButton>
        </ActionForm>
        <Reject id={item.id} name={item.name} action={rejectGateway} reasons={API_REASONS} shownTo="Its creator sees this." onDone={(r) => r.ok && onDecided()} />
      </Decide>
    </article>
  );
}

// ---------- a directory submission ----------

const SUBMISSION_REASONS = ["It's listed already.", "Its paid address doesn't ask for an x402 payment.", "It isn't about x402 payments."];

export function SubmissionReview({ item, result, now, onRun, onDecided }: Props<SubmissionItem>) {
  const links = [
    ["Website", item.website],
    ["GitHub", item.github],
    ["X", item.twitter],
    ["Paid address", item.endpointUrl],
    ["Contact", item.contact],
  ] as const;
  return (
    <article className="rounded-lg border border-line bg-surface">
      <Head
        title={item.name}
        about={`${CATEGORY_INFO[item.category]?.label ?? item.category}, sent through the listing form ${since(item.waitingSince, now)}. Its payments never touch Autonomo.`}
        pill={<VerdictPill verdict={verdictFor(result, item.steps)} checking={result?.state === "running"} />}
      />
      {item.reviewNote && <p className="border-b border-line px-5 py-3 text-sm text-warn">{item.reviewNote}</p>}
      <div className="border-b border-line px-5 pt-2 pb-5">
        <CheckList result={result} steps={item.steps} />
        <div className="mt-3">
          <CheckAgain result={result} withPath={false} onRun={onRun} />
        </div>
      </div>
      <Block title="What they sent">
        <p className="text-sm break-words">{item.description}</p>
        <dl className="mt-3 grid gap-1.5 text-xs text-muted">
          {links.map(([label, value]) =>
            value ? (
              <Fact key={label} label={label}>
                {/^https?:\/\//i.test(value) ? <Out href={value}>{value}</Out> : value}
              </Fact>
            ) : null,
          )}
        </dl>
      </Block>
      <Block title="The listing as it will be published">
        {result?.facts ? (
          <Publish item={item} facts={result.facts} result={result} onDecided={onDecided} />
        ) : result?.state === "failed" ? (
          <p className="text-sm text-warn">Check again to see it.</p>
        ) : (
          <p className="flex items-center gap-2 text-sm text-muted">
            <Spinner /> Reading its paid address…
          </p>
        )}
      </Block>
      <div className="p-4">
        <Reject id={item.id} name={item.name} action={rejectSubmission} reasons={SUBMISSION_REASONS} shownTo="Kept with the submission." onDone={(r) => r.ok && onDecided()} />
      </div>
    </article>
  );
}

/** The listing as it will be published. Price, chains and wallet aren't in the form: they're read again on approval. */
function Publish({ item, facts, result, onDecided }: { item: SubmissionItem; facts: SubmissionFacts; result: Result; onDecided: () => void }) {
  const draft = result.draft ?? null;
  const [source, setSource] = useState<"draft" | "theirs">("draft");
  const [typed, setTyped] = useState<string | null>(null);
  const [category, setCategory] = useState<Category>(item.category);
  const [endpointUrl, setEndpointUrl] = useState(facts.endpointUrl ?? "");
  const certain = facts.duplicates.some((d) => d.certain);
  const text = typed ?? (source === "draft" && draft ? draft.description : item.description);
  const pick = (from: "draft" | "theirs") => {
    setSource(from);
    setTyped(null);
  };
  const onDone = (r: ActionResult) => r.ok && onDecided();
  // An address that couldn't be read is only tried again once it's been changed.
  const canAttach = endpointUrl.trim() !== "" && (facts.read !== null || endpointUrl !== (facts.endpointUrl ?? ""));

  return (
    <div className="grid gap-4 text-sm">
      {facts.failed && <p className="text-warn">The checks themselves failed. Check again, or publish it as it was sent.</p>}
      <ActionForm action={approveSubmission} onDone={onDone} className="grid gap-3">
        <input type="hidden" name="id" value={item.id} />
        <div className="grid gap-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor={`text-${item.id}`}>Description</label>
            <span className="flex items-center gap-1 text-xs">
              {result.drafting && (
                <span className="inline-flex items-center gap-1.5 text-muted">
                  <Spinner className="size-3" /> AI is drafting it…
                </span>
              )}
              {draft && (
                <Source on={typed === null && source === "draft"} onClick={() => pick("draft")}>
                  AI draft
                </Source>
              )}
              {draft && (
                <Source on={typed === null && source === "theirs"} onClick={() => pick("theirs")}>
                  Their text
                </Source>
              )}
              {!draft && !result.drafting && <span className="text-faint">as they wrote it: no AI draft</span>}
            </span>
          </div>
          <textarea id={`text-${item.id}`} name="description" required maxLength={1000} rows={5} value={text} onChange={(e) => setTyped(e.target.value)} className="field" />
        </div>
        {draft && draft.notes.length > 0 && (
          <div className="rounded-md border border-line bg-bg p-3 text-muted">
            <p className="text-xs text-faint">AI notes from reading the submission. They aren&apos;t checked.</p>
            <ul className="mt-1 list-disc pl-5">
              {draft.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </div>
        )}
        <div className="grid items-start gap-3 sm:grid-cols-[1fr_12rem]">
          <label className="grid min-w-0 gap-1">
            Website, the page people should open
            <input name="website" type="url" defaultValue={facts.website} spellCheck={false} className="field font-mono" />
          </label>
          <label className="grid gap-1">
            Category
            <select name="category" value={category} onChange={(e) => setCategory(e.target.value as Category)} className="field">
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_INFO[c].label}
                </option>
              ))}
            </select>
            {draft && draft.category !== category && (
              <button type="button" onClick={() => setCategory(draft.category)} className="cursor-pointer text-left text-xs text-muted underline hover:text-ink">
                AI suggests {CATEGORY_INFO[draft.category].label}
              </button>
            )}
          </label>
        </div>
        <label className="grid gap-1">
          <span>
            Paid address<span className="text-faint">, read again when you approve. Add example query values if it needs them. Clear it to publish without one.</span>
          </span>
          <input name="endpointUrl" type="url" value={endpointUrl} onChange={(e) => setEndpointUrl(e.target.value)} spellCheck={false} className="field font-mono" />
        </label>
        {certain && (
          <label className="flex items-center gap-2">
            <input type="checkbox" name="separate" required />
            It isn&apos;t one of the listings below: publish a separate one
          </label>
        )}
        <div>
          <SubmitButton look="brand" busy="Publishing…" className="px-5 py-2 text-sm">
            Approve and publish
          </SubmitButton>
        </div>
      </ActionForm>

      {facts.duplicates.length > 0 && (
        <div className="rounded-md border border-line bg-bg p-3">
          <p className={certain ? "font-medium text-accent" : "text-muted"}>{certain ? "It may be listed already" : "Possibly related"}</p>
          <ul className="mt-2 grid gap-2">
            {facts.duplicates.map((d) => (
              <Duplicate key={d.slug} d={d} item={item} endpointUrl={endpointUrl} canAttach={canAttach} onDone={onDone} />
            ))}
          </ul>
          {item.editSlug && facts.duplicates.some((d) => d.slug === item.editSlug) && (
            <p className="mt-2 text-muted">
              To change that listing&apos;s text or links,{" "}
              <Link href={`/admin/directory?listing=${item.editSlug}#edit`} className="underline">
                edit it
              </Link>{" "}
              first.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function Duplicate({ d, item, endpointUrl, canAttach, onDone }: { d: FoundDuplicate; item: SubmissionItem; endpointUrl: string; canAttach: boolean; onDone: (r: ActionResult) => void }) {
  const attach = canAttach && !d.gateway;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span>
        <Out href={`/projects/${d.slug}`}>{d.name}</Out>{" "}
        <span className="text-muted">
          {d.why}
          {d.hidden ? " (hidden)" : ""}.
        </span>
      </span>
      {d.certain && (
        <ActionForm action={approveSubmission} onDone={onDone}>
          <input type="hidden" name="id" value={item.id} />
          <input type="hidden" name="into" value={d.slug} />
          <input type="hidden" name="endpointUrl" value={attach ? endpointUrl : ""} />
          <SubmitButton busy={attach ? "Adding…" : "Marking…"} className="px-2 py-1 text-xs">
            {attach ? `Add its paid address to ${d.name}` : `Mark as ${d.name}, change nothing`}
          </SubmitButton>
        </ActionForm>
      )}
    </li>
  );
}

function Source({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on} className={`cursor-pointer rounded-md px-2 py-0.5 ${on ? "bg-accent-soft font-medium text-ink" : "text-muted hover:text-ink"}`}>
      {children}
    </button>
  );
}

// ---------- a creator asking for another payout Safe ----------

export function PayoutReview({ item, result, now, onRun, onDecided }: Props<PayoutItem>) {
  return (
    <article className="rounded-lg border border-line bg-surface">
      <Head
        title={`Pay ${item.name} at another Safe`}
        about={`Asked by its creator ${since(item.waitingSince, now)}. Compare the Safe with the one they told you, and type its last 6 characters from there.`}
        pill={<VerdictPill verdict={verdictFor(result, item.steps)} checking={result?.state === "running"} />}
      />
      <div className="border-b border-line px-5 pt-2 pb-5">
        <CheckList result={result} steps={item.steps} />
        <div className="mt-3">
          <CheckAgain result={result} withPath={false} onRun={onRun} />
        </div>
      </div>
      <Block title="What changes">
        <dl className="grid gap-1.5 text-xs text-muted">
          <Fact label="Creator">
            <Wallet address={item.owner} />
          </Fact>
          <Fact label="Pays now">
            {item.nowPays.length ? item.nowPays.map((a) => <Wallet key={a} address={a} />) : "—"}
          </Fact>
          <Fact label="Would pay">
            <Wallet address={item.payTo} />
          </Fact>
          <Fact label="APIs">{item.apis.length ? item.apis.map((s) => `/x/${s}`).join(", ") : "none"}</Fact>
        </dl>
      </Block>
      <Decide>
        <ActionForm action={approvePayToRequest} onDone={(r) => r.ok && onDecided()} className="flex flex-wrap items-end gap-2 text-sm">
          <input type="hidden" name="id" value={item.id} />
          <label className="grid gap-1">
            The Safe&apos;s last 6 characters
            <input name="confirm" required autoComplete="off" spellCheck={false} className="field w-40 py-2 font-mono" />
          </label>
          <SubmitButton look="brand" busy="Approving…" className="px-5 py-2 text-sm">
            Approve
          </SubmitButton>
        </ActionForm>
        <div className="self-end">
          <Reject id={item.id} name={item.name} action={rejectPayToRequest} reasons={[]} shownTo="The creator sees this." onDone={(r) => r.ok && onDecided()} />
        </div>
      </Decide>
    </article>
  );
}
