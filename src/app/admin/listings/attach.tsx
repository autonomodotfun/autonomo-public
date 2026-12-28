"use client";

import { useState } from "react";
import { attachListingEndpoint, moveListingEndpoint } from "../actions";
import { ActionForm, SubmitButton } from "../forms";
import { box, codeBox } from "../panels";

/** Adds a paid address to a listing, or moves it here when it's filed under another one. */
export function AttachEndpoint({ slug }: { slug: string }) {
  const [move, setMove] = useState<{ url: string; method: string } | undefined>();
  return (
    <div className="mt-3 grid gap-3">
      <ActionForm action={attachListingEndpoint} clears onDone={(r) => setMove(r.move)} className="grid gap-2.5">
        <input type="hidden" name="slug" value={slug} />
        <input name="url" type="url" required placeholder="https://" aria-label="Paid address to add" spellCheck={false} className={codeBox} />
        <div className="flex gap-2.5">
          <select name="method" defaultValue="GET" aria-label="Method" className={`${box} w-28!`}>
            <option>GET</option>
            <option>POST</option>
          </select>
          <SubmitButton busy="Reading it…" className="min-h-12 flex-1 px-4">
            Add
          </SubmitButton>
        </div>
      </ActionForm>
      {move && (
        <ActionForm action={moveListingEndpoint} onDone={(r) => r.ok && setMove(undefined)}>
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="url" value={move.url} />
          <input type="hidden" name="method" value={move.method} />
          <SubmitButton busy="Moving…" className="min-h-12 w-full px-4">
            Move it here
          </SubmitButton>
        </ActionForm>
      )}
      <p className="text-base text-ink/80">Its price, chains and wallet are read from its own answer. Nothing is paid. Add example values if it needs them; they aren&apos;t stored.</p>
    </div>
  );
}
