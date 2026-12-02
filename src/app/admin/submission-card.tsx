import Link from "next/link";
import type { schema } from "@/db";
import { CATEGORIES } from "@/lib/constants";
import type { ReadResult } from "@/lib/directory/attach-endpoint";
import { CATEGORY_INFO } from "@/lib/directory/categories";
import { checkSubmission, editRequestSlug, type Duplicate, type SubmissionCheck } from "@/lib/directory/submission-check";
import { draftInput, submissionDraft, type Draft } from "@/lib/directory/submission-draft";
import { formatUsd, networkLabel } from "@/lib/payments/networks";
import { approveSubmission } from "./actions";
import { Fact } from "./ui";

type Submission = typeof schema.submissions.$inferSelect;

/** One submission, checked: what its paid address asks for, whether it's listed already, and the listing as it would
 * be published. `draft` also has the model write the text. */
export async function CheckedSubmission({ s, draft }: { s: Submission; draft: boolean }) {
  let check: SubmissionCheck;
  let written: Draft | null = null;
  try {
    check = await checkSubmission(s);
    if (draft) {
      const { name, description, category, github, twitter } = s;
      written = await submissionDraft(draftInput({ name, description, category, website: check.website, github, twitter }, check.read?.ok ? check.read : null));
    }
  } catch (e) {
    console.error("submission check failed:", e instanceof Error ? e.message : e);
    return (
      <>
        <p className="mt-3 text-sm text-warn">The checks themselves failed. Reload to try again, or publish it as it was sent.</p>
        <PublishForm s={s} website={s.website} endpointUrl={s.endpointUrl} />
      </>
    );
  }
  return (
    <>
      <div className="mt-3 rounded-md border border-line bg-bg p-3 text-sm">
        <p className="font-mono text-xs tracking-wide text-faint uppercase">Checked just now</p>
        <Endpoint read={check.read} />
        {check.notes.map((note) => (
          <p key={note} className="mt-1 text-warn">
            {note}
          </p>
        ))}
        {written && written.notes.length > 0 && (
          <div className="mt-2 text-muted">
            <p className="text-xs text-faint">AI notes from reading the submission. They aren&apos;t checked.</p>
            <ul className="mt-1 list-disc pl-5">
              {written.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </div>
        )}
        {written && written.category !== s.category && (
          <p className="mt-1 text-muted">
            They chose {CATEGORY_INFO[s.category]?.label}; AI suggests {CATEGORY_INFO[written.category].label}.
          </p>
        )}
      </div>
      <PublishForm
        s={s}
        website={check.website}
        endpointUrl={check.endpointUrl}
        draft={written}
        drafting={draft}
        duplicates={check.duplicates}
        canAttach={check.read?.ok === true}
      />
    </>
  );
}

function Endpoint({ read }: { read: ReadResult | null }) {
  if (!read) return <p className="mt-1 text-muted">No paid address, so it would be listed with a description and links only.</p>;
  if (!read.ok) return <p className="mt-1 text-warn">Paid address: {read.error}</p>;
  return (
    <>
      <p className="mt-1 text-accent">Its paid address asks for payment, as it should.</p>
      <dl className="mt-2 grid gap-1 text-xs text-muted">
        <Fact label="Will be added">
          {read.method} {read.url}
        </Fact>
        <Fact label="Price">{read.priceUsd === null ? "not in dollars" : `${formatUsd(read.priceUsd)} a call`}</Fact>
        <Fact label="Chains">{read.networks.map(networkLabel).join(", ") || "none named"}</Fact>
        <Fact label="Gets paid at">{read.payTo ?? "not stated"}</Fact>
      </dl>
    </>
  );
}

/** The listing as it will be published. Price, chains and wallet aren't in the form: they're read again on approval. */
function PublishForm({
  s,
  website,
  endpointUrl,
  draft = null,
  drafting = false,
  duplicates = [],
  canAttach = false,
}: {
  s: Submission;
  website: string;
  endpointUrl: string | null;
  draft?: Draft | null;
  drafting?: boolean;
  duplicates?: Duplicate[];
  canAttach?: boolean;
}) {
  const certain = duplicates.some((d) => d.certain);
  const asked = editRequestSlug(s.reviewNote);
  // Keyed by the suggested text, so a draft that arrives after a failed one shows up instead of the older default.
  const text = draft?.description ?? s.description;
  return (
    <form key={`${text}|${website}|${endpointUrl}`} action={approveSubmission} className="mt-4 grid gap-3 text-sm">
      <input type="hidden" name="id" value={s.id} />
      <label className="grid gap-1">
        <span>
          Description
          <span className="text-faint">{draft ? ", drafted by AI from their text. Edit it as you like." : drafting ? ", as they wrote it: no AI draft this time." : ", as they wrote it."}</span>
        </span>
        <textarea name="description" required maxLength={1000} rows={4} defaultValue={text} className="field" />
      </label>
      <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
        <label className="grid min-w-0 gap-1">
          Website, the page people should open
          <input name="website" type="url" defaultValue={website} spellCheck={false} className="field font-mono" />
        </label>
        <label className="grid gap-1">
          Category
          <select name="category" defaultValue={s.category} className="field">
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_INFO[c].label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="grid gap-1">
        <span>
          Paid address<span className="text-faint">, read again when you approve. Add example query values if it needs them. Clear it to publish without one.</span>
        </span>
        <input name="endpointUrl" type="url" defaultValue={endpointUrl ?? ""} spellCheck={false} className="field font-mono" />
      </label>

      {duplicates.length > 0 && (
        <div className="rounded-md border border-line bg-bg p-3">
          <p className={certain ? "font-medium text-warn" : "text-muted"}>{certain ? "It may be listed already" : "Possibly related"}</p>
          <ul className="mt-2 grid gap-2">
            {duplicates.map((d) => (
              <li key={d.slug} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>
                  <Link href={`/projects/${d.slug}`} className="underline">
                    {d.name}
                  </Link>{" "}
                  <span className="text-muted">
                    {d.why}
                    {d.hidden ? " (hidden)" : ""}.
                  </span>
                </span>
                {d.certain && (
                  <button name="into" value={d.slug} formNoValidate className="rounded-md border border-line px-2 py-1 text-xs">
                    {canAttach && d.source !== "gateway" ? `Add its paid address to ${d.name}` : `Mark as ${d.name}, change nothing`}
                  </button>
                )}
              </li>
            ))}
          </ul>
          {asked && duplicates.some((d) => d.slug === asked) && (
            <p className="mt-2 text-muted">
              To change that listing&apos;s text or links, <Link href={`/admin?tab=directory&listing=${asked}#edit`} className="underline">edit it</Link> first.
            </p>
          )}
          {certain && (
            <label className="mt-3 flex items-center gap-2">
              <input type="checkbox" name="separate" required />
              Publish a separate listing anyway
            </label>
          )}
        </div>
      )}
      <div>
        <button className="btn-brand px-3 py-1.5">Approve and publish</button>
      </div>
    </form>
  );
}
