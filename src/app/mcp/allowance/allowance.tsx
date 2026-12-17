"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { createPublicClient, defineChain, encodeFunctionData, erc20Abi, formatUnits, http, keccak256, parseAbi, parseUnits, toHex, type Hex } from "viem";
import { onRobinhood } from "@/app/dashboard/bond-steps";
import { TOKEN } from "@/lib/constants";

// Agent keys: each is an agent allowance (src/lib/mcp/allowance-rules.ts), opened from the developer's own browser
// wallet. The page lists the wallet's open ones, with what each has left and a way to close it (with none, it shows how
// a key works in three steps); "New agent key" opens a dialog that makes one, and "Connect wallet" beside it lists the
// keys of a wallet that hasn't shown this site its account yet.
//
// 1. A random secret is made here, in the browser. Only its hash goes on chain; the agent key is shown once and never
//    leaves the page except to the clipboard. The list names each key by the end of that hash.
// 2. The wallet approves the contract for the token. One approval covers all of this wallet's allowances in that token
//    (an ERC-20 approval is set, not added), so the amount asked for is what is left on its open allowances plus the
//    new one's total cap. Asking for the new cap alone would starve the others.
// 3. The wallet opens the allowance.
//
// The dialog can be closed while the wallet is still busy; when the key is ready it opens again to show it. A key that
// wasn't copied is only cleared after a question, and if the browser closes the dialog without asking, the page offers
// the key again until it's copied or let go.

type Eip1193 = {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
  on?(event: string, listener: (...args: unknown[]) => void): void;
  removeListener?(event: string, listener: (...args: unknown[]) => void): void;
};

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

/** No call costs less than this in USDG's 6 decimals: each charge is a transaction, and its gas costs about that much. */
const CHEAPEST_USDG = 10_000n;

/** Today's price of a Token Report, in whole tokens; in $AUTONOMO with how many pay for a dollar of calls, when known. */
export type Prices = {
  usdg: { report: string };
  autonomo: { report: string; perDollar: number } | null;
};

/** A size to pick, in the token's whole units. */
type Pick = { name: string; about: string; total: string; perCall: string; daily: string; days: string };

/** The sizes in USDG. The middle one is what the dialog starts with. */
const USDG_PICKS: Pick[] = [
  { name: "Try it", about: "A first test", total: "1", perCall: "0.2", daily: "1", days: "7" },
  { name: "Small", about: "Light use", total: "5", perCall: "0.5", daily: "2", days: "30" },
  { name: "Busy agent", about: "Steady use", total: "20", perCall: "0.5", daily: "5", days: "30" },
];
/** The choice that shows the four fields. */
const OWN = "Your own limits";

/** Up to two significant figures, rounding up, so a size in $AUTONOMO is a round number that pays for the same calls. */
function roundUp(n: number): number {
  const step = 10 ** (Math.floor(Math.log10(n)) - 1);
  return Number((Math.ceil(n / step - 1e-9) * step).toPrecision(12));
}

/** The sizes in a token: the USDG ones, or the same calls paid in $AUTONOMO at today's prices, kept under the cap. */
function picksFor(token: TokenKey, prices: Prices, max: number): Pick[] {
  if (token === "usdg") return USDG_PICKS;
  const rate = prices.autonomo?.perDollar;
  if (!rate || !(rate > 0)) return [];
  return USDG_PICKS.map((p) => {
    const total = Math.min(roundUp(Number(p.total) * rate), max);
    const daily = Math.min(roundUp(Number(p.daily) * rate), total);
    const perCall = Math.min(roundUp(Number(p.perCall) * rate), daily);
    return { ...p, total: String(total), daily: String(daily), perCall: String(perCall) };
  });
}

type Open = {
  id: Hex;
  /** The hash of the key's secret; its last four characters name the key in the list. */
  keyHash: Hex;
  token: Hex;
  left: bigint;
  ends: Date;
  totalCap: bigint;
  perCallCap: bigint;
  dailyCap: bigint;
  /** The UTC day (unix time / 1 day) that daySpent counts. */
  day: bigint;
  daySpent: bigint;
};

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
      return { id, keyHash: l.args.keyHash as Hex, a };
    }),
  );
  return rows
    .filter(({ a }) => !a.closed && Number(a.expiry) > now)
    .map(({ id, keyHash, a }) => ({
      id,
      keyHash,
      token: a.token,
      left: a.totalCap - a.spent,
      ends: new Date(Number(a.expiry) * 1000),
      totalCap: a.totalCap,
      perCallCap: a.perCallCap,
      dailyCap: a.dailyCap,
      day: a.day,
      daySpent: a.daySpent,
    }));
}

const wallet = () => (globalThis as { ethereum?: Eip1193 }).ethereum;

/** The wallet and its account, on Robinhood Chain: for sending a transaction. */
async function connect(): Promise<{ provider: Eip1193; account: Hex }> {
  const eth = wallet();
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

/** A picked amount, shown with thousands separators. */
const plain = (v: string) => (Number.isFinite(Number(v)) ? Number(v).toLocaleString("en-US", { maximumFractionDigits: 4 }) : v);

function utcDate(d: Date) {
  return d.toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** How the list names a key: the end of its hash, which is on chain, so it's the same wherever it's read. */
const keyName = (keyHash: string) => `…${keyHash.slice(-4)}`;

function walletError(e: unknown) {
  const code = (e as { code?: number }).code;
  return code === 4001 ? "Rejected in your wallet." : e instanceof Error ? e.message : "That didn't work.";
}

type Phase = "idle" | "connect" | "read" | "approve" | "open" | "done";
type FieldKey = "perCall" | "daily" | "total" | "days";

/** The list's columns from md up: the header row and each key's row share them, so they line up. */
const COLUMNS = "md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1.2fr)_minmax(0,0.8fr)_minmax(0,1.2fr)_4.5rem]";

export function AgentKeys({
  contract,
  startBlock,
  mcpUrl,
  guide,
  maxTotal,
  prices,
  auditNote,
}: {
  contract: Hex;
  startBlock: string;
  mcpUrl: string;
  /** The guide's section on allowances, with the examples for each AI provider. */
  guide: string;
  maxTotal: Record<TokenKey, string>;
  prices: Prices;
  /** The audit note, under the list. */
  auditNote: ReactNode;
}) {
  const [token, setToken] = useState<TokenKey>("usdg");
  const [choice, setChoice] = useState<string>(USDG_PICKS[1].name);
  const [total, setTotal] = useState<string>(USDG_PICKS[1].total);
  const [perCall, setPerCall] = useState<string>(USDG_PICKS[1].perCall);
  const [daily, setDaily] = useState<string>(USDG_PICKS[1].daily);
  const [days, setDays] = useState<string>(USDG_PICKS[1].days);
  const [phase, setPhase] = useState<Phase>("idle");
  const [approveSkipped, setApproveSkipped] = useState(false);
  const [approveAmount, setApproveAmount] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [agentKey, setAgentKey] = useState<string | null>(null);
  const [newKeyName, setNewKeyName] = useState<string | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [keyKept, setKeyKept] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [mine, setMine] = useState<{ owner: Hex; list: Open[] } | null>(null);
  const [listBusy, setListBusy] = useState<string | null>(null);
  const [closing, setClosing] = useState<Hex | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const keyHeading = useRef<HTMLHeadingElement>(null);
  /** The developer said yes to letting an uncopied key go, so closing the dialog clears it. */
  const letGo = useRef(false);
  /** A press that started on the dimmed page behind the dialog, so a click there closes it (a drag out of a field doesn't). */
  const pressedOutside = useRef(false);
  const keysTitle = useRef<HTMLHeadingElement>(null);
  /** Connect wallet or Refresh was pressed: once the list is read, the focus they lost goes to the list's heading. */
  const refocus = useRef(false);

  const t = TOKENS[token];
  const busy = phase !== "idle" && phase !== "done";
  const picks = picksFor(token, prices, Number(maxTotal[token]));
  const own = choice === OWN;

  // What the limits are now, checked as they're typed, so a mistake shows by its field before the wallet opens.
  const totalCap = amount(total, t.decimals);
  const perCallCap = amount(perCall, t.decimals);
  const dailyCap = amount(daily, t.decimals);
  const d = Number(days);
  const daysOk = /^\d+$/.test(days.trim()) && d >= 1 && d <= 365;
  const max = parseUnits(maxTotal[token], t.decimals);
  const errors: Partial<Record<FieldKey, string>> = {};
  if (perCallCap === null) errors.perCall = "Enter an amount, like 5 or 0.5.";
  else if (token === "usdg" && perCallCap < CHEAPEST_USDG) errors.perCall = "At least 0.01 USDG: no call costs less.";
  if (dailyCap === null) errors.daily = "Enter an amount, like 5 or 0.5.";
  else if (perCallCap !== null && dailyCap < perCallCap) errors.daily = "At least the cap per call.";
  if (totalCap === null) errors.total = "Enter an amount, like 5 or 0.5.";
  else if (dailyCap !== null && totalCap < dailyCap) errors.total = "At least the cap per day.";
  else if (totalCap > max) errors.total = `At most ${show(max, t.decimals)} ${t.symbol} for now.`;
  if (!daysOk) errors.days = "A whole number of days, from 1 to 365.";
  const problem = errors.total ?? errors.perCall ?? errors.daily ?? errors.days ?? null;
  const ends = daysOk ? new Date(Date.now() + d * 86_400_000) : null;
  const report = token === "usdg" ? `${Number(prices.usdg.report).toFixed(2)} USDG` : prices.autonomo ? `${plain(prices.autonomo.report)} today` : null;

  async function load(owner: Hex) {
    setListBusy("Reading your keys…");
    try {
      setMine({ owner, list: await openAllowances(contract, owner, BigInt(startBlock)) });
    } finally {
      setListBusy(null);
    }
  }

  // A wallet that already let this site see its account shows its keys right away, without a prompt; another account
  // picked in the wallet shows that account's keys.
  useEffect(() => {
    const eth = wallet();
    if (!eth) return;
    let live = true;
    const read = (owner: Hex | undefined) => {
      if (!live) return;
      if (!owner) return setMine(null);
      setListError(null);
      load(owner).catch((e) => live && setListError(walletError(e)));
    };
    eth
      .request({ method: "eth_accounts" })
      .then((a) => read((a as Hex[])[0]))
      .catch(() => {});
    const changed = (a: unknown) => read(Array.isArray(a) ? (a[0] as Hex | undefined) : undefined);
    eth.on?.("accountsChanged", changed);
    return () => {
      live = false;
      eth.removeListener?.("accountsChanged", changed);
    };
  }, [contract, startBlock]);

  // Connect wallet goes away once the keys are read, and Refresh gives way to "Reading your keys…" while they are: the
  // focus either had moves to the list's heading, rather than back to the top of the page.
  useEffect(() => {
    if (listBusy || !refocus.current) return;
    refocus.current = false;
    if (document.activeElement === document.body) keysTitle.current?.focus();
  }, [listBusy]);

  // Once the key is ready, it's shown: the dialog opens again if it was closed while the wallet was busy, and the
  // key's heading gets the focus, so it's what is read out and seen next.
  useEffect(() => {
    if (!agentKey) return;
    if (dialog.current && !dialog.current.open) {
      dialog.current.showModal();
      setDialogOpen(true);
    }
    keyHeading.current?.focus();
  }, [agentKey]);

  function openDialog() {
    if (!busy && !agentKey) setError(null);
    if (!dialog.current?.open) dialog.current?.showModal();
    setDialogOpen(true);
  }

  /** Closes the dialog, asking first if a key on it wasn't copied. */
  function tryClose() {
    if (agentKey && !keyKept) {
      if (!window.confirm("Close it? This key won't be shown again, so copy it first if you need it.")) return;
      letGo.current = true;
    }
    dialog.current?.close();
  }

  function closed() {
    setDialogOpen(false);
    // Closed by the browser without the question (it can skip it after a refused Escape): the key stays, offered again.
    if (agentKey && !keyKept && !letGo.current) return;
    letGo.current = false;
    if (agentKey) {
      setAgentKey(null);
      setNewKeyName(null);
      setOpened(null);
      setPhase("idle");
      setApproveSkipped(false);
      setApproveAmount(null);
    }
  }

  async function openOne() {
    if (busy || problem || totalCap === null || perCallCap === null || dailyCap === null) return;
    setError(null);
    setAgentKey(null);
    setApproveSkipped(false);
    setApproveAmount(null);
    try {
      const onChainMax = await reader.readContract({ address: contract, abi: ABI, functionName: "maxTotalCap", args: [t.address] });
      if (totalCap > onChainMax) throw new Error(`The most a key can hold for now is ${formatUnits(onChainMax, t.decimals)} ${t.symbol}.`);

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
      setOpened(
        `${show(totalCap, t.decimals)} ${t.symbol} in all, at most ${show(perCallCap, t.decimals)} a call and ${show(dailyCap, t.decimals)} a UTC day, until ${utcDate(new Date(Number(expiry) * 1000))} UTC.`,
      );
      setNewKeyName(keyName(keyHash));
      setKeyKept(false);
      setCopied(false);
      setAgentKey(`${account.toLowerCase()}.${secret.slice(2)}`);
      setPhase("done");
      await load(account).catch(() => {});
    } catch (e) {
      setError(walletError(e));
      setPhase("idle");
    }
  }

  async function showMine() {
    if (listBusy) return;
    setListError(null);
    try {
      const eth = wallet();
      if (!eth) throw new Error("No browser wallet found. Open this page in a browser with a wallet.");
      refocus.current = true;
      setListBusy("Connecting…");
      // Reading needs only the account: the keys are read from the chain here, so the wallet's network doesn't matter.
      const [account] = (await eth.request({ method: "eth_requestAccounts" })) as Hex[];
      if (!account) throw new Error("The wallet gave no account.");
      await load(account);
    } catch (e) {
      setListError(walletError(e));
      setListBusy(null);
    }
  }

  async function closeOne(o: Open) {
    setListError(null);
    setClosing(o.id);
    try {
      const { provider, account } = await connect();
      await send(provider, account, contract, encodeFunctionData({ abi: ABI, functionName: "close", args: [o.id] }));
      await load(account);
    } catch (e) {
      setListError(walletError(e));
    } finally {
      setClosing(null);
    }
  }

  function pick(p: Pick) {
    setChoice(p.name);
    setTotal(p.total);
    setPerCall(p.perCall);
    setDaily(p.daily);
    setDays(p.days);
  }

  /** Amounts in one token mean nothing in the other, so a switch starts from that token's middle size when it has one. */
  function chooseToken(k: TokenKey) {
    setToken(k);
    const ps = picksFor(k, prices, Number(maxTotal[k]));
    if (ps.length) pick(ps[1]);
    else setChoice(OWN);
  }

  async function copy() {
    if (!agentKey) return;
    try {
      await navigator.clipboard.writeText(agentKey);
      setCopied(true);
      setKeyKept(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // The clipboard can be blocked; the key stays on screen to select by hand.
    }
  }

  const buttonText =
    phase === "connect"
      ? "Connecting your wallet…"
      : phase === "read"
        ? "Reading your keys…"
        : phase === "approve"
          ? "Approve in your wallet…"
          : phase === "open"
            ? "Confirm in your wallet…"
            : "Create key";
  const status =
    phase === "approve" && approveAmount
      ? `1 of 2: approve ${approveAmount}, enough for this key and what your other keys have left.`
      : phase === "open"
        ? approveSkipped
          ? "Your approval already covers it, so it's one transaction: create the key."
          : "2 of 2: create the key."
        : `Two transactions in your wallet: approve ${t.symbol}, then create the key.`;
  const rowsBusy = listBusy !== null || closing !== null || busy;

  return (
    <>
      <section id="yours" aria-labelledby="keys-title" className="max-w-4xl scroll-mt-24">
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
          <div className="min-w-0">
            <h2 id="keys-title" ref={keysTitle} tabIndex={-1} className="heading text-2xl outline-none">
              Your keys
            </h2>
            <p className="mt-1 text-sm text-muted" aria-live="polite">
              {listBusy ??
                (mine ? (
                  <>
                    Wallet <span className="font-mono text-ink">{short(mine.owner)}</span>
                    <span aria-hidden className="px-2 text-faint">
                      ·
                    </span>
                    <button
                      type="button"
                      onClick={showMine}
                      disabled={rowsBusy}
                      className="cursor-pointer underline decoration-faint underline-offset-2 hover:text-ink hover:decoration-ink disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Refresh
                    </button>
                  </>
                ) : (
                  "Connect your wallet to see your open keys."
                ))}
            </p>
          </div>
          {/* Side by side, or one above the other on a narrow phone. Connect wallet is marked unavailable rather than
              disabled while the wallet answers, so a refusal leaves the focus on it. */}
          <div className="flex w-full flex-wrap gap-3 sm:w-auto">
            {!mine && (
              <button
                type="button"
                onClick={showMine}
                aria-disabled={listBusy !== null}
                className="flex h-11 flex-1 cursor-pointer items-center justify-center whitespace-nowrap rounded-md border border-line px-5 text-xs font-semibold tracking-wide text-ink uppercase hover:border-faint aria-disabled:cursor-not-allowed aria-disabled:opacity-50 sm:flex-none"
              >
                Connect wallet
              </button>
            )}
            <button
              type="button"
              aria-haspopup="dialog"
              onClick={openDialog}
              className="btn-brand flex h-11 flex-1 cursor-pointer items-center justify-center gap-2 whitespace-nowrap px-5 text-xs sm:flex-none"
            >
              {busy ? (
                "Creating key…"
              ) : (
                <>
                  <Plus /> New agent key
                </>
              )}
            </button>
          </div>
        </div>

        {agentKey && !dialogOpen && (
          <div role="status" className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-brand bg-accent-soft px-4 py-3 text-sm">
            <span>
              Your new key <span className="font-mono text-ink">{newKeyName}</span> isn&apos;t copied yet.
            </span>
            <button type="button" onClick={openDialog} className="cursor-pointer font-medium text-ink underline underline-offset-2">
              Show the key
            </button>
          </div>
        )}

        {mine && mine.list.length > 0 ? (
          <div className="mt-6 overflow-hidden rounded-xl border border-line">
            <div aria-hidden className={`hidden gap-4 border-b border-line bg-surface px-5 py-2.5 text-xs font-medium text-muted md:grid ${COLUMNS}`}>
              <span>Key</span>
              <span>Left</span>
              <span>Today</span>
              <span>Per call</span>
              <span>Ends</span>
              <span />
            </div>
            <ul className="divide-y divide-line">
              {mine.list.map((o) => (
                <KeyRow key={o.id} o={o} busy={rowsBusy} closing={closing === o.id} close={() => closeOne(o)} />
              ))}
            </ul>
          </div>
        ) : (
          // No keys to show: how a key works and a way to make the first one. The keys a wallet made before come up with
          // Connect wallet, by New agent key; while they're read, the line under "Your keys" says so.
          <div className="mt-6 rounded-xl border border-dashed border-line px-5 py-7 sm:px-7">
            <p className="font-semibold text-ink">{mine ? "No keys yet. Here's how one works" : "How a key works"}</p>
            <ol className="mt-5 grid gap-5 sm:grid-cols-3 sm:gap-6">
              <Step n={1} title="Set a limit">
                In all, per call, per day, and an end date.
              </Step>
              <Step n={2} title="Open it in your wallet">
                Two transactions: approve, then create the key.
              </Step>
              <Step n={3} title="Give it to your agent">
                It sends <code className="font-mono text-[0.9em] text-ink">Bearer &lt;key&gt;</code> to{" "}
                <span className="font-mono text-[0.9em] text-ink">{mcpUrl.replace(/^https?:\/\//, "")}</span>.
              </Step>
            </ol>
            <div className="mt-7 flex flex-wrap items-center gap-x-5 gap-y-3">
              <button
                type="button"
                aria-haspopup="dialog"
                onClick={openDialog}
                className="cursor-pointer rounded-md border border-line px-4 py-2 text-sm text-ink hover:border-faint"
              >
                Create your first key
              </button>
              {mine && <p className="text-sm text-faint">Closed and ended keys aren&apos;t listed.</p>}
            </div>
          </div>
        )}
        {listError && (
          <p role="alert" className="mt-3 text-sm text-warn">
            {listError}
          </p>
        )}

        <p className="mt-6 flex gap-2.5 text-sm leading-relaxed text-muted">
          <span aria-hidden className="mt-[7px] size-1.5 shrink-0 rounded-full bg-warn" />
          <span>{auditNote}</span>
        </p>
        <ul className="mt-10 grid gap-x-8 gap-y-3 border-t border-line pt-6 text-sm leading-relaxed text-muted sm:grid-cols-3">
          <li>
            <span className="font-medium text-ink">Your money stays in your wallet.</span> Only answered calls are paid from it, each straight to its API.
          </li>
          <li>
            <span className="font-medium text-ink">We never see a key.</span> It&apos;s made in your browser and shown once.
          </li>
          <li>
            <span className="font-medium text-ink">Close a key any time.</span> It also stops on its end date.
          </li>
        </ul>
      </section>

      {/* A modal dialog, so the browser keeps focus inside it and Escape closes it. A sheet from the bottom on phones. */}
      <dialog
        ref={dialog}
        aria-labelledby={agentKey ? "key-title" : "new-title"}
        onCancel={(e) => {
          e.preventDefault();
          tryClose();
        }}
        onClose={closed}
        onPointerDown={(e) => (pressedOutside.current = e.target === e.currentTarget)}
        onClick={(e) => {
          if (e.target === e.currentTarget && pressedOutside.current) tryClose();
        }}
        className="key-sheet fixed inset-x-0 top-auto bottom-0 m-0 max-h-[92dvh] w-full max-w-none overflow-y-auto rounded-t-xl border-t border-line bg-surface p-0 text-ink backdrop:bg-black/60 sm:inset-0 sm:m-auto sm:h-fit sm:w-[34rem] sm:max-w-[calc(100%-2rem)] sm:rounded-xl sm:border"
      >
        <div className="p-5 sm:p-6">
          {agentKey ? (
            // The key, once, and where it goes.
            <>
              <p className="flex items-center gap-2 font-mono text-[11px] tracking-wide text-accent uppercase">
                <Tick /> Key created
              </p>
              <h2 id="key-title" ref={keyHeading} tabIndex={-1} className="heading mt-3 text-2xl outline-none">
                Copy your agent key
              </h2>
              {opened && <p className="mt-2 text-sm leading-relaxed text-muted">{opened}</p>}
              <div className="mt-5 flex flex-col gap-3 rounded-lg border border-line bg-bg p-3 sm:flex-row sm:items-center">
                <code className="min-w-0 flex-1 font-mono text-[13px] leading-relaxed break-all select-all">{agentKey}</code>
                <button type="button" onClick={copy} aria-label="Copy the agent key" className="btn-brand h-11 shrink-0 cursor-pointer px-5 text-xs">
                  {copied ? "Copied" : "Copy key"}
                </button>
              </div>
              <p className="mt-3 text-sm leading-relaxed text-muted">
                <strong className="font-semibold text-ink">Shown once.</strong> We don&apos;t keep it, and your list shows it only as{" "}
                <span className="font-mono text-ink">{newKeyName}</span>. Whoever has it can spend from it, within its limits.
              </p>
              <p className="mt-4 text-sm leading-relaxed text-muted">
                Your agent sends it as the authorization for <code className="font-mono text-ink">{mcpUrl}</code>.{" "}
                <Link href={guide} className="text-ink underline decoration-faint underline-offset-2 hover:decoration-ink">
                  Set it up with Claude, OpenAI or Grok
                </Link>
              </p>
              <div className="mt-6 flex justify-end">
                <button type="button" onClick={tryClose} className="h-11 cursor-pointer rounded-md border border-line px-5 text-sm text-ink hover:border-faint">
                  Done
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="flex items-start justify-between gap-4">
                <h2 id="new-title" className="heading text-2xl">
                  New agent key
                </h2>
                <button
                  type="button"
                  onClick={tryClose}
                  aria-label="Close"
                  className="-mt-1 -mr-1 grid h-9 w-9 shrink-0 cursor-pointer place-items-center rounded-md text-muted hover:bg-bg hover:text-ink"
                >
                  <Cross />
                </button>
              </div>

              <fieldset disabled={busy} className="mt-5 flex min-w-0 flex-wrap items-center justify-between gap-3">
                <legend className="float-left text-sm text-muted">Pay in</legend>
                <div className="inline-flex rounded-md border border-line bg-bg p-0.5">
                  {(Object.keys(TOKENS) as TokenKey[]).map((k) => (
                    <label
                      key={k}
                      className="cursor-pointer rounded px-3 py-1 text-sm text-muted transition-colors hover:text-ink has-[:checked]:bg-brand has-[:checked]:font-medium has-[:checked]:text-on-brand has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent"
                    >
                      <input type="radio" name="allowance-token" value={k} checked={token === k} onChange={() => chooseToken(k)} className="sr-only" />
                      {TOKENS[k].symbol}
                    </label>
                  ))}
                </div>
              </fieldset>

              <fieldset disabled={busy} className="mt-5 min-w-0 space-y-2">
                <legend className="mb-2 text-sm text-muted">Spending limit</legend>
                {picks.map((p) => (
                  <Choice key={p.name} name={p.name} note={`${p.about} · ${p.days} days`} checked={choice === p.name} onChange={() => pick(p)}>
                    {plain(p.total)} <span className="text-muted">{t.symbol}</span>
                  </Choice>
                ))}
                <Choice name={OWN} note="Set each cap and the end date" checked={own} onChange={() => setChoice(OWN)} />
              </fieldset>

              {own && (
                <fieldset disabled={busy} className="mt-5 grid min-w-0 gap-x-4 gap-y-5 sm:grid-cols-2">
                  <legend className="sr-only">Your limits</legend>
                  <Field id="cap-all" label="In all" hint={`At most ${plain(maxTotal[token])} for now.`} error={errors.total} value={total} set={setTotal} unit={t.symbol} />
                  <Field
                    id="cap-call"
                    label="Per call"
                    hint={report ? `A Token Report is ${report}.` : "A call priced above this is refused."}
                    error={errors.perCall}
                    value={perCall}
                    set={setPerCall}
                    unit={t.symbol}
                  />
                  <Field id="cap-day" label="Per UTC day" hint="Starts again at midnight UTC." error={errors.daily} value={daily} set={setDaily} unit={t.symbol} />
                  <Field id="ends" label="Ends after" hint="From 1 to 365 days." error={errors.days} value={days} set={setDays} unit="days" mode="numeric" />
                </fieldset>
              )}

              <p className="mt-5 text-sm leading-relaxed text-muted" aria-live="polite">
                {problem || totalCap === null || perCallCap === null || dailyCap === null || !ends ? (
                  <span className="text-warn">Check the limits above.</span>
                ) : (
                  <>
                    Your agent can spend up to{" "}
                    <strong className="font-semibold text-ink">
                      {show(totalCap, t.decimals)} {t.symbol}
                    </strong>
                    , at most {show(perCallCap, t.decimals)} a call and {show(dailyCap, t.decimals)} a UTC day, until {utcDate(ends)} UTC.
                  </>
                )}
              </p>
              <p className="mt-3 flex gap-2.5 text-xs leading-relaxed text-muted">
                <span aria-hidden className="mt-[5px] size-1.5 shrink-0 rounded-full bg-warn" />
                <span>
                  <strong className="font-semibold text-ink">Audit in progress,</strong> so keep it small: one key holds at most {plain(maxTotal[token])}{" "}
                  {t.symbol} for now.
                </span>
              </p>
              {error && (
                <p role="alert" className="mt-4 text-sm text-warn">
                  {error}
                </p>
              )}

              <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-end">
                <button
                  type="button"
                  onClick={tryClose}
                  disabled={busy}
                  className="h-11 cursor-pointer rounded-md border border-line px-5 text-sm text-ink hover:border-faint disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Cancel
                </button>
                {/* Marked unavailable rather than disabled, so it keeps the focus while the wallet works: a disabled
                    button drops it, and after a rejection the keyboard would be left outside the dialog. */}
                <button
                  type="button"
                  onClick={openOne}
                  aria-disabled={busy || problem !== null}
                  className="btn-brand flex h-11 cursor-pointer items-center justify-center px-5 text-xs aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                >
                  {buttonText}
                </button>
              </div>
              <p className="mt-2.5 text-xs leading-relaxed text-faint sm:text-right">{status}</p>
            </>
          )}
        </div>
      </dialog>
    </>
  );
}

/**
 * One key: its name and token, what it has left, today's spend, its cap per call, its end date, and the button that
 * closes it. From md up the cells sit in the list's columns under the header row; below that they stack, each saying
 * what it is. The words a cell needs without the header ("left", "today") stay for screen readers on wide screens.
 */
function KeyRow({ o, busy, closing, close }: { o: Open; busy: boolean; closing: boolean; close: () => void }) {
  const tk = Object.values(TOKENS).find((x) => x.address.toLowerCase() === o.token.toLowerCase()) ?? TOKENS.usdg;
  const today = BigInt(Math.floor(Date.now() / 86_400_000));
  const spentToday = o.day === today ? o.daySpent : 0n;
  const name = keyName(o.keyHash);
  return (
    <li className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-3.5 text-sm md:gap-y-0 md:px-5 ${COLUMNS}`}>
      <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="sr-only">Key </span>
        <span className="font-mono text-ink">{name}</span>
        <span className="rounded border border-line px-1.5 font-mono text-[11px] leading-5 text-muted">{tk.symbol}</span>
      </p>
      <p className="text-muted">
        <span className="font-semibold text-ink">{show(o.left, tk.decimals)}</span> of {show(o.totalCap, tk.decimals)}
        <span className="md:sr-only"> left</span>
      </p>
      <div className="col-span-2 flex flex-wrap gap-x-2 text-xs leading-relaxed text-faint md:contents md:text-sm md:text-muted">
        <p>
          {show(spentToday, tk.decimals)} of {show(o.dailyCap, tk.decimals)}
          <span className="md:sr-only"> today</span>
        </p>
        <span aria-hidden className="md:hidden">
          ·
        </span>
        <p>
          <span className="md:sr-only">up to </span>
          {show(o.perCallCap, tk.decimals)}
          <span className="md:sr-only"> a call</span>
        </p>
        <span aria-hidden className="md:hidden">
          ·
        </span>
        <p>
          <span className="md:sr-only">ends </span>
          {utcDate(o.ends)}
        </p>
      </div>
      <button
        type="button"
        onClick={close}
        disabled={busy}
        aria-label={`Close key ${name}`}
        className="cursor-pointer justify-self-end rounded-md border border-line px-3 py-1 text-xs text-muted hover:border-warn hover:text-warn disabled:cursor-not-allowed disabled:opacity-50 max-md:col-start-2 max-md:row-span-2 max-md:row-start-1"
      >
        {closing ? "Closing…" : "Close"}
      </button>
    </li>
  );
}

/** One step of how a key works: its number beside the text on phones, above it on wider screens. */
function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="flex min-w-0 gap-3.5 sm:block">
      <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-full border border-accent font-mono text-xs text-accent">
        {n}
      </span>
      <div className="min-w-0 sm:mt-3">
        <p className="text-sm font-medium text-ink">{title}</p>
        <p className="mt-1 text-sm leading-relaxed text-muted">{children}</p>
      </div>
    </li>
  );
}

/** A size to pick, as a radio row. */
function Choice({ name, note, checked, onChange, children }: { name: string; note: string; checked: boolean; onChange: () => void; children?: ReactNode }) {
  return (
    <label className="flex cursor-pointer items-center gap-3.5 rounded-lg border border-line bg-bg px-4 py-3 transition-colors hover:border-faint has-[:checked]:border-brand has-[:checked]:bg-accent-soft">
      <input type="radio" name="allowance-size" value={name} checked={checked} onChange={onChange} className="size-4 shrink-0 cursor-pointer accent-brand" />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-ink">{name}</span>
        <span className="mt-0.5 block text-xs text-faint">{note}</span>
      </span>
      {children && <span className="font-mono text-sm whitespace-nowrap text-ink">{children}</span>}
    </label>
  );
}

function Field({
  id,
  label,
  hint,
  error,
  value,
  set,
  unit,
  mode = "decimal",
}: {
  id: string;
  label: string;
  hint: string;
  error?: string;
  value: string;
  set: (v: string) => void;
  unit: string;
  mode?: "decimal" | "numeric";
}) {
  return (
    <div className="min-w-0 text-sm">
      <label htmlFor={id} className="text-ink">
        {label}
      </label>
      <span className="relative mt-1.5 block">
        <input
          id={id}
          value={value}
          onChange={(e) => set(e.target.value)}
          inputMode={mode}
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          aria-describedby={`${id}-note`}
          className="field h-11 bg-bg pr-24 font-mono text-base aria-[invalid=true]:border-warn"
        />
        <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-faint">{unit}</span>
      </span>
      <span id={`${id}-note`} aria-live="polite" className={`mt-1.5 block text-xs leading-snug ${error ? "text-warn" : "text-faint"}`}>
        {error ?? hint}
      </span>
    </div>
  );
}

function Tick() {
  return (
    <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}

function Plus() {
  return (
    <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

function Cross() {
  return (
    <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  );
}
