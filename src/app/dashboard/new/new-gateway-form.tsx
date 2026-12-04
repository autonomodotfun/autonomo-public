"use client";

import { useEffect, useState } from "react";
import { clearDraft, readDraft, type LaunchDraft } from "@/lib/launch-draft";
import { EMPTY, GatewayForm } from "../gateway-form";

/** The launch form, filled in with what was typed on the homepage. Taken once, so a later launch starts empty. */
export function NewGatewayForm(props: Omit<React.ComponentProps<typeof GatewayForm>, "defaults">) {
  const [draft, setDraft] = useState<LaunchDraft | null>(null);
  useEffect(() => {
    const found = readDraft();
    if (!found) return;
    clearDraft();
    setDraft(found);
  }, []);
  const defaults = draft ? { ...EMPTY, name: draft.name, slug: draft.slug, upstreamUrl: draft.url, priceUsd: draft.priceUsd } : EMPTY;
  // A new key, so the fields take the draft as their starting values.
  return <GatewayForm key={draft ? "draft" : "empty"} {...props} defaults={defaults} />;
}
