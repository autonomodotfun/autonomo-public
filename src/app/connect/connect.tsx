"use client";

import { useEffect, useState } from "react";
import { useConnectWallet, usePrivy, useWallets } from "@privy-io/react-auth";
import { encodeFunctionData, erc20Abi, keccak256, toHex, type Hex } from "viem";
import { onRobinhood } from "@/app/dashboard/bond-steps";
import {
  ABI, dailyLimited, FIRST_ABI, fundsOf, keyName, listedPayees, openAllowances, reader, send, short, show, TOKENS, utcDate, walletError,
  type Eip1193, type Open, type Payees, type TokenKey,
} from "@/app/mcp/allowance/keys";
import { checkLimits, DailyField, Field, MAX_TOTAL, picksFor, type Prices } from "@/app/mcp/allowance/limits";
import { approveMessage, disconnectMessage, freeMessage, type App } from "@/lib/connect/connect-messages";
import { ALLOWANCE_AUDIT_REPORT, TOKEN } from "@/lib/constants";

// The page's working part. A new budget is an agent key made exactly as on /mcp/allowance: a random secret made here,
// an approval for the token, and `open` on the contract. The secret proves to the server that this browser made the key,
// once, and is then dropped: the app gets tokens, never the key. A key the wallet already has is used with a signature
// instead, so connecting a second app, or the same one again, sends no transaction.
//
// A wallet with free holder calls connects those with one signature: no budget, no key, nothing on chain. With a budget
// as well, the free calls come first and the budget pays for what is past them.

export type ConnectProps = {
  app: App;
  request: Record<string, string>;
  challenge: string;
  contract: Hex;
  payeeRule: boolean;
  startBlock: string;
  officialPayees: string[];
  cancelUrl: string;
  /** With `autonomo`, a new budget can be in $AUTONOMO too. */
  prices: Prices;
  /** Free holder calls are on. */
  free: boolean;
};
/** What /api/v1/quota says of a wallet, or null when it couldn't be read: then the page only offers a budget. */
type Free = { calls: number; left: number; needs: { minTokens: number; calls: number } } | null;
type Wallet = { address: Hex; provider: () => Promise<Eip1193> };
type Made = { owner: Hex; keyHash: Hex; secret: Hex };

type Link = { wallets: Wallet[]; ready: boolean; connect: () => Promise<void>; leave: (w: Wallet) => Promise<void> };

/** Asks the wallet to take this site off its list. Not every wallet can, so the page lets it go by itself as well. */
const forgetSite = async (w: Wallet) => {
  await (await w.provider()).request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] });
};

/**
 * With Privy: any wallet of the user's own, on a phone too. Not the wallet Privy makes for someone who signs in with an
 * email: the site has no way yet to take money out of one, so nobody should be led to put a budget in it.
 */
function usePrivyLink(): Link {
  const { ready } = usePrivy();
  const { wallets } = useWallets();
  // The wallets disconnected on this page: some stay in Privy's list, so they are left out here until connected again.
  const [gone, setGone] = useState<string[]>([]);
  const { connectWallet } = useConnectWallet({ onSuccess: ({ wallet }) => setGone((g) => g.filter((a) => a !== wallet.address)) });
  return {
    ready,
    connect: async () => connectWallet(),
    leave: async (w) => {
      setGone((g) => [...g, w.address]);
      await forgetSite(w).catch(() => {});
      wallets.find((x) => x.address === w.address)?.disconnect();
    },
    wallets: wallets
      .filter((w) => !w.walletClientType.startsWith("privy") && !gone.includes(w.address))
      .map((w) => ({ address: w.address as Hex, provider: async () => (await w.getEthereumProvider()) as Eip1193 })),
  };
}

/** Without Privy: the wallet inside this browser. */
function useBrowserLink(): Link {
  const [wallets, setWallets] = useState<Wallet[]>([]);
  async function connect() {
    const eth = (globalThis as { ethereum?: Eip1193 }).ethereum;
    if (!eth) throw new Error("No wallet found in this browser. On a phone, open this page in your wallet app's own browser.");
    const [account] = (await eth.request({ method: "eth_requestAccounts" })) as Hex[];
    if (!account) throw new Error("The wallet gave no account.");
    setWallets([{ address: account, provider: async () => eth }]);
  }
  async function leave(w: Wallet) {
    setWallets([]);
    await forgetSite(w).catch(() => {});
  }
  return { wallets, ready: true, connect, leave };
}

export const ConnectPrivy = (props: ConnectProps) => <Connect {...props} {...usePrivyLink()} />;
export const ConnectBrowser = (props: ConnectProps) => <Connect {...props} {...useBrowserLink()} />;

export type AppsProps = Pick<ConnectProps, "contract" | "payeeRule" | "startBlock" | "free">;
export const AppsPrivy = (props: AppsProps) => <Apps {...props} {...usePrivyLink()} />;
export const AppsBrowser = (props: AppsProps) => <Apps {...props} {...useBrowserLink()} />;

const TOKEN_KEYS = Object.keys(TOKENS) as TokenKey[];

/** The choice of the free calls alone. */
const FREE = "Holder calls";

/** The choice where the user types the budget. */
const OWN = "Your own";

/** The cap per answer that goes with a typed budget until the user types one too, as in the sizes to pick. `perDollar`: 1 for USDG. */
function fitting(total: string, perDollar: number): string {
  const t = Number(total);
  const floor = (n: number) => String(perDollar === 1 ? Math.max(0.01, Math.floor(n * 100) / 100) : Math.max(1, Math.floor(n)));
  if (!(t > 0)) return floor(perDollar / 2);
  return floor(Math.min(t, t >= 100 * perDollar ? perDollar : perDollar / 2));
}

async function freeOf(owner: Hex): Promise<Free> {
  const res = await fetch(`/api/v1/quota/${owner}`, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
  const { data } = (await res.json()) as { data?: { calls: number; left: number; tiers: { minTokens: number; calls: number }[]; starter?: { minTokens: number; calls: number } } };
  if (!res.ok || !data) return null;
  const last = data.tiers[data.tiers.length - 1];
  return { calls: data.calls, left: data.left, needs: data.starter && data.starter.minTokens < last.minTokens ? data.starter : last };
}

function Connect({ app, request, challenge, contract, payeeRule, startBlock, officialPayees, cancelUrl, prices, free: freeOn, wallets, ready, connect, leave }: ConnectProps & Link) {
  const [address, setAddress] = useState<Hex | null>(null);
  const [keys, setKeys] = useState<{ owner: Hex; list: Open[] } | null>(null);
  const [payees, setPayees] = useState<Payees | null>(null);
  const [picked, setChoice] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [looks, setLooks] = useState(0);
  const [held, setHeld] = useState<{ owner: Hex; token: TokenKey; amount: bigint } | null>(null);
  const [freeRead, setFreeRead] = useState<{ owner: Hex; free: Free } | null>(null);
  // The token a new budget pays in, and whether a holder asked to see the budgets.
  const [tokenKey, setTokenKey] = useState<TokenKey>("usdg");
  const [more, setMore] = useState(false);
  // A typed budget. The cap per answer follows it until it is typed too. No daily limit until one is typed.
  const [total, setTotal] = useState("10");
  const [perCall, setPerCall] = useState<string | null>(null);
  const [daily, setDaily] = useState("");
  const [days, setDays] = useState("30");
  // A budget opened on chain whose approval didn't reach the server yet: trying again must not open a second one.
  const [made, setMade] = useState<Made | null>(null);

  const wallet = wallets.find((w) => w.address === address) ?? wallets[0] ?? null;
  const owner = wallet?.address ?? null;
  const mine = keys && owner && keys.owner === owner ? keys.list : null;
  const pays = TOKENS[tokenKey];
  // Its longer name leaves no room for the amount on a phone: there "Pay in" and the line under the first field say it.
  const unit = tokenKey === "usdg" ? pays.symbol : "";
  const perDollar = tokenKey === "usdg" ? 1 : (prices.autonomo?.perDollar ?? 1);
  /** The most a budget can hold, as shown. */
  const most = Number(MAX_TOTAL[tokenKey]).toLocaleString("en-US");
  const picks = picksFor(tokenKey, prices, Number(MAX_TOTAL[tokenKey]));
  const free = freeRead && owner && freeRead.owner === owner ? freeRead.free : null;
  const hasFree = freeOn && free !== null && free.calls > 0;
  // Until the user picks: their free calls when some are left today, or a key they already have, since either only takes a
  // signature, or else the smallest budget.
  const known = picked === OWN || (picked === FREE && hasFree) || picks.some((p) => p.name === picked) || mine?.some((o) => o.id === picked);
  const choice = (known && picked) || (hasFree && free.left > 0 && FREE) || mine?.[0]?.id || picks[0].name;
  const isFree = choice === FREE;
  const busy = status !== null || leaving;
  const existing = mine?.find((o) => o.id === choice);
  const limits = choice === OWN ? { total, days, perCall: perCall ?? fitting(total, perDollar), daily } : { ...(picks.find((p) => p.name === choice) ?? picks[0]), daily: "" };
  const checked = checkLimits(limits, tokenKey, MAX_TOTAL[tokenKey], "answer");
  const problem = existing || isFree ? null : checked.problem;
  // The free calls, or a key the wallet already has, become the choice once they're read, so nothing is allowed on the old
  // one until then. A holder doesn't wait for the keys.
  const reading = wallet !== null && !known && ((freeOn && freeRead?.owner !== owner) || (mine === null && !hasFree));

  useEffect(() => {
    if (payeeRule) listedPayees(contract, BigInt(startBlock)).then(setPayees, () => {});
  }, [contract, payeeRule, startBlock]);

  useEffect(() => {
    if (!owner) return;
    let live = true;
    // The wallet's open budgets with something left. If they can't be read, a new one can still be made.
    openAllowances(contract, owner, BigInt(startBlock), payeeRule).then(
      (list) => live && setKeys({ owner, list: list.filter((o) => o.left > 0n) }),
      () => live && setKeys({ owner, list: [] }),
    );
    return () => void (live = false);
  }, [owner, contract, startBlock, payeeRule, looks]);

  // The wallet's free calls today. When they can't be read, the page offers a budget, as without them.
  useEffect(() => {
    if (!owner || !freeOn) return;
    let live = true;
    freeOf(owner).then(
      (f) => live && setFreeRead({ owner, free: f }),
      () => live && setFreeRead({ owner, free: null }),
    );
    return () => void (live = false);
  }, [owner, freeOn]);

  // What the wallet holds, to pick a budget by, read again when the user comes back to the page: they may have just added
  // some. If it can't be read, the page says nothing of it.
  useEffect(() => {
    if (!owner) return;
    let live = true;
    const read = () =>
      reader.readContract({ address: TOKENS[tokenKey].address, abi: erc20Abi, functionName: "balanceOf", args: [owner] }).then(
        (v) => live && setHeld({ owner, token: tokenKey, amount: v }),
        () => {},
      );
    void read();
    window.addEventListener("focus", read);
    return () => {
      live = false;
      window.removeEventListener("focus", read);
    };
  }, [owner, looks, tokenKey]);

  async function link() {
    setError(null);
    try {
      await connect();
    } catch (e) {
      setError(walletError(e));
    }
  }

  /** Opens a new budget: the same steps, amounts and checks as "New agent key" (allowance.tsx). */
  async function open(provider: Eip1193, account: Hex): Promise<Made> {
    const { totalCap, perCallCap, dailyCap, days: lasts } = checked;
    if (totalCap === null || perCallCap === null || dailyCap === null || lasts === null) throw new Error("Check your budget first.");
    setStatus("Checking your wallet…");
    const most = await reader.readContract({ address: contract, abi: ABI, functionName: "maxTotalCap", args: [pays.address] });
    if (totalCap > most) throw new Error(`The most a budget can hold for now is ${show(most, pays.decimals)} ${pays.symbol}.`);
    await onRobinhood(provider);
    await fundsOf(account, pays);
    const others = await openAllowances(contract, account, BigInt(startBlock), payeeRule);
    const need = others.filter((o) => o.token.toLowerCase() === pays.address.toLowerCase()).reduce((s, o) => s + o.left, 0n) + totalCap;
    const approved = await reader.readContract({ address: pays.address, abi: erc20Abi, functionName: "allowance", args: [account, contract] });
    const asOf = payeeRule ? (payees ?? (await listedPayees(contract, BigInt(startBlock)))).now : null;
    if (approved < need) {
      setStatus(`1 of 2: allow up to ${show(need, pays.decimals)} ${pays.symbol} in your wallet…`);
      await send(provider, account, pays.address, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [contract, need] }));
    }
    const secret = toHex(crypto.getRandomValues(new Uint8Array(32)));
    const keyHash = keccak256(secret);
    const expiry = BigInt(Math.floor(Date.now() / 1000) + lasts * 86_400);
    setStatus(approved < need ? "2 of 2: confirm your budget in your wallet…" : "Confirm your budget in your wallet…");
    await send(
      provider,
      account,
      contract,
      asOf === null
        ? encodeFunctionData({ abi: FIRST_ABI, functionName: "open", args: [keyHash, pays.address, totalCap, perCallCap, dailyCap, expiry] })
        : encodeFunctionData({ abi: ABI, functionName: "open", args: [keyHash, pays.address, totalCap, perCallCap, dailyCap, expiry, asOf] }),
    );
    return { owner: account, keyHash, secret };
  }

  /** Tells the server, which answers with the address to go back to. The chain can take a moment to show a new budget. */
  async function approve(proof: Record<string, string | boolean>) {
    setStatus(`Connecting ${app.local ? "the app" : app.name}…`);
    for (let i = 0; ; i++) {
      const res = await fetch("/oauth/approve", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ request, ...proof }) });
      const body = (await res.json().catch(() => ({}))) as { redirect?: string; message?: string };
      if (res.ok && body.redirect) {
        setLeaving(true);
        window.location.assign(body.redirect);
        return;
      }
      if (i >= 4 || (res.status !== 409 && res.status !== 503)) throw new Error(body.message ?? "That didn't work just now. Please try again.");
      await new Promise((r) => setTimeout(r, 2_000));
    }
  }

  async function allow() {
    if (!wallet || busy || reading || problem) return;
    setError(null);
    try {
      const provider = await wallet.provider();
      if (isFree) {
        setStatus("Sign in your wallet. It's free…");
        const issued = new Date().toISOString();
        const message = freeMessage({ app, owner: wallet.address, challenge, issued });
        const signature = (await provider.request({ method: "personal_sign", params: [toHex(message), wallet.address] })) as string;
        await approve({ free: true, owner: wallet.address, issued, signature });
      } else if (made && made.owner === wallet.address) await approve({ ...made });
      else if (existing) {
        setStatus("Sign in your wallet. It's free…");
        const issued = new Date().toISOString();
        const message = approveMessage({ app, owner: wallet.address, keyHash: existing.keyHash, challenge, issued });
        const signature = (await provider.request({ method: "personal_sign", params: [toHex(message), wallet.address] })) as string;
        await approve({ owner: wallet.address, keyHash: existing.keyHash, issued, signature });
      } else {
        const now = await open(provider, wallet.address);
        setMade(now);
        await approve({ ...now });
      }
    } catch (e) {
      setError(walletError(e));
      // A budget may have opened although this page didn't see it in time: then it is in the list, to be used as it is.
      setLooks((n) => n + 1);
    } finally {
      setStatus(null);
    }
  }

  const who = app.local ? "An app on this computer" : app.name;
  const listed = payees?.list.filter((p) => p.from <= payees.now) ?? [];
  const outside = listed.filter((p) => !officialPayees.includes(p.address.toLowerCase()));
  const opened = made !== null && made.owner === owner;
  const balance = held && held.owner === owner && held.token === tokenKey ? held.amount : null;
  /** The budgets show at once, except to a holder, whose free calls are enough until they ask for more. */
  const budgets = !hasFree || more || !isFree;
  function payIn(k: TokenKey) {
    setTokenKey(k);
    // What was typed was in the other token.
    setTotal(picksFor(k, prices, Number(MAX_TOTAL[k]))[1]?.total ?? "10");
    setPerCall(null);
    setDaily("");
  }
  const token = (o: Open) => Object.values(TOKENS).find((x) => x.address.toLowerCase() === o.token.toLowerCase())!;

  return (
    <div className="grid overflow-hidden rounded-xl border border-line bg-surface lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:grid-rows-[1fr_auto]">
      <div className="px-5 pt-7 pb-2 sm:px-8 sm:pt-9 lg:pb-8">
        <h1 className="heading text-3xl sm:text-4xl">{who} wants to use Autonomo</h1>
        <p className="mt-4 leading-relaxed text-muted">
          {app.local ? "It is waiting at " : "You go back to "}
          <span className="font-mono text-ink">{app.host}</span>. Continue only if you just pressed Connect there yourself.
        </p>
        <ul className="mt-7 space-y-4 leading-relaxed text-muted">
          <Rule ok>
            <span className="font-medium text-ink">It can</span>{" "}
            {isFree ? "get data from Autonomo's APIs with your holder calls." : "buy data from Autonomo's APIs, a few cents an answer, within your budget."}
          </Rule>
          <Rule>
            <span className="font-medium text-ink">It can&apos;t</span>{" "}
            {isFree ? "spend, send, swap or withdraw anything. No money is connected." : "send, swap or withdraw anything. Your money stays in your wallet until an answer arrives."}
          </Rule>
        </ul>
      </div>

      <div className="border-line px-5 pt-7 pb-7 sm:px-8 sm:pb-9 lg:row-span-2 lg:border-l lg:pt-9">
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <h2 className="heading text-2xl">{isFree ? "Your holder calls" : "Your budget"}</h2>
          {wallet && <WalletChip wallet={wallet} wallets={wallets} busy={busy} choose={(a) => (setAddress(a), setChoice(null), setMore(false))} leave={() => (setChoice(null), setMore(false), setError(null), void leave(wallet))} />}
        </div>

        <fieldset disabled={busy || opened} className="mt-5 min-w-0">
          <legend className="sr-only">{hasFree ? "Your holder calls or your budget" : "Your budget"}</legend>
          {hasFree && (
            <>
              <label className={`${TILE} flex items-center justify-between gap-4 px-4 py-4`}>
                <input type="radio" name="budget" checked={isFree} onChange={() => setChoice(FREE)} className="sr-only" />
                <span className="min-w-0">
                  <span className="block font-medium text-ink">Calls for holding {TOKEN.symbol}</span>
                  <span className="mt-0.5 block text-sm text-muted">No budget needed: the project pays for them. New ones at midnight UTC.</span>
                </span>
                <span className="shrink-0 text-right">
                  <span className="heading block text-3xl leading-none text-ink">{free.calls}</span>
                  <span className="mt-1 block text-xs text-muted">a day</span>
                </span>
              </label>
              {budgets ? (
                <p className="mt-6 mb-2 text-sm text-muted">Or add a budget. Your holder calls still come first, and it pays for the rest.</p>
              ) : (
                <button type="button" onClick={() => setMore(true)} className="mt-2 min-h-11 cursor-pointer text-sm text-muted underline decoration-faint underline-offset-4 hover:text-ink">
                  Add a budget for more calls
                </button>
              )}
            </>
          )}
          {budgets && mine && mine.length > 0 && (
            <>
              <div className="grid gap-2">
                {mine.map((o) => (
                  <label key={o.id} className={`${TILE} flex items-center justify-between gap-4 px-4 py-3`}>
                    <input type="radio" name="budget" checked={choice === o.id} onChange={() => setChoice(o.id)} className="sr-only" />
                    <span className="min-w-0">
                      <span className="block font-medium text-ink">Use your key {keyName(o.keyHash)}</span>
                      <span className="mt-0.5 block text-sm text-muted">
                        Up to {show(o.perCallCap, token(o).decimals)} an answer{dailyLimited(o) ? ` and ${show(o.dailyCap, token(o).decimals)} a day` : ", no daily limit"}, until {utcDate(o.ends)}
                      </span>
                    </span>
                    <span className="shrink-0 text-right text-ink">
                      {show(o.left, token(o).decimals)} {token(o).symbol} <span className="text-muted">left</span>
                    </span>
                  </label>
                ))}
              </div>
              <p className="mt-5 mb-2 text-sm text-muted">Or make a new one</p>
            </>
          )}
          {budgets && (
            <>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {picks.map((p) => (
                  <Size key={p.name} on={choice === p.name} set={() => setChoice(p.name)} name={p.name} figure={figure(p.total)} unit={unit} note={`${p.days} days`} />
                ))}
                <Size on={choice === OWN} set={() => setChoice(OWN)} name={OWN} figure="Any" note={`up to ${most}`} />
              </div>
              {prices.autonomo && !existing && (
                <div className="mt-2 flex flex-wrap items-center text-sm text-muted">
                  Pay in
                  {TOKEN_KEYS.map((k) => (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={tokenKey === k}
                      onClick={() => payIn(k)}
                      className="min-h-11 cursor-pointer px-2 underline-offset-4 hover:text-ink aria-pressed:text-ink aria-pressed:underline aria-pressed:decoration-brand aria-pressed:decoration-2"
                    >
                      {TOKENS[k].symbol}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}

          {isFree ? null : choice === OWN ? (
            <div className="mt-5 grid grid-cols-2 gap-x-3 gap-y-5 sm:gap-x-4">
              <Field id="budget-all" label="In all" hint={`At most ${most}${unit ? "" : ` ${pays.symbol}`}.`} error={checked.errors.total} value={total} set={setTotal} unit={unit} />
              <Field id="budget-days" label="Lasts" hint="From 1 to 365 days." error={checked.errors.days} value={days} set={setDays} unit="days" mode="numeric" />
              <Field id="budget-answer" label="Per answer" hint="It can't buy an answer that costs more." error={checked.errors.perCall} value={limits.perCall} set={setPerCall} unit={unit} />
              <DailyField id="budget-day" label="Per day" error={checked.errors.daily} value={limits.daily} set={setDaily} unit={unit} />
            </div>
          ) : (
            !existing && (
              <dl className="mt-5 grid grid-cols-3 gap-4 text-sm">
                <Fact name="Per answer">up to {figure(limits.perCall)}</Fact>
                <Fact name="Per day">no limit</Fact>
                <Fact name="Ends">after {limits.days} days</Fact>
              </dl>
            )
          )}
        </fieldset>

        <div className="mt-6 space-y-2 border-t border-line pt-5 text-sm leading-relaxed text-muted">
          {isFree && free && (
            <p>
              <span className="text-ink">{free.left} left today.</span> Most answers count as one, a Token Report as 5{free.calls < 5 && ": you get one of those every 7 days"}.
            </p>
          )}
          {freeOn && free && !hasFree && (
            <p>
              Holder calls: hold {free.needs.minTokens.toLocaleString("en-US")} {TOKEN.symbol} for a whole day (UTC) and get {free.needs.calls} every day from the next.
            </p>
          )}
          {freeOn && !wallet && <p>Hold {TOKEN.symbol}? Connect your wallet to see your holder calls: one signature, no budget.</p>}
          {!isFree && balance !== null && !(existing && token(existing) !== pays) && (
            <p>
              Your wallet holds{" "}
              <span className="text-ink">
                {show(balance, pays.decimals, 2)} {pays.symbol}
              </span>
              {balance === 0n
                ? `. Add some on ${TOKEN.chainName} first.`
                : balance < (existing ? existing.left : (checked.totalCap ?? 0n))
                  ? ", less than this budget. Answers stop when it runs out."
                  : "."}
            </p>
          )}
          {!isFree && !existing && !opened && checked.totalCap !== null && !problem && (
            <p>
              {!checked.limited && `With no daily limit, all ${show(checked.totalCap, pays.decimals)} ${pays.symbol} can be spent in one day. `}
              These limits can&apos;t be changed later, but you can close the budget at any time.
            </p>
          )}
          <p>{existing || opened || isFree ? "Your wallet asks for one free signature. Nothing is sent." : `Your wallet asks twice, and needs a little ETH on ${TOKEN.chainName} for the network fee.`}</p>
          {!isFree && outside.length > 0 && (
            <p>
              Besides Autonomo&apos;s own APIs, it can pay: <span className="font-mono text-ink">{outside.map((p) => short(p.address)).join(", ")}</span>.
            </p>
          )}
        </div>

        <div className="mt-6 flex flex-col gap-3 sm:flex-row">
          {!wallet ? (
            <button type="button" onClick={link} disabled={!ready} className="btn-brand h-12 cursor-pointer text-sm sm:flex-1">
              {ready ? "Connect your wallet" : "Loading…"}
            </button>
          ) : (
            <button
              type="button"
              onClick={allow}
              disabled={busy}
              aria-disabled={reading || problem !== null}
              aria-busy={busy}
              className="btn-brand h-12 cursor-pointer text-sm sm:flex-1 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
            >
              {leaving ? "Going back…" : busy ? "Working…" : reading ? "Reading your wallet…" : opened ? "Try again" : `Allow ${app.local ? "this app" : app.name}`}
            </button>
          )}
          {!busy && (
            <a href={cancelUrl} className="flex h-12 items-center justify-center rounded-md border border-line px-6 text-sm text-ink hover:border-faint">
              Cancel
            </a>
          )}
        </div>
        <p className="mt-3 text-sm text-ink empty:hidden" aria-live="polite">
          {leaving ? `Connected. If nothing happens, go back to ${app.local || !app.host.includes(".") ? "your app" : app.name} yourself.` : status}
        </p>
        {error && (
          <p role="alert" className="mt-3 text-sm leading-relaxed text-warn">
            {error}
          </p>
        )}
      </div>

      <p className="border-t border-line px-5 py-6 text-xs leading-relaxed text-faint sm:px-8 lg:border-t-0 lg:pb-9">
        Budgets run on a contract{" "}
        <a href={ALLOWANCE_AUDIT_REPORT} target="_blank" rel="noreferrer" className="underline underline-offset-2">
          audited by Kann Audits
        </a>
        . Stop at any time on{" "}
        <a href="/connect/apps" target="_blank" rel="noreferrer" className="underline underline-offset-2">
          Connected apps
        </a>
        : disconnect them all, or close a budget for good.
      </p>
    </div>
  );
}

/** Where a budget is stopped, with the same wallets as the page that opens one. */
function Apps({ contract, payeeRule, startBlock, free, wallets, ready, connect, leave }: AppsProps & Link) {
  const [address, setAddress] = useState<Hex | null>(null);
  const [keys, setKeys] = useState<{ owner: Hex; list: Open[] } | null>(null);
  const [looks, setLooks] = useState(0);
  const [status, setStatus] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const wallet = wallets.find((w) => w.address === address) ?? wallets[0] ?? null;
  const owner = wallet?.address ?? null;
  const mine = keys && owner && keys.owner === owner ? keys.list : null;
  const busy = status !== null;

  useEffect(() => {
    if (!owner) return;
    let live = true;
    openAllowances(contract, owner, BigInt(startBlock), payeeRule).then(
      (list) => live && setKeys({ owner, list }),
      () => live && setError("Your budgets couldn't be read just now. Disconnecting works without them."),
    );
    return () => void (live = false);
  }, [owner, contract, startBlock, payeeRule, looks]);

  async function run(first: string, work: () => Promise<string>) {
    setError(null);
    setNote(null);
    setStatus(first);
    try {
      setNote(await work());
    } catch (e) {
      setError(walletError(e));
    } finally {
      setStatus(null);
    }
  }

  const disconnect = (w: Wallet) =>
    run("Sign in your wallet. It's free…", async () => {
      const issued = new Date().toISOString();
      const signature = await (await w.provider()).request({ method: "personal_sign", params: [toHex(disconnectMessage({ owner: w.address, issued })), w.address] });
      const res = await fetch("/oauth/disconnect", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ owner: w.address, issued, signature }) });
      const body = (await res.json().catch(() => ({}))) as { disconnected?: number; message?: string };
      if (!res.ok) throw new Error(body.message ?? "That didn't work just now. Please try again.");
      return body.disconnected ? `Disconnected ${body.disconnected} ${body.disconnected === 1 ? "app" : "apps"}. Your budgets stay open.` : "No app was connected.";
    });

  const close = (w: Wallet, o: Open) =>
    run("Confirm in your wallet…", async () => {
      const provider = await w.provider();
      await onRobinhood(provider);
      await send(provider, w.address, contract, encodeFunctionData({ abi: ABI, functionName: "close", args: [o.id] }));
      setLooks((n) => n + 1);
      return `Budget ${keyName(o.keyHash)} is closed. Nothing can be paid from it anymore.`;
    });

  return (
    <>
      <h1 className="heading text-2xl sm:text-3xl">Connected apps</h1>
      <p className="mt-2 text-sm leading-relaxed text-muted">
        Stop Claude, ChatGPT or another app from using your budget{free && " or your holder calls"}. Use the wallet you connected with.
      </p>
      {!wallet ? (
        <button type="button" onClick={() => connect().catch((e) => setError(walletError(e)))} disabled={!ready} className="btn-brand mt-8 h-12 w-full cursor-pointer text-sm">
          {ready ? "Connect your wallet" : "Loading…"}
        </button>
      ) : (
        <>
          <div className="mt-8 flex">
            <WalletChip wallet={wallet} wallets={wallets} busy={busy} choose={setAddress} leave={() => (setNote(null), setError(null), void leave(wallet))} />
          </div>
          <button type="button" onClick={() => disconnect(wallet)} disabled={busy} className="btn-brand mt-5 h-12 w-full cursor-pointer text-sm">
            Disconnect every app
          </button>
          <p className="mt-2 text-center text-xs text-muted">One free signature</p>
          {mine && mine.length > 0 && (
            <>
              <h2 className="mt-8 text-sm text-muted">Or close a budget for good</h2>
              <ul className="mt-2 grid gap-2">
                {mine.map((o) => {
                  const t = Object.values(TOKENS).find((x) => x.address.toLowerCase() === o.token.toLowerCase())!;
                  return (
                    <li key={o.id} className="flex items-center gap-3 rounded-lg border border-line bg-bg px-4 py-3">
                      <span className="min-w-0 flex-1 text-sm text-ink">
                        {show(o.left, t.decimals)} {t.symbol} left
                        <span className="block text-xs text-muted">
                          Key {keyName(o.keyHash)} · until {utcDate(o.ends)}
                        </span>
                      </span>
                      <button type="button" onClick={() => close(wallet, o)} disabled={busy} aria-label={`Close key ${keyName(o.keyHash)}`} className="h-10 cursor-pointer rounded-md border border-line px-4 text-sm text-ink hover:border-faint">
                        Close
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          {mine && !mine.length && <p className="mt-8 text-sm text-muted">This wallet has no open budget.</p>}
        </>
      )}
      <p className="mt-4 min-h-5 text-center text-sm text-ink" aria-live="polite">
        {status ?? note}
      </p>
      {error && (
        <p role="alert" className="mt-1 text-sm leading-relaxed text-warn">
          {error}
        </p>
      )}
    </>
  );
}

/** What can be picked as the budget: a key, or a size. */
const TILE =
  "cursor-pointer rounded-lg border border-line bg-bg transition-colors hover:border-faint has-[:checked]:border-brand has-[:checked]:bg-accent-soft has-[:disabled]:cursor-not-allowed has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent";

/** "2,500" for "2500". */
const figure = (v: string) => (Number(v) >= 1_000 ? Number(v).toLocaleString("en-US") : v);

function Size({ on, set, name, figure, unit, note }: { on: boolean; set: () => void; name: string; figure: string; unit?: string; note: string }) {
  return (
    <label className={`${TILE} block px-3 py-4`}>
      <input type="radio" name="budget" checked={on} onChange={set} className="sr-only" />
      <span className="block text-sm text-muted">{name}</span>
      <span className="mt-1.5 flex items-baseline gap-x-1 text-xs text-muted">
        <span className="heading text-3xl leading-none text-ink">{figure}</span> {unit}
      </span>
      <span className="mt-2 block text-xs text-muted">{note}</span>
    </label>
  );
}

function Fact({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted">{name}</dt>
      <dd className="mt-0.5 text-ink">{children}</dd>
    </div>
  );
}

function Rule({ ok = false, children }: { ok?: boolean; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <svg viewBox="0 0 24 24" className={`mt-1 size-4 shrink-0 ${ok ? "text-accent" : "text-faint"}`} fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d={ok ? "M5 12.5l4.5 4.5L19 7.5" : "M6 6l12 12M18 6L6 18"} />
      </svg>
      <span>{children}</span>
    </li>
  );
}

/** The wallet in use, or a list when there are more, with its address to copy (to send it USDG and a little ETH) and Disconnect. */
function WalletChip({ wallet, wallets, busy, choose, leave }: { wallet: Wallet; wallets: Wallet[]; busy: boolean; choose: (address: Hex) => void; leave: () => void }) {
  const [copied, setCopied] = useState<Hex | null>(null);
  const button = "h-9 cursor-pointer rounded-md px-2.5 text-muted hover:bg-bg hover:text-ink disabled:cursor-not-allowed disabled:opacity-50";
  return (
    <div className="flex flex-wrap items-center rounded-lg border border-line py-1 pr-1 pl-4 text-sm">
      <span aria-hidden className="mr-2.5 size-2 rounded-full bg-green-400" />
      {wallets.length > 1 ? (
        <select value={wallet.address} disabled={busy} onChange={(e) => choose(e.target.value as Hex)} aria-label="Wallet" className="h-9 rounded-md bg-surface font-mono text-ink">
          {wallets.map((w) => (
            <option key={w.address} value={w.address}>
              {short(w.address)}
            </option>
          ))}
        </select>
      ) : (
        <>
          <span className="sr-only">Connected wallet </span>
          <span className="font-mono text-ink">{short(wallet.address)}</span>
        </>
      )}
      <button type="button" onClick={() => navigator.clipboard.writeText(wallet.address).then(() => setCopied(wallet.address), () => {})} aria-label="Copy the wallet's address" className={`${button} ml-2`}>
        {copied === wallet.address ? "Copied" : "Copy"}
      </button>
      <button type="button" onClick={leave} disabled={busy} className={button}>
        Disconnect
      </button>
    </div>
  );
}
