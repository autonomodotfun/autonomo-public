"use client";

import { LookupForm, SubmitButton } from "../forms";
import { box } from "../panels";
import { SHOW, type Show } from "./show";

/** Finds listings by name, address or wallet, and narrows them to one kind as soon as it's chosen. */
export function FindForm({ q, show }: { q: string; show: Show }) {
  return (
    <LookupForm action="/admin/listings" className="grid gap-2.5">
      <div className="flex gap-2.5">
        <input name="q" type="search" defaultValue={q} placeholder="Name or wallet" aria-label="Search" spellCheck={false} className={`${box} min-w-0 flex-1`} />
        <SubmitButton busy="Finding…" className="min-h-12 px-4">
          Find
        </SubmitButton>
      </div>
      <select name="show" defaultValue={show} aria-label="Show" onChange={(e) => e.currentTarget.form?.requestSubmit()} className={box}>
        {Object.entries(SHOW).map(([k, label]) => (
          <option key={k} value={k}>
            Show: {label.toLowerCase()}
          </option>
        ))}
      </select>
    </LookupForm>
  );
}
