"use client";

import { useActionState, useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { AUTONOMO_DISCOUNT_LABEL, AUTONOMO_PRICE_NOTE, autonomoAmountFor, autonomoUsdHint, DESCRIPTION_MAX, usdPriceValid } from "@/lib/gateway/gateway-rules";
import { saveGateway, type GatewayFormState } from "./actions";

export type GatewayDefaults = {
  id: number;
  name: string;
  slug: string;
  description: string;
  upstreamUrl: string;
  authHeader: string;
  priceUsd: string;
  acceptUsdg: boolean;
  acceptAutonomo: boolean;
  acceptBase: boolean;
};

// The share a creator's splitter on Base keeps for the burn, fixed in contracts/base/src/BaseSplitter.sol (RESERVE_BPS).
const BASE_RESERVE_PERCENT = 5;

type Errors = Record<string, string | undefined>;

/** An API's settings, on its own page. Listing a new one is new/listing-form.tsx. */
export function GatewayForm({
  defaults,
  site,
  secretSet = false,
  secretsEnabled,
  burnPercent,
  tokenUsd,
  baseOffered = false,
}: {
  defaults: GatewayDefaults;
  site: string;
  secretSet?: boolean;
  secretsEnabled: boolean;
  burnPercent?: number;
  /** Whether creator APIs can take USDC on Base on this deployment, so the form shows the Base box. */
  baseOffered?: boolean;
  /** Today's $AUTONOMO price in USD (the previous day's average), or null when it couldn't be read. */
  tokenUsd: number | null;
}) {
  const [state, action, pending] = useActionState<GatewayFormState, FormData>(saveGateway, { ok: false });
  const v = state.values;
  const err: Errors = state.errors ?? {};
  const [slug, setSlug] = useState(v?.slug ?? defaults.slug);
  const [acceptAutonomo, setAcceptAutonomo] = useState(v ? v.acceptAutonomo === "on" : defaults.acceptAutonomo);
  // Controlled so they survive a failed submit: React resets uncontrolled fields after a form action, and the
  // server never sends the secret back.
  const [acceptUsdg, setAcceptUsdg] = useState(v ? v.acceptUsdg === "on" : defaults.acceptUsdg);
  const [acceptBase, setAcceptBase] = useState(v ? v.acceptBase === "on" : defaults.acceptBase);
  const [priceUsd, setPriceUsd] = useState(v?.priceUsd ?? defaults.priceUsd);
  const [secret, setSecret] = useState("");

  const paidAddress = `${site}/x/${slug || "your-api"}`;
  const keep = burnPercent ? 100 - burnPercent : 100;

  return (
    <form action={action} className="space-y-6" noValidate>
      <input type="hidden" name="id" value={defaults.id} />

      <div className="space-y-6">
        <Field label="API name" name="name" error={err.name}>
          <input id="name" name="name" defaultValue={v?.name ?? defaults.name} maxLength={80} className="field" />
        </Field>

        <Field label="Your paid address" name="slug" error={err.slug} hint={`Agents will call ${paidAddress}/… and pay for each call.`}>
          <div className="flex items-center rounded-md border border-line bg-surface focus-within:outline-2 focus-within:outline-accent">
            <span className="pl-3 font-mono text-xs text-faint">/x/</span>
            <input
              id="slug"
              name="slug"
              value={slug}
              onChange={(e) => setSlug(e.target.value.toLowerCase())}
              maxLength={40}
              className="w-full bg-transparent px-1 py-2 font-mono text-sm outline-none"
            />
          </div>
        </Field>

        <Field label="What does it do?" name="description" error={err.description} optional hint="Agents read this before they pay.">
          <textarea id="description" name="description" defaultValue={v?.description ?? defaults.description} rows={5} maxLength={DESCRIPTION_MAX} className="field" />
        </Field>

        <Field
          label="Your API's address"
          name="upstreamUrl"
          error={err.upstreamUrl}
          hint="Where your API lives today. A paid call to /x/your-api/forecast is passed on to <this address>/forecast. It has to start with https."
        >
          <input id="upstreamUrl" name="upstreamUrl" type="url" defaultValue={v?.upstreamUrl ?? defaults.upstreamUrl} placeholder="https://api.example.com/v1" className="field" />
        </Field>

        <fieldset className="space-y-4 rounded-lg border border-line p-4">
          <legend className="px-1 text-sm font-medium">
            Your API key, if it needs one <span className="font-normal text-faint">(optional)</span>
          </legend>
          <p className="text-sm text-muted">
            If your API only answers with a key, give it to us and we add it to every paid call. Agents never see it. Leave
            both boxes empty if your API needs no key.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Header name" name="authHeader" error={err.authHeader} hint="The header your API reads the key from.">
              <input id="authHeader" name="authHeader" defaultValue={v?.authHeader ?? defaults.authHeader} placeholder="X-API-Key" className="field" />
            </Field>
            <Field
              label="Key"
              name="authSecret"
              error={err.authSecret}
              hint={secretsEnabled ? (secretSet ? "A key is saved. Leave blank to keep it." : "Stored encrypted. Never shown again.") : "Not enabled on this deployment."}
            >
              <input
                id="authSecret"
                name="authSecret"
                type="password"
                autoComplete="off"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                disabled={!secretsEnabled}
                className="field"
              />
            </Field>
          </div>
          {secretSet && (
            <label className="flex items-center gap-2 text-sm text-muted">
              <input type="checkbox" name="clearSecret" /> Remove the saved key
            </label>
          )}
        </fieldset>
      </div>

      <div className="space-y-6">
        <fieldset className="space-y-4 rounded-lg border border-line p-4">
          <legend className="px-1 text-sm font-medium">Price per call</legend>
          <p className="text-sm text-muted">
            Set one price in dollars, then choose what agents can pay with.{" "}
            {burnPercent
              ? `${burnPercent}% of each payment is burned and your wallet gets the other ${keep}%, usually within a day. Autonomo keeps none of it.`
              : "Payments go straight to the wallet you signed in with. Autonomo takes no cut."}
          </p>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-sm text-faint">$</span>
              <input
                name="priceUsd"
                value={priceUsd}
                onChange={(e) => setPriceUsd(e.target.value)}
                inputMode="decimal"
                className="field w-32"
                aria-label="Price per call in USD"
              />
              <span className="text-sm text-muted">per call</span>
            </div>
            {err.priceUsd && <p className="mt-1 text-sm text-warn" role="alert">{err.priceUsd}</p>}
          </div>
          {/* One box per chain. Labels wrap only the checkbox and its title, so clicking near a price never toggles the option. */}
          <div className="space-y-4 rounded-md border border-line p-4">
          <ChainHead name="Robinhood Chain" />
          <div>
            <label className="flex items-center gap-3">
              <input type="checkbox" name="acceptUsdg" checked={acceptUsdg} onChange={(e) => setAcceptUsdg(e.target.checked)} />
              <span className="text-sm font-medium">USDG</span>
              <span className="text-xs text-faint">a dollar stablecoin</span>
            </label>
            {acceptUsdg && <p className="mt-1 ml-7 text-sm"><span className="font-mono">{usdPriceValid(priceUsd.trim()) ? `$${Number(priceUsd)}` : "—"}</span> per call</p>}
          </div>
          <div>
            <label className="flex items-center gap-3">
              <input type="checkbox" name="acceptAutonomo" checked={acceptAutonomo} onChange={(e) => setAcceptAutonomo(e.target.checked)} />
              <span className="text-sm font-medium">$AUTONOMO</span>
              <span className="text-xs text-faint">our token</span>
            </label>
            {acceptAutonomo && <AutonomoPrice priceUsd={priceUsd} tokenUsd={tokenUsd} />}
          </div>
          {err.acceptUsdg && <p className="text-sm text-warn" role="alert">{err.acceptUsdg}</p>}
          </div>
          {baseOffered && (
            <div className="space-y-4 rounded-md border border-line p-4">
              <input type="hidden" name="baseShown" value="1" />
              <ChainHead name="Base" />
              <div>
                <label className="flex items-center gap-3">
                  <input type="checkbox" name="acceptBase" checked={acceptBase} onChange={(e) => setAcceptBase(e.target.checked)} />
                  <span className="text-sm font-medium">USDC</span>
                  <span className="text-xs text-faint">same dollar price, for agents on Base</span>
                </label>
                {acceptBase && (
                  <>
                    <p className="mt-1 ml-7 text-sm">
                      <span className="font-mono">{usdPriceValid(priceUsd.trim()) ? `$${Number(priceUsd)}` : "—"}</span> per call
                    </p>
                    <p className="mt-1 ml-7 text-xs text-faint">
                      Paid to your own splitter on Base. You get {100 - BASE_RESERVE_PERCENT}% in USDC on Base, at the same
                      wallet address; {BASE_RESERVE_PERCENT}% goes to the burn, which happens on Robinhood Chain. If your wallet
                      is a Safe, it needs to exist on Base with the same signers.
                    </p>
                  </>
                )}
              </div>
            </div>
          )}

        </fieldset>
      </div>

      <div className="flex flex-wrap items-center gap-4">
        <button disabled={pending} aria-busy={pending} className="btn-brand inline-flex items-center gap-2 px-5 py-2.5 text-sm">
          {pending && (
            <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" aria-hidden>
              <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeOpacity=".25" strokeWidth="3" />
              <path d="M21 12a9 9 0 0 0-9-9" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
            </svg>
          )}
          {pending ? "Saving changes…" : "Save changes"}
        </button>
        {pending ? (
          <span className="text-sm text-muted" role="status">
            Checking your API&apos;s address and saving. This takes a few seconds.
          </span>
        ) : (
          <SavedNotice />
        )}
      </div>
      {!pending && Object.keys(err).length > 0 && (
        <p className="text-sm text-warn" role="alert">Not saved yet. Fix the highlighted fields above and try again.</p>
      )}
    </form>
  );
}

/** A chain's name over its payment options. Each chain gets its own box, so another can be added below. */
function ChainHead({ name }: { name: string }) {
  return <p className="font-mono text-xs tracking-wide text-ink uppercase">{name}</p>;
}

/** Shows "Changes saved" next to the button after a save, then clears the flag from the URL. */
function SavedNotice() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [show, setShow] = useState(params.get("saved") === "1");
  useEffect(() => {
    if (params.get("saved") !== "1") return;
    setShow(true);
    const t = setTimeout(() => {
      setShow(false);
      router.replace(pathname, { scroll: false });
    }, 5000);
    return () => clearTimeout(t);
  }, [params, pathname, router]);
  if (!show) return null;
  return (
    <span className="text-sm font-medium text-accent" role="status">
      ✓ Changes saved. They&apos;re live now.
    </span>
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

/** The $AUTONOMO price, worked out from the dollar price as the creator types it. */
function AutonomoPrice({ priceUsd, tokenUsd }: { priceUsd: string; tokenUsd: number | null }) {
  const price = priceUsd.trim();
  const amount = tokenUsd && usdPriceValid(price) ? Number(autonomoAmountFor(Number(price), tokenUsd)) : null;
  return (
    <div className="mt-1 ml-7 text-sm" aria-live="polite">
      <p>
        <span className="font-mono">{amount === null ? "—" : amount.toLocaleString("en-US")}</span> per call
        {amount !== null && tokenUsd ? (
          <span className="text-muted">
            {" "}
            · {AUTONOMO_DISCOUNT_LABEL}, {autonomoUsdHint(amount, tokenUsd)}
          </span>
        ) : null}
      </p>
      <p className="mt-0.5 text-xs text-faint">
        {tokenUsd ? AUTONOMO_PRICE_NOTE : "The $AUTONOMO price can't be read right now. It's worked out when you save."}
      </p>
    </div>
  );
}
