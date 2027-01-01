"use client";

import { useEffect, useRef, useState } from "react";
import { encodeFunctionData, erc20Abi, parseAbi, type Hex } from "viem";
import { reader, send, show, TOKENS, walletError, type Eip1193 } from "@/app/mcp/allowance/keys";
import { Spinner } from "@/app/admin/spinner";
import { ShareReport } from "@/app/playground/share-report";
import { AnswerView } from "@/components/answer-view";
import { inputError } from "@/lib/answers/readable";
import { TOKEN } from "@/lib/constants";
import { onRobinhood } from "@/lib/wallet-chain";
import { askHolder } from "@/lib/private/holder-ask";
import { LostAnswer, openLine, type OpenLine } from "@/lib/private/line-client";
import type { Line } from "@/lib/private/line-rules";
import { askPrivately, creditsLeft, type AskResult } from "@/lib/private/pass-ask";
import { commitmentOf, newSecret, packProof, readSecret, secretText, type Prove } from "@/lib/private/pass-client";
import { PASS_CREDITS, type PassHome } from "@/lib/private/pass-rules";
import { splitTicket } from "@/lib/private/pass-ticket";
import { loadPass, savePass, type SavedPass } from "./pass-storage";

// Buying a pass and making private calls. The order matters:
//
// 1. The secret is made here and has to be saved before the pass can be bought. It is also kept in this browser first,
//    so a page closed while the wallet is busy loses nothing.
// 2. The wallet approves the price and buys. That part is public. When the holder price can't be checked, the wallet isn't
//    asked for anything until the buyer chooses: try again, or pay the full price.
// 3. A call reads the whole list of passes from the chain (never one place in it), makes its proofs in a worker, and is
//    sent without cookies and without a referrer (src/lib/private/pass-ask.ts).
// 4. With the box ticked, it goes through public relays instead of to this site (src/lib/private/line-client.ts). If they
//    don't work the call stops there. It never goes straight to the site on its own.

export type PassApi = { slug: string; name: string; credits: number; path: string; needs: string | null };

const ABI = parseAbi([
  "function buy(uint256 commitment, uint256 maxPaid) returns (uint256)",
  "function buyAsHolder(uint256 commitment, uint256 maxPaid, uint256 until, bytes signature) returns (uint256)",
  "function price() view returns (uint256)",
  "function holderPrice() view returns (uint256)",
  "function stopped() view returns (bool)",
  "function count() view returns (uint256)",
  "function commitments(uint256 from, uint256 max) view returns (uint256[])",
]);
const USDG = TOKENS.usdg;
const PAGE = 1_000;
/** From this many passes on, the page says how many there are. That more passes hide you better stands under "Good to know". */
const SMALL_CROWD = 50;

/** The whole list of passes, in order. */
async function readList(contract: Hex): Promise<bigint[]> {
  const at = { address: contract, abi: ABI } as const;
  const total = Number(await reader.readContract({ ...at, functionName: "count" }));
  const pages = await Promise.all(
    Array.from({ length: Math.ceil(total / PAGE) }, (_, i) =>
      reader.readContract({ ...at, functionName: "commitments", args: [BigInt(i * PAGE), BigInt(Math.min(PAGE, total - i * PAGE))] }),
    ),
  );
  const list = pages.flat();
  if (list.length !== total) throw new Error("The list of passes couldn't be read. Try again.");
  return [...list];
}

let worker: Worker | null = null;
let turn = 0;
/** One proof, made in the worker. */
const prove: Prove = (input) =>
  new Promise((done, fail) => {
    // A preview's files are behind the host's login, so there the worker asks for them with it (public/private/prover.js).
    worker ??= new Worker(`/private/prover.js${process.env.NEXT_PUBLIC_VERCEL_ENV === "preview" ? "?preview" : ""}`);
    const w = worker;
    const id = ++turn;
    const end = () => {
      w.removeEventListener("message", heard);
      w.removeEventListener("error", broke);
    };
    const heard = ({ data }: MessageEvent) => {
      if (data.id !== id) return;
      end();
      if (data.error) fail(new Error(data.error));
      else done({ points: packProof(data.proof), values: data.values });
    };
    const broke = () => {
      end();
      worker = null;
      fail(new Error("Proofs can't be made in this browser."));
    };
    w.addEventListener("message", heard);
    w.addEventListener("error", broke);
    w.postMessage({ id, input });
  });

/** What a refused call says went wrong, in the API's own words. */
const refusal = (body: unknown) => {
  const { message } = (body ?? {}) as { message?: unknown };
  return typeof message === "string" && message ? message.slice(0, 500) : "It gave no reason. Try again in a moment.";
};

const NEEDS: Record<string, string> = { token: "Token address", wallet: "Wallet address", address: "Address", hash: "Transaction hash" };
const field = "field h-11 w-full bg-bg font-mono text-base";
const quiet = "h-11 cursor-pointer rounded-md border border-line px-5 text-sm text-ink hover:border-faint disabled:cursor-not-allowed disabled:opacity-60";
const loud = "btn-brand h-11 cursor-pointer px-5 text-xs disabled:cursor-not-allowed";

type Sale = { price: bigint; holderPrice: bigint; stopped: boolean };

export function PrivatePass({ home, apis, holderPrice, holderUsd, line, share }: { home: PassHome; apis: PassApi[]; holderPrice: boolean; holderUsd: number; line: Line | null; /** Whether a Token Report can get a public page. */ share: boolean }) {
  const { contract } = home;
  const [ready, setReady] = useState(false);
  const [pass, setPass] = useState<SavedPass | null>(null);
  /** How many passes were sold, and whether this one is among them. */
  const [crowd, setCrowd] = useState<number | null>(null);
  const [bought, setBought] = useState(false);
  const [sale, setSale] = useState<Sale | null>(null);
  const [kept, setKept] = useState(false);
  /** The holder price couldn't be checked, and the buyer hasn't chosen yet. */
  const [unsure, setUnsure] = useState(false);
  const [paste, setPaste] = useState<string | null>(null);
  /** What is being done, for which part of the page, and what that part's button says meanwhile. */
  const [busy, setBusy] = useState<{ at: "buy" | "ask"; text: string; button: string } | null>(null);
  const [error, setError] = useState<{ at: "buy" | "ask"; text: string } | null>(null);
  const [slug, setSlug] = useState(apis[0]?.slug ?? "");
  const [value, setValue] = useState("");
  /** The last answer, with what was asked: the fields above may hold another question by now. */
  const [answer, setAnswer] = useState<(AskResult & { api: PassApi; input: string }) | null>(null);
  /** Whether the next call goes through the relays, and whether the last one did. */
  const [relayed, setRelayed] = useState(line !== null);
  const [wasRelayed, setWasRelayed] = useState(false);
  const answerTitle = useRef<HTMLHeadingElement>(null);
  const askTitle = useRef<HTMLHeadingElement>(null);

  const api = apis.find((a) => a.slug === slug) ?? null;
  const left = pass ? creditsLeft(pass) : 0;

  async function look(p: SavedPass | null) {
    const list = await readList(contract);
    setCrowd(list.length);
    setBought(p !== null && list.includes(commitmentOf(p.secret)));
    return list;
  }

  useEffect(() => {
    const saved = loadPass(contract);
    setPass(saved);
    setReady(true);
    let live = true;
    const at = { address: contract, abi: ABI } as const;
    Promise.all([
      look(saved),
      reader.readContract({ ...at, functionName: "price" }),
      reader.readContract({ ...at, functionName: "holderPrice" }),
      reader.readContract({ ...at, functionName: "stopped" }),
    ]).then(
      ([, price, half, stopped]) => live && setSale({ price, holderPrice: half, stopped }),
      () => live && setError({ at: "buy", text: "The pass contract can't be read right now. Reload the page in a moment." }),
    );
    return () => {
      live = false;
    };
    // The contract is fixed for the page.
  }, [contract]);

  function keep(p: SavedPass) {
    setPass(p);
    return savePass(contract, p);
  }

  function start() {
    setError(null);
    setUnsure(false);
    setBought(false);
    setKept(false);
    if (!keep({ secret: newSecret(), used: [], shown: [], restored: false })) {
      setError({ at: "buy", text: "This browser won't store anything for this site. Save the pass yourself before you buy it, and paste it back next time." });
    }
  }

  async function restore() {
    const secret = readSecret(paste ?? "");
    if (!secret) return setError({ at: "buy", text: "That isn't a pass. It starts with autonomo-pass-1:" });
    setError(null);
    setPaste(null);
    const p = { secret, used: [], shown: [], restored: true };
    keep(p);
    setKept(true);
    await look(p).catch(() => setError({ at: "buy", text: "The list of passes can't be read right now." }));
  }

  function download() {
    if (!pass) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([secretText(pass.secret) + "\n"], { type: "text/plain" }));
    a.download = "autonomo-private-pass.txt";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1_000);
    setKept(true);
  }

  /** `full`: the buyer chose the full price, so the holder price isn't checked. */
  async function buy(full = false) {
    if (!pass || busy) return;
    setError(null);
    setUnsure(false);
    const doing = (text: string, button: string) => setBusy({ at: "buy", text, button });
    try {
      const eth = (globalThis as { ethereum?: Eip1193 }).ethereum;
      if (!eth) throw new Error("No wallet found in this browser. On a phone, open autonomo.fun/private in your wallet app's own browser, press \"I have one\" and paste the pass you saved.");
      doing("Connecting your wallet…", "Connecting…");
      const [account] = (await eth.request({ method: "eth_requestAccounts" })) as Hex[];
      if (!account) throw new Error("The wallet gave no account.");
      await onRobinhood(eth);

      doing("Checking the price…", "Checking…");
      const at = { address: contract, abi: ABI } as const;
      const [price, half, held, approved, answer] = await Promise.all([
        reader.readContract({ ...at, functionName: "price" }),
        reader.readContract({ ...at, functionName: "holderPrice" }),
        reader.readContract({ address: USDG.address, abi: erc20Abi, functionName: "balanceOf", args: [account] }),
        reader.readContract({ address: USDG.address, abi: erc20Abi, functionName: "allowance", args: [account, contract] }),
        holderPrice && !full ? askHolder(account) : null,
      ]);
      if (answer?.is === "unknown") return setUnsure(true);
      const holder = answer?.is === "holder" ? answer : null;
      const cost = holder ? half : price;
      const why = answer?.is === "not-holder" ? "This wallet doesn't have the holder price today. " : "";
      if (held < cost) throw new Error(`${why}This wallet needs ${show(cost, USDG.decimals)} USDG on ${TOKEN.chainName}. It has ${show(held, USDG.decimals)}. Nothing was signed.`);

      const commitment = commitmentOf(pass.secret);
      if (approved < cost) {
        doing(`${why}Step 1 of 2: approve ${show(cost, USDG.decimals)} USDG in your wallet.`, "Confirm in your wallet");
        await send(eth, account, USDG.address, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [contract, cost] }), () =>
          doing("Step 1 of 2: approved. Waiting for the transaction to complete…", "Approving…"),
        );
      }
      const second = approved < cost ? "Step 2 of 2: buy" : "Buy";
      doing(`${why}${second} the pass for ${show(cost, USDG.decimals)} USDG in your wallet.`, "Confirm in your wallet");
      const data = holder
        ? encodeFunctionData({ abi: ABI, functionName: "buyAsHolder", args: [commitment, cost, holder.until, holder.signature] })
        : encodeFunctionData({ abi: ABI, functionName: "buy", args: [commitment, cost] });
      await send(eth, account, contract, data, () => doing("Your purchase is on its way. Waiting for the transaction to complete…", "Buying…"));
      doing("Paid. Looking for your pass in the list…", "Buying…");
      // The node may be a moment behind the receipt.
      for (let i = 0; i < 5; i++) {
        if ((await look(pass)).includes(commitment)) break;
        await new Promise((r) => setTimeout(r, 1_000));
      }
    } catch (e) {
      setError({ at: "buy", text: walletError(e) });
    } finally {
      setBusy(null);
    }
  }

  async function ask() {
    if (!pass || !api || busy) return;
    const input = value.trim();
    // A wrong address or hash costs nothing either way, but this says so at once, and nothing leaves the device.
    const wrong = api.needs ? inputError(api.needs, input) : null;
    if (wrong) return setError({ at: "ask", text: wrong });
    if (left < api.credits) return setError({ at: "ask", text: `This call costs ${api.credits} ${api.credits === 1 ? "credit" : "credits"} and the pass has ${left} left.` });
    setError(null);
    setAnswer(null);
    let sent = false;
    let through: OpenLine | null = null;
    const hide = line !== null && relayed;
    setWasRelayed(hide);
    try {
      setBusy({ at: "ask", text: "Reading the list of passes…", button: "Getting ready…" });
      const list = await look(pass);
      if (hide) {
        // Before the proofs, so that a line that doesn't work costs no time and no credits.
        setBusy({ at: "ask", text: "Finding a relay…", button: "Getting ready…" });
        const ahead = Number((await reader.getBlock()).timestamp) * 1000 - Date.now();
        through = await openLine(line, { now: () => Date.now() + ahead });
      }
      const got = await askPrivately({
        home,
        pass,
        list,
        question: { api: api.slug, path: api.path.replace(/:\w+/, input), query: "" },
        cost: api.credits,
        prove,
        save: (p) => keep({ ...p, restored: pass.restored }),
        step: (s) =>
          setBusy(
            s.doing === "asking"
              ? { at: "ask", text: hide ? "Your question is on its way through the relays. Waiting for the answer…" : "Waiting for the answer…", button: "Asking…" }
              : { at: "ask", text: s.of === 1 ? "Making the proof on your device…" : `Making the proofs on your device… ${s.done} of ${s.of}`, button: "Proving…" },
          ),
        send: (body) => {
          sent = true;
          if (through) return through.send(body);
          return fetch("/api/private/call", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
            credentials: "omit",
            referrerPolicy: "no-referrer",
            cache: "no-store",
          });
        },
      });
      setAnswer({ ...got, api, input });
      setTimeout(() => answerTitle.current?.focus(), 0);
    } catch (e) {
      // A TypeError is how the browser says a request didn't get through.
      const lost = e instanceof TypeError || e instanceof LostAnswer;
      setError({
        at: "ask",
        text: lost ? `The answer didn't arrive.${sent ? " The credits count as used, to keep your questions apart." : ""}` : e instanceof Error ? e.message : "That didn't work.",
      });
    } finally {
      through?.close();
      setBusy(null);
    }
  }

  /** The form, filled in for a Token Report. It isn't sent: it costs more, so that stays a press of its own. */
  function toReport(input: string) {
    if (!report) return;
    setSlug(report.slug);
    setValue(input);
    setError(null);
    setTimeout(() => {
      askTitle.current?.scrollIntoView({ block: "start" });
      askTitle.current?.focus({ preventScroll: true });
    }, 0);
  }

  const report = apis.find((a) => a.slug === "token-report") ?? null;
  const { body, ticket } = splitTicket(answer?.body);
  const buying = busy?.at === "buy";
  const asking = busy?.at === "ask";

  if (!ready) return <div className="h-64" aria-busy="true" />;

  const box = "min-w-0 rounded-lg border border-line bg-surface p-5 sm:p-6";
  const say = (at: "buy" | "ask") => (
    <p role="alert" className="mt-3 text-sm text-warn empty:mt-0">
      {error?.at === at ? error.text : ""}
    </p>
  );

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <section className={box} aria-labelledby="pass-title">
        <h2 id="pass-title" className="heading text-xl">
          {bought ? "Your pass" : "1. Get a pass"}
        </h2>
        {bought && pass ? (
          <>
            <p className="mt-3 text-3xl">
              {pass.restored && left > 0 ? "Up to " : ""}
              {left} <span className="text-base text-muted">of {PASS_CREDITS} credits left</span>
            </p>
            {pass.restored && left > 0 && <p className="mt-1 text-sm text-faint">Credits used on another device show up as you call.</p>}
            <div className="mt-5 flex flex-wrap gap-3">
              <button type="button" onClick={download} className={quiet}>
                Save the pass
              </button>
              {left === 0 && (
                <button type="button" onClick={start} className={loud}>
                  Get another pass
                </button>
              )}
            </div>
          </>
        ) : !pass ? (
          <>
            <p className="mt-3 text-muted">
              {sale ? (
                <>
                  {PASS_CREDITS} credits for {show(sale.price, 6)} USDG
                  {holderPrice && (
                    <>
                      , or {show(sale.holderPrice, 6)} USDG if you held ${holderUsd} of {TOKEN.symbol} yesterday
                    </>
                  )}
                  .
                </>
              ) : (
                "Reading the price…"
              )}
            </p>
            <div className="mt-5 flex flex-wrap gap-3">
              <button type="button" onClick={start} disabled={sale?.stopped} className={loud}>
                {sale?.stopped ? "Sales are stopped" : "Make my pass"}
              </button>
              <button type="button" onClick={() => setPaste(paste === null ? "" : null)} aria-expanded={paste !== null} className={quiet}>
                I have one
              </button>
            </div>
            {paste !== null && (
              <div className="mt-5">
                <label htmlFor="pass-paste" className="text-sm text-ink">
                  Your saved pass
                </label>
                <input
                  id="pass-paste"
                  type="password"
                  autoComplete="off"
                  value={paste}
                  onChange={(e) => setPaste(e.target.value)}
                  placeholder="autonomo-pass-1:…"
                  className={`${field} mt-1.5`}
                />
                <button type="button" onClick={restore} className={`${quiet} mt-3`}>
                  Use it here
                </button>
              </div>
            )}
          </>
        ) : (
          <>
            <p className="mt-3 text-muted">Your pass was made on this device. Save it first: nobody can recover it for you.</p>
            <div className="mt-5 flex flex-wrap gap-3">
              <button type="button" onClick={download} className={kept ? quiet : loud}>
                {kept ? "Save it again" : "Save the pass"}
              </button>
              {kept && !unsure && (
                <button
                  type="button"
                  onClick={() => buy()}
                  disabled={!!busy || sale?.stopped}
                  aria-busy={buying}
                  className={`${loud} inline-flex items-center gap-2 ${buying ? "disabled:cursor-wait disabled:opacity-100" : ""}`}
                >
                  {buying && <Spinner className="size-4" />}
                  {buying ? busy.button : sale?.stopped ? "Sales are stopped" : "Buy it"}
                </button>
              )}
            </div>
            {kept && unsure && (
              <div role="alert" className="mt-5">
                <p className="text-sm text-warn">We couldn&apos;t check your holder price. Nothing was paid.</p>
                <div className="mt-3 flex flex-wrap gap-3">
                  <button type="button" onClick={() => buy()} disabled={!!busy} className={loud}>
                    Try again
                  </button>
                  <button type="button" onClick={() => buy(true)} disabled={!!busy} className={quiet}>
                    {sale ? `Buy at ${show(sale.price, USDG.decimals)} USDG` : "Buy at the full price"}
                  </button>
                </div>
              </div>
            )}
          </>
        )}
        <p role="status" className="mt-3 text-sm text-muted empty:mt-0">
          {buying ? busy.text : ""}
        </p>
        {say("buy")}
        {crowd !== null && crowd >= SMALL_CROWD && (
          <p className="mt-5 border-t border-line pt-4 text-sm text-muted">{crowd.toLocaleString("en-US")} passes sold. Your calls hide among them.</p>
        )}
      </section>

      <section className={box} aria-labelledby="ask-title">
        <h2 id="ask-title" ref={askTitle} tabIndex={-1} className="heading scroll-mt-28 text-xl outline-none">
          {bought ? "Ask privately" : "2. Ask privately"}
        </h2>
        <label htmlFor="ask-api" className="mt-4 block text-sm text-ink">
          API
        </label>
        <select id="ask-api" value={slug} onChange={(e) => (setSlug(e.target.value), setError(null))} className="field mt-1.5 h-11 w-full bg-bg text-base">
          {apis.map((a) => (
            <option key={a.slug} value={a.slug}>
              {a.name} ({a.credits} {a.credits === 1 ? "credit" : "credits"})
            </option>
          ))}
        </select>
        {api?.needs && (
          <>
            <label htmlFor="ask-value" className="mt-4 block text-sm text-ink">
              {NEEDS[api.needs] ?? api.needs}
            </label>
            <input
              id="ask-value"
              value={value}
              onChange={(e) => (setValue(e.target.value), setError(null))}
              autoComplete="off"
              spellCheck={false}
              placeholder={api.needs === "hash" ? "0x… (64 characters)" : "0x…"}
              className={`${field} mt-1.5`}
            />
          </>
        )}
        {line && (
          <label className="mt-5 flex min-h-11 cursor-pointer items-start gap-3 text-sm">
            <input type="checkbox" checked={relayed} disabled={!!busy} onChange={(e) => setRelayed(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 accent-current" />
            <span>
              <span className="text-ink">Send it without my IP address</span>
              <span className="mt-0.5 block text-faint">The call goes through public relays. They see your address, not your question.</span>
            </span>
          </label>
        )}
        <button
          type="button"
          onClick={ask}
          disabled={!bought || !!busy || !api}
          aria-busy={asking}
          className={`${loud} mt-5 inline-flex w-full items-center justify-center gap-2 ${asking ? "disabled:cursor-wait disabled:opacity-100" : ""}`}
        >
          {asking && <Spinner className="size-4" />}
          {asking ? busy.button : !apis.length ? "No API to call right now" : bought ? "Ask privately" : "You need a pass first"}
        </button>
        <p role="status" className="mt-3 text-sm text-muted empty:mt-0">
          {asking ? busy.text : ""}
        </p>
        {say("ask")}
      </section>

      {answer && (
        <section className={`${box} lg:col-span-2`} aria-labelledby="answer-title">
          <h2 id="answer-title" ref={answerTitle} tabIndex={-1} className="heading text-xl outline-none">
            {answer.status < 400 ? "Your answer" : "The API didn't answer that"}
          </h2>
          <p className="mt-2 text-sm text-muted">
            {answer.kept ? "Your credits were kept." : `${answer.credits} ${answer.credits === 1 ? "credit" : "credits"} used.`} Autonomo saw the question and that a
            valid pass asked it, not which one.{wasRelayed ? " It came from a relay, without your IP address." : ""}
          </p>
          {answer.status < 400 ? (
            <>
              <div className="mt-6">
                <AnswerView slug={answer.api.slug} name={answer.api.name} answer={body} />
              </div>
              {ticket && share && (
                <ShareReport
                  ticket={ticket}
                  name="this token"
                  note={
                    line
                      ? "Making the link doesn't go through the relays. This site then sees your IP address asking for a link to this report. Your wallet isn't sent, but if you used it here from the same connection, the two could be linked."
                      : "This site sees your IP address asking for a link to this report. Your wallet isn't sent, but if you used it here from the same connection, the two could be linked."
                  }
                />
              )}
              {share && !ticket && report && answer.api.slug !== report.slug && answer.api.needs === "token" && (
                <div className="mt-6 border-t border-line pt-5">
                  <p className="text-base text-muted">A Token Report checks more, and can be shared with a public link.</p>
                  <button type="button" onClick={() => toReport(answer.input)} disabled={!!busy} className={`${quiet} mt-3`}>
                    Fill in a Token Report ({report.credits} credits)
                  </button>
                </div>
              )}
            </>
          ) : (
            <p className="mt-4 text-base text-ink [overflow-wrap:anywhere]">{refusal(answer.body)}</p>
          )}
        </section>
      )}
    </div>
  );
}
