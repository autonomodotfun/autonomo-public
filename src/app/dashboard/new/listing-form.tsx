"use client";

import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import { autonomoAmountFor, DESCRIPTION_MAX, headerNameValid, slugError } from "@/lib/gateway/gateway-rules";
import { SUGGESTED_PRICE_MIN, type Example, type ListingEvent } from "@/lib/gateway/listing-events";
import { clearDraft, dollars, paidAddressFor, readAddress, readDraft, readPrice } from "@/lib/launch-draft";
import { checkLaunchStep, freePaidAddress, saveGateway, type GatewayFormState } from "../actions";
import { boxClass, Field, Note, oneLineBox, Panel, Problem, Quiet, Tick } from "./parts";
import { useReader } from "./use-reader";

// "List your API", as three panels side by side: the API, its price, and listing it. The creator pastes an address or a
// docs page, the AI reads the API and tries it (src/lib/gateway/listing-reader.ts), and each box fills in as soon as
// it's known. Only the price is left to type. A key is asked for when the API turns out to need one.

type Errors = Partial<Record<string, string>>;
const NO_KEY = { header: "", secret: "" };
const typing = { spellCheck: false, autoCapitalize: "none", autoComplete: "off" } as const;
const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;
const hostOf = (address: string) => (URL.canParse(address) ? new URL(address).host : "");

export function ListingForm({
  site,
  secretsEnabled,
  burnPercent,
  tokenUsd,
  baseOffered,
  payTo,
  paysSafe,
}: {
  site: string;
  secretsEnabled: boolean;
  burnPercent?: number;
  /** Today's $AUTONOMO price in USD (the previous day's average), or null when it couldn't be read. */
  tokenUsd: number | null;
  /** Whether creator APIs can take USDC on Base on this deployment. */
  baseOffered: boolean;
  /** Where this account's APIs are paid. */
  payTo: string;
  /** That's a Safe, which has to exist on Base too before Base can pay it. */
  paysSafe: boolean;
}) {
  const { step, read, stop } = useReader();
  // What's in the address box, and the address as it was last read, which is the one that's saved.
  const [raw, setRaw] = useState("");
  const [url, setUrl] = useState("");
  const [problem, setProblem] = useState("");
  // A path to call instead of the address alone: before anything is read, and in the last panel.
  const [path, setPath] = useState("");
  const [askPath, setAskPath] = useState(false);
  const [unsure, setUnsure] = useState(false);
  const [note, setNote] = useState("");

  const [refused, setRefused] = useState(false);
  const [header, setHeader] = useState("");
  const [secret, setSecret] = useState("");
  // The key the API last answered with. Only this one is saved.
  const [savedKey, setSavedKey] = useState(NO_KEY);
  const [keyProblem, setKeyProblem] = useState("");
  // "List it" was pressed with a key that hasn't been tried: it's tried first, and then the API is listed.
  const [listNext, setListNext] = useState(false);

  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [what, setWhat] = useState("");
  // Typed by the creator, so the AI doesn't replace them.
  const own = useRef({ name: false, slug: false, what: false });
  // The paid address the name makes, when somebody else has it already and the next free one is used.
  const [taken, setTaken] = useState("");
  // The name its address suggests, and the last paid address that was looked up.
  const guessed = useRef("");
  const lookedUp = useRef("");
  const [price, setPrice] = useState("");
  const [suggested, setSuggested] = useState("");
  const [usdg, setUsdg] = useState(true);
  const [base, setBase] = useState(true);
  const [autonomo, setAutonomo] = useState(false);
  const [directory, setDirectory] = useState(false);

  const [example, setExample] = useState<Example | null>(null);
  const [tried, setTried] = useState<{ question: string; answer: string; mine?: boolean } | null>(null);
  const [tryProblem, setTryProblem] = useState("");

  const [errors, setErrors] = useState<Errors>({});
  const [held, setHeld] = useState(false);
  const [state, send, pending] = useActionState<GatewayFormState, FormData>(saveGateway, { ok: false });
  const priceBox = useRef<HTMLInputElement>(null);

  const live = Boolean(url);
  const writing = step === "call" || step === "docs";
  const clear = (key: string) => setErrors((e) => (e[key] ? { ...e, [key]: undefined } : e));

  /** Moves to the first box that needs something. */
  const showFirst = () =>
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>('[aria-invalid="true"]');
      el?.focus({ preventScroll: true });
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
    });

  /** The paid address is the API's name, until the creator types another. `look`: also see whether somebody has it. */
  function addressFrom(called: string, look: boolean) {
    if (own.current.slug) return;
    // A name without Latin letters has nothing to make an address from, so the API's own address is used.
    const wanted = called.trim() ? paidAddressFor(called) || paidAddressFor(guessed.current) : "";
    if (look && wanted === lookedUp.current) return;
    lookedUp.current = look ? wanted : "";
    setSlug(wanted);
    setTaken("");
    clear("slug");
    if (!look || !wanted) return;
    freePaidAddress(wanted)
      .then((free) => {
        // The name can have changed since.
        if (free === wanted || own.current.slug || lookedUp.current !== wanted) return;
        if (!free) return setErrors((e) => ({ ...e, slug: "That paid address is taken." }));
        setSlug(free);
        setTaken(wanted);
      })
      .catch(() => {});
  }

  /** Reads an API from the start: the address box and "Fill it in". */
  function readApi(address: string, from = path) {
    const at = readAddress(address);
    if (!at.ok) return setProblem(at.error);
    // A key is only ever sent to the API it was typed for.
    const key = hostOf(at.url) === hostOf(url) ? savedKey : NO_KEY;
    let guess = "";
    let named = own.current.name;
    setProblem("");
    setNote("");
    setTried(null);
    setTryProblem("");
    setExample(null);
    void read(
      { address: at.url, path: from, ...key },
      (e: ListingEvent) => {
        if (e.type === "fix") {
          setProblem(e.text);
          setAskPath(Boolean(e.path));
        } else if (e.type === "answered") {
          guess = guessed.current = e.name;
          setUrl(e.url);
          setRaw(e.url);
          setAskPath(false);
          setUnsure(e.unsure);
          setRefused(e.refused);
          // Docs can lead to another host, and the key wasn't sent there.
          setSavedKey(e.refused || hostOf(e.url) !== hostOf(at.url) ? NO_KEY : key);
          setKeyProblem(e.refused && key.secret ? e.text : "");
          setErrors({});
          setHeld(false);
          if (!own.current.name) {
            setName("");
            addressFrom("", false);
          }
          if (!own.current.what) setWhat("");
        } else if (e.type === "draft") {
          if (e.name && !own.current.name) {
            named = true;
            setName(e.name);
            addressFrom(e.name, true);
          }
          if (e.description && !own.current.what) setWhat(e.description);
          setSuggested(e.priceUsd);
          setExample(e.example);
          // The price is what's left to type, so it's next, unless the creator is already busy somewhere else.
          if (matchMedia("(min-width: 80rem)").matches && document.activeElement === document.body) priceBox.current?.focus({ preventScroll: true });
        } else if (e.type === "tried") setTried({ question: e.question, answer: e.answer });
        else if (e.type === "note") setNote(e.text);
        else if (e.type === "done" && guess && !named && !own.current.name) {
          setName(guess);
          addressFrom(guess, true);
        }
      },
      setProblem,
    );
  }

  /** Calls the API again with everything filled in already: with a key, or on a path the creator typed. */
  function callAgain(key: typeof NO_KEY, onPath: string, keyOnly = false) {
    const show = onPath ? setTryProblem : setKeyProblem;
    setKeyProblem("");
    setTryProblem("");
    void read(
      { address: url, path: onPath, ...key, again: true, example: onPath ? null : example, keyOnly },
      (e) => {
        if (e.type === "fix") show(e.text);
        else if (e.type === "answered") {
          setRefused(e.refused);
          setSavedKey(e.refused ? NO_KEY : key);
          if (e.refused) return setKeyProblem(key.secret ? e.text : "");
          setUnsure(e.unsure);
          clear("authHeader");
          if (!onPath) return;
          if (e.unsure) setTryProblem(`${e.text}, so that may not be one of its paths.`);
          else setTried({ question: onPath, answer: `${e.text.replace(/^Your API/, "It")}.`, mine: true });
        } else if (e.type === "tried") setTried({ question: e.question, answer: e.answer });
      },
      show,
    );
  }

  /** False when the key can't be tried as it's typed. */
  function testKey(keyOnly = false) {
    const h = header.trim();
    const wrong = !headerNameValid(h) ? "Enter the header your API reads its key from, like X-API-Key or Authorization." : secret.trim() ? "" : "Paste the key too.";
    setKeyProblem(wrong);
    if (wrong) return false;
    clear("authHeader");
    callAgain({ header: h, secret: secret.trim() }, "", keyOnly);
    return true;
  }

  // An address typed on the homepage or the dashboard was already sent once, so it's read straight away. Taken once:
  // listing another API later starts empty. A moment later, so a page that opens twice (development) reads it once.
  useEffect(() => {
    const soon = setTimeout(() => {
      const draft = readDraft();
      if (!draft) return;
      clearDraft();
      setRaw(draft.url);
      readApi(draft.url, "");
    });
    return () => clearTimeout(soon);
    // Only when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The server checks everything again and can refuse.
  useEffect(() => {
    if (!state.errors) return;
    setHeld(true);
    setErrors(state.errors);
    // Somebody took it a moment ago, or it was listed before the look-up came back: move to the next free one.
    if (state.errors.slug && !own.current.slug) {
      lookedUp.current = "";
      addressFrom(name, true);
    }
    showFirst();
  }, [state]);

  async function checkSlug() {
    const wrong = slugError(slug, new Set());
    const found = wrong ?? (await checkLaunchStep(slug, url).catch((): { slug?: string } => ({}))).slug;
    setErrors((e) => ({ ...e, slug: found }));
  }

  const changed = live && raw.trim() !== url;
  const priceNow = readPrice(price);
  const payNeeded = baseOffered ? "Tick USDG or $AUTONOMO. USDC on Base comes on top of one of them." : "Tick at least one.";

  function list() {
    if (pending || writing) return;
    const keyTyped = refused && secretsEnabled && Boolean(header.trim() || secret.trim());
    const found: Errors = {
      name: name.trim() ? undefined : "Give your API a name.",
      upstreamUrl: changed ? "You changed this address, so have it read again first." : undefined,
      authHeader: refused && !keyTyped ? "Your API refused the call, so add its key first." : undefined,
      priceUsd: priceNow ? undefined : price.trim() ? "A price between $0.000001 and $100, up to 6 decimals." : "Type your price per call.",
      acceptUsdg: usdg || autonomo ? undefined : payNeeded,
      // It's made from the name, so without a name that's what to fix.
      slug: name.trim() || slug ? (slugError(slug, new Set()) ?? errors.slug) : undefined,
    };
    const wrong = Object.values(found).some(Boolean);
    setErrors(found);
    setHeld(wrong);
    if (wrong) return showFirst();
    if (keyTyped) {
      if (testKey(true)) return setListNext(true);
      setHeld(true);
      return showFirst();
    }
    stop();
    const form = new FormData();
    const values: Record<string, string> = {
      name,
      slug,
      description: what,
      upstreamUrl: url,
      authHeader: savedKey.header,
      authSecret: savedKey.secret,
      priceUsd: priceNow!,
      acceptUsdg: usdg ? "on" : "",
      acceptAutonomo: autonomo ? "on" : "",
      acceptBase: base ? "on" : "",
      baseShown: baseOffered ? "1" : "",
      directory: directory ? "on" : "",
    };
    for (const [k, v] of Object.entries(values)) form.set(k, v);
    startTransition(() => send(form));
  }

  // The key has been tried. When the API took it, "List it" goes on from what's in the boxes now.
  useEffect(() => {
    if (!listNext || step) return;
    setListNext(false);
    if (refused) {
      setHeld(true);
      showFirst();
    } else list();
    // Only when the test ends.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listNext, step]);

  const host = site.replace(/^https?:\/\//, "");
  const keep = burnPercent ? 100 - burnPercent : 100;
  const tokens = tokenUsd && priceNow ? Number(autonomoAmountFor(Number(priceNow), tokenUsd)).toLocaleString("en-US") : null;
  const bearer = header.trim().toLowerCase() === "authorization" && secret.trim() !== "" && !/\s/.test(secret.trim());
  const doing = step === "call" ? "Calling your API…" : step === "docs" ? "Reading its docs…" : step === "ask" ? "Asking it a question…" : "";
  const pay = (set: (on: boolean) => void) => (on: boolean) => {
    set(on);
    clear("acceptUsdg");
  };
  const pathField = (id: string) => (
    <input id={id} value={path} onChange={(e) => (setPath(e.target.value), setTryProblem(""))} placeholder="/forecast?city=Lisbon" {...typing} className={`${boxClass()} ${oneLineBox} font-mono xl:text-[17px]!`} />
  );

  return (
    // Side by side, the panels are as wide as the site's header: from the logo to its last button. The footer's top
    // margin is taken back, so they run down to it.
    <div className="-mb-24 border-line max-xl:border-b xl:mx-auto xl:grid xl:min-h-[calc(100dvh-4.5625rem)] xl:max-w-6xl xl:grid-cols-[26.5rem_22.25rem_minmax(0,1fr)] xl:px-6">
      <h1 className="sr-only">List your API</h1>
      <p className="sr-only" role="status">{doing}</p>

      <Panel n={1} title="Your API" className="xl:border-l-0 xl:pl-0!">
        {!live ? (
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              if (!step) readApi(raw);
            }}
          >
            <Field label="Paste its address or its docs" htmlFor="address" error={problem}>
              <input
                id="address"
                type="text"
                inputMode="url"
                value={raw}
                onChange={(e) => {
                  setRaw(e.target.value);
                  setProblem("");
                }}
                aria-invalid={problem ? true : undefined}
                placeholder="https://api.example.com"
                readOnly={Boolean(step)}
                {...typing}
                className={`${boxClass(true, true)} ${oneLineBox} font-mono xl:px-4! xl:text-[17px]!`}
              />
            </Field>
            {askPath && !step && (
              <Field label="Or give one path it answers on" htmlFor="path" className="mt-5">
                {pathField("path")}
              </Field>
            )}
            <button disabled={Boolean(step)} aria-busy={Boolean(step)} className="btn-brand mt-3 min-h-13 px-10 text-base max-xl:w-full xl:mt-5 xl:min-h-15 xl:text-[17px]">
              {step ? "Reading" : "Fill it in"}
            </button>
            <Note className="mt-4 xl:mt-7 xl:max-w-64">{doing || "The AI reads it, tries it once and fills in the rest."}</Note>
          </form>
        ) : (
          <>
            <Field label="Name" htmlFor="name" error={errors.name}>
              <input
                id="name"
                value={name}
                maxLength={80}
                onChange={(e) => {
                  setName(e.target.value);
                  own.current.name = true;
                  clear("name");
                  addressFrom(e.target.value, false);
                }}
                onBlur={() => addressFrom(name, true)}
                aria-invalid={errors.name ? true : undefined}
                placeholder={writing ? "…" : ""}
                className={`${boxClass()} ${oneLineBox}`}
              />
            </Field>
            <Field
              label="Its address"
              htmlFor="address"
              error={problem || errors.upstreamUrl}
              aside={
                changed ? (
                  <Quiet disabled={Boolean(step)} onClick={() => readApi(raw, "")}>Read it again</Quiet>
                ) : refused ? (
                  "It needs a key"
                ) : unsure && !tried ? (
                  step ? "It answered" : "Not sure yet"
                ) : (
                  <><b aria-hidden className="text-accent">✓</b> It answered</>
                )
              }
            >
              <input
                id="address"
                value={raw}
                inputMode="url"
                onChange={(e) => {
                  setRaw(e.target.value);
                  setProblem("");
                  clear("upstreamUrl");
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && changed && !step) readApi(raw, "");
                }}
                aria-invalid={problem || errors.upstreamUrl ? true : undefined}
                {...typing}
                className={`${boxClass()} ${oneLineBox} font-mono xl:px-4! xl:text-[17px]!`}
              />
            </Field>

            {refused && (
              <form
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!step) testKey();
                }}
              >
                {secretsEnabled ? (
                  <Field label="Your API needs a key" htmlFor="authHeader" aside={<Quiet disabled={Boolean(step)} onClick={() => (setRefused(false), setKeyProblem(""), clear("authHeader"))}>It doesn&apos;t</Quiet>} error={keyProblem || errors.authHeader}>
                    <div className="grid grid-cols-[5fr_6fr] gap-2">
                      <input
                        id="authHeader"
                        value={header}
                        onChange={(e) => (setHeader(e.target.value), setKeyProblem(""), clear("authHeader"))}
                        aria-label="The header your API reads its key from"
                        aria-invalid={keyProblem || errors.authHeader ? true : undefined}
                        placeholder="X-API-Key"
                        {...typing}
                        className={`${boxClass(true, true)} ${oneLineBox} font-mono xl:px-4! xl:text-[17px]!`}
                      />
                      <input
                        type="password"
                        value={secret}
                        onChange={(e) => (setSecret(e.target.value), setKeyProblem(""), clear("authHeader"))}
                        aria-label="Its key"
                        placeholder="Your key"
                        autoComplete="off"
                        className={`${boxClass(true, true)} ${oneLineBox} font-mono xl:px-4! xl:text-[17px]!`}
                      />
                    </div>
                  </Field>
                ) : (
                  <Problem>Your API needs a key, and keys can&apos;t be saved on this deployment.</Problem>
                )}
                {bearer && <Note className="mt-2">Most APIs want the word Bearer in front of it: Bearer your-key</Note>}
                {secretsEnabled && (
                  <div className="mt-3 flex items-center gap-5">
                    <button disabled={Boolean(step)} aria-busy={Boolean(step)} className="btn-brand min-h-12 shrink-0 px-7 text-base">{step ? "Testing" : "Test it"}</button>
                    <Note>We store it encrypted. Agents and the AI never see it.</Note>
                  </div>
                )}
              </form>
            )}
            {savedKey.secret && (
              <Field label="Its key" aside={<Quiet disabled={Boolean(step)} onClick={() => (setRefused(true), setSavedKey(NO_KEY))}>Change</Quiet>}>
                <p className={`${boxClass()} ${oneLineBox} flex items-center truncate font-mono xl:text-[17px]!`}>{savedKey.header}: ••••••••</p>
              </Field>
            )}

            <Field label="What it does" htmlFor="description" error={errors.description} aside={what ? `${what.length.toLocaleString("en-US")} of ${DESCRIPTION_MAX.toLocaleString("en-US")}` : undefined} className="flex flex-1 flex-col">
              <textarea
                id="description"
                value={what}
                onChange={(e) => {
                  setWhat(e.target.value.replace(/\s*\n\s*/g, " "));
                  own.current.what = true;
                  clear("description");
                }}
                maxLength={DESCRIPTION_MAX}
                placeholder={writing ? "The AI is reading its docs to write this…" : "Agents read this before they pay."}
                className={`${boxClass()} min-h-40 flex-1 resize-none py-3 leading-relaxed [field-sizing:content] xl:min-h-60 xl:py-4.5`}
              />
              {note && !what && <Note className="mt-2">{note}</Note>}
            </Field>
          </>
        )}
      </Panel>

      <Panel n={2} title="Your price" live={live}>
        <Field label="Price per call" htmlFor="price" error={errors.priceUsd}>
          <div className={`${boxClass(live, !priceNow)} ${oneLineBox} flex items-center gap-2 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent`}>
            {live && <span aria-hidden className="text-ink/80">$</span>}
            <input
              ref={priceBox}
              id="price"
              value={price}
              inputMode="decimal"
              autoComplete="off"
              onChange={(e) => {
                setPrice(e.target.value);
                clear("priceUsd");
              }}
              aria-label="Price per call in dollars"
              aria-invalid={errors.priceUsd ? true : undefined}
              className="h-full min-w-0 flex-1 bg-transparent outline-none!"
            />
          </div>
          {live && (
            <Note className="mt-2.5 min-h-6">
              {priceNow ? (
                keep === 100 ? "You keep all of it." : `You keep ${dollars((Number(priceNow) * keep) / 100)}. ${burnPercent}% is burned.`
              ) : writing ? null : (
                <>
                  We suggest {dollars(Number(suggested || SUGGESTED_PRICE_MIN))}.{" "}
                  <Quiet
                    onClick={() => {
                      setPrice(suggested || String(SUGGESTED_PRICE_MIN));
                      clear("priceUsd");
                    }}
                  >
                    Use it
                  </Quiet>
                </>
              )}
            </Note>
          )}
        </Field>
        <Field label="Agents can pay with" error={errors.acceptUsdg}>
          <div className="grid gap-2 xl:gap-2.5" role="group" aria-label="Agents can pay with">
            <Tick on={usdg} live={live} onChange={pay(setUsdg)}>USDG <span className="text-muted">on Robinhood Chain</span></Tick>
            {baseOffered && <Tick on={base} live={live} onChange={setBase}>USDC <span className="text-muted">on Base</span></Tick>}
            <Tick on={autonomo} live={live} onChange={pay(setAutonomo)}>$AUTONOMO</Tick>
          </div>
          {live && autonomo && (
            <Note className="mt-2.5">{tokens ? `${tokens} $AUTONOMO a call, worked out again every day. ` : ""}Agents pay 20% less this way.</Note>
          )}
          {live && baseOffered && base && paysSafe && <Note className="mt-2.5">USDC on Base works once your Safe is on Base too, with the same signers.</Note>}
        </Field>
      </Panel>

      <Panel n={3} title="List it" live={live} className="xl:pr-0!">
        <Field label="Your paid address" htmlFor="slug" error={errors.slug}>
          <div className={`${boxClass(live)} flex min-h-12 flex-wrap items-center py-2 font-mono xl:min-h-15.5 xl:px-4! xl:text-base! has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent`}>
            {live && (
              <>
                <label htmlFor="slug" className="text-ink/80">{host}/x/</label>
                <input
                  id="slug"
                  value={slug}
                  maxLength={40}
                  onChange={(e) => {
                    setSlug(e.target.value.toLowerCase());
                    own.current.slug = true;
                    setTaken("");
                    clear("slug");
                  }}
                  onBlur={() => own.current.slug && void checkSlug()}
                  aria-invalid={errors.slug ? true : undefined}
                  placeholder="your-api"
                  {...typing}
                  className="max-w-full min-w-16 bg-transparent outline-none! [field-sizing:content] placeholder:text-muted"
                />
              </>
            )}
          </div>
          {live && taken && <Note className="mt-2 break-words">{taken} is taken, so this is the next one.</Note>}
        </Field>
        <Field label="You get paid at" aside={live ? (paysSafe ? "Your Safe" : "Your wallet") : undefined}>
          <p title={live ? payTo : undefined} className={`${boxClass(live)} ${oneLineBox} flex items-center font-mono xl:px-4! xl:text-lg!`}>{live ? short(payTo) : ""}</p>
        </Field>

        {live && (tried || (example && !refused && step)) ? (
          <Field label={tried?.mine ? "Your test call" : tried ? "An agent already tried it" : "An agent is trying it"}>
            <div className={`${boxClass()} py-3 text-base! xl:px-4! xl:py-3.5 xl:text-[17px]!`}>
              <p className="break-words text-ink/80">{tried?.question ?? example?.question}</p>
              <p className={tried ? "font-semibold break-words" : "animate-pulse text-muted motion-reduce:animate-none"}>{tried?.answer ?? "Waiting for the answer…"}</p>
            </div>
          </Field>
        ) : live && !writing && !refused ? (
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              if (step) return;
              if (!path.trim()) return setTryProblem("Type a path your API answers on.");
              callAgain(savedKey, path.trim());
            }}
          >
            <Field label="Try a call" htmlFor="tryPath" error={tryProblem} aside={<button disabled={Boolean(step)} className="text-base underline decoration-faint underline-offset-4 hover:decoration-ink disabled:opacity-50 xl:text-[17px]">{step ? "Trying" : "Try it"}</button>}>
              {pathField("tryPath")}
            </Field>
          </form>
        ) : null}

        <div>
          <Tick on={directory} live={live} onChange={setDirectory}>Show it in the directory</Tick>
          {live && <Note className="mt-2.5">Agents look for APIs there. <br className="max-sm:hidden" />We check each one by hand first.</Note>}
        </div>

        <div className="mt-auto pt-2">
          {held && !pending && !listNext && (keyProblem || Object.values(errors).some(Boolean)) && <Problem>Not listed yet. Fix what&apos;s marked.</Problem>}
          <button
            type="button"
            onClick={list}
            disabled={!live || pending || writing}
            aria-busy={pending || listNext}
            className={live ? "btn-brand mt-3 min-h-13 w-full text-base xl:min-h-16 xl:text-[17px]" : "min-h-16 w-full rounded-md border border-dashed border-faint/60 text-[17px] font-semibold tracking-wide uppercase"}
          >
            {pending ? "Listing" : listNext ? "Testing its key" : "List it"}
          </button>
        </div>
      </Panel>
    </div>
  );
}
