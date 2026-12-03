"use client";

import { useState } from "react";
import { attachListingEndpoint, moveListingEndpoint } from "../actions";
import { ActionForm, SubmitButton } from "../forms";

/** Adds a paid endpoint to a listing, or moves it here when it's filed under another one. */
export function AttachEndpoint({ slug, name }: { slug: string; name: string }) {
  const [move, setMove] = useState<{ url: string; method: string } | undefined>();
  return (
    <div className="mt-4 grid gap-3 border-t border-line pt-4">
      <p className="text-muted">
        Add a paid endpoint with a URL that answers 402. Its price, chains, token and pay-to wallet are read from that answer, and nothing is paid. Add example query values if the API needs
        them to ask for payment; they aren&apos;t stored.
      </p>
      <ActionForm action={attachListingEndpoint} clears onDone={(r) => setMove(r.move)} className="flex flex-wrap items-end gap-3">
        <input type="hidden" name="slug" value={slug} />
        <label className="grid min-w-0 flex-1 gap-1">
          Endpoint URL
          <input name="url" type="url" required placeholder="https://api.example.com/v1/thing?param=example" spellCheck={false} className="field font-mono" />
        </label>
        <label className="grid gap-1">
          Method
          <select name="method" defaultValue="GET" className="field w-24">
            <option>GET</option>
            <option>POST</option>
          </select>
        </label>
        <SubmitButton look="brand" busy="Reading its 402…" className="px-3 py-2">
          Add to {name}
        </SubmitButton>
      </ActionForm>
      {move && (
        <ActionForm action={moveListingEndpoint} onDone={(r) => r.ok && setMove(undefined)}>
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="url" value={move.url} />
          <input type="hidden" name="method" value={move.method} />
          <SubmitButton busy="Moving…">Move it to {name}</SubmitButton>
        </ActionForm>
      )}
    </div>
  );
}
