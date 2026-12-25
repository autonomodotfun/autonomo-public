"use client";

import { useActionState, useSyncExternalStore } from "react";
import { CATEGORIES } from "@/lib/constants";
import { PageHead } from "@/components/page-head";
import { CATEGORY_INFO } from "@/lib/directory/categories";
import { submitProject, type SubmitState } from "./actions";
import { PageLink } from "@/components/page-link";

const never = () => () => {};
const claimInAddress = () => new URLSearchParams(window.location.search).get("claim")?.slice(0, 80) || undefined;
const noClaim = () => undefined;

/**
 * The page under its heading. With ?claim=<slug> it asks for an edit to that listing. The option is read here, in
 * the browser, and not on the server, so the page can be stored whole (see page.tsx): the stored page is the plain
 * form, and a visitor who came to suggest an edit sees it switch as it loads.
 */
export function SubmitBody() {
  const claim = useSyncExternalStore(never, claimInAddress, noClaim);
  return (
    <div className="mx-auto max-w-6xl px-4 sm:px-6">
      {claim ? (
        <PageHead label="Directory" title="Suggest an edit">
          Send the corrected details for <span className="font-mono text-ink">{claim}</span> and we&apos;ll update the listing.
        </PageHead>
      ) : (
        <PageHead label="Directory" title="List your project">
          For APIs that already take x402 payments, and for tools, SDKs, wallets and agents. Each is reviewed by hand.
        </PageHead>
      )}
      <div className="grid items-start gap-10 lg:grid-cols-[minmax(0,36rem)_minmax(0,1fr)] lg:gap-16">
        {!claim && (
          <ul className="space-y-4 text-sm text-muted lg:col-start-2 lg:row-start-1 lg:border-l lg:border-line lg:pl-8">
            <li>
              <span className="font-medium text-ink">Listed projects show in the directory,</span> where agents look for APIs to pay for.
            </li>
            <li>
              <span className="font-medium text-ink">Your API doesn&apos;t take x402 payments yet?</span>{" "}
              <PageLink href="/dashboard" className="underline hover:text-ink">List it from the dashboard</PageLink> instead. No code needed.
            </li>
            <li>
              <span className="font-medium text-ink">Already in the Coinbase or PayAI x402 catalog?</span> We import
              both every 3 days, so you&apos;re added automatically and don&apos;t need this form.
            </li>
          </ul>
        )}
        <div className="min-w-0 lg:col-start-1 lg:row-start-1">
          <SubmitForm claim={claim} />
        </div>
      </div>
    </div>
  );
}

function SubmitForm({ claim }: { claim?: string }) {
  const [state, action, pending] = useActionState<SubmitState, FormData>(submitProject, { ok: false });

  if (state.ok) {
    return (
      <div className="rounded-lg border border-line bg-surface p-8">
        <h2 className="heading text-xl">Thanks, we got it.</h2>
        <p className="mt-2 text-muted">
          We review every project by hand, usually within a few days. APIs with a live x402 endpoint go live
          fastest.
        </p>
      </div>
    );
  }

  const v = state.values ?? {};
  const err = state.errors ?? {};
  return (
    <form action={action} className="space-y-5" noValidate>
      <input type="hidden" name="claim" value={claim ?? ""} />
      <div className="hidden" aria-hidden>
        <label>
          Company <input name="company" tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      <Field label="Project name" name="name" error={err.name}>
        <input id="name" name="name" defaultValue={v.name} required maxLength={80} className="field" />
      </Field>
      <Field label="Website" name="website" error={err.website}>
        <input id="website" name="website" type="url" defaultValue={v.website} required placeholder="https://" className="field" />
      </Field>
      <Field label="Category" name="category" error={err.category}>
        <select id="category" name="category" defaultValue={v.category ?? ""} required className="field">
          <option value="" disabled>
            Choose…
          </option>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {CATEGORY_INFO[c].label}: {CATEGORY_INFO[c].blurb.toLowerCase()}
            </option>
          ))}
        </select>
      </Field>
      <Field label="What does it do?" name="description" error={err.description} hint="One or two sentences.">
        <textarea id="description" name="description" defaultValue={v.description} rows={3} maxLength={600} className="field" />
      </Field>
      <div className="grid gap-5 sm:grid-cols-2">
        <Field label="GitHub" name="github" error={err.github} optional>
          <input id="github" name="github" type="url" defaultValue={v.github} placeholder="https://github.com/…" className="field" />
        </Field>
        <Field label="X handle" name="twitter" error={err.twitter} optional>
          <input id="twitter" name="twitter" defaultValue={v.twitter} placeholder="@yourproject" className="field" />
        </Field>
      </div>
      <Field
        label="A paid x402 endpoint"
        name="endpointUrl"
        error={err.endpointUrl}
        optional
        hint="A URL that returns 402 Payment Required. We use it to verify the listing."
      >
        <input id="endpointUrl" name="endpointUrl" type="url" defaultValue={v.endpointUrl} placeholder="https://api.example.com/paid" className="field" />
      </Field>
      <Field label="How can we reach you?" name="contact" error={err.contact} optional hint="Email or handle. Not published.">
        <input id="contact" name="contact" defaultValue={v.contact} className="field" />
      </Field>
      {err.form && (
        <p className="text-sm text-warn" role="alert">{err.form}</p>
      )}
      <button
        disabled={pending}
        className="btn-brand px-5 py-2.5 text-sm"
      >
        {pending ? "Sending…" : "Request listing"}
      </button>
    </form>
  );
}

function Field({
  label,
  name,
  error,
  hint,
  optional,
  children,
}: {
  label: string;
  name: string;
  error?: string;
  hint?: string;
  optional?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label htmlFor={name} className="mb-1.5 block text-sm font-medium">
        {label} {optional && <span className="font-normal text-faint">(optional)</span>}
      </label>
      {children}
      {error ? (
        <p className="mt-1 text-sm text-warn" role="alert">{error}</p>
      ) : hint ? (
        <p className="mt-1 text-xs text-faint">{hint}</p>
      ) : null}
    </div>
  );
}
