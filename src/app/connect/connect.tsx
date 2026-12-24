"use client";

import { useEffect, useState } from "react";
import { useConnectWallet, usePrivy, useWallets } from "@privy-io/react-auth";
import { encodeFunctionData, erc20Abi, keccak256, parseUnits, toHex, type Hex } from "viem";
import { onRobinhood } from "@/app/dashboard/bond-steps";
import {
  ABI, FIRST_ABI, fundsOf, keyName, listedPayees, openAllowances, reader, send, short, show, TOKENS, USDG_PICKS, utcDate, walletError,
  type Eip1193, type Open, type Payees,
} from "@/app/mcp/allowance/allowance";
import { approveMessage, disconnectMessage, type App } from "@/lib/connect/connect-messages";
import { ALLOWANCE_AUDIT_REPORT, TOKEN } from "@/lib/constants";

// The page's working part. A new budget is an agent key made exactly as on /mcp/allowance: a random secret made here,
// an approval for the token, and `open` on the contract. The secret proves to the server that this browser made the key,
// once, and is then dropped: the app gets tokens, never the key. A key the wallet already has is used with a signature
// instead, so connecting a second app, or the same one again, sends no transaction.

export type ConnectProps = {
  app: App;
  request: Record<string, string>;
  challenge: string;
  contract: Hex;
  payeeRule: boolean;
  startBlock: string;
  officialPayees: string[];
  cancelUrl: string;
};
type Wallet = { address: Hex; provider: () => Promise<Eip1193> };
type Made = { owner: Hex; keyHash: Hex; secret: Hex };

type Link = { wallets: Wallet[]; ready: boolean; connect: () => Promise<void> };

/**
 * With Privy: any wallet of the user's own, on a phone too. Not the wallet Privy makes for someone who signs in with an
 * email: the site has no way yet to take money out of one, so nobody should be led to put a budget in it.
 */
function usePrivyLink(): Link {
  const { ready } = usePrivy();
  const { wallets } = useWallets();
  const { connectWallet } = useConnectWallet();
  return {
    ready,
    connect: async () => connectWallet(),
    wallets: wallets.filter((w) => !w.walletClientType.startsWith("privy")).map((w) => ({ address: w.address as Hex, provider: async () => (await w.getEthereumProvider()) as Eip1193 })),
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
  return { wallets, ready: true, connect };
}

export const ConnectPrivy = (props: ConnectProps) => <Connect {...props} {...usePrivyLink()} />;
export const ConnectBrowser = (props: ConnectProps) => <Connect {...props} {...useBrowserLink()} />;

export type AppsProps = Pick<ConnectProps, "contract" | "payeeRule" | "startBlock">;
export const AppsPrivy = (props: AppsProps) => <Apps {...props} {...usePrivyLink()} />;
export const AppsBrowser = (props: AppsProps) => <Apps {...props} {...useBrowserLink()} />;

const usdg = TOKENS.usdg;

function Connect({ app, request, challenge, contract, payeeRule, startBlock, officialPayees, cancelUrl, wallets, ready, connect }: ConnectProps & Link) {
  const [address, setAddress] = useState<Hex | null>(null);
  const [keys, setKeys] = useState<{ owner: Hex; list: Open[] } | null>(null);
  const [payees, setPayees] = useState<Payees | null>(null);
  const [picked, setChoice] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [looks, setLooks] = useState(0);
  const [copied, setCopied] = useState<Hex | null>(null);
  // A budget opened on chain whose approval didn't reach the server yet: trying again must not open a second one.
  const [made, setMade] = useState<Made | null>(null);

  const wallet = wallets.find((w) => w.address === address) ?? wallets[0] ?? null;
  const owner = wallet?.address ?? null;
  const mine = keys && owner && keys.owner === owner ? keys.list : null;
  // Until the user picks: a key they already have, since it only takes a signature, or else the smallest budget.
  const choice = picked ?? mine?.[0]?.id ?? USDG_PICKS[0].name;
  const busy = status !== null || leaving;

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
    const p = USDG_PICKS.find((x) => x.name === choice)!;
    const [total, perCall, daily] = [p.total, p.perCall, p.daily].map((v) => parseUnits(v, usdg.decimals));
    setStatus("Checking your wallet…");
    await onRobinhood(provider);
    await fundsOf(account, usdg);
    const others = await openAllowances(contract, account, BigInt(startBlock), payeeRule);
    const need = others.filter((o) => o.token.toLowerCase() === usdg.address.toLowerCase()).reduce((s, o) => s + o.left, 0n) + total;
    const approved = await reader.readContract({ address: usdg.address, abi: erc20Abi, functionName: "allowance", args: [account, contract] });
    const asOf = payeeRule ? (payees ?? (await listedPayees(contract, BigInt(startBlock)))).now : null;
    if (approved < need) {
      setStatus(`1 of 2: allow up to ${show(need, usdg.decimals)} USDG in your wallet…`);
      await send(provider, account, usdg.address, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [contract, need] }));
    }
    const secret = toHex(crypto.getRandomValues(new Uint8Array(32)));
    const keyHash = keccak256(secret);
    const expiry = BigInt(Math.floor(Date.now() / 1000) + Number(p.days) * 86_400);
    setStatus(approved < need ? "2 of 2: confirm your budget in your wallet…" : "Confirm your budget in your wallet…");
    await send(
      provider,
      account,
      contract,
      asOf === null
        ? encodeFunctionData({ abi: FIRST_ABI, functionName: "open", args: [keyHash, usdg.address, total, perCall, daily, expiry] })
        : encodeFunctionData({ abi: ABI, functionName: "open", args: [keyHash, usdg.address, total, perCall, daily, expiry, asOf] }),
    );
    return { owner: account, keyHash, secret };
  }

  /** Tells the server, which answers with the address to go back to. The chain can take a moment to show a new budget. */
  async function approve(proof: Record<string, string>) {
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
    if (!wallet || busy) return;
    setError(null);
    try {
      const provider = await wallet.provider();
      const existing = mine?.find((o) => o.id === choice);
      if (made && made.owner === wallet.address) await approve({ ...made });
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
  const pick = USDG_PICKS.find((p) => p.name === choice);

  return (
    <>
      <p className="font-mono text-[11px] tracking-wide text-accent uppercase">Connect Autonomo</p>
      <h1 className="heading mt-3 text-2xl sm:text-3xl">{who} wants to use Autonomo</h1>
      <p className="mt-2 text-sm leading-relaxed text-muted">
        {app.local ? "It is waiting at " : "You go back to "}
        <span className="font-mono text-ink">{app.host}</span>. Continue only if you just pressed Connect there yourself.
      </p>

      <ul className="mt-6 space-y-2 text-sm leading-relaxed text-muted">
        <li>
          <span className="font-medium text-ink">It can</span> buy data from Autonomo&apos;s APIs, a few cents an answer, within your budget.
        </li>
        <li>
          <span className="font-medium text-ink">It can&apos;t</span> send, swap or withdraw anything. Your money stays in your wallet until an answer arrives.
        </li>
      </ul>

      {!wallet ? (
        <div className="mt-8">
          <button type="button" onClick={link} disabled={!ready} className="btn-brand h-12 w-full cursor-pointer text-sm">
            {ready ? "Connect your wallet" : "Loading…"}
          </button>
        </div>
      ) : (
        <>
          <p className="mt-8 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
            Wallet
            {wallets.length > 1 ? (
              <select value={wallet.address} disabled={busy} onChange={(e) => (setAddress(e.target.value as Hex), setChoice(null))} aria-label="Wallet" className="h-9 rounded-md border border-line bg-bg px-2 font-mono text-ink">
                {wallets.map((w) => (
                  <option key={w.address} value={w.address}>
                    {short(w.address)}
                  </option>
                ))}
              </select>
            ) : (
              <span className="font-mono text-ink">{short(wallet.address)}</span>
            )}
            {/* The whole address, to send it USDG and a little ETH. */}
            <button
              type="button"
              onClick={() => navigator.clipboard.writeText(wallet.address).then(() => setCopied(wallet.address), () => {})}
              className="cursor-pointer text-xs underline underline-offset-2 hover:text-ink"
            >
              {copied === wallet.address ? "Copied" : "Copy address"}
            </button>
          </p>
          <fieldset disabled={busy || made?.owner === owner} className="mt-4">
            <legend className="text-sm text-muted">Your budget</legend>
            <div className="mt-2 grid gap-2">
              {mine?.map((o) => {
                const t = Object.values(TOKENS).find((x) => x.address.toLowerCase() === o.token.toLowerCase())!;
                return <Choice key={o.id} on={choice === o.id} set={() => setChoice(o.id)} title={`Use your key ${keyName(o.keyHash)}`} about={`Until ${utcDate(o.ends)} · one free signature`} amount={`${show(o.left, t.decimals)} ${t.symbol} left`} />;
              })}
              {USDG_PICKS.map((p) => (
                <Choice key={p.name} on={choice === p.name} set={() => setChoice(p.name)} title={p.name} about={`${p.about} · ${p.days} days`} amount={`${p.total} USDG`} />
              ))}
            </div>
          </fieldset>
          {pick && (
            <p className="mt-4 text-sm leading-relaxed text-muted">
              At most <strong className="font-semibold text-ink">{pick.total} USDG</strong> in all, {pick.perCall} an answer and {pick.daily} a day, for {pick.days} days. Your wallet asks twice, and needs a
              little ETH on {TOKEN.chainName} for the network fee.
            </p>
          )}
          {outside.length > 0 && (
            <p className="mt-3 text-sm leading-relaxed text-muted">
              Besides Autonomo&apos;s own APIs, it can pay: <span className="font-mono text-ink">{outside.map((p) => short(p.address)).join(", ")}</span>.
            </p>
          )}
          <button type="button" onClick={allow} disabled={busy} aria-busy={busy} className="btn-brand mt-6 h-12 w-full cursor-pointer text-sm">
            {leaving ? "Going back…" : busy ? "Working…" : made && made.owner === owner ? "Try again" : `Allow ${app.local ? "this app" : app.name}`}
          </button>
        </>
      )}
      <p className="mt-3 min-h-5 text-center text-sm text-muted" aria-live="polite">
        {leaving ? `Connected. If nothing happens, go back to ${app.local || !app.host.includes(".") ? "your app" : app.name} yourself.` : status}
      </p>
      {error && (
        <p role="alert" className="mt-1 text-sm leading-relaxed text-warn">
          {error}
        </p>
      )}
      {!busy && (
        <a href={cancelUrl} className="mt-2 block text-center text-sm text-muted underline underline-offset-2 hover:text-ink">
          Cancel
        </a>
      )}
      <p className="mt-7 border-t border-line pt-5 text-xs leading-relaxed text-faint">
        Budgets run on a contract{" "}
        <a href={ALLOWANCE_AUDIT_REPORT} target="_blank" rel="noreferrer" className="underline underline-offset-2">
          audited by Kann Audits
        </a>
        {payeeRule ? " (the report covers its first version)" : ""}. The audit doesn&apos;t cover this sign-in page, so keep budgets small. Stop at any time on{" "}
        <a href="/connect/apps" target="_blank" rel="noreferrer" className="underline underline-offset-2">
          Connected apps
        </a>
        : disconnect them all, or close a budget for good.
      </p>
    </>
  );
}

/** Where a budget is stopped, with the same wallets as the page that opens one. */
function Apps({ contract, payeeRule, startBlock, wallets, ready, connect }: AppsProps & Link) {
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
        Stop Claude, ChatGPT or another app from using your budget. Use the wallet you connected with.
      </p>
      {!wallet ? (
        <button type="button" onClick={() => connect().catch((e) => setError(walletError(e)))} disabled={!ready} className="btn-brand mt-8 h-12 w-full cursor-pointer text-sm">
          {ready ? "Connect your wallet" : "Loading…"}
        </button>
      ) : (
        <>
          <p className="mt-8 flex flex-wrap items-center gap-2 text-sm text-muted">
            Wallet
            {wallets.length > 1 ? (
              <select value={wallet.address} disabled={busy} onChange={(e) => setAddress(e.target.value as Hex)} aria-label="Wallet" className="h-9 rounded-md border border-line bg-bg px-2 font-mono text-ink">
                {wallets.map((w) => (
                  <option key={w.address} value={w.address}>
                    {short(w.address)}
                  </option>
                ))}
              </select>
            ) : (
              <span className="font-mono text-ink">{short(wallet.address)}</span>
            )}
          </p>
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

function Choice({ on, set, title, about, amount }: { on: boolean; set: () => void; title: string; about: string; amount: string }) {
  return (
    <label className="flex cursor-pointer items-center gap-3.5 rounded-lg border border-line bg-bg px-4 py-3 transition-colors hover:border-faint has-[:checked]:border-brand has-[:checked]:bg-accent-soft">
      <input type="radio" name="budget" checked={on} onChange={set} className="accent-[var(--color-brand)]" />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-ink">{title}</span>
        <span className="block text-xs text-muted">{about}</span>
      </span>
      <span className="shrink-0 text-sm text-ink">{amount}</span>
    </label>
  );
}
