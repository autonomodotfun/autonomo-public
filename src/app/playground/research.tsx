"use client";

import { useState } from "react";
import type { OrbioState } from "./orbio";
import { ShareReport } from "./share-report";
import { PaidTiles, WorkingWall, type Lights, type WallApi } from "./wall";
import type { CreatorRecord, HoldersCheck, LaunchCheck, Receipt, Report, ResearchEvent, ResearchStep, Verdict, WalletCheck } from "@/lib/agent/research";

// The Playground's full reports: paste a token, watch the agent pay each official API that knows something about it,
// and read one report. The server side is /api/research and src/lib/agent/research.ts.

/** The APIs one report pays, in order, for the page to show their prices before anything runs. */
export type ResearchPrice = { step: ResearchStep; api: string; autonomo: string };

type StepState = { state: "waiting" | "running" | "done" | "fail" | "skipped"; detail: string; receipt?: Receipt };

/** The line above the wall while each step runs. `api` is the API's name on the wall. */
const STEPS: { step: ResearchStep; line: (api: string) => string }[] = [
  { step: "risk", line: (api) => `Paying ${api} for its score, holders and trading…` },
  { step: "dev", line: (api) => `Paying ${api} to see what the creator did…` },
  { step: "holders", line: (api) => `Paying ${api} to see who really holds it…` },
  { step: "launch", line: (api) => `Paying ${api} to read how it launched…` },
  { step: "creator", line: (api) => `Paying ${api} to see what the creator holds…` },
  { step: "holder", line: (api) => `Paying ${api} to look at its largest holder…` },
  { step: "summary", line: () => "Everything is back. Writing it up…" },
];

type Run = {
  token: string;
  steps: Record<ResearchStep, StepState>;
  report: Report | null;
  dev: CreatorRecord | null;
  holders: HoldersCheck | null;
  launch: LaunchCheck | null;
  creator: WalletCheck | null;
  holder: WalletCheck | null;
  summary: string | null;
  receipts: Receipt[];
  /** What Share sends to make the report's public page. Null while sharing is off. */
  share: string | null;
  state: "working" | "done" | "fail";
  error: string;
};

const waitingSteps = () =>
  Object.fromEntries(STEPS.map(({ step }) => [step, { state: "waiting", detail: "" }])) as Record<ResearchStep, StepState>;

const newRun = (token: string): Run => ({
  token,
  steps: waitingSteps(),
  report: null,
  dev: null,
  holders: null,
  launch: null,
  creator: null,
  holder: null,
  summary: null,
  receipts: [],
  share: null,
  state: "working",
  error: "",
});

function applyEvent(run: Run, e: ResearchEvent): Run {
  switch (e.type) {
    case "step":
      return { ...run, steps: { ...run.steps, [e.step]: { state: e.state, detail: e.detail, receipt: e.receipt } } };
    case "report":
      return { ...run, report: e.report };
    case "dev":
      return { ...run, dev: e.record };
    case "holders":
      return { ...run, holders: e.check };
    case "launch":
      return { ...run, launch: e.launch };
    case "wallet":
      return e.role === "creator" ? { ...run, creator: e.check } : { ...run, holder: e.check };
    case "summary":
      return { ...run, summary: e.text };
    case "done":
      return { ...run, receipts: e.receipts, state: "done" };
    case "share":
      return { ...run, share: e.ticket };
    case "error":
      return { ...stopSteps(run), state: "fail", error: e.message };
    default:
      return run;
  }
}

/** Steps still running when a report ends won't report back, so they show as stopped. */
const stopSteps = (run: Run): Run => ({
  ...run,
  steps: Object.fromEntries(
    Object.entries(run.steps).map(([k, s]) => [k, s.state === "running" ? { ...s, state: "fail", detail: "Stopped before it finished" } : s]),
  ) as Record<ResearchStep, StepState>,
});

/** Sample-mode addresses: the last character picks the story (see src/lib/agent/research-sample.ts). */
export const SAMPLES: [string, string][] = [
  ["Risky token", `0x${"1".repeat(40)}`],
  ["High risk, launch check fails", `0x${"1".repeat(39)}8`],
  ["Ordinary token", `0x${"1".repeat(39)}f`],
  ["No token found", `0x${"0".repeat(40)}`],
];

const VERDICT: Record<Verdict, { label: string; line: string; tone: string }> = {
  okay: { label: "Looks okay", line: "No major red flags in its holders or trading.", tone: "border-line text-ink" },
  careful: { label: "Be careful", line: "Some warning signs. Read them below.", tone: "border-accent text-accent" },
  high: { label: "High risk", line: "Strong warning signs in its holders or trading.", tone: "border-warn text-warn" },
};

const usd = (n: number | null) => {
  if (n === null) return "–";
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  if (n >= 1) return `$${n.toFixed(2)}`;
  if (n === 0) return "$0";
  return `$${n.toPrecision(3)}`;
};
const pct = (n: number | null) => (n === null ? "–" : `${n.toFixed(1)}%`);
const count = (n: number | null) => (n === null ? "–" : n.toLocaleString("en-US"));
const eth = (n: number | null) => (n === null ? "–" : `${n < 10 ? n.toFixed(3) : n.toFixed(1)} ETH`);
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const amountOf = (r: Receipt) => Number(r.amount.replace(/,/g, ""));

function age(iso: string | null) {
  if (!iso) return "–";
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} days ago`;
}

/** One report at a time, streamed from /api/research. The Playground owns it, so moving between views keeps it. */
export function useResearch({ orbio, sample }: { orbio: OrbioState; sample: boolean }) {
  const [run, setRun] = useState<Run | null>(null);
  const [freeLeft, setFreeLeft] = useState<number | null>(null);
  /** Today's free reports are used, so Sign in with Orbio is offered in full. */
  const [needOrbio, setNeedOrbio] = useState(false);
  const [orbioLeft, setOrbioLeft] = useState<number | null>(null);
  /** Top holders checked on request after the report, which the spent total counts too. */
  const [extraPaid, setExtraPaid] = useState<Receipt[]>([]);
  const busy = run?.state === "working";

  const update = (change: (r: Run) => Run) => setRun((r) => (r ? change(r) : r));
  const fail = (error: string) => update((r) => (r.state === "working" ? { ...stopSteps(r), state: "fail", error } : r));

  async function start(token: string) {
    if (busy) return;
    setRun(newRun(token));
    setExtraPaid([]);
    let connected = false;
    try {
      const res = await fetch("/api/research", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(sample ? { token, sample: true } : { token }) });
      if (!res.ok || !res.body) {
        const body = await res.json().catch(() => null);
        if (typeof body?.freeLeft === "number") setFreeLeft(body.freeLeft);
        if (body?.outOfFree) setNeedOrbio(true);
        fail(body?.error ?? "The report didn't start. Try again in a moment.");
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
          const event = JSON.parse(line) as ResearchEvent;
          if (event.type === "allowance") {
            setFreeLeft(event.freeLeft);
            if (event.orbioLeft !== undefined) {
              setOrbioLeft(event.orbioLeft);
              setNeedOrbio(true);
            }
          } else update((r) => applyEvent(r, event));
        }
      }
      fail("The connection dropped before the report finished. Any payment it made is still on-chain.");
    } catch {
      fail(connected ? "The connection dropped before the report finished. Any payment it made is still on-chain." : "Couldn't reach Autonomo. Try again.");
    } finally {
      // The balance changed, or the connection ended.
      if (orbio.status?.connected) orbio.refresh();
    }
  }

  const paid = run ? [...reportPaid(run), ...extraPaid] : [];
  return {
    run,
    busy,
    start,
    freeLeft,
    needOrbio,
    orbioLeft,
    paid,
    /** What to call the token: its symbol once it's known. */
    name: run ? (run.report?.symbol ? `$${run.report.symbol}` : short(run.token)) : "",
    addPaid: (r: Receipt) => setExtraPaid((all) => [...all, r]),
  };
}

export type Research = ReturnType<typeof useResearch>;

/** What each API on the wall is doing for the report. Wallet Portfolio is paid twice, so its steps share one tile. */
function lightsOf(run: Run, prices: ResearchPrice[]): Lights {
  const lights: Lights = {};
  for (const { step, api, autonomo } of prices) {
    const s = run.steps[step];
    if (s.state === "waiting" || s.state === "skipped") continue;
    const paid = [...(lights[api]?.paid ?? []), ...(s.receipt ? [s.receipt] : [])];
    const paying = s.state === "running" || lights[api]?.state === "paying";
    lights[api] = { state: paying ? "paying" : paid.length ? "paid" : "stopped", paid, price: autonomo };
  }
  return lights;
}

/** A report, from its first payment to the finished page. */
export function ResearchReport({
  research,
  apis,
  prices,
  live,
  sample,
}: {
  research: Research;
  apis: WallApi[];
  prices: ResearchPrice[];
  live: boolean;
  sample: boolean;
}) {
  const { run, paid } = research;
  if (!run) return null;
  const step = STEPS.find((s) => run.steps[s.step].state === "running");
  const api = prices.find((p) => p.step === step?.step)?.api ?? "";
  const line = step ? step.line(apis.find((a) => a.name === api)?.label ?? api) : "Starting the report…";
  return (
    <div>
      <h2 className="heading section-title [overflow-wrap:anywhere]">Full report on {research.name}</h2>
      {run.state === "working" && (
        <>
          <p role="status" className="mt-3 text-lg text-muted">
            {line}
          </p>
          <div className="mt-6">
            <WorkingWall apis={apis} lights={lightsOf(run, prices)} />
          </div>
        </>
      )}
      {run.state === "fail" && (
        <div className="mt-6">
          <p className="text-xl font-semibold text-warn">{run.report ? "The report stopped early" : "No report"}</p>
          <p className="mt-1 max-w-3xl text-lg text-muted">{run.error}</p>
        </div>
      )}
      {run.report && (
        <div className="mt-8">
          <ReportView key={run.report.token} run={run} report={run.report} live={live} sample={sample} onPaid={research.addPaid} />
        </div>
      )}
      {run.share && <ShareReport key={run.share} ticket={run.share} name={research.name} />}
      {run.state !== "working" && (
        <div className="mt-8">
          <PaidTiles apis={apis} receipts={paid} title="Paid for this report:" />
        </div>
      )}
    </div>
  );
}

/** What the report itself paid: the final list once done, or each finished step's receipt so far. */
const reportPaid = (run: Run) => (run.state === "done" ? run.receipts : Object.values(run.steps).flatMap((s) => (s.receipt ? [s.receipt] : [])));

type Holder = { kind: "idle" } | { kind: "working" } | { kind: "done"; check: WalletCheck; receipt: Receipt } | { kind: "error"; message: string };

function ReportView({
  run,
  report: r,
  live,
  sample,
  onPaid,
}: {
  run: Run;
  report: Report;
  live: boolean;
  sample: boolean;
  onPaid: (receipt: Receipt) => void;
}) {
  const v = VERDICT[r.verdict];
  const [extra, setExtra] = useState<Record<string, Holder>>({});
  const title = r.symbol ? `$${r.symbol}` : short(r.token);
  const isCreator = (a: string) => !!r.creator && a.toLowerCase() === r.creator.toLowerCase();
  const largest = r.topHolders[0]?.address.toLowerCase();

  async function checkHolder(wallet: string) {
    const key = wallet.toLowerCase();
    if (extra[key]?.kind === "working") return;
    setExtra((x) => ({ ...x, [key]: { kind: "working" } }));
    try {
      const res = await fetch("/api/research/holder", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(sample ? { token: r.token, wallet, sample: true } : { token: r.token, wallet }),
      });
      const body = await res.json().catch(() => ({}));
      const next: Holder =
        res.ok && body.check ? { kind: "done", check: body.check, receipt: body.receipt } : { kind: "error", message: body.error ?? "The check didn't finish. Try again in a moment." };
      setExtra((x) => ({ ...x, [key]: next }));
      if (next.kind === "done") onPaid(next.receipt);
    } catch {
      setExtra((x) => ({ ...x, [key]: { kind: "error", message: "Couldn't reach Autonomo. Check your connection and try again." } }));
    }
  }

  return (
    <article className="rounded-lg border border-line bg-surface">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-line p-5 sm:p-6">
        <div className="min-w-0">
          <h3 className="heading text-2xl [overflow-wrap:anywhere]">{r.name ?? title}</h3>
          <p className="mt-1 text-base text-muted [overflow-wrap:anywhere]">
            <span className="font-mono">{short(r.token)}</span> · launched {age(r.launchedAt)}
          </p>
        </div>
        <div className={`rounded-md border-2 px-4 py-2 text-right ${v.tone}`}>
          <p className="heading text-2xl leading-none">{v.label}</p>
          <p className="mt-1 text-base">risk score {r.score}</p>
        </div>
      </header>

      {(run.summary || run.steps.summary.state === "running") && (
        <section className="border-b border-line p-5 sm:p-6">
          <p className="text-base font-medium text-accent">The agent&apos;s read</p>
          {run.summary ? (
            <p className="mt-2 max-w-4xl text-xl leading-relaxed [overflow-wrap:anywhere]">{run.summary}</p>
          ) : (
            <p className="mt-2 text-muted">Reading the results…</p>
          )}
        </section>
      )}

      <div className="p-5 sm:p-6">
        <p className="text-lg">{v.line}</p>
        {r.flags.length > 0 && (
          <ul className="mt-4 space-y-2">
            {r.flags.map((f) => (
              <li key={f.text} className="flex gap-2.5 text-base">
                <span
                  aria-hidden
                  className={`mt-2 size-2 shrink-0 rounded-full ${f.severity === "high" ? "bg-warn" : f.severity === "medium" ? "bg-accent" : "bg-faint"}`}
                />
                <span>
                  {f.text}
                  {(f.severity === "high" || f.severity === "medium") && <span className="sr-only"> ({f.severity})</span>}
                </span>
              </li>
            ))}
          </ul>
        )}

        <dl className="mt-6 grid grid-cols-2 gap-x-4 gap-y-4 border-t border-line pt-5 sm:grid-cols-4">
          <Fact label="Price" value={usd(r.priceUsd)} />
          <Fact label="Market cap" value={usd(r.marketCapUsd)} />
          <Fact label="Curve" value={r.graduated ? "Graduated" : r.curvePercent === null ? "–" : `${r.curvePercent.toFixed(0)}% filled`} />
          <Fact label="Volume, all time" value={eth(r.volumeEth)} />
          <Fact label="Holders" value={count(r.holders)} />
          <Fact label="Top 10 hold" value={pct(r.top10Percent)} />
          <Fact label="Largest wallet" value={pct(r.largestPercent)} />
          <Fact label="Creator holds" value={pct(r.creatorPercent)} />
          <Fact label="Buys, 24 h" value={count(r.buys24h)} />
          <Fact label="Sells, 24 h" value={count(r.sells24h)} />
          <Fact label="Buyers, all time" value={count(r.uniqueBuyers)} />
          <Fact label="Still holding" value={count(r.stillHolding)} />
          {/* Holders & Bundles reads snipers and same-block buyers in detail, so these two give way to its card. */}
          {!run.holders && <Fact label="Launch-block buyers" value={count(r.launchBlockBuyers)} />}
          {!run.holders && <Fact label="Bought at launch" value={pct(r.launchBlockBuyersPercent)} />}
          {r.burnedPercent !== null && r.burnedPercent > 0 && <Fact label="Burned" value={pct(r.burnedPercent)} />}
        </dl>
        <p className="mt-3 text-base text-muted">Holder shares are of circulating supply; the creator&apos;s is of total supply.</p>
      </div>

      {(run.dev || run.steps.dev.state === "fail") && (
        <section className="border-t border-line p-5 sm:p-6">
          <h3 className="heading text-xl">What the creator did</h3>
          {run.dev ? <CreatorView record={run.dev} /> : <p className="mt-2 text-base text-muted">The creator check didn&apos;t finish: {run.steps.dev.detail}</p>}
        </section>
      )}

      {(run.holders || run.steps.holders.state === "fail") && (
        <section className="border-t border-line p-5 sm:p-6">
          <h3 className="heading text-xl">Who really holds it</h3>
          {run.holders ? (
            <HoldersView check={run.holders} />
          ) : (
            <p className="mt-2 text-base text-muted">The holders check didn&apos;t finish: {run.steps.holders.detail}</p>
          )}
        </section>
      )}

      {(run.launch || run.steps.launch.state === "fail") && (
        <section className="border-t border-line p-5 sm:p-6">
          <h3 className="heading text-xl">The launch</h3>
          {run.launch ? (
            <>
              <Flags flags={run.launch.flags} empty="Nobody else bought in the launch transaction." />
              <p className="mt-3 text-base text-muted [overflow-wrap:anywhere]">{run.launch.summary}</p>
              {run.launch.explorer && (
                <a href={run.launch.explorer} target="_blank" rel="noreferrer" className="mt-3 inline-block text-base text-muted underline hover:text-ink">
                  Launch transaction on Blockscout
                </a>
              )}
            </>
          ) : (
            <p className="mt-2 text-base text-muted">The launch check didn&apos;t finish: {run.steps.launch.detail}</p>
          )}
        </section>
      )}

      {(run.creator || run.steps.creator.state === "fail") && (
        <section className="border-t border-line p-5 sm:p-6">
          <h3 className="heading text-xl">The creator</h3>
          {run.creator ? (
            <WalletView check={run.creator} symbol={r.symbol} />
          ) : (
            <p className="mt-2 text-base text-muted">The creator check didn&apos;t finish: {run.steps.creator.detail}</p>
          )}
        </section>
      )}

      {(run.holder || run.steps.holder.state === "fail") && (
        <section className="border-t border-line p-5 sm:p-6">
          <h3 className="heading text-xl">The largest holder</h3>
          {run.holder ? (
            <WalletView check={run.holder} symbol={r.symbol} />
          ) : (
            <p className="mt-2 text-base text-muted">The holder check didn&apos;t finish: {run.steps.holder.detail}</p>
          )}
        </section>
      )}

      {r.topHolders.length > 0 && (
        <section className="border-t border-line p-5 sm:p-6">
          <h3 className="heading text-xl">Top holders</h3>
          <ul className="mt-3 divide-y divide-line rounded-md border border-line">
            {r.topHolders.map((h) => {
              const key = h.address.toLowerCase();
              const covered = isCreator(h.address) || key === largest;
              const state = extra[key] ?? { kind: "idle" };
              return (
                <li key={key} className="px-3 py-2.5 text-base">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono">
                      {short(h.address)}
                      {isCreator(h.address) && <span className="ml-2 font-sans text-base text-muted">the creator</span>}
                    </span>
                    <span className="flex items-center gap-3">
                      <span className="font-mono text-base">{h.percent.toFixed(1)}%</span>
                      {!covered && state.kind !== "done" && (
                        <button
                          type="button"
                          onClick={() => checkHolder(h.address)}
                          disabled={!live || state.kind === "working" || run.state === "working"}
                          className="inline-flex min-h-9 items-center gap-2 rounded-md border border-line px-3 text-base hover:border-accent hover:text-accent disabled:opacity-60"
                        >
                          {state.kind === "working" && <span className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" />}
                          {state.kind === "working" ? "Checking…" : "Check this wallet"}
                        </button>
                      )}
                    </span>
                  </div>
                  {state.kind === "done" && <WalletView check={state.check} symbol={r.symbol} />}
                  {state.kind === "error" && <p className="mt-2 text-warn">{state.message}</p>}
                </li>
              );
            })}
          </ul>
          <p className="mt-2 text-base text-muted">Each check is one more payment to Wallet Portfolio. Free checks are counted apart from reports.</p>
        </section>
      )}

      <footer className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2 border-t border-line p-5 text-base text-muted sm:px-6">
        <p>Read from public on-chain data. A low score doesn&apos;t make a token safe.</p>
        {r.explorer && (
          <a href={r.explorer} target="_blank" rel="noreferrer" className="underline hover:text-ink">
            Token on Blockscout
          </a>
        )}
      </footer>
    </article>
  );
}

/** Flags with their severity, as the two token checks give them: warnings, good signs and plain notes. */
function SeverityFlags({ flags }: { flags: { severity: string; text: string }[] }) {
  return (
    <ul className="mt-3 space-y-2">
      {flags.map((f) => (
        <li key={f.text} className="flex gap-2.5 text-base">
          <span
            aria-hidden
            className={`mt-2 size-2 shrink-0 rounded-full ${f.severity === "warn" ? "bg-warn" : f.severity === "good" ? "bg-brand" : "bg-faint"}`}
          />
          <span>
            {f.text}
            {f.severity === "warn" && <span className="sr-only"> (warning)</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

const ethAmount = (v: number | null) => (v === null ? "–" : v > 0 && v < 0.0001 ? "<0.0001 ETH" : `${v.toFixed(4)} ETH`);

function CreatorView({ record: d }: { record: CreatorRecord }) {
  return (
    <div className="mt-1">
      <SeverityFlags flags={d.flags} />
      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-4">
        <Fact label="Still holds" value={pct(d.holdsPercent)} />
        <Fact label="Bought" value={pct(d.boughtPercent)} />
        <Fact label="Sold" value={pct(d.soldPercent)} />
        <Fact label="Burned" value={pct(d.burnedPercent)} />
        {d.lockedPercent > 0 && <Fact label="Locked" value={pct(d.lockedPercent)} />}
        {d.pooledPercent > 0 && <Fact label="Added to the pool" value={pct(d.pooledPercent)} />}
        {d.sentPercent > 0 && <Fact label="Sent elsewhere" value={pct(d.sentPercent)} />}
        <Fact label="Fees claimed" value={ethAmount(d.feesClaimedEth)} />
        <Fact label="Fees waiting" value={ethAmount(d.feesPendingEth)} />
        <Fact label="Other launches" value={count(d.otherLaunches)} />
        {d.funder && <Fact label="Its funder's launches" value={count(d.funder.launches)} />}
      </dl>
      <p className="mt-3 text-base text-muted">Shares are of total supply. A funder is a probable link, never proof.</p>
      {d.explorer && (
        <a href={d.explorer} target="_blank" rel="noreferrer" className="mt-2 inline-block text-base text-muted underline hover:text-ink">
          Creator on Blockscout
        </a>
      )}
    </div>
  );
}

function HoldersView({ check: c }: { check: HoldersCheck }) {
  const seconds = c.sniperWindowSeconds ?? 15;
  return (
    <div className="mt-1">
      <SeverityFlags flags={c.flags} />
      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-4">
        <Fact label="Largest wallet" value={pct(c.largestWalletPercent)} />
        <Fact label="Top 10 wallets" value={pct(c.top10WalletsPercent)} />
        <Fact label="Pool, launch and burns" value={pct(c.poolLaunchBurnPercent)} />
        <Fact label="Linked groups" value={c.linkedGroups ? `${c.linkedGroups} · ${pct(c.linkedGroupsPercent)}` : "None"} />
        <Fact label={`Snipers, first ${seconds} s`} value={count(c.snipers)} />
        <Fact label="Snipers bought" value={pct(c.snipersBoughtPercent)} />
        <Fact label="Snipers still hold" value={pct(c.snipersStillHoldPercent)} />
        <Fact label="Same-block buys" value={count(c.sameBlockBuys)} />
        {c.repeatSnipers !== null && <Fact label="Repeat snipers" value={count(c.repeatSnipers)} />}
      </dl>
      <p className="mt-3 text-base text-muted">Shares are of total supply, across the top 30 holders. Linked wallets share a first funder, or were funded in the same transaction: probable, never proven.</p>
      {c.explorer && (
        <a href={c.explorer} target="_blank" rel="noreferrer" className="mt-2 inline-block text-base text-muted underline hover:text-ink">
          Holders on Blockscout
        </a>
      )}
    </div>
  );
}

function Flags({ flags, empty }: { flags: string[]; empty: string }) {
  if (!flags.length) return <p className="mt-2 text-base text-muted">{empty}</p>;
  return (
    <ul className="mt-3 space-y-2">
      {flags.map((f) => (
        <li key={f} className="flex gap-2.5 text-base">
          <span aria-hidden className="mt-2 size-2 shrink-0 rounded-full bg-accent" />
          <span>{f}</span>
        </li>
      ))}
    </ul>
  );
}

function WalletView({ check: c, symbol }: { check: WalletCheck; symbol: string | null }) {
  const name = symbol ? `$${symbol}` : "this token";
  return (
    <div className="mt-3">
      <Flags flags={c.flags} empty="Nothing unusual in what this wallet holds." />
      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-4">
        <Fact label="Wallet" value={short(c.wallet)} />
        <Fact label="Worth" value={usd(c.totalUsd)} />
        <Fact label={`Holds ${name}`} value={c.holdsThis ? (c.holdsThis.valueUsd !== null ? usd(c.holdsThis.valueUsd) : "Yes") : "None"} />
        <Fact label="Other new launches" value={count(c.launchCount)} />
      </dl>
      {c.launches.length > 0 && (
        <p className="mt-3 text-base text-muted [overflow-wrap:anywhere]">
          Among them:{" "}
          {c.launches.map((l, i) => (
            <span key={l.token}>
              {i > 0 && ", "}
              <span className="font-mono">{l.symbol ? `$${l.symbol}` : short(l.token)}</span>
              {l.valueUsd !== null && ` (${usd(l.valueUsd)})`}
            </span>
          ))}
        </p>
      )}
      {c.explorer && (
        <a href={c.explorer} target="_blank" rel="noreferrer" className="mt-3 inline-block text-base text-muted underline hover:text-ink">
          Wallet on Blockscout
        </a>
      )}
      <p className="mt-2 text-base text-muted">Covers ETH, USDG and $AUTONOMO, plus tokens it received in the last 2 days.</p>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-base text-muted">{label}</dt>
      <dd className="mt-0.5 font-mono">{value}</dd>
    </div>
  );
}
