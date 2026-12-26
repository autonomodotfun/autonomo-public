"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { encodeFunctionData, erc20Abi, formatUnits, keccak256, parseUnits, toHex, type Hex } from "viem";
import { onRobinhood } from "@/app/dashboard/bond-steps";
import { Bone } from "@/components/skeleton";
import { TOKEN } from "@/lib/constants";
import { disconnectMessage } from "@/lib/connect/connect-messages";
import { claudeCodeAddWithKey } from "@/lib/mcp/hosted-info";
import {
  ABI, FIRST_ABI, fundsOf, keyName, keysAndPayees, listedPayees, openAllowances, reader, send, short, show, TOKENS, USDG_PICKS, utcDate, walletError,
  type Eip1193, type Open, type Payee, type Payees, type Pick, type TokenKey,
} from "./keys";

// Agent keys: each is an agent allowance (src/lib/mcp/allowance-rules.ts), opened from the developer's own browser
// wallet. The page lists the wallet's open ones as cards, with what each has left and a way to close it. With none, it
// offers the limits to pick from; a pick opens the dialog that makes the key, and so does "New agent key" over a list.
// "Connect wallet" lists the keys of a wallet that hasn't shown this site its account yet, and "Disconnect" lets it go
// again. What the chain knows is read in keys.ts.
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
//
// On AgentKeys (`payeeRule`) a key pays the payees that were payable at one moment, and one listed later only once
// the key's owner accepts the payees again. So the dialog says which payees a new key pays, read from the contract's
// own events, and a key that doesn't pay a newer one yet says so on its row, with a button that accepts them
// (acceptPayees: one transaction, and the key stays the same). The moment goes into both transactions: it is the
// chain's time when the page read the list it shows, less a few seconds, so the wallet signs for the payees named on
// the page and no other, whenever the transaction runs. It is always a moment already past: the contract can't tell
// when a moment was signed, and one still to come would accept whatever becomes payable by then. The first version
// pays any payable payee, so there the page shows neither.

/** No call costs less than this in USDG's 6 decimals: each charge is a transaction, and its gas costs about that much. */
const CHEAPEST_USDG = 10_000n;

/** Today's price of a Token Report, in whole tokens; in $AUTONOMO with how many pay for a dollar of calls, when known. */
export type Prices = {
  usdg: { report: string };
  autonomo: { report: string; perDollar: number } | null;
};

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

/** The payees a key doesn't pay yet and would after acceptPayees: payable now, and only since after the key's moment. */
const newerPayees = (o: Open, payees: Payees | null): Payee[] =>
  o.payeesAsOf === null || !payees ? [] : payees.list.filter((p) => p.from <= payees.now && p.from > o.payeesAsOf!);

const wallet = () => (globalThis as { ethereum?: Eip1193 }).ethereum;

/** Set by Disconnect: this page then leaves the wallet alone until Connect wallet, also where a wallet can't forget a site. */
const LEFT_KEY = "autonomo-keys-disconnected";
function walletLeft(set?: boolean): boolean {
  try {
    if (set === true) localStorage.setItem(LEFT_KEY, "1");
    if (set === false) localStorage.removeItem(LEFT_KEY);
    return localStorage.getItem(LEFT_KEY) !== null;
  } catch {
    return set ?? false; // Storage is blocked: it holds until the page is left.
  }
}

/** The wallet and its account, on Robinhood Chain: for sending a transaction. */
async function connect(): Promise<{ provider: Eip1193; account: Hex }> {
  const eth = wallet();
  if (!eth) throw new Error("No browser wallet found. Open this page in a browser with a wallet.");
  const [account] = (await eth.request({ method: "eth_requestAccounts" })) as Hex[];
  if (!account) throw new Error("The wallet gave no account.");
  await onRobinhood(eth);
  return { provider: eth, account };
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

/** A picked amount, shown with thousands separators. */
const plain = (v: string) => (Number.isFinite(Number(v)) ? Number(v).toLocaleString("en-US", { maximumFractionDigits: 4 }) : v);

/** A moment to the minute, in UTC: "Dec 22, 2026, 14:05 UTC". */
function utcMinute(d: Date) {
  return `${d.toLocaleString("en-US", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" })} UTC`;
}

type Phase = "idle" | "connect" | "read" | "approve" | "open" | "done";
type FieldKey = "perCall" | "daily" | "total" | "days";

export function AgentKeys({
  contract,
  payeeRule,
  payeeNames,
  startBlock,
  mcpUrl,
  guide,
  maxTotal,
  prices,
  auditNote,
  apps,
}: {
  contract: Hex;
  /** Whether the contract is AgentKeys: a key then pays only the payees its owner accepted, when making it or since. */
  payeeRule: boolean;
  /** What the site calls the payees it knows, by lowercased address. Any other is shown by its address. */
  payeeNames: Record<string, string>;
  startBlock: string;
  mcpUrl: string;
  /** The guide's section on allowances, with the examples for each AI provider. */
  guide: string;
  maxTotal: Record<TokenKey, string>;
  prices: Prices;
  /** The audit note, under the list. */
  auditNote: ReactNode;
  /** Whether apps can be connected (src/lib/connect): then the page can disconnect them. */
  apps: boolean;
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
  const [copied, setCopied] = useState<"key" | "command" | null>(null);
  const [keyKept, setKeyKept] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  /** The connected wallet, and its open keys once they are read. */
  const [account, setAccount] = useState<Hex | null>(null);
  const [mine, setMine] = useState<{ owner: Hex; list: Open[] } | null>(null);
  const [listBusy, setListBusy] = useState<string | null>(null);
  const [closing, setClosing] = useState<Hex | null>(null);
  const [accepting, setAccepting] = useState<Hex | null>(null);
  const [payees, setPayees] = useState<Payees | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [appsNote, setAppsNote] = useState<string | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const keyHeading = useRef<HTMLHeadingElement>(null);
  /** The developer said yes to letting an uncopied key go, so closing the dialog clears it. */
  const letGo = useRef(false);
  /** A press that started on the dimmed page behind the dialog, so a click there closes it (a drag out of a field doesn't). */
  const pressedOutside = useRef(false);
  const keysTitle = useRef<HTMLHeadingElement>(null);
  /** Connect wallet or Refresh was pressed: once the list is read, the focus they lost goes to the list's heading. */
  const refocus = useRef(false);
  /** Counts the reads of the list, so a slow one for a wallet that was changed or let go since is dropped. */
  const reads = useRef(0);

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

  /** The contract's payees, read again whenever the keys are: a key's row compares itself with them. Kept if it can't be read. */
  async function loadPayees() {
    if (!payeeRule) return;
    await listedPayees(contract, BigInt(startBlock)).then(setPayees, () => {});
  }

  /** The payees as the dialog names them, read now if they weren't yet: a new key is signed for that reading's time. */
  async function payeesShown(): Promise<Payees> {
    if (payees) return payees;
    const read = await listedPayees(contract, BigInt(startBlock)).catch(() => null);
    if (!read) throw new Error("Couldn't read which APIs a key pays right now. Try again in a moment.");
    setPayees(read);
    return read;
  }

  async function load(owner: Hex) {
    const turn = ++reads.current;
    setAccount(owner);
    // Another wallet's keys never stand under this one's address.
    setMine((m) => (m?.owner === owner ? m : null));
    setListBusy("Reading your keys…");
    try {
      const read = await keysAndPayees(contract, owner, BigInt(startBlock), payeeRule);
      if (turn !== reads.current) return;
      if (read.payees) setPayees(read.payees);
      setMine({ owner, list: read.list });
    } catch (e) {
      if (turn === reads.current) throw e;
    } finally {
      if (turn === reads.current) setListBusy(null);
    }
  }

  /** Puts the page back to how it is without a wallet. */
  function forget() {
    reads.current++;
    setAccount(null);
    setMine(null);
    setListBusy(null);
    setListError(null);
    setAppsNote(null);
  }

  /** Disconnect: the page lets the wallet go, and asks it to take this site off its list too. Not every wallet can. */
  async function leave() {
    walletLeft(true);
    forget();
    keysTitle.current?.focus();
    await wallet()
      ?.request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] })
      .catch(() => {});
  }

  // The payees a new key would pay are shown in the dialog before any wallet is connected.
  useEffect(() => {
    if (!payeeRule) return;
    let live = true;
    listedPayees(contract, BigInt(startBlock)).then(
      (p) => live && setPayees(p),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [contract, startBlock, payeeRule]);

  // A wallet that already let this site see its account shows its keys right away, without a prompt; another account
  // picked in the wallet shows that account's keys.
  useEffect(() => {
    const eth = wallet();
    if (!eth) return;
    let live = true;
    const read = (owner: Hex | undefined) => {
      // After Disconnect the wallet may still name its account: only Connect wallet brings it back.
      if (!live || walletLeft()) return;
      if (!owner) return forget();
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
  }, [contract, startBlock, payeeRule]);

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

  /** Opens the dialog, on a size picked on the page or on "Your own limits". While a key is being made it only shows it. */
  function openDialog(size?: Pick | typeof OWN) {
    if (!busy && !agentKey) {
      setError(null);
      if (size === OWN) setChoice(OWN);
      else if (size) {
        setToken("usdg");
        pick(size);
      }
    }
    // A new key is signed for the reading the dialog shows, so the dialog starts from a fresh one: a page left open
    // would otherwise make a key that doesn't pay an API that became payable since.
    if (!busy && !agentKey && !dialog.current?.open) void loadPayees();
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
      walletLeft(false);
      const held = await fundsOf(account, t);
      const secret = toHex(crypto.getRandomValues(new Uint8Array(32)));
      const keyHash = keccak256(secret);

      // One approval for every open allowance of this wallet in this token, plus the new one.
      setPhase("read");
      const open = (await openAllowances(contract, account, BigInt(startBlock), payeeRule)).filter((o) => o.token.toLowerCase() === t.address.toLowerCase());
      const need = open.reduce((s, o) => s + o.left, 0n) + totalCap;
      const approved = await reader.readContract({ address: t.address, abi: erc20Abi, functionName: "allowance", args: [account, contract] });
      // AgentKeys: the key pays the payees the dialog names, those payable at the time of that reading (asOf).
      const asOf = payeeRule ? (await payeesShown()).now : null;
      setPhase("approve");
      if (approved < need) {
        setApproveAmount(`${show(need, t.decimals)} ${t.symbol}`);
        await send(provider, account, t.address, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [contract, need] }));
      } else {
        setApproveSkipped(true);
      }
      setPhase("open");
      const expiry = BigInt(Math.floor(Date.now() / 1000) + d * 86_400);
      const openData =
        asOf === null
          ? encodeFunctionData({ abi: FIRST_ABI, functionName: "open", args: [keyHash, t.address, totalCap, perCallCap, dailyCap, expiry] })
          : encodeFunctionData({ abi: ABI, functionName: "open", args: [keyHash, t.address, totalCap, perCallCap, dailyCap, expiry, asOf] });
      await send(provider, account, contract, openData);
      setOpened(
        `${show(totalCap, t.decimals)} ${t.symbol} in all, at most ${show(perCallCap, t.decimals)} a call and ${show(dailyCap, t.decimals)} a UTC day, until ${utcDate(new Date(Number(expiry) * 1000))} UTC.${
          held !== null && held < totalCap ? ` Your wallet holds ${show(held, t.decimals)} ${t.symbol} now, less than that: calls stop when it runs out.` : ""
        }`,
      );
      setNewKeyName(keyName(keyHash));
      setKeyKept(false);
      setCopied(null);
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
      walletLeft(false);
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

  /** Ends every app's connection to this wallet's keys. The keys themselves stay open. One signature, no transaction. */
  async function disconnectApps() {
    setListError(null);
    setAppsNote(null);
    setDisconnecting(true);
    try {
      const eth = wallet();
      if (!eth) throw new Error("No browser wallet found. Open this page in a browser with a wallet.");
      const [owner] = (await eth.request({ method: "eth_requestAccounts" })) as Hex[];
      if (!owner) throw new Error("The wallet gave no account.");
      const issued = new Date().toISOString();
      const signature = await eth.request({ method: "personal_sign", params: [toHex(disconnectMessage({ owner, issued })), owner] });
      const res = await fetch("/oauth/disconnect", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ owner, issued, signature }) });
      const body = (await res.json().catch(() => ({}))) as { disconnected?: number; message?: string };
      if (!res.ok) throw new Error(body.message ?? "That didn't work just now. Please try again.");
      setAppsNote(body.disconnected ? `Disconnected ${body.disconnected} ${body.disconnected === 1 ? "app" : "apps"}.` : "No app was connected.");
    } catch (e) {
      setListError(walletError(e));
    } finally {
      setDisconnecting(false);
    }
  }

  /**
   * Lets a key pay the payees its row names as not paid yet (acceptPayees): its limits, its end date and the key itself
   * stay. Signed for the time of the reading that row was drawn from, so it accepts those payees and no later one.
   */
  async function acceptOne(o: Open) {
    if (!payees) return;
    const asOf = payees.now;
    setListError(null);
    setAccepting(o.id);
    try {
      const { provider, account } = await connect();
      await send(provider, account, contract, encodeFunctionData({ abi: ABI, functionName: "acceptPayees", args: [o.id, asOf] }));
      await load(account);
    } catch (e) {
      setListError(walletError(e));
    } finally {
      setAccepting(null);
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

  /** Copies the key, or the Claude Code command that has the key in it: either one keeps the key. */
  async function copy(what: "key" | "command") {
    if (!agentKey) return;
    try {
      await navigator.clipboard.writeText(what === "key" ? agentKey : claudeCodeAddWithKey(agentKey, mcpUrl));
      setCopied(what);
      setKeyKept(true);
      setTimeout(() => setCopied(null), 1500);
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
  const rowsBusy = listBusy !== null || closing !== null || accepting !== null || busy;
  /** The list was read: with keys in it, or with none. */
  const has = mine !== null && mine.list.length > 0;
  const none = mine !== null && mine.list.length === 0;
  // What a key made now would pay, and what it would only pay if made later: payees still in the day after their listing.
  const payable = payees ? payees.list.filter((p) => p.from <= payees.now) : [];
  const soon = payees ? payees.list.filter((p) => p.from > payees.now) : [];

  return (
    <>
      <header className="flex flex-wrap items-end justify-between gap-x-10 gap-y-6 pt-12 pb-10 sm:pt-16 sm:pb-12">
        <div className="min-w-0">
          <h1 className="heading page-title">Agent keys</h1>
          <p className="mt-4 max-w-xl text-lg leading-relaxed text-muted">Give your agent a key with a spending limit. It pays for its answers from your wallet.</p>
        </div>
        {account ? (
          <div className="flex items-center gap-1 rounded-lg border border-line bg-surface py-1 pr-1 pl-4 text-sm">
            <span aria-hidden className="mr-1.5 size-2 rounded-full bg-green-400" />
            <span className="sr-only">Connected wallet </span>
            <span className="font-mono text-ink">{short(account)}</span>
            <button
              type="button"
              onClick={leave}
              disabled={busy || closing !== null || accepting !== null}
              className="ml-2 h-9 cursor-pointer rounded-md px-3 text-muted hover:bg-bg hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
            >
              Disconnect
            </button>
          </div>
        ) : (
          // Marked unavailable rather than disabled while the wallet answers, so a refusal leaves the focus on it.
          <button
            type="button"
            onClick={showMine}
            aria-disabled={listBusy !== null}
            className="h-11 cursor-pointer rounded-md border border-line px-5 text-sm font-medium text-ink hover:border-faint aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          >
            {listBusy ?? "Connect wallet"}
          </button>
        )}
      </header>

      <div className="grid items-start gap-x-12 gap-y-14 lg:grid-cols-[minmax(0,1fr)_19rem]">
        {/* The holiday robot stays off this part: it would stand on the keys and their limits. */}
        <section id="yours" data-robot-off aria-labelledby="keys-title" className="min-w-0 scroll-mt-24">
          <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-6 gap-y-3">
            <h2 id="keys-title" ref={keysTitle} tabIndex={-1} className="heading text-2xl outline-none">
              {account && !none ? "Your keys" : "Make a key"}
            </h2>
            {has && (
              <div className="flex items-center gap-5">
                <button
                  type="button"
                  onClick={showMine}
                  aria-disabled={rowsBusy}
                  className="cursor-pointer text-sm text-muted underline decoration-faint underline-offset-4 hover:text-ink aria-disabled:cursor-not-allowed aria-disabled:no-underline"
                >
                  {listBusy ? "Reading…" : "Refresh"}
                </button>
                <button type="button" aria-haspopup="dialog" onClick={() => openDialog()} className="btn-brand flex h-11 cursor-pointer items-center gap-2 px-5 text-xs whitespace-nowrap">
                  {busy ? (
                    "Creating key…"
                  ) : (
                    <>
                      <Plus /> New agent key
                    </>
                  )}
                </button>
              </div>
            )}
          </div>
          {/* What changed is said once, for screen readers: the cards and the bones below show it. */}
          <p className="sr-only" role="status">
            {account ? (listBusy ?? (mine ? (none ? "No open keys in this wallet." : `${mine.list.length} open ${mine.list.length === 1 ? "key" : "keys"}.`) : "")) : ""}
          </p>

          {agentKey && !dialogOpen && (
            <div role="status" className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-brand bg-accent-soft px-4 py-3 text-sm">
              <span>
                Your new key <span className="font-mono text-ink">{newKeyName}</span> isn&apos;t copied yet.
              </span>
              <button type="button" onClick={() => openDialog()} className="cursor-pointer font-medium text-ink underline underline-offset-2">
                Show the key
              </button>
            </div>
          )}
          {listError && (
            <div role="alert" className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface px-4 py-3 text-sm text-warn">
              <span className="min-w-0">{listError}</span>
              {account && !mine && !listBusy && (
                <button type="button" onClick={showMine} className="h-9 cursor-pointer rounded-md border border-line px-4 text-ink hover:border-faint">
                  Try again
                </button>
              )}
            </div>
          )}

          {has ? (
            <ul className="mt-5 grid gap-4">
              {mine.list.map((o) => (
                <KeyCard
                  key={o.id}
                  o={o}
                  busy={rowsBusy}
                  closing={closing === o.id}
                  close={() => closeOne(o)}
                  newer={newerPayees(o, payees)}
                  names={payeeNames}
                  accepting={accepting === o.id}
                  accept={() => acceptOne(o)}
                />
              ))}
            </ul>
          ) : account && listBusy ? (
            <KeyBones />
          ) : account && !mine ? null : (
            // No keys to show: the limits to start with. A pick opens the dialog on it.
            <>
              <p className="mt-1.5 text-muted">{none ? "This wallet has no open keys. Pick a limit to make one." : "Pick a limit, or connect your wallet to see the keys you have."}</p>
              <div className="mt-6 grid gap-4 sm:grid-cols-3">
                {USDG_PICKS.map((p) => (
                  <button
                    key={p.name}
                    type="button"
                    aria-haspopup="dialog"
                    onClick={() => openDialog(p)}
                    className="group flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-line bg-surface p-5 text-left transition-colors hover:border-brand sm:block"
                  >
                    <span className="block min-w-0">
                      <span className="block text-sm text-muted">{p.name}</span>
                      <span className="heading mt-1.5 block text-4xl leading-none sm:mt-3">
                        {p.total} <span className="text-base font-medium tracking-normal text-muted">USDG</span>
                      </span>
                    </span>
                    <span className="block shrink-0 text-right text-sm leading-relaxed text-muted sm:mt-5 sm:text-left">
                      <span className="block">up to {p.perCall} a call</span>
                      <span className="block">up to {p.daily} a day</span>
                      <span className="block">lasts {p.days} days</span>
                    </span>
                    <span className="mt-5 hidden text-sm font-medium text-accent group-hover:text-ink sm:block">
                      {busy ? "Creating key…" : "Make this key"} <span aria-hidden>→</span>
                    </span>
                  </button>
                ))}
              </div>
              <button type="button" aria-haspopup="dialog" onClick={() => openDialog(OWN)} className="mt-4 cursor-pointer text-sm text-muted underline decoration-faint underline-offset-4 hover:text-ink">
                Set your own limits, or pay in {TOKENS.autonomo.symbol}
              </button>
              <ol className="mt-10 grid gap-6 border-t border-line pt-8 sm:grid-cols-3">
                <Step n={1} title="Pick a limit">
                  What it can spend in all, per call and per day.
                </Step>
                <Step n={2} title="Confirm in your wallet">
                  Twice: allow the amount, then create the key.
                </Step>
                <Step n={3} title="Give it to your agent">
                  It works on <span className="font-mono text-[0.92em] text-ink">{mcpUrl.replace(/^https?:\/\//, "")}</span>.
                </Step>
              </ol>
            </>
          )}
        </section>

        <aside className="grid gap-8 text-sm leading-relaxed text-muted sm:grid-cols-2 lg:grid-cols-1">
          {apps && (
            <div className="rounded-xl border border-line bg-surface p-5">
              <h2 className="text-base font-semibold text-ink">Using Claude, ChatGPT, Grok or Cursor?</h2>
              <p className="mt-2">You don&apos;t need a key. Add Autonomo with a button and pick a budget there.</p>
              <Link href="/connect" className="mt-4 flex h-11 items-center justify-center rounded-md border border-line font-medium text-ink hover:border-faint">
                Add to your AI app
              </Link>
              <p className="mt-4 border-t border-line pt-4" aria-live="polite">
                {appsNote ? (
                  <span className="text-ink">{appsNote} Your keys stay open.</span>
                ) : (
                  <>
                    Connected one before?{" "}
                    <button type="button" onClick={disconnectApps} disabled={disconnecting} className="cursor-pointer text-ink underline decoration-faint underline-offset-4 hover:decoration-ink">
                      {disconnecting ? "Sign in your wallet…" : "Disconnect every app"}
                    </button>{" "}
                    with one free signature.
                  </>
                )}
              </p>
            </div>
          )}
          <div>
            <h2 className="text-base font-semibold text-ink">Good to know</h2>
            <ul className="mt-3 grid gap-3">
              <li>
                <span className="font-medium text-ink">Your money stays in your wallet.</span> Only answered calls are paid from it.
              </li>
              <li>
                <span className="font-medium text-ink">We never see a key.</span> It&apos;s made in your browser and shown once.
              </li>
              <li>
                <span className="font-medium text-ink">Close a key any time.</span> It also stops on its end date.
              </li>
            </ul>
            <Link href={guide} className="mt-4 inline-block text-ink underline decoration-faint underline-offset-4 hover:decoration-ink">
              How agents use the key
            </Link>
          </div>
        </aside>
      </div>
      <p className="mt-14 max-w-3xl border-t border-line pt-6 text-sm leading-relaxed text-muted">{auditNote}</p>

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
                <button type="button" onClick={() => copy("key")} aria-label="Copy the agent key" className="btn-brand h-11 shrink-0 cursor-pointer px-5 text-xs">
                  {copied === "key" ? "Copied" : "Copy key"}
                </button>
              </div>
              <p className="mt-3 text-sm leading-relaxed text-muted">
                <strong className="font-semibold text-ink">Shown once.</strong> We don&apos;t keep it, and your list shows it only as{" "}
                <span className="font-mono text-ink">{newKeyName}</span>. Whoever has it can spend from it, within its limits.
              </p>
              <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                <p className="text-sm leading-relaxed text-muted">
                  <span className="font-medium text-ink">Using Claude Code?</span> One command, with the key already in it. Paste it in your terminal.
                </p>
                <button
                  type="button"
                  onClick={() => copy("command")}
                  aria-label="Copy the Claude Code command, with the key in it"
                  className="h-11 shrink-0 cursor-pointer rounded-md border border-line px-4 text-sm text-ink hover:border-faint"
                >
                  {copied === "command" ? "Copied" : "Copy command"}
                </button>
              </div>
              <p className="mt-4 text-sm leading-relaxed text-muted">
                Anywhere else, your agent sends it as the authorization for <code className="font-mono text-ink">{mcpUrl}</code>.{" "}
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
              {payeeRule && payees && (
                // What the key pays is fixed when it's made: the payees payable then. One listed later is paid only
                // once the developer includes it, from the key's row.
                <p id="key-pays" className="mt-3 text-sm leading-relaxed text-muted">
                  {payable.length > 0 ? (
                    <>
                      It pays <PayeeList payees={payable} names={payeeNames} />. APIs added later are paid only once you include them on this page.
                    </>
                  ) : (
                    <span className="text-warn">No API can be paid from a key right now.</span>
                  )}
                  {soon.length > 0 && (
                    <>
                      {" "}
                      Not yet: <PayeeList payees={soon} names={payeeNames} from />.
                    </>
                  )}
                </p>
              )}
              <p className="mt-3 flex gap-2.5 text-xs leading-relaxed text-muted">
                <span aria-hidden className="mt-[5px] size-1.5 shrink-0 rounded-full bg-brand" />
                <span>
                  <strong className="font-semibold text-ink">Audited by Kann Audits.</strong> Keep it small: one key holds at most {plain(maxTotal[token])}{" "}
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

/** One key: what it has left, as a figure and a bar, today's spend, its cap per call, its end date, and the button that closes it. */
function KeyCard({
  o,
  busy,
  closing,
  close,
  newer,
  names,
  accepting,
  accept,
}: {
  o: Open;
  busy: boolean;
  closing: boolean;
  close: () => void;
  /** Payees listed since the key was made, which it doesn't pay yet. */
  newer: Payee[];
  names: Record<string, string>;
  accepting: boolean;
  accept: () => void;
}) {
  const tk = Object.values(TOKENS).find((x) => x.address.toLowerCase() === o.token.toLowerCase()) ?? TOKENS.usdg;
  const today = BigInt(Math.floor(Date.now() / 86_400_000));
  const spentToday = o.day === today ? o.daySpent : 0n;
  const name = keyName(o.keyHash);
  const part = o.totalCap > 0n ? Number((o.left * 1000n) / o.totalCap) / 10 : 0;
  return (
    <li className="rounded-xl border border-line bg-surface p-5 sm:p-6">
      <div className="flex items-center justify-between gap-4">
        <h3 className="text-sm text-muted">
          Key <span className="font-mono text-ink">{name}</span>
        </h3>
        <button
          type="button"
          onClick={close}
          disabled={busy}
          aria-label={`Close key ${name}`}
          className="-my-2 -mr-3 h-9 cursor-pointer rounded-md px-3 text-sm text-muted hover:bg-bg hover:text-warn disabled:cursor-not-allowed disabled:opacity-50"
        >
          {closing ? "Closing…" : "Close key"}
        </button>
      </div>
      <p className="mt-5 flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="heading text-4xl leading-none">{show(o.left, tk.decimals)}</span>
        <span className="text-muted">
          of {show(o.totalCap, tk.decimals)} {tk.symbol} left
        </span>
      </p>
      <div aria-hidden className="mt-4 h-1.5 overflow-hidden rounded-full bg-line">
        <div className="h-full rounded-full bg-brand" style={{ width: `${part}%` }} />
      </div>
      <dl className="mt-5 grid grid-cols-3 gap-4 text-sm">
        <Fact label="Spent today">
          {show(spentToday, tk.decimals)} <span className="text-muted">of {show(o.dailyCap, tk.decimals)}</span>
        </Fact>
        <Fact label="Per call">
          <span className="text-muted">up to</span> {show(o.perCallCap, tk.decimals)}
        </Fact>
        <Fact label="Ends">{utcDate(o.ends)}</Fact>
      </dl>
      {newer.length > 0 && (
        // What was listed since the key was made, and the button that lets the key pay it. Nothing else about it changes.
        <div className="mt-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-t border-line pt-4 text-sm leading-relaxed text-muted">
          <p className="min-w-0">
            <span className="font-medium text-ink">Doesn&apos;t pay yet:</span> <PayeeList payees={newer} names={names} />, added after this key was made.
          </p>
          <button
            type="button"
            onClick={accept}
            disabled={busy}
            aria-label={`Include newer APIs in key ${name}`}
            className="h-9 cursor-pointer rounded-md border border-line px-3 font-medium whitespace-nowrap text-ink hover:border-faint disabled:cursor-not-allowed disabled:opacity-50"
          >
            {accepting ? "Confirm in your wallet…" : "Include newer APIs"}
          </button>
        </div>
      )}
    </li>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-faint">{label}</dt>
      <dd className="mt-1 text-ink">{children}</dd>
    </div>
  );
}

/** A key's card while the keys are read, so the page never says "no keys" before it knows. */
function KeyBones() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 5_000);
    return () => clearTimeout(timer);
  }, []);
  return (
    <>
      <div aria-hidden className="mt-5 rounded-xl border border-line bg-surface p-5 sm:p-6">
        <Bone className="h-4 w-24" />
        <Bone className="mt-5 h-9 w-52 max-w-full" />
        <Bone className="mt-4 h-1.5 w-full" />
        <div className="mt-5 grid grid-cols-3 gap-4">
          {[0, 1, 2].map((n) => (
            <Bone key={n} className="h-9 w-4/5" />
          ))}
        </div>
      </div>
      <p role="status" className="mt-3 text-sm text-muted">
        {slow ? `${TOKEN.chainName} is slow to answer right now. Still reading your keys…` : "Reading your keys…"}
      </p>
    </>
  );
}

/** Payees in a sentence: by the site's name for them, or by address with a link to the explorer. With `from`, each with when it can first be paid. */
function PayeeList({ payees, names, from = false }: { payees: Payee[]; names: Record<string, string>; from?: boolean }) {
  return (
    <>
      {payees.map((p, i) => {
        const name = names[p.address.toLowerCase()];
        return (
          <span key={p.address}>
            {i > 0 && (i === payees.length - 1 ? " and " : ", ")}
            {name ? (
              <span className="text-ink">{name}</span>
            ) : (
              <a
                href={`${TOKEN.explorer}/address/${p.address}`}
                title={p.address}
                className="font-mono text-ink underline decoration-faint underline-offset-2 hover:decoration-ink"
              >
                {short(p.address)}
              </a>
            )}
            {from && ` (from ${utcMinute(new Date(Number(p.from) * 1000))})`}
          </span>
        );
      })}
    </>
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
