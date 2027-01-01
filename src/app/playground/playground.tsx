"use client";

import { useEffect, useRef, useState } from "react";
import { plainAnswer, type AgentEvent, type AgentReceipt } from "@/lib/agent/agent-events";
import { questionForApp, reportForApp } from "@/lib/agent/ask-in-app";
import { AskInApp } from "./ask-in-app";
import { OrbioBox, useOrbio } from "./orbio";
import { ResearchReport, SAMPLES, useResearch, type ResearchPrice } from "./research";
import { PaidTiles, Wall, WorkingWall, type Lights, type WallApi } from "./wall";
import { PageLink } from "@/components/page-link";

// The Playground: one box over a wall of every API the agent can pay (wall.tsx). A question starts a conversation, and
// a pasted token address starts a full report (research.tsx).

const MAX_QUESTION_CHARS = 500;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

type Call = { id: string; api: string; state: "quoting" | "paying" | "fail" | "done"; detail: string; receipt: AgentReceipt | null };

type Turn = {
  question: string;
  calls: Call[];
  text: string;
  receipts: AgentReceipt[];
  state: "working" | "answer" | "fail";
  failure: string;
};

const blankTurn = (question: string): Turn => ({ question, calls: [], text: "", receipts: [], state: "working", failure: "" });

function applyEvent(turn: Turn, e: AgentEvent): Turn {
  if (e.type === "call") {
    const call: Call = { id: e.id, api: e.api, state: e.state, detail: e.detail, receipt: e.state === "done" ? e.receipt : null };
    const known = turn.calls.some((c) => c.id === e.id);
    return {
      ...turn,
      // Anything the model wrote before calling an API was only a lead-up to the answer.
      text: known ? turn.text : "",
      calls: known ? turn.calls.map((c) => (c.id === e.id ? call : c)) : [...turn.calls, call],
    };
  }
  if (e.type === "text") return { ...turn, text: turn.text + e.delta };
  if (e.type === "retract") return { ...turn, text: "" };
  if (e.type === "answer") return { ...turn, text: e.text, receipts: e.receipts, state: "answer" };
  if (e.type === "fail") return { ...stopCalls(turn), text: "", receipts: e.receipts, state: "fail", failure: e.detail };
  return turn;
}

/** Calls still running when a turn ends won't report back, so they show as stopped rather than disappearing. */
const stopCalls = (turn: Turn): Turn => ({
  ...turn,
  calls: turn.calls.map((c) => (c.state === "quoting" || c.state === "paying" ? { ...c, state: "fail", detail: "Stopped before it finished" } : c)),
});

const amountOf = (r: AgentReceipt) => Number(r.amount.replace(/,/g, ""));
/** A question as its answer's title: whole addresses and transaction hashes would fill the screen. */
const titleOf = (question: string) => question.replace(/0x[0-9a-fA-F]{40,}/g, (a) => `${a.slice(0, 6)}…${a.slice(-4)}`);
const paidIn = (t: Turn) => (t.state === "working" ? t.calls.flatMap((c) => (c.receipt ? [c.receipt] : [])) : t.receipts);

/** What each API on the wall is doing for this question. */
function lightsOf(turn: Turn): Lights {
  const lights: Lights = {};
  for (const c of turn.calls) {
    const paid = [...(lights[c.api]?.paid ?? []), ...(c.receipt ? [c.receipt] : [])];
    const state = c.state === "quoting" ? "asking" : c.state === "paying" ? "paying" : paid.length ? "paid" : c.state === "done" ? "paid" : "stopped";
    lights[c.api] = { state, paid };
  }
  return lights;
}

/** The line above the wall: what the agent is doing right now. */
function progressOf(turn: Turn, label: (api: string) => string) {
  const last = turn.calls[turn.calls.length - 1];
  if (!last) return "Picking the right APIs…";
  const now = turn.calls.filter((c) => c.state === "quoting" || c.state === "paying");
  const back = turn.calls.filter((c) => c.state === "done");
  const before = back.length ? `${label(back[back.length - 1].api)} is back. ` : "";
  if (now.length) {
    const names = [...new Set(now.map((c) => label(c.api)))].join(" and ");
    if (now.every((c) => c.state === "quoting")) return `${before}${before ? "Now asking" : "Asking"} ${names} for the price…`;
    return `${before}${before ? "Now paying" : "Paying"} ${names}…`;
  }
  if (last.state === "fail") return `${label(last.api)} stopped: ${last.detail}`;
  return `${before}Writing the answer…`;
}

/** "ask" is the conversation, "research" the report. Either one shows the wall until it has something of its own. */
export type PlaygroundMode = "ask" | "research";

/**
 * The full reports' setup: free reports a day, whether reports can run, and what each one pays. `sample` is set only in
 * local development: sample answers and reports are on `always`, or when the address has ?sample=1.
 */
export type ResearchSetup = {
  freeDaily: number;
  live: boolean;
  prices: ResearchPrice[];
  sample: { always: boolean; prices: ResearchPrice[] } | null;
};

export function Playground({
  apis,
  freeDaily,
  paymentsOn,
  orbioOn,
  connect,
  research: setup,
}: {
  /** Every API the agent can pay, in the order the wall shows them. */
  apis: WallApi[];
  freeDaily: number;
  paymentsOn: boolean;
  /** Sign in with Orbio is set up, so questions and reports can go on past the free ones (see orbio.tsx). */
  orbioOn: boolean;
  /** People can add Autonomo to their own AI app; `free`: holders have free calls there. Null while that is off. */
  connect: { free: boolean } | null;
  research: ResearchSetup;
}) {
  const [mode, setMode] = useState<PlaygroundMode>("ask");
  const [sampleAsked, setSampleAsked] = useState(false);
  const sample = setup.sample !== null && (setup.sample.always || sampleAsked);
  const reportsOn = sample || setup.live;
  const prices = sample && setup.sample ? setup.sample.prices : setup.prices;

  // The page is the same for every visitor, so the view and sample mode come from the address once it's in the browser.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("mode") === "research") setMode("research");
    if (params.get("sample") === "1") setSampleAsked(true);
    // From a shared report (/r/…): its token is ready in the box, and nothing starts until the visitor says so.
    const token = params.get("token") ?? "";
    if (params.get("mode") === "research" && ADDRESS.test(token)) setDraft(token);
  }, []);
  const [draft, setDraft] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [asking, setAsking] = useState(false);
  const [freeLeft, setFreeLeft] = useState<number | null>(null);
  const orbio = useOrbio(orbioOn);
  /** Today's free questions are used, so the page offers Sign in with Orbio in full. */
  const [needOrbio, setNeedOrbio] = useState(false);
  const [orbioLeft, setOrbioLeft] = useState<number | null>(null);
  const research = useResearch({ orbio, sample });
  const conversationId = useRef<string | null>(null);
  const lastTurn = useRef<HTMLHeadingElement>(null);

  // Bring the question that was just asked to the top, and move the focus there: what was clicked is gone.
  useEffect(() => {
    if (!turns.length) return;
    lastTurn.current?.focus({ preventScroll: true });
    if (turns.length === 1) window.scrollTo({ top: 0 });
    else lastTurn.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [turns.length]);

  const updateLast = (change: (t: Turn) => Turn) => setTurns((all) => (all.length ? [...all.slice(0, -1), change(all[all.length - 1])] : all));
  const stop = (failure: string) => updateLast((t) => (t.state === "working" ? { ...stopCalls(t), state: "fail", failure } : t));

  async function ask(q: string) {
    const question = q.trim();
    if (question.length < 3 || asking) return;
    show("ask");
    setDraft("");
    setTurns((all) => [...all, blankTurn(question)]);
    setAsking(true);
    let connected = false;
    try {
      const res = await fetch("/api/playground", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question, conversationId: conversationId.current, ...(sample ? { sample: true } : {}) }),
      });
      if (!res.ok || !res.body) {
        const body = await res.json().catch(() => null);
        stop(body?.error ?? "Something went wrong. Try again.");
        return;
      }
      connected = true;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const e = JSON.parse(line) as AgentEvent;
          if (e.type === "conversation") {
            conversationId.current = e.id;
            setFreeLeft(e.freeLeft);
            if (e.orbioLeft !== undefined) {
              setOrbioLeft(e.orbioLeft);
              setNeedOrbio(true);
            }
          } else {
            if (e.type === "fail" && e.outOfFree) {
              setFreeLeft(0);
              setNeedOrbio(true);
            }
            updateLast((t) => applyEvent(t, e));
          }
        }
      }
      stop("The connection dropped before the agent finished. Any payment it made is still on-chain.");
    } catch {
      stop(connected ? "The connection dropped before the agent finished. Any payment it made is still on-chain." : "Couldn't reach the agent. Try again.");
    } finally {
      setAsking(false);
      // The balance changed, or the connection ended.
      if (orbio.status?.connected) orbio.refresh();
    }
  }

  /** Moves between the conversation and the report. Both are kept, so nothing is lost on the way. */
  function show(next: PlaygroundMode) {
    setMode(next);
    try {
      const url = new URL(window.location.href);
      if (next === "research") url.searchParams.set("mode", "research");
      else url.searchParams.delete("mode");
      window.history.replaceState(null, "", url);
    } catch {
      // The address bar is a convenience only.
    }
  }

  function report(token: string) {
    if (research.busy) return;
    show("research");
    setDraft("");
    research.start(token);
    window.scrollTo({ top: 0 });
  }

  function startOver() {
    conversationId.current = null;
    setTurns([]);
    setDraft("");
    window.scrollTo({ top: 0 });
  }

  const view = mode === "research" ? (research.run ? "report" : "start") : turns.length ? "talk" : "start";
  const pasted = draft.trim();
  const token = reportsOn && ADDRESS.test(pasted) ? pasted : null;
  const boxBusy = view === "report" ? research.busy : view === "talk" ? asking : token ? research.busy : asking;

  function submit() {
    if (token) return report(token);
    // The conversation hasn't seen the report, so a question asked under it says which token it's about.
    const about = view === "report" ? research.run?.report : null;
    if (about && !/0x[0-9a-f]{40}/i.test(pasted)) {
      return ask(`About ${about.symbol ? `$${about.symbol} (${about.token})` : about.token}: ${pasted}`);
    }
    ask(pasted);
  }

  const paid = view === "report" ? research.paid : turns.flatMap(paidIn);
  const spent = paid.reduce((sum, r) => sum + amountOf(r), 0);
  const left = view === "report" ? research.orbioLeft : orbioLeft;
  const free = view === "report" ? research.freeLeft : freeLeft;
  const what = view === "report" ? "reports" : "questions";
  const asked = turns[turns.length - 1];
  // The same question in the visitor's own app: once it is answered, or can't be here today. Then it comes before the box,
  // which has no more free questions to take.
  const noMore = free === 0 && left === null; // Signed in with Orbio, there are more.
  const inApp = !connect
    ? null
    : view === "report"
      ? research.run && !research.busy && (research.run.report || noMore)
        ? reportForApp(research.run.token)
        : null
      : asked && (asked.state === "answer" || (asked.state === "fail" && noMore))
        ? questionForApp(turns.map((t) => t.question), turns.length - 1)
        : null;
  const inAppPanel = inApp && <AskInApp key={inApp} text={inApp} used={noMore} what={what} free={connect!.free} />;
  const label = (name: string) => apis.find((a) => a.name === name)?.label ?? name;
  // What the empty box says, on a wide screen and on a phone.
  const [full, brief] =
    view === "talk"
      ? ["Ask a follow-up, or paste a token", "Ask a follow-up"]
      : view === "report" && (research.busy || research.run?.report)
        ? ["Ask about this token, or paste another one", "Ask about this token"]
        : mode === "research"
          ? ["Paste a token address for a full report, or ask a question", "Paste 0x…, or ask"]
          : ["Ask a question, or paste a token address for a full report", "Ask, or paste 0x…"];

  const box = (
    <form
      className={`flex gap-2 rounded-lg border bg-surface p-2 has-[input:focus]:ring-1 has-[input:focus]:ring-brand ${boxBusy ? "border-line" : "border-brand"}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (!boxBusy) submit();
      }}
    >
      <div className="relative min-w-0 flex-1">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          // Under a report the token's symbol and address go in front of the question.
          maxLength={view === "report" ? MAX_QUESTION_CHARS - 90 : MAX_QUESTION_CHARS}
          disabled={boxBusy}
          placeholder=" "
          aria-label={reportsOn ? "Your question, or a token address for a full report" : "Your question"}
          autoComplete="off"
          className="peer min-h-12 w-full bg-transparent px-3 text-lg outline-none!"
        />
        <span aria-hidden className="pointer-events-none absolute inset-0 hidden items-center truncate px-3 text-lg text-muted peer-placeholder-shown:flex">
          {boxBusy ? (
            "The agent is working…"
          ) : reportsOn ? (
            <>
              <span className="sm:hidden">{brief}</span>
              <span className="hidden sm:inline">{full}</span>
            </>
          ) : view === "talk" ? (
            "Ask a follow-up"
          ) : (
            "Ask a question"
          )}
        </span>
      </div>
      <button className="btn-brand min-h-12 px-5 whitespace-nowrap sm:px-8" disabled={boxBusy || pasted.length < 3}>
        {boxBusy ? "Working" : token ? "Full report" : "Ask"}
      </button>
    </form>
  );

  // Under a pasted address: what the report is, and shorter things to ask about the same address.
  const pastedHelp = token && !boxBusy && (
    <div className="mt-4">
      <p className="text-lg text-muted">The full report covers its risk, its creator, who holds it and how it launched. Or ask just one thing:</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {(
          [
            ["Is it safe?", `Is ${token} safe?`],
            ["Who holds it?", `Who holds ${token}?`],
            ["Who is buying it?", `Who is buying ${token}?`],
            ["What is this address?", `What is ${token}?`],
          ] as const
        ).map(([text, question]) => (
          <button
            key={text}
            type="button"
            onClick={() => ask(question)}
            disabled={asking}
            className="min-h-11 rounded-md border border-line bg-surface px-4 text-base font-medium hover:border-brand hover:text-accent disabled:opacity-50"
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );

  const back = "min-h-11 text-base text-muted underline decoration-faint underline-offset-4 hover:text-ink disabled:opacity-50";
  const orbioBox = orbioOn && (
    <OrbioBox
      orbio={orbio}
      need={view === "report" ? research.needOrbio : needOrbio}
      left={left}
      back={mode === "research" ? "/playground?mode=research" : "/playground"}
      what={mode === "research" ? "reports" : "questions"}
    />
  );
  const usedSome = freeLeft !== null || research.freeLeft !== null;
  const allowance = usedSome
    ? `You have ${freeLeft ?? freeDaily} free questions${reportsOn ? ` and ${research.freeLeft ?? setup.freeDaily} full reports` : ""} left today.`
    : `${freeDaily} free questions${reportsOn ? ` and ${setup.freeDaily} full reports` : ""} a day.`;

  return (
    <div className={`mx-auto max-w-6xl px-4 sm:px-6 ${view === "start" ? "pt-8 lg:pt-12" : "pt-4 lg:pt-6"}`}>
      {view === "start" ? (
        <>
          {(turns.length > 0 || research.run) && (
            <p className="mb-4">
              <button type="button" className={back} onClick={() => show(mode === "research" ? "ask" : "research")}>
                ← {mode === "research" ? "Back to your questions" : `Back to the report on ${research.name}`}
              </button>
            </p>
          )}
          <h1 className="heading page-title">
            {mode === "research" ? "Paste a token." : "You ask."} <br className="sm:hidden" />
            {mode === "research" ? "The agent digs." : "The agent pays."}
          </h1>
          <div className="mt-6 lg:mt-7">{box}</div>
          {orbio.notice || needOrbio || research.needOrbio ? orbioBox : null}
          {pastedHelp || (
            <p className="mt-4 text-lg text-muted">
              The agent picks from these {apis.length} APIs and pays them for you. {allowance}
            </p>
          )}
          <div className="mt-6">
            <Wall apis={apis} onAsk={ask} />
          </div>
          {sample && <SampleHelp onAsk={ask} onReport={report} />}
        </>
      ) : (
        <>
          <h1 className="sr-only">Agent Playground</h1>
          <div className="mb-6 flex flex-wrap items-center justify-between gap-x-6 border-b border-line pb-2 text-base text-muted">
            <span className="flex flex-wrap gap-x-6">
              {view === "report" ? (
                <button type="button" className={back} onClick={() => show("ask")}>
                  ← {turns.length ? "Back to your questions" : `All ${apis.length} APIs`}
                </button>
              ) : (
                <>
                  <button type="button" className={back} onClick={startOver} disabled={asking}>
                    ← All {apis.length} APIs
                  </button>
                  {research.run && (
                    <button type="button" className={back} onClick={() => show("research")}>
                      The report on {research.name}
                    </button>
                  )}
                </>
              )}
            </span>
            <span className="flex flex-wrap gap-x-6 py-2">
              {spent > 0 && (
                // On a phone the total under the answer is enough.
                <span className="max-sm:hidden">
                  Spent <b className="font-semibold text-accent">{spent.toLocaleString("en-US")} $AUTONOMO</b>
                </span>
              )}
              {left !== null ? <span>{left} left on Orbio today</span> : free !== null && <span>{`${free} free ${free === 1 ? what.slice(0, -1) : what} left today`}</span>}
            </span>
          </div>

          {view === "report" ? (
            <ResearchReport research={research} apis={apis} prices={prices} live={reportsOn} sample={sample} />
          ) : (
            <ol className="space-y-10">
              {turns.map((turn, i) => (
                <TurnView key={i} turn={turn} apis={apis} label={label} titleRef={i === turns.length - 1 ? lastTurn : undefined} />
              ))}
            </ol>
          )}
          {noMore && inAppPanel}
          <div className={`mt-8 ${noMore && inAppPanel ? "" : "sticky bottom-2 z-10"}`}>{box}</div>
          {pastedHelp}
          {!noMore && inAppPanel}
          {orbioBox}
        </>
      )}

      <div className="mt-8 space-y-2 text-base text-muted">
        {!paymentsOn && !sample && <p>In this preview the agent reads live prices but doesn&apos;t pay yet, so it can&apos;t answer with a receipt.</p>}
        <p>
          Questions and answers are kept for about 24 hours for follow-ups and go to our AI provider
          {orbioOn ? ", or to Orbio once you sign in with it" : ""}, so don&apos;t include anything private. Answers can be wrong and
          aren&apos;t financial advice.
        </p>
        {view === "start" && (
          <p>
            Want your API on this wall?{" "}
            <PageLink href="/dashboard" className="text-ink underline decoration-faint underline-offset-4 hover:decoration-ink">
              List it on Autonomo
            </PageLink>
          </p>
        )}
        {view === "start" && !orbio.notice && !needOrbio && !research.needOrbio && orbioBox}
      </div>
    </div>
  );
}

/** Local development only: one button for each state of the page. Nothing is paid (src/lib/agent/ask-sample.ts). */
function SampleHelp({ onAsk, onReport }: { onAsk: (question: string) => void; onReport: (token: string) => void }) {
  const asks = ["Is $SFROG safe, and who holds it?", "Make the second API fail", "Say hello without paying"];
  const chip = "min-h-9 rounded-md border border-line px-3 text-sm hover:border-accent hover:text-accent";
  return (
    <div className="mt-8 rounded-lg border border-dashed border-faint p-4">
      <p className="text-base">
        <b className="font-semibold">Local preview.</b> <span className="text-muted">Answers and reports are made up, and nothing is paid. Try each state:</span>
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {asks.map((q) => (
          <button key={q} type="button" className={chip} onClick={() => onAsk(q)}>
            {q}
          </button>
        ))}
        {SAMPLES.map(([text, token]) => (
          <button key={text} type="button" className={chip} onClick={() => onReport(token)}>
            Report: {text}
          </button>
        ))}
      </div>
    </div>
  );
}

function TurnView({
  turn,
  apis,
  label,
  titleRef,
}: {
  turn: Turn;
  apis: WallApi[];
  label: (api: string) => string;
  titleRef?: React.Ref<HTMLHeadingElement>;
}) {
  const working = turn.state === "working";
  const stopped = turn.calls.filter((c) => c.state === "fail");
  return (
    <li className="border-t border-line pt-8 first:border-t-0 first:pt-0">
      <h2 ref={titleRef} tabIndex={-1} className="heading section-title scroll-mt-28 outline-none! [overflow-wrap:anywhere]">
        {titleOf(turn.question)}
      </h2>
      {working && !turn.text && (
        <p role="status" className="mt-3 text-lg text-muted">
          {progressOf(turn, label)}
        </p>
      )}
      <div aria-live="polite" aria-busy={working}>
        {turn.text && <p className="mt-4 max-w-4xl text-xl leading-relaxed [overflow-wrap:anywhere] whitespace-pre-line">{plainAnswer(turn.text)}</p>}
        {turn.state === "fail" && <p className="mt-4 max-w-4xl text-xl leading-relaxed text-warn">{turn.failure}</p>}
      </div>
      {working ? (
        <div className="mt-6">
          <WorkingWall apis={apis} lights={lightsOf(turn)} />
        </div>
      ) : (
        <div className="mt-6 space-y-3">
          <PaidTiles apis={apis} receipts={turn.receipts} title="Paid for this answer:" />
          {stopped.map((c) => (
            <p key={c.id} className="text-base text-muted">
              <b className="font-semibold text-warn">{label(c.api)} stopped.</b> {c.detail}
            </p>
          ))}
          {turn.state === "answer" && !turn.receipts.length && <p className="text-base text-muted">This answer needed no payment.</p>}
        </div>
      )}
    </li>
  );
}
