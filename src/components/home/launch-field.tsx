"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { readAddress, saveDraft } from "@/lib/launch-draft";

// The homepage's listing field. The address someone types is kept in this tab (src/lib/launch-draft.ts), with the
// default price, and both are filled in on the listing form, after sign-in when that's needed.

const PLACEHOLDER = "https://api.example.com/weather";
const DEFAULT_PRICE = "0.01";

function useLaunch(priceUsd: string) {
  const router = useRouter();
  const [raw, setRaw] = useState("");
  const [error, setError] = useState<string | null>(null);
  const read = readAddress(raw);
  return {
    raw,
    error,
    read,
    type(value: string) {
      setRaw(value);
      setError(null);
    },
    launch() {
      if (!read.ok) {
        setError(read.error);
        return false;
      }
      saveDraft({ url: read.url, name: read.name, slug: read.slug, priceUsd });
      // Without a session, this goes to the sign-in page and comes back after (ResumeLaunch).
      router.push("/dashboard/new");
      return true;
    },
  };
}

type FieldProps = { launch: ReturnType<typeof useLaunch> };

function Field({ launch }: FieldProps) {
  const id = useId();
  return (
    // The action is for a browser without scripts: it still gets to the launch page, with nothing in the address.
    <form
      action="/dashboard"
      onSubmit={(e) => {
        e.preventDefault();
        if (!launch.launch()) document.getElementById(id)?.focus();
      }}
    >
      <div className="flex overflow-hidden rounded-lg border-2 border-faint bg-surface focus-within:border-ink focus-within:ring-3 focus-within:ring-brand/40 max-sm:flex-col">
        <input
          id={id}
          type="text"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-label="Your API's address"
          aria-invalid={launch.error ? true : undefined}
          aria-describedby={launch.error ? `${id}-error` : undefined}
          placeholder={PLACEHOLDER}
          value={launch.raw}
          onChange={(e) => launch.type(e.target.value)}
          className={`h-14 min-w-0 flex-1 bg-transparent px-4 font-mono text-[15px] outline-none! max-sm:flex-none max-sm:text-base placeholder:text-faint`}
        />
        <button className="btn-brand h-14 rounded-none! px-6">List it</button>
      </div>
      {launch.error && (
        <p id={`${id}-error`} role="alert" className="mt-2 text-sm text-warn">
          {launch.error}
        </p>
      )}
    </form>
  );
}

/** The field: in the homepage's listing card, and again at the bottom of the page. */
export function LaunchField() {
  return <Field launch={useLaunch(DEFAULT_PRICE)} />;
}
