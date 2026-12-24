"use client";

import Link from "next/link";
import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import type { UpstreamTest } from "@/lib/gateway/gateway";
import { autonomoAmountFor, headerNameValid, slugError } from "@/lib/gateway/gateway-rules";
import { afterTest } from "@/lib/gateway/listing-check";
import { clearDraft, dollars, readAddress, readDraft, readPrice } from "@/lib/launch-draft";
import { checkLaunchStep, saveGateway, testApi, type GatewayFormState } from "../actions";
import { Line, Pill, Problem, Quiet } from "./lines";

// "List your API": paste the API's address and we make one test call to it. The name and the paid address come from the
// address, so what's left is a list to read through. The key is asked for when the API refuses the test call, and has
// its own line in the list for an API that only wants it on some paths.

type Screen = "paste" | "key" | "ready";
type Row = "name" | "slug" | "price";
type Errors = Partial<Record<string, string>>;

const box = "field min-h-12 text-lg";
const NO_KEY = { header: "", secret: "" };
const hostOf = (address: string) => new URL(address).host;
const mainButton = "btn-brand min-h-14 px-9 text-base";

export function ListingForm({
  site,
  secretsEnabled,
  burnPercent,
  tokenUsd,
  baseOffered,
  paysSafe,
}: {
  site: string;
  secretsEnabled: boolean;
  burnPercent?: number;
  /** Today's $AUTONOMO price in USD (the previous day's average), or null when it couldn't be read. */
  tokenUsd: number | null;
  /** Whether creator APIs can take USDC on Base on this deployment. */
  baseOffered: boolean;
  /** This account's APIs already pay a Safe, which has to exist on Base too before Base can pay it. */
  paysSafe: boolean;
}) {
  const [screen, setScreen] = useState<Screen>("paste");
  // What's typed in the address box, and the address as it was last tested and will be saved.
  const [raw, setRaw] = useState("");
  const [url, setUrl] = useState("");
  // Only for test calls. It isn't saved with the API.
  const [path, setPath] = useState("");
  const [askPath, setAskPath] = useState(false);
  const [header, setHeader] = useState("");
  const [secret, setSecret] = useState("");
  // The key as the last passing test sent it, so leaving the key screen half-way changes nothing.
  const [savedKey, setSavedKey] = useState(NO_KEY);
  const [tested, setTested] = useState<UpstreamTest | null>(null);
  // The API refused the last test call without a key.
  const [refused, setRefused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [showAnswer, setShowAnswer] = useState(false);

  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  // Typed by the creator, so another address doesn't replace them.
  const [own, setOwn] = useState({ name: false, slug: false });
  const [what, setWhat] = useState("");
  const [price, setPrice] = useState("0.01");
  const [usdg, setUsdg] = useState(true);
  const [autonomo, setAutonomo] = useState(false);
  const [base, setBase] = useState(true);
  const [open, setOpen] = useState<Partial<Record<Row, boolean>>>({});
  const [errors, setErrors] = useState<Errors>({});
  const [checkingSlug, setCheckingSlug] = useState(false);
  // "List it" was pressed and something has to be fixed first.
  const [held, setHeld] = useState(false);

  const [state, send, pending] = useActionState<GatewayFormState, FormData>(saveGateway, { ok: false });
  const title = useRef<HTMLHeadingElement>(null);
  const started = useRef(false);

  /** What was wrong with a line goes away as soon as it's changed. */
  const clear = (key: string) => setErrors((e) => (e[key] ? { ...e, [key]: undefined } : e));

  /** Moves to a screen and puts the reader at its title. */
  function show(next: Screen) {
    setScreen(next);
    requestAnimationFrame(() => {
      title.current?.focus({ preventScroll: true });
      window.scrollTo({ top: 0 });
    });
  }

  /** The test call, from whichever screen asked for it. It decides which screen comes next. */
  async function check(ask: { raw: string; path: string; header: string; secret: string }) {
    if (busy) return;
    const read = readAddress(ask.raw);
    if (!read.ok) return setProblem(read.error);
    // A key is only ever sent to the API it was typed for.
    const sameApi = !url || hostOf(url) === hostOf(read.url);
    const key = sameApi ? { header: ask.header, secret: ask.secret } : NO_KEY;
    setBusy(true);
    setProblem("");
    try {
      const wanted = own.slug ? slug : read.slug;
      const found = await checkLaunchStep(wanted, read.url).catch((): { slug?: string; upstreamUrl?: string } => ({}));
      if (found.upstreamUrl) return setProblem(found.upstreamUrl);
      const result = await testApi({ upstreamUrl: read.url, path: ask.path, authHeader: key.header, authSecret: key.secret }).catch(
        (): UpstreamTest => ({ ok: false, error: "The test couldn't run. Try again in a moment." }),
      );
      const withKey = Boolean(key.header && key.secret);
      const after = afterTest(result, withKey);
      if (after.next === "fix") {
        setProblem(after.text);
        setAskPath(true);
        return;
      }
      if (after.next === "key" && !secretsEnabled) return setProblem("Your API needs a key, and keys can't be saved on this deployment.");
      setUrl(read.url);
      if (!own.name) setName(read.name);
      if (!own.slug) setSlug(read.slug);
      setHeader(key.header);
      setSecret(key.secret);
      setRefused(after.next === "key");
      if (after.next === "key") {
        // Another address: nothing about the one before it counts any more.
        if (read.url !== url) setTested(null);
        if (!sameApi) setSavedKey(NO_KEY);
        setProblem(withKey || screen === "key" ? after.text : "");
        if (screen !== "key") show("key");
        return;
      }
      setTested(result);
      setSavedKey(withKey ? key : NO_KEY);
      setAskPath(false);
      if (screen === "ready") return;
      setErrors(found.slug ? { slug: found.slug } : {});
      setOpen(found.slug ? { slug: true } : {});
      show("ready");
    } finally {
      setBusy(false);
    }
  }

  // An address typed on the homepage or the dashboard was already sent once, so it's checked straight away. Taken once:
  // listing another API later starts empty.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const draft = readDraft();
    if (!draft) return;
    clearDraft();
    setRaw(draft.url);
    setPrice(draft.priceUsd);
    void check({ raw: draft.url, path: "", ...NO_KEY });
    // Only when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The server checks everything again and can refuse: the line it's about opens and says why.
  useEffect(() => {
    if (!state.errors) return;
    setHeld(true);
    setErrors(state.errors);
    setOpen({ name: Boolean(state.errors.name), slug: Boolean(state.errors.slug), price: Boolean(state.errors.priceUsd) });
  }, [state]);

  const priceNow = readPrice(price);
  const rowError: Record<Row, () => string | undefined> = {
    name: () => (name.trim() ? undefined : "Give your API a name."),
    slug: () => slugError(slug, new Set()) ?? undefined,
    price: () => (priceNow ? undefined : "A price between $0.000001 and $100, up to 6 decimals."),
  };
  const errorKey: Record<Row, string> = { name: "name", slug: "slug", price: "priceUsd" };

  /** "Done" on a line: it closes when what's in it can be used. */
  async function done(row: Row) {
    let found = rowError[row]();
    if (!found && row === "slug") {
      setCheckingSlug(true);
      found = (await checkLaunchStep(slug, url).catch((): { slug?: string } => ({}))).slug;
      setCheckingSlug(false);
    }
    setErrors((e) => ({ ...e, [errorKey[row]]: found }));
    if (!found) setOpen((o) => ({ ...o, [row]: false }));
  }

  function list() {
    if (pending || busy) return;
    const found: Errors = {
      name: rowError.name(),
      slug: rowError.slug(),
      priceUsd: rowError.price(),
      acceptUsdg: usdg || autonomo ? undefined : payNeeded,
    };
    setErrors(found);
    setHeld(Object.values(found).some(Boolean));
    if (Object.values(found).some(Boolean)) {
      setOpen({ name: Boolean(found.name), slug: Boolean(found.slug), price: Boolean(found.priceUsd) });
      return;
    }
    const form = new FormData();
    const values: Record<string, string> = {
      name,
      slug,
      description: what,
      upstreamUrl: url,
      authHeader: savedKey.header,
      authSecret: savedKey.secret,
      priceUsd: priceNow ?? price,
      acceptUsdg: usdg ? "on" : "",
      acceptAutonomo: autonomo ? "on" : "",
      acceptBase: base ? "on" : "",
      baseShown: baseOffered ? "1" : "",
    };
    for (const [k, v] of Object.entries(values)) form.set(k, v);
    startTransition(() => send(form));
  }

  const payNeeded = baseOffered ? "Pick USDG or $AUTONOMO. USDC on Base comes on top of one of them." : "Pick at least one.";
  const heading = "heading page-title outline-none!";
  const lead = "mt-4 max-w-3xl text-lg text-muted sm:text-xl";

  const pathBox = (
    <div className="mt-6 max-w-3xl">
      <label htmlFor="testPath" className="block text-lg">Test a path your API serves</label>
      <input
        id="testPath"
        value={path}
        onChange={(e) => setPath(e.target.value)}
        placeholder="/forecast?city=Lisbon"
        spellCheck={false}
        autoCapitalize="none"
        autoComplete="off"
        className={`${box} mt-2 font-mono`}
      />
    </div>
  );

  if (screen === "paste") {
    return (
      <form
        className="pt-8 lg:pt-12"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void check({ raw, path, ...savedKey });
        }}
      >
        <h1 ref={title} tabIndex={-1} className={heading}>Paste your API&apos;s address.</h1>
        <p className={lead}>We make one test call and fill in the rest for you.</p>
        <div className="mt-8 flex gap-2 rounded-lg border border-brand bg-surface p-2 has-[input:focus]:ring-1 has-[input:focus]:ring-brand">
          <input
            type="text"
            inputMode="url"
            value={raw}
            onChange={(e) => {
              setRaw(e.target.value);
              setProblem("");
            }}
            aria-label="Your API's address"
            aria-invalid={problem ? true : undefined}
            placeholder="https://api.example.com/v1"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            readOnly={busy}
            className="min-h-12 min-w-0 flex-1 bg-transparent px-3 font-mono text-base outline-none! placeholder:text-faint sm:text-lg"
          />
          <button disabled={busy} aria-busy={busy} className="btn-brand min-h-12 px-5 whitespace-nowrap sm:px-8">
            {busy ? "Checking" : "Check it"}
          </button>
        </div>
        {busy && <p className="mt-4 text-lg text-muted" role="status">Calling your API…</p>}
        {problem && <Problem>{problem}</Problem>}
        {askPath && !busy && pathBox}
        {tested && !busy && <Quiet className="mt-3" onClick={() => show("ready")}>Back to the list</Quiet>}
        <p className="mt-6 flex flex-wrap items-center gap-x-7 gap-y-1 text-base text-muted sm:text-lg">
          <span>Listing is free, and nothing changes on your side.</span>
          <Link href="/docs/launch" className="inline-flex min-h-11 items-center text-ink underline decoration-faint underline-offset-4 hover:decoration-ink">Read the guide</Link>
          <Link href="/dashboard/bulk" className="inline-flex min-h-11 items-center text-ink underline decoration-faint underline-offset-4 hover:decoration-ink">List several at once</Link>
        </p>
      </form>
    );
  }

  if (screen === "key") {
    const bearer = header.trim().toLowerCase() === "authorization" && secret.trim() !== "" && !/\s/.test(secret.trim());
    return (
      <form
        className="pt-8 lg:pt-12"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const h = header.trim();
          if (askPath && !h && !secret) return void check({ raw: url, path, ...NO_KEY });
          if (!headerNameValid(h)) return setProblem("Enter the header your API reads its key from, like X-API-Key or Authorization.");
          if (!secret) return setProblem("Paste the key too.");
          void check({ raw: url, path, header: h, secret });
        }}
      >
        <h1 ref={title} tabIndex={-1} className={heading}>{refused ? "Your API needs a key." : "Your API's key."}</h1>
        <p className={lead}>We store it encrypted and add it to every paid call. Agents never see it.</p>
        <div className="mt-8 grid items-end gap-4 sm:grid-cols-[18rem_minmax(0,1fr)_auto] sm:gap-3">
          <div>
            <label htmlFor="authHeader" className="block text-lg">Header name</label>
            <input
              id="authHeader"
              value={header}
              onChange={(e) => {
                setHeader(e.target.value);
                setProblem("");
              }}
              placeholder="X-API-Key"
              spellCheck={false}
              autoCapitalize="none"
              autoComplete="off"
              className={`${box} mt-2 font-mono`}
            />
          </div>
          <div>
            <label htmlFor="authSecret" className="block text-lg">Key</label>
            <input
              id="authSecret"
              type="password"
              value={secret}
              onChange={(e) => {
                setSecret(e.target.value);
                setProblem("");
              }}
              autoComplete="off"
              className={`${box} mt-2 font-mono`}
            />
          </div>
          <button disabled={busy} aria-busy={busy} className="btn-brand min-h-12 px-8">{busy ? "Checking" : refused ? "Try again" : "Test it"}</button>
        </div>
        {bearer && <p className="mt-4 text-lg text-muted">With Authorization, most APIs want the word Bearer in front of the key: Bearer your-key</p>}
        {busy && <p className="mt-4 text-lg text-muted" role="status">Calling your API…</p>}
        {problem && <Problem>{problem}</Problem>}
        {askPath && pathBox}
        <p className="mt-5 flex flex-wrap gap-x-7">
          {!askPath && <Quiet onClick={() => setAskPath(true)}>{refused ? "It needs no key? Test a path" : "Test it on a path"}</Quiet>}
          {savedKey.secret && <Quiet disabled={busy} onClick={() => check({ raw: url, path, ...NO_KEY })}>Use no key</Quiet>}
          <Quiet
            disabled={busy}
            onClick={() => {
              setHeader(savedKey.header);
              setSecret(savedKey.secret);
              setProblem("");
              setAskPath(false);
              show(tested ? "ready" : "paste");
            }}
          >
            {tested ? "Back to the list" : "Use another address"}
          </Quiet>
        </p>
      </form>
    );
  }

  const after = tested && afterTest(tested, Boolean(savedKey.secret));
  const keep = burnPercent ? 100 - burnPercent : 100;
  const tokens = tokenUsd && priceNow ? Number(autonomoAmountFor(Number(priceNow), tokenUsd)).toLocaleString("en-US") : null;
  const host = site.replace(/^https?:\/\//, "");
  const change = (row: Row, label: string) =>
    open[row] ? (
      <Quiet onClick={() => done(row)} disabled={row === "slug" && checkingSlug}>{row === "slug" && checkingSlug ? "Checking" : "Done"}</Quiet>
    ) : (
      <Quiet onClick={() => setOpen((o) => ({ ...o, [row]: true }))} aria-label={`Change ${label}`}>Change</Quiet>
    );
  const pay = (switchIt: () => void) => {
    switchIt();
    clear("acceptUsdg");
  };
  const editing = (row: Row) => ({
    autoFocus: true,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      void done(row);
    },
  });
  const marked = Object.values(errors).some(Boolean);

  return (
    <div className="pt-4 lg:pt-6">
      <div className="flex flex-wrap items-baseline justify-between gap-x-8 gap-y-2">
        <h1 ref={title} tabIndex={-1} className={heading}>Ready to list.</h1>
        <p className="flex flex-wrap items-center gap-x-3 text-base sm:text-lg" role="status">
          <span>
            {!after?.unsure && <span aria-hidden className="mr-2 font-semibold text-accent">✓</span>}
            {after?.text}
          </span>
          <Quiet aria-expanded={showAnswer} onClick={() => setShowAnswer(!showAnswer)} className="sm:text-lg">
            {showAnswer ? "Hide it" : after?.unsure ? "Test a real path" : "See the answer"}
          </Quiet>
        </p>
      </div>

      {showAnswer && tested?.ok && (
        <form
          className="mt-4 rounded-lg border border-line bg-surface p-4 sm:p-6"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void check({ raw: url, path, ...savedKey });
          }}
        >
          {after?.unsure && <p className="mb-4 text-lg">That&apos;s fine if the address alone isn&apos;t one of your API&apos;s paths. Test a real one to be sure it works, and that it needs no key.</p>}
          <pre className="max-h-72 overflow-auto font-mono text-sm leading-relaxed break-all whitespace-pre-wrap">{tested.preview || "(It answered with nothing in it.)"}</pre>
          <label htmlFor="testPath" className="mt-5 block text-lg">Test a path your API serves</label>
          <div className="mt-2 flex flex-wrap gap-2">
            <input
              id="testPath"
              value={path}
              onChange={(e) => setPath(e.target.value)}
              placeholder="/forecast?city=Lisbon"
              spellCheck={false}
              autoCapitalize="none"
              autoComplete="off"
              className="field min-h-12 min-w-0 flex-1 bg-bg font-mono text-base sm:text-lg"
            />
            <button disabled={busy} aria-busy={busy} className="min-h-12 rounded-md border border-line px-6 text-base font-medium hover:border-faint disabled:opacity-50">
              {busy ? "Calling…" : "Test it"}
            </button>
          </div>
          {problem && <Problem>{problem}</Problem>}
        </form>
      )}

      <div className="mt-6 border-t border-line">
        <Line label="Name" htmlFor={open.name ? "name" : undefined} error={errors.name} action={change("name", "the name")}>
          {open.name ? (
            <input
              id="name"
              value={name}
              maxLength={80}
              onChange={(e) => {
                setName(e.target.value);
                clear("name");
                setOwn((o) => ({ ...o, name: true }));
              }}
              className={box}
              {...editing("name")}
            />
          ) : (
            <b className="font-semibold break-words">{name}</b>
          )}
        </Line>
        <Line label="What it does" htmlFor="description" error={errors.description}>
          <textarea
            id="description"
            value={what}
            onChange={(e) => setWhat(e.target.value.replace(/\s*\n\s*/g, " "))}
            maxLength={300}
            rows={1}
            placeholder="Agents read this before they pay"
            className={`${box} mt-1 block resize-none border-brand py-2.5 [field-sizing:content] sm:mt-0`}
          />
        </Line>
        <Line label="Price" htmlFor={open.price ? "price" : undefined} error={errors.priceUsd} action={change("price", "the price")}>
          {open.price ? (
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="flex items-center gap-2">
                <span aria-hidden>$</span>
                <input
                  id="price"
                  value={price}
                  inputMode="decimal"
                  onChange={(e) => {
                    setPrice(e.target.value);
                    clear("priceUsd");
                  }}
                  className={`${box} w-32 font-mono`}
                  aria-label="Price per call in dollars"
                  {...editing("price")}
                />
              </span>
              <span>a call.{priceNow ? <Keeps price={priceNow} keep={keep} /> : null}</span>
            </span>
          ) : (
            <>
              <b className="font-semibold">{priceNow ? dollars(Number(priceNow)) : `$${price}`}</b> a call.{priceNow ? <Keeps price={priceNow} keep={keep} /> : null}
            </>
          )}
        </Line>
        <Line label="Agents pay with" error={errors.acceptUsdg}>
          <div className="flex flex-wrap gap-2 py-1" role="group" aria-label="Agents pay with">
            <Pill on={usdg} onClick={() => pay(() => setUsdg(!usdg))}>USDG</Pill>
            {baseOffered && <Pill on={base} onClick={() => setBase(!base)}>USDC on Base</Pill>}
            <Pill on={autonomo} onClick={() => pay(() => setAutonomo(!autonomo))}>$AUTONOMO</Pill>
          </div>
          {autonomo && (
            <p className="mt-1 text-base text-muted">
              {tokens ? `${tokens} $AUTONOMO a call, worked out again every day. ` : "The amount in $AUTONOMO is worked out when you list. "}
              Agents pay 20% less this way.
            </p>
          )}
          {baseOffered && base && paysSafe && (
            <p className="mt-1 text-base text-muted">Your APIs are paid at a Safe. USDC on Base works once that Safe is on Base too, with the same signers.</p>
          )}
        </Line>
        <Line label="Paid address" htmlFor={open.slug ? "slug" : undefined} error={errors.slug} action={change("slug", "the paid address")}>
          {open.slug ? (
            <span className="flex items-center rounded-md border border-line bg-surface font-mono focus-within:outline-2 focus-within:outline-accent">
              <span className="pl-3 text-base text-muted max-sm:hidden">{host}/x/</span>
              <span className="pl-3 text-base text-muted sm:hidden">/x/</span>
              <input
                id="slug"
                value={slug}
                maxLength={40}
                spellCheck={false}
                autoCapitalize="none"
                onChange={(e) => {
                  setSlug(e.target.value.toLowerCase());
                  clear("slug");
                  setOwn((o) => ({ ...o, slug: true }));
                }}
                className="min-h-12 w-full min-w-0 bg-transparent px-1 outline-none!"
                {...editing("slug")}
              />
            </span>
          ) : (
            <span className="font-mono text-base break-all sm:text-lg">{host}/x/{slug}</span>
          )}
        </Line>
        <Line
          label="Your API"
          error={errors.upstreamUrl}
          action={
            <Quiet
              aria-label="Change your API's address"
              onClick={() => {
                setRaw(url);
                setProblem("");
                show("paste");
              }}
            >
              Change
            </Quiet>
          }
        >
          <span className="font-mono text-base break-all sm:text-lg">{url}</span>
        </Line>
        <Line
          label="API key"
          error={errors.authHeader ?? errors.authSecret}
          action={
            secretsEnabled && (
              <Quiet
                onClick={() => {
                  setProblem("");
                  show("key");
                }}
              >
                {savedKey.secret ? "Change" : "Add a key"}
              </Quiet>
            )
          }
        >
          {savedKey.secret ? (
            <>Sent in the <span className="font-mono text-base">{savedKey.header}</span> header.</>
          ) : refused ? (
            "None, but your API refused a test call without one."
          ) : after?.unsure ? (
            "None so far."
          ) : (
            "None. Your API answered without one."
          )}
        </Line>
      </div>

      <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-4">
        <button type="button" onClick={list} disabled={pending || busy} aria-busy={pending} className={`${mainButton} max-sm:w-full`}>
          {pending ? "Listing…" : "List it"}
        </button>
        <p className="max-w-2xl text-base text-muted sm:text-lg" role="status">
          {pending
            ? "Checking your API's address and saving. This takes a few seconds."
            : "Your paid address works right away, and you can change all of this later. It's in the directory only if you ask for that."}
        </p>
      </div>
      {!pending && held && marked && <Problem>Not listed yet. Fix what&apos;s marked above.</Problem>}
    </div>
  );
}

/** " You keep $0.0095, and 5% is burned." */
function Keeps({ price, keep }: { price: string; keep: number }) {
  return <> You keep {keep === 100 ? "all of it" : `${dollars((Number(price) * keep) / 100)}, and ${100 - keep}% is burned`}.</>;
}
