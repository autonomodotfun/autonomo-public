"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { createPublicClient, defineChain, encodeFunctionData, erc20Abi, formatUnits, http, keccak256, parseAbi, parseUnits, toHex, type Hex } from "viem";
import { CopyButton } from "@/components/copy-button";
import { onRobinhood } from "@/app/dashboard/bond-steps";
import { TOKEN } from "@/lib/constants";

// Opening an agent allowance (src/lib/mcp/allowance-rules.ts), from the developer's own browser wallet.
//
// 1. A random secret is made here, in the browser. Only its hash goes on chain; the agent key is shown once and never
//    leaves the page except to the clipboard.
// 2. The wallet approves the contract for the token. One approval covers all of this wallet's allowances in that token
//    (an ERC-20 approval is set, not added), so the amount asked for is what is left on its open allowances plus the
//    new one's total cap. Asking for the new cap alone would starve the others.
// 3. The wallet opens the allowance.

type Eip1193 = { request(args: { method: string; params?: unknown[] }): Promise<unknown> };

const robinhood = defineChain({
  id: TOKEN.chainId,
  name: TOKEN.chainName,
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [TOKEN.rpcUrl] } },
});
const reader = createPublicClient({ chain: robinhood, transport: http(TOKEN.rpcUrl) });

const ABI = parseAbi([
  "function open(bytes32 keyHash, address token, uint128 totalCap, uint128 perCallCap, uint128 dailyCap, uint64 expiry) returns (bytes32)",
  "function close(bytes32 id)",
  "function allowanceOf(bytes32 id) view returns ((address owner, uint64 expiry, bool closed, address token, uint64 day, uint128 totalCap, uint128 spent, uint128 perCallCap, uint128 dailyCap, uint128 daySpent))",
  "function maxTotalCap(address token) view returns (uint128)",
  "event Opened(bytes32 indexed id, address indexed owner, bytes32 keyHash, address token, uint128 totalCap, uint128 perCallCap, uint128 dailyCap, uint64 expiry)",
]);

const TOKENS = {
  usdg: { symbol: "USDG", address: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as Hex, decimals: 6 },
  autonomo: { symbol: TOKEN.symbol, address: TOKEN.address as Hex, decimals: TOKEN.decimals },
} as const;
type TokenKey = keyof typeof TOKENS;

/** Official API prices in USDG's 6 decimals, for the "enough for about" line: a Token Report, and the cheapest call. */
const TOKEN_REPORT_USDG = 200_000n;
const CHEAPEST_USDG = 10_000n;

/** Quick picks for USDG: total, per call, per day, days. The middle one is what the form starts with. */
const PICKS = [
  { name: "Try it", total: "1", perCall: "0.2", daily: "1", days: "7" },
  { name: "Small", total: "5", perCall: "0.5", daily: "2", days: "30" },
  { name: "Busy agent", total: "20", perCall: "0.5", daily: "5", days: "30" },
] as const;

type Open = { id: Hex; token: Hex; left: bigint; ends: Date; spent: bigint; totalCap: bigint; perCallCap: bigint; dailyCap: bigint };

/** The public RPC answers at most this many blocks of events at once (10M); the chain makes about 8.7 blocks a second. */
const EVENT_RANGE = 9_000_000n;

/** The wallet's allowances that are still open, from its Opened events, read in pieces the RPC accepts. */
async function openAllowances(contract: Hex, owner: Hex, fromBlock: bigint): Promise<Open[]> {
  const latest = await reader.getBlockNumber();
  const ranges: [bigint, bigint][] = [];
  for (let from = fromBlock; from <= latest; from += EVENT_RANGE) ranges.push([from, from + EVENT_RANGE - 1n < latest ? from + EVENT_RANGE - 1n : latest]);
  const logs = [];
  for (let i = 0; i < ranges.length; i += 4) {
    const part = await Promise.all(
      ranges.slice(i, i + 4).map(([from, to]) => reader.getContractEvents({ address: contract, abi: ABI, eventName: "Opened", args: { owner }, fromBlock: from, toBlock: to })),
    );
    logs.push(...part.flat());
  }
  const now = Date.now() / 1000;
  const rows = await Promise.all(
    logs.map(async (l) => {
      const id = l.args.id as Hex;
      const a = await reader.readContract({ address: contract, abi: ABI, functionName: "allowanceOf", args: [id] });
      return { id, a };
    }),
  );
  return rows
    .filter(({ a }) => !a.closed && Number(a.expiry) > now)
    .map(({ id, a }) => ({
      id,
      token: a.token,
      left: a.totalCap - a.spent,
      ends: new Date(Number(a.expiry) * 1000),
      spent: a.spent,
      totalCap: a.totalCap,
      perCallCap: a.perCallCap,
      dailyCap: a.dailyCap,
    }));
}

async function connect(): Promise<{ provider: Eip1193; account: Hex }> {
  const eth = (globalThis as { ethereum?: Eip1193 }).ethereum;
  if (!eth) throw new Error("No browser wallet found. Open this page in a browser with a wallet.");
  const [account] = (await eth.request({ method: "eth_requestAccounts" })) as Hex[];
  if (!account) throw new Error("The wallet gave no account.");
  await onRobinhood(eth);
  return { provider: eth, account };
}

async function send(provider: Eip1193, from: Hex, to: Hex, data: Hex) {
  const hash = (await provider.request({ method: "eth_sendTransaction", params: [{ from, to, data, value: "0x0" }] })) as Hex;
  const receipt = await reader.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== "success") throw new Error("The transaction failed on-chain.");
  return hash;
}

/** A typed amount in the token's units, or null when it isn't a positive number. */
function amount(value: string, decimals: number): bigint | null {
  if (!/^\d*\.?\d+$|^\d+\.$/.test(value.trim())) return null;
  try {
    const v = parseUnits(value.trim(), decimals);
    return v > 0n ? v : null;
  } catch {
    return null;
  }
}

/** A whole-token figure with thousands separators and at most `places` decimals. */
function show(v: bigint, decimals: number, places = 4) {
  const [whole, frac = ""] = formatUnits(v, decimals).split(".");
  const f = frac.slice(0, places).replace(/0+$/, "");
  return BigInt(whole).toLocaleString("en-US") + (f ? `.${f}` : "");
}

function utcDate(d: Date) {
  return d.toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

function walletError(e: unknown) {
  const code = (e as { code?: number }).code;
  return code === 4001 ? "Rejected in your wallet." : e instanceof Error ? e.message : "That didn't work.";
}

type Phase = "idle" | "connect" | "read" | "approve" | "open" | "done";
type StepState = "waiting" | "now" | "done" | "skipped";

export function OpenAllowance({
  contract,
  startBlock,
  mcpUrl,
  maxTotal,
  auditNote,
}: {
  contract: Hex;
  startBlock: string;
  mcpUrl: string;
  maxTotal: Record<TokenKey, string>;
  /** The "not audited yet" note, shown under the fields, where the decision is made. */
  auditNote: ReactNode;
}) {
  const [token, setToken] = useState<TokenKey>("usdg");
  const [total, setTotal] = useState<string>(PICKS[1].total);
  const [perCall, setPerCall] = useState<string>(PICKS[1].perCall);
  const [daily, setDaily] = useState<string>(PICKS[1].daily);
  const [days, setDays] = useState<string>(PICKS[1].days);
  const [phase, setPhase] = useState<Phase>("idle");
  const [approveSkipped, setApproveSkipped] = useState(false);
  const [approveAmount, setApproveAmount] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [agentKey, setAgentKey] = useState<string | null>(null);
  const [mine, setMine] = useState<{ owner: Hex; list: Open[] } | null>(null);
  const [listBusy, setListBusy] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  const t = TOKENS[token];
  const busy = phase !== "idle" && phase !== "done";

  // What the form says now, checked as it's typed, so a mistake shows before the wallet opens.
  const totalCap = amount(total, t.decimals);
  const perCallCap = amount(perCall, t.decimals);
  const dailyCap = amount(daily, t.decimals);
  const d = Number(days);
  const daysOk = /^\d+$/.test(days.trim()) && d >= 1 && d <= 365;
  const max = parseUnits(maxTotal[token], t.decimals);
  const problem = ((): string | null => {
    if (totalCap === null || perCallCap === null || dailyCap === null) return "Enter each cap as a number, like 5 or 0.5.";
    if (!(perCallCap <= dailyCap && dailyCap <= totalCap)) return "The caps go up: per call, then per day, then in all.";
    if (token === "usdg" && perCallCap < CHEAPEST_USDG) return "Per call: at least 0.01 USDG, since no call costs less.";
    if (totalCap > max) return `An allowance can hold at most ${show(max, t.decimals)} ${t.symbol} for now.`;
    if (!daysOk) return "Ends after: a whole number of days, from 1 to 365.";
    return null;
  })();
  const ends = daysOk ? new Date(Date.now() + d * 86_400_000) : null;
  const picked = token === "usdg" ? PICKS.find((p) => p.total === total && p.perCall === perCall && p.daily === daily && p.days === days)?.name : undefined;

  async function refresh(owner: Hex) {
    setMine({ owner, list: await openAllowances(contract, owner, BigInt(startBlock)) });
  }

  async function openOne() {
    if (problem || totalCap === null || perCallCap === null || dailyCap === null) return;
    setError(null);
    setAgentKey(null);
    setApproveSkipped(false);
    setApproveAmount(null);
    try {
      const onChainMax = await reader.readContract({ address: contract, abi: ABI, functionName: "maxTotalCap", args: [t.address] });
      if (totalCap > onChainMax) throw new Error(`The most an allowance can hold for now is ${formatUnits(onChainMax, t.decimals)} ${t.symbol}.`);

      setPhase("connect");
      const { provider, account } = await connect();
      const secret = toHex(crypto.getRandomValues(new Uint8Array(32)));
      const keyHash = keccak256(secret);

      // One approval for every open allowance of this wallet in this token, plus the new one.
      setPhase("read");
      const open = (await openAllowances(contract, account, BigInt(startBlock))).filter((o) => o.token.toLowerCase() === t.address.toLowerCase());
      const need = open.reduce((s, o) => s + o.left, 0n) + totalCap;
      const approved = await reader.readContract({ address: t.address, abi: erc20Abi, functionName: "allowance", args: [account, contract] });
      setPhase("approve");
      if (approved < need) {
        setApproveAmount(`${show(need, t.decimals)} ${t.symbol}`);
        await send(provider, account, t.address, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [contract, need] }));
      } else {
        setApproveSkipped(true);
      }
      setPhase("open");
      const expiry = BigInt(Math.floor(Date.now() / 1000) + d * 86_400);
      await send(provider, account, contract, encodeFunctionData({ abi: ABI, functionName: "open", args: [keyHash, t.address, totalCap, perCallCap, dailyCap, expiry] }));
      setAgentKey(`${account.toLowerCase()}.${secret.slice(2)}`);
      setPhase("done");
      await refresh(account).catch(() => {});
    } catch (e) {
      setError(walletError(e));
      setPhase("idle");
    }
  }

  async function showMine() {
    setListError(null);
    try {
      setListBusy("Connecting…");
      const { account } = await connect();
      setListBusy("Reading…");
      await refresh(account);
    } catch (e) {
      setListError(walletError(e));
    } finally {
      setListBusy(null);
    }
  }

  async function closeOne(id: Hex) {
    setListError(null);
    try {
      setListBusy("Close it in your wallet…");
      const { provider, account } = await connect();
      await send(provider, account, contract, encodeFunctionData({ abi: ABI, functionName: "close", args: [id] }));
      setListBusy("Reading…");
      await refresh(account);
    } catch (e) {
      setListError(walletError(e));
    } finally {
      setListBusy(null);
    }
  }

  function pick(p: (typeof PICKS)[number]) {
    setTotal(p.total);
    setPerCall(p.perCall);
    setDaily(p.daily);
    setDays(p.days);
  }

  function again() {
    setAgentKey(null);
    setPhase("idle");
    setApproveSkipped(false);
    setApproveAmount(null);
  }

  const order: Phase[] = ["idle", "connect", "read", "approve", "open", "done"];
  const at = order.indexOf(phase);
  const stepState = (step: "approve" | "open" | "key"): StepState => {
    if (step === "approve") return approveSkipped ? "skipped" : at > order.indexOf("approve") ? "done" : phase === "approve" || phase === "connect" || phase === "read" ? "now" : "waiting";
    if (step === "open") return phase === "done" ? "done" : phase === "open" ? "now" : "waiting";
    return agentKey ? "done" : "waiting";
  };
  const buttonText =
    phase === "connect"
      ? "Connecting your wallet…"
      : phase === "read"
        ? "Reading your allowances…"
        : phase === "approve"
          ? "Approve in your wallet…"
          : phase === "open"
            ? "Open it in your wallet…"
            : phase === "done"
              ? "Allowance open"
              : "Open the allowance";

  return (
    <>
      <section aria-labelledby="open-title" className="mt-14">
        <h2 id="open-title" className="heading text-2xl">
          Open an allowance
        </h2>
        <div className="mt-5 grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
          {/* The form */}
          <div className="flex flex-col rounded-lg border border-line p-5 sm:p-6">
            <fieldset disabled={busy || phase === "done"} className="space-y-6 disabled:opacity-60">
              <div>
                <p className="text-sm text-muted" id="token-label">
                  Pay in
                </p>
                <div role="radiogroup" aria-labelledby="token-label" className="mt-2 inline-flex rounded-md border border-line bg-surface p-1">
                  {(Object.keys(TOKENS) as TokenKey[]).map((k) => (
                    <button
                      key={k}
                      type="button"
                      role="radio"
                      aria-checked={token === k}
                      onClick={() => setToken(k)}
                      className={`rounded px-4 py-1.5 text-sm font-medium transition-colors ${token === k ? "bg-brand text-on-brand" : "text-muted hover:text-ink"}`}
                    >
                      {TOKENS[k].symbol}
                    </button>
                  ))}
                </div>
              </div>

              {token === "usdg" && (
                <div>
                  <p className="text-sm text-muted">Quick picks</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {PICKS.map((p) => (
                      <button
                        key={p.name}
                        type="button"
                        onClick={() => pick(p)}
                        aria-pressed={picked === p.name}
                        className={`rounded-full border px-3.5 py-1.5 text-sm transition-colors ${
                          picked === p.name ? "border-accent bg-accent-soft text-ink" : "border-line text-muted hover:border-faint hover:text-ink"
                        }`}
                      >
                        {p.name} <span className="text-faint">· {p.total} USDG</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid gap-5 sm:grid-cols-2">
                <Field label="In all, at most" hint="The most this allowance can ever spend." value={total} set={setTotal} unit={t.symbol} />
                <Field
                  label="Per call, at most"
                  hint={token === "usdg" ? "A Token Report is 0.20; most calls are 0.01 to 0.03." : "A call priced above this is refused."}
                  value={perCall}
                  set={setPerCall}
                  unit={t.symbol}
                />
                <Field label="Per UTC day, at most" hint="Starts again at midnight UTC." value={daily} set={setDaily} unit={t.symbol} />
                <Field label="Ends after" hint="From 1 to 365 days." value={days} set={setDays} unit="days" mode="numeric" />
              </div>
            </fieldset>
            <aside className="mt-8 flex gap-3 border-t border-line pt-5 text-sm leading-relaxed lg:mt-auto">
              <span aria-hidden className="mt-1.5 size-2.5 shrink-0 rounded-full bg-warn" />
              <p className="text-muted">{auditNote}</p>
            </aside>
          </div>

          {/* The summary, the steps and the button */}
          <div className="flex flex-col rounded-lg border border-line bg-surface p-5 sm:p-6 lg:sticky lg:top-6 lg:self-start">
            <p className="font-mono text-[11px] tracking-wide text-faint uppercase">This allowance</p>
            {totalCap !== null && !problem ? (
              <>
                <p className="heading mt-3 text-4xl leading-none">
                  {show(totalCap, t.decimals)} <span className="text-xl text-muted">{t.symbol}</span>
                </p>
                <p className="mt-2 text-sm text-muted">at most, in all</p>
                <dl className="mt-5 space-y-2 border-t border-line pt-4 text-sm">
                  <Row term="Per call" value={`${show(perCallCap!, t.decimals)} ${t.symbol}`} />
                  <Row term="Per UTC day" value={`${show(dailyCap!, t.decimals)} ${t.symbol}`} />
                  <Row term="Ends" value={ends ? `${utcDate(ends)} UTC` : "–"} />
                </dl>
                {token === "usdg" && (
                  <p className="mt-4 rounded-md bg-bg px-3 py-2.5 text-sm leading-snug text-muted">
                    Enough for about <span className="text-ink">{show(totalCap / TOKEN_REPORT_USDG, 0)} Token Reports</span>, or{" "}
                    <span className="text-ink">{show(totalCap / CHEAPEST_USDG, 0)}</span> of the cheapest calls.
                  </p>
                )}
              </>
            ) : (
              <p role="status" className="mt-3 text-sm leading-snug text-warn">
                {problem}
              </p>
            )}

            <ol className="mt-6 space-y-3 border-t border-line pt-5">
              <Step n={1} state={stepState("approve")} title={`Approve ${t.symbol}`}>
                {approveSkipped
                  ? "Not needed: your approval already covers it."
                  : approveAmount
                    ? `Your wallet asks to approve ${approveAmount}: this one plus what your open allowances have left.`
                    : "Lets the contract charge your calls. Skipped if your approval already covers it."}
              </Step>
              <Step n={2} state={stepState("open")} title="Open the allowance">
                Saves your caps and end date on chain.
              </Step>
              <Step n={3} state={stepState("key")} title="Copy your agent key">
                Shown once, right here.
              </Step>
            </ol>

            <button onClick={openOne} disabled={busy || phase === "done" || problem !== null} className="btn-brand mt-6 flex h-12 w-full items-center justify-center px-5 text-sm">
              {buttonText}
            </button>
            {error && (
              <p role="alert" className="mt-3 text-sm text-warn">
                {error}
              </p>
            )}
          </div>
        </div>
      </section>

      {agentKey && (
        <section aria-labelledby="key-title" className="mt-8 rounded-lg border-2 border-accent bg-accent-soft p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="font-mono text-[11px] tracking-wide text-accent uppercase">Allowance open</p>
              <h2 id="key-title" className="heading mt-2 text-2xl">
                Your agent key
              </h2>
            </div>
            <button type="button" onClick={again} className="text-sm text-muted underline-offset-4 hover:text-ink hover:underline">
              Open another
            </button>
          </div>
          <div className="mt-4 flex flex-col gap-3 rounded-md border border-line bg-bg p-3 sm:flex-row sm:items-center">
            <code className="min-w-0 flex-1 font-mono text-sm break-all">{agentKey}</code>
            <CopyButton text={agentKey} label="Copy the agent key" caption="Copy key" className="btn-brand h-10 shrink-0 px-4 text-xs" />
          </div>
          <ul className="mt-4 space-y-1.5 text-sm text-muted">
            <li>
              <strong className="font-semibold text-ink">Shown once.</strong> It isn&apos;t kept anywhere, by us or on chain. Copy it now.
            </li>
            <li>
              <strong className="font-semibold text-ink">Keep it like a password.</strong> Whoever has it can have calls charged to this
              allowance, up to its caps, and only ever to the APIs&apos; payees.
            </li>
            <li>
              <strong className="font-semibold text-ink">Next:</strong> give it to your agent as the authorization for{" "}
              <code className="font-mono">{mcpUrl}</code>.{" "}
              <Link href="/docs/mcp-hosted#allowance" className="text-ink underline decoration-faint underline-offset-2 hover:decoration-ink">
                Examples for Claude, OpenAI and the Grok API
              </Link>
            </li>
          </ul>
        </section>
      )}

      <section aria-labelledby="mine-title" className="mt-14">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="mine-title" className="heading text-2xl">
              Your allowances
            </h2>
            {mine && (
              <p className="mt-1 font-mono text-xs text-faint">
                {mine.owner.slice(0, 6)}…{mine.owner.slice(-4)}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={showMine}
            disabled={listBusy !== null || busy}
            className="rounded-md border border-line px-4 py-2 text-sm text-ink hover:border-faint disabled:opacity-50"
          >
            {listBusy ?? (mine ? "Refresh" : "Connect wallet")}
          </button>
        </div>

        {!mine && (
          <p className="mt-4 rounded-lg border border-dashed border-line p-6 text-sm text-muted">
            Connect your wallet to see the allowances it has open, how much each has left, and to close one.
          </p>
        )}
        {mine && mine.list.length === 0 && <p className="mt-4 rounded-lg border border-dashed border-line p-6 text-sm text-muted">No open allowances.</p>}
        {mine && mine.list.length > 0 && (
          <ul className="mt-4 grid gap-3 md:grid-cols-2">
            {mine.list.map((o) => {
              const tk = Object.values(TOKENS).find((x) => x.address.toLowerCase() === o.token.toLowerCase()) ?? TOKENS.usdg;
              const used = o.totalCap > 0n ? Number((o.spent * 1000n) / o.totalCap) / 10 : 0;
              return (
                <li key={o.id} className="rounded-lg border border-line p-4">
                  <div className="flex items-start justify-between gap-3">
                    <p>
                      <span className="heading text-xl">{show(o.left, tk.decimals)}</span>{" "}
                      <span className="text-sm text-muted">
                        of {show(o.totalCap, tk.decimals)} {tk.symbol} left
                      </span>
                    </p>
                    <button
                      type="button"
                      onClick={() => closeOne(o.id)}
                      disabled={listBusy !== null || busy}
                      className="rounded-md border border-line px-3 py-1 text-xs text-muted hover:border-warn hover:text-warn disabled:opacity-50"
                    >
                      Close
                    </button>
                  </div>
                  <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-surface" role="meter" aria-label="Spent" aria-valuenow={used} aria-valuemin={0} aria-valuemax={100}>
                    <div className="h-full rounded-full bg-accent" style={{ width: `${Math.min(100, used)}%` }} />
                  </div>
                  <p className="mt-3 font-mono text-xs leading-relaxed text-faint">
                    {show(o.perCallCap, tk.decimals)} a call · {show(o.dailyCap, tk.decimals)} a day · ends {utcDate(o.ends)} UTC
                  </p>
                </li>
              );
            })}
          </ul>
        )}
        {listError && (
          <p role="alert" className="mt-3 text-sm text-warn">
            {listError}
          </p>
        )}
      </section>
    </>
  );
}

function Field({
  label,
  hint,
  value,
  set,
  unit,
  mode = "decimal",
}: {
  label: string;
  hint: string;
  value: string;
  set: (v: string) => void;
  unit: string;
  mode?: "decimal" | "numeric";
}) {
  return (
    <label className="block text-sm">
      <span className="text-ink">{label}</span>
      <span className="relative mt-1.5 block">
        <input value={value} onChange={(e) => set(e.target.value)} inputMode={mode} className="field pr-24 font-mono text-base" />
        <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-faint">{unit}</span>
      </span>
      <span className="mt-1.5 block text-xs text-faint">{hint}</span>
    </label>
  );
}

function Row({ term, value }: { term: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-muted">{term}</dt>
      <dd className="font-mono text-ink">{value}</dd>
    </div>
  );
}

function Step({ n, state, title, children }: { n: number; state: StepState; title: string; children: ReactNode }) {
  const dot =
    state === "done"
      ? "border-accent bg-accent text-on-brand"
      : state === "now"
        ? "border-accent text-accent animate-pulse"
        : state === "skipped"
          ? "border-line text-faint"
          : "border-line text-faint";
  return (
    <li className="flex gap-3">
      <span aria-hidden className={`mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold ${dot}`}>
        {state === "done" ? "✓" : state === "skipped" ? "–" : n}
      </span>
      <div className="min-w-0">
        <p className={`text-sm font-medium ${state === "waiting" ? "text-muted" : "text-ink"}`}>
          {title}
          <span className="sr-only"> ({state})</span>
        </p>
        <p className="mt-0.5 text-xs leading-snug text-faint">{children}</p>
      </div>
    </li>
  );
}
