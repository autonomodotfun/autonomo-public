"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { dollars, readAddress, readPrice, saveDraft } from "@/lib/launch-draft";

// The homepage's launch field. The address and price someone types are kept in this tab (src/lib/launch-draft.ts) and
// are filled in on the launch form, after sign-in when that's needed.

const PLACEHOLDER = "https://api.example.com/weather";
const PRICES = ["0.005", "0.01", "0.05", "0.1"];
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

type FieldProps = { launch: ReturnType<typeof useLaunch>; onYellow?: boolean };

function Field({ launch, onYellow }: FieldProps) {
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
      <div
        className={`flex overflow-hidden rounded-lg border-2 max-sm:flex-col ${
          onYellow ? "border-on-brand bg-white text-on-brand focus-within:ring-3 focus-within:ring-on-brand/30" : "border-ink bg-surface focus-within:ring-3 focus-within:ring-brand"
        }`}
      >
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
          className={`h-14 min-w-0 flex-1 bg-transparent px-4 font-mono text-[15px] outline-none! max-sm:flex-none max-sm:text-base ${onYellow ? "placeholder:text-[#77776f]" : "placeholder:text-faint"}`}
        />
        <button className={onYellow ? "h-14 bg-on-brand px-6 font-semibold tracking-wide text-white uppercase hover:bg-black" : "btn-brand h-14 rounded-none! px-6"}>Launch it</button>
      </div>
      {launch.error && (
        <p id={`${id}-error`} role="alert" className={`mt-2 text-sm ${onYellow ? "text-[#8c1a10]" : "text-warn"}`}>
          {launch.error}
        </p>
      )}
    </form>
  );
}

/** The field on its own, at the bottom of the page. */
export function LaunchField() {
  return <Field launch={useLaunch(DEFAULT_PRICE)} onYellow />;
}

type HeroProps = {
  /** The share of each call that's burned, or undefined while burning is off. */
  burn?: number;
  /** What a call can be paid in, as a sentence. */
  paidIn: string;
  /** The site's host, for the paid address. */
  host: string;
  children: React.ReactNode;
};

/** The top of the homepage: the headline (children), the field, and a sign that shows what the field makes. */
export function LaunchHero({ burn, paidIn, host, children }: HeroProps) {
  const [price, setPrice] = useState(DEFAULT_PRICE);
  const [own, setOwn] = useState("");
  const [played, setPlayed] = useState(0);
  const launch = useLaunch(price);
  const slug = launch.read.ok ? launch.read.slug : null;
  const usd = Number(price);
  const shown = dollars(usd);
  const keep = 100 - (burn ?? 0);

  const steps: [string, string][] = [
    ["Calls your paid address", "GET"],
    [`Is asked to pay ${shown}`, "402"],
    ["Pays from its own wallet", "USDG"],
    ["Gets your API's answer", "200"],
  ];

  return (
    <div className="grid gap-12 pt-14 pb-16 sm:pt-24 sm:pb-24 lg:grid-cols-[minmax(0,1fr)_26.5rem] lg:items-center lg:gap-16 lg:pt-28 lg:pb-28">
      <div className="min-w-0">
        {children}
        <div className="mt-10">
          <Field launch={launch} />
        </div>
        <div role="group" aria-label="Price a call" className="mt-5 flex flex-wrap items-center gap-2 text-sm">
          <span className="mr-1 text-muted">Price a call</span>
          {PRICES.map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={!own && price === p}
              onClick={() => {
                setPrice(p);
                setOwn("");
                setPlayed((n) => n + 1);
              }}
              className="h-9 cursor-pointer rounded-md border border-line bg-surface px-3 font-mono font-medium hover:border-faint aria-pressed:border-ink aria-pressed:bg-ink aria-pressed:text-bg"
            >
              {dollars(Number(p))}
            </button>
          ))}
          <label className="flex h-9 items-center gap-1 rounded-md border border-line bg-surface px-2.5 font-mono focus-within:border-ink">
            <span className="text-muted">$</span>
            <input
              value={own}
              onChange={(e) => {
                setOwn(e.target.value);
                const read = readPrice(e.target.value);
                if (read) setPrice(read);
              }}
              inputMode="decimal"
              placeholder="your own"
              aria-label="Your own price in dollars"
              className="w-20 bg-transparent outline-none! placeholder:text-faint"
            />
          </label>
          {own && !readPrice(own) && <span className="text-warn">From $0.000001 to $100</span>}
        </div>
        <p className="mt-9 text-[15px] text-muted">
          Building an agent instead?{" "}
          <a href="#agents" className="border-b-2 border-brand font-medium text-ink">
            Connect it in one command
          </a>
        </p>
      </div>

      <figure aria-label="What your paid address does" className="w-full max-w-xl overflow-hidden rounded-xl border border-[#333] bg-[#111] text-white dark:border-[#383838] dark:bg-surface">
        <div className="flex items-end justify-between gap-3 bg-brand px-5 pt-5 pb-4 text-on-brand sm:px-6">
          <span className={`heading leading-[0.85] whitespace-nowrap ${shown.length > 6 ? "text-5xl" : "text-[4.5rem]"}`}>{shown}</span>
          <span className="heading text-right text-xl leading-none">
            a call,
            <br />
            set by you
          </span>
        </div>
        <div className="border-b border-[#333] px-5 py-5 sm:px-6 dark:border-[#383838]">
          <p className="flex justify-between font-mono text-[11px] tracking-wide text-[#a8a8a8] uppercase">
            <span>Your paid address</span>
            <span>{slug ? "Yours" : "Example"}</span>
          </p>
          <p className="mt-1.5 font-mono text-[17px] leading-snug font-medium wrap-anywhere">
            {host}/x/<span className="text-brand">{slug ?? "weather"}</span>
          </p>
        </div>
        <div className="border-b border-[#333] px-5 py-5 sm:px-6 dark:border-[#383838]">
          <p className="flex justify-between font-mono text-[11px] tracking-wide text-[#a8a8a8] uppercase">
            <span>What an agent does</span>
            <button type="button" onClick={() => setPlayed((n) => n + 1)} className="cursor-pointer text-brand uppercase hover:underline">
              Play it
            </button>
          </p>
          <ol key={played} className={`mt-2 font-mono text-[13px] ${played ? "pay-steps" : ""}`}>
            {steps.map(([text, code], i) => (
              <li key={i} style={{ "--i": i } as React.CSSProperties} className="grid grid-cols-[0.5rem_1fr_auto] items-center gap-3 py-1.5">
                <span className="h-2 w-2 rounded-full bg-brand" />
                <span>{text}</span>
                <span className="text-[#a8a8a8]">{code}</span>
              </li>
            ))}
          </ol>
        </div>
        <div className="px-5 py-5 sm:px-6">
          <p className="font-mono text-[11px] tracking-wide text-[#a8a8a8] uppercase">Where the money goes</p>
          <div className="mt-2.5 flex h-3.5 gap-0.5 overflow-hidden rounded-sm" aria-hidden>
            <span className="bg-brand" style={{ flexGrow: keep }} />
            {burn ? <span className="bg-white/85" style={{ flexGrow: burn }} /> : null}
          </div>
          <p className="mt-2 flex flex-wrap justify-between gap-x-4 text-sm">
            <span>
              Your wallet, {keep}% <b className="ml-1 font-mono font-medium">{dollars((usd * keep) / 100)}</b>
            </span>
            {burn ? (
              <span>
                Burned, {burn}% <b className="ml-1 font-mono font-medium">{dollars((usd * burn) / 100)}</b>
              </span>
            ) : null}
          </p>
          <p className="mt-2 text-[13px] text-[#a8a8a8]">{paidIn}</p>
        </div>
      </figure>
    </div>
  );
}
