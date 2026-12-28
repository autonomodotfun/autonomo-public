"use client";

import { useState } from "react";
import type { ActionResult, FoundDuplicate } from "@/lib/admin/review";
import { since } from "@/lib/admin/review";
import { CATEGORIES, type Category } from "@/lib/constants";
import { CATEGORY_INFO } from "@/lib/directory/categories";
import { approveGateway, approvePayToRequest, approveSubmission, rejectGateway, rejectPayToRequest, rejectSubmission } from "./actions";
import { CheckAgain, CheckList, verdictFor, type Result } from "./checks";
import { ActionForm, SubmitButton, type AdminAction } from "./forms";
import type { ApiItem, PayoutItem, SubmissionItem } from "./items";
import { Link } from "./link";
import { box, codeBox, Fact, Facts, Field, Note, Panel, quiet, Sub } from "./panels";
import { Spinner } from "./spinner";
import { Out, Wallet, WholeWallet } from "./ui";

// One thing that's waiting, as the second and third panel of /admin: what it is and what the checks found, then the
// decision. `away` leaves both out on a phone, where the list is on the screen instead.

type Props<T> = { item: T; result: Result | undefined; now: number; away: boolean; back: React.ReactNode; onRun: (path: string) => void; onDecided: () => void };

const wide = "min-h-14 w-full px-4";

/** Says no, with a reason. Without one it asks once more, so a stray press rejects nothing. */
function Reject({ id, action, reasons, readBy, onDecided }: { id: number; action: AdminAction; reasons: { short: string; text: string }[]; readBy: string; onDecided: () => void }) {
  const [note, setNote] = useState("");
  const [bare, setBare] = useState(false);
  const empty = !note.trim();
  return (
    <ActionForm action={action} onDone={(r) => r.ok && onDecided()} className="mt-3 grid gap-4">
      <input type="hidden" name="id" value={id} />
      <Field label={`Or say why not. ${readBy}`}>
        <textarea name="note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} rows={3} placeholder="A reason" className={`${box} py-3`} />
      </Field>
      {reasons.length > 0 && (
        <div className="grid justify-items-start gap-2 text-base">
          {reasons.map((r) => (
            <button key={r.short} type="button" onClick={() => setNote(r.text)} className={`${quiet} text-left`}>
              {r.short}
            </button>
          ))}
        </div>
      )}
      {empty && !bare ? (
        <button type="button" onClick={() => setBare(true)} className={`cursor-pointer rounded-md border border-faint/60 font-medium hover:border-faint ${wide}`}>
          Reject it
        </button>
      ) : (
        <SubmitButton busy="Rejecting…" className={`${wide} ${empty ? "border-warn text-warn" : ""}`}>
          {empty ? "Reject it without a reason" : "Reject it"}
        </SubmitButton>
      )}
    </ActionForm>
  );
}

// ---------- an API asking to be listed ----------

const API_REASONS = [
  { short: "The API didn't answer", text: "Your API didn't answer our test call." },
  { short: "The description isn't clear", text: "Please add a description that says what it does, what to send and what comes back." },
  { short: "It copies another API", text: "It looks like a copy of an API that's already listed." },
];

export function ApiReview({ item, result, now, away, back, onRun, onDecided }: Props<ApiItem>) {
  const verdict = verdictFor(result, item.steps);
  return (
    <>
      <Panel n={2} title={item.name} away={away} back={back}>
        {item.description ? <p className="break-words">{item.description}</p> : <Note warn>No description.</Note>}
        <CheckList result={result} steps={item.steps} />
        <Facts>
          <Fact label="Price">{item.prices.join(" or ") || "None"}</Fact>
          <Fact label={item.official ? "Official API at" : "Paid address"}>
            <Out href={`/x/${item.slug}`}>/x/{item.slug}</Out>
          </Fact>
          <Fact label="Its API">
            <Out href={item.upstreamUrl}>{item.upstreamUrl}</Out>
            {item.keyed ? " with a saved key" : ""}
          </Fact>
          <Fact label="Creator">
            <Wallet address={item.owner} />
          </Fact>
          <Fact label="Gets paid at">{item.payee === item.owner ? "The same wallet" : <Wallet address={item.payee} />}</Fact>
          <Fact label="Their APIs">
            <Link href={`/admin/listings?q=${item.owner}`} className={quiet}>
              {item.ownerApis}
            </Link>
            , {item.ownerListed} listed
          </Fact>
          <Fact label="Paid calls">{item.calls ? `${item.calls}, ${item.settled} settled` : "None yet"}</Fact>
          <Fact label="Last changed">{since(item.waitingSince, now)}</Fact>
        </Facts>
        <CheckAgain result={result} withPath initialPath={item.path} onRun={onRun} />
      </Panel>
      <Panel n={3} title="Your answer" away={away}>
        <div>
          <ActionForm action={approveGateway} onDone={(r) => r.ok && onDecided()}>
            <input type="hidden" name="id" value={item.id} />
            <SubmitButton look={verdict === "problem" ? "plain" : "brand"} busy="Listing…" className={wide}>
              {verdict === "problem" ? "List it anyway" : "List it"}
            </SubmitButton>
          </ActionForm>
          <p className="mt-3 text-base text-ink/80">It shows in the directory right away. Agents can already pay for it.</p>
        </div>
        <Reject id={item.id} action={rejectGateway} reasons={API_REASONS} readBy="Its creator reads this." onDecided={onDecided} />
      </Panel>
    </>
  );
}

// ---------- a directory submission ----------

const SUBMISSION_REASONS = [
  { short: "It's listed already", text: "It's listed already." },
  { short: "It doesn't ask for payment", text: "Its paid address doesn't ask for an x402 payment." },
  { short: "It isn't about x402", text: "It isn't about x402 payments." },
];

/** The listing as it will be published is typed in the second panel; its form is in the third. Price, chains and
 * wallet aren't in it: they're read again on approval. */
export function SubmissionReview({ item, result, now, away, back, onRun, onDecided }: Props<SubmissionItem>) {
  const facts = result?.facts;
  const draft = result?.draft ?? null;
  const form = `publish-${item.id}`;
  const [source, setSource] = useState<"draft" | "theirs">("draft");
  const [typed, setTyped] = useState<string | null>(null);
  const [category, setCategory] = useState<Category>(item.category);
  const [website, setWebsite] = useState<string | null>(null);
  const [address, setAddress] = useState<string | null>(null);

  const text = typed ?? (source === "draft" && draft ? draft.description : item.description);
  const endpointUrl = address ?? facts?.endpointUrl ?? "";
  const duplicates = facts?.duplicates ?? [];
  const certain = duplicates.some((d) => d.certain);
  // An address that couldn't be read is only tried again once it's been changed.
  const canAttach = endpointUrl.trim() !== "" && Boolean(facts) && (facts?.read !== null || endpointUrl !== (facts?.endpointUrl ?? ""));
  const pick = (from: "draft" | "theirs") => {
    setSource(from);
    setTyped(null);
  };
  const onDone = (r: ActionResult) => r.ok && onDecided();
  const sent = [
    ["Website", item.website],
    ["GitHub", item.github],
    ["X", item.twitter],
    ["Paid address", item.endpointUrl],
    ["Contact", item.contact],
  ] as const;

  return (
    <>
      <Panel n={2} title={item.name} away={away} back={back}>
        <Note>Sent in {since(item.waitingSince, now)}. Its payments never touch Autonomo.</Note>
        {item.reviewNote && <Note warn>{item.reviewNote}</Note>}
        <CheckList result={result} steps={item.steps} />
        <CheckAgain result={result} withPath={false} onRun={onRun} />

        <Field
          label="Description"
          aside={
            <span className="flex flex-wrap items-center gap-x-5 gap-y-1">
              {draft && (
                <>
                  <Source on={typed === null && source === "draft"} onClick={() => pick("draft")}>
                    AI draft
                  </Source>
                  <Source on={typed === null && source === "theirs"} onClick={() => pick("theirs")}>
                    Their text
                  </Source>
                </>
              )}
              {result?.drafting ? (
                <span className="inline-flex items-center gap-2 text-muted">
                  <Spinner /> The AI is writing a draft
                </span>
              ) : (
                !draft && <span className="text-muted">As they wrote it. There is no AI draft.</span>
              )}
            </span>
          }
        >
          <textarea form={form} name="description" required maxLength={1000} rows={7} value={text} onChange={(e) => setTyped(e.target.value)} className={`${box} py-3`} />
        </Field>
        {draft && draft.notes.length > 0 && (
          <div className="text-base text-ink/80">
            <p>Notes from the AI. They aren&apos;t checked.</p>
            <ul className="mt-1.5 list-disc pl-5">
              {draft.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </div>
        )}
        <Field label="Website">
          <input form={form} name="website" type="url" value={website ?? facts?.website ?? item.website} onChange={(e) => setWebsite(e.target.value)} spellCheck={false} className={codeBox} />
        </Field>
        <Field
          label="Category"
          aside={
            draft && draft.category !== category ? (
              <button type="button" onClick={() => setCategory(draft.category)} className={quiet}>
                The AI suggests {CATEGORY_INFO[draft.category].label}
              </button>
            ) : undefined
          }
        >
          <select form={form} name="category" value={category} onChange={(e) => setCategory(e.target.value as Category)} className={box}>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_INFO[c].label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Paid address" aside={<span className="text-ink/80">It&apos;s read again when you publish. Add example values if it needs them, or clear it to publish without one.</span>}>
          <input form={form} name="endpointUrl" type="url" value={endpointUrl} onChange={(e) => setAddress(e.target.value)} spellCheck={false} className={codeBox} />
        </Field>
        <div>
          <Sub>What they sent</Sub>
          <Facts>
            {sent.map(([label, value]) =>
              value ? (
                <Fact key={label} label={label}>
                  {/^https?:\/\//i.test(value) ? <Out href={value}>{value}</Out> : value}
                </Fact>
              ) : null,
            )}
          </Facts>
        </div>
      </Panel>

      <Panel n={3} title="Your answer" away={away}>
        {duplicates.length > 0 && (
          <div className="grid gap-4">
            <p className={certain ? "font-semibold text-accent" : "font-semibold"}>{certain ? "It may be listed already" : "Possibly related"}</p>
            {duplicates.map((d) => (
              <Duplicate key={d.slug} d={d} item={item} endpointUrl={endpointUrl} canAttach={canAttach} onDone={onDone} />
            ))}
            {item.editSlug && duplicates.some((d) => d.slug === item.editSlug) && (
              <Note>
                To change that listing&apos;s text or links,{" "}
                <Link href={`/admin/listings?listing=${item.editSlug}`} className={quiet}>
                  edit it
                </Link>{" "}
                first.
              </Note>
            )}
          </div>
        )}
        <ActionForm id={form} action={approveSubmission} onDone={onDone} className="grid gap-3">
          <input type="hidden" name="id" value={item.id} />
          {facts?.failed && <Note warn>The checks themselves failed. Check again, or publish it as it was sent.</Note>}
          {certain && (
            <label className="flex cursor-pointer items-start gap-3">
              <input type="checkbox" name="separate" required className="mt-1 size-5 shrink-0 accent-brand" />
              It isn&apos;t one of these. Publish a separate one.
            </label>
          )}
          <SubmitButton look={certain ? "plain" : "brand"} busy="Publishing…" disabled={!facts} className={wide}>
            Publish it
          </SubmitButton>
          {!facts && (
            <p className="flex items-center gap-2 text-base text-ink/80">
              {result?.state === "failed" ? (
                "Check it again first."
              ) : (
                <>
                  <Spinner /> Reading its paid address
                </>
              )}
            </p>
          )}
        </ActionForm>
        <Reject id={item.id} action={rejectSubmission} reasons={SUBMISSION_REASONS} readBy="It's kept with the submission." onDecided={onDecided} />
      </Panel>
    </>
  );
}

function Duplicate({ d, item, endpointUrl, canAttach, onDone }: { d: FoundDuplicate; item: SubmissionItem; endpointUrl: string; canAttach: boolean; onDone: (r: ActionResult) => void }) {
  const attach = canAttach && !d.gateway;
  return (
    <div>
      <p className="break-words">
        <Out href={`/projects/${d.slug}`}>{d.name}</Out>{" "}
        <span className="text-ink/80">
          {d.why}
          {d.hidden ? " (hidden)" : ""}.
        </span>
      </p>
      {d.certain && (
        <ActionForm action={approveSubmission} onDone={onDone} className="mt-2.5">
          <input type="hidden" name="id" value={item.id} />
          <input type="hidden" name="into" value={d.slug} />
          <input type="hidden" name="endpointUrl" value={attach ? endpointUrl : ""} />
          <SubmitButton busy={attach ? "Adding…" : "Marking…"} className="min-h-12 w-full px-4 py-2">
            {attach ? `Add its paid address to ${d.name}` : `Mark as ${d.name}, change nothing`}
          </SubmitButton>
        </ActionForm>
      )}
    </div>
  );
}

function Source({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on} className={`cursor-pointer border-b-2 ${on ? "border-brand font-semibold" : "border-transparent text-muted hover:text-ink"}`}>
      {children}
    </button>
  );
}

// ---------- a creator asking for another payout Safe ----------

export function PayoutReview({ item, result, now, away, back, onRun, onDecided }: Props<PayoutItem>) {
  return (
    <>
      <Panel n={2} title={`Pay ${item.name} at another Safe`} away={away} back={back}>
        <Note>Asked by its creator {since(item.waitingSince, now)}.</Note>
        <CheckList result={result} steps={item.steps} />
        <div className="grid gap-4">
          {item.nowPays.map((a) => (
            <WholeWallet key={a} label="Pays now" address={a} />
          ))}
          <WholeWallet label="Would pay" address={item.payTo} />
          <WholeWallet label="Creator" address={item.owner} />
          <Facts>
            <Fact label="APIs">{item.apis.length ? item.apis.map((s) => `/x/${s}`).join(", ") : "None"}</Fact>
          </Facts>
        </div>
        <CheckAgain result={result} withPath={false} onRun={onRun} />
      </Panel>
      <Panel n={3} title="Your answer" away={away}>
        <Note>Compare the Safe with the one they told you, and type its last 6 characters from there.</Note>
        <ActionForm action={approvePayToRequest} onDone={(r) => r.ok && onDecided()} className="grid gap-4">
          <input type="hidden" name="id" value={item.id} />
          <Field label="The Safe's last 6 characters">
            <input name="confirm" required autoComplete="off" spellCheck={false} className={codeBox} />
          </Field>
          <SubmitButton look="brand" busy="Approving…" className={wide}>
            Approve
          </SubmitButton>
        </ActionForm>
        <Reject id={item.id} action={rejectPayToRequest} reasons={[]} readBy="The creator reads this." onDecided={onDecided} />
      </Panel>
    </>
  );
}
