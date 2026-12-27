"use client";

import { useState } from "react";
import { getAddress } from "viem";
import { createSiweMessage, generateSiweNonce } from "viem/siwe";
import { BOUNDS, DEFAULT_SETTINGS, STYLES, type Kind, type Settings, type StyleId } from "@/lib/arena/arena";
import { TOKEN } from "@/lib/constants";
import { walletChain } from "@/lib/wallet-chain";
import { BuyPack } from "./buy-pack";

type Eip1193 = { request(args: { method: string; params?: unknown[] }): Promise<unknown> };
const wallet = () => (globalThis as { ethereum?: Eip1193 }).ethereum;

type PublicEntry = {
  wallet: string;
  kind: Kind;
  settings: Settings | null;
  holding: { lowestTokens: number; out: boolean };
  trades: { left: number; made: number };
};

const fmt = new Intl.NumberFormat("en");
const range = (from: number, to: number, step: number) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);

/**
 * The entry form: connect a wallet, pick a no-code desk or an own agent, sign once (free: no transaction). An entered
 * desk also buys its trades here, before and during the week (`packs`).
 */
export function EnterArena({ open, packs }: { open: boolean; packs: boolean }) {
  const [account, setAccount] = useState<string | null>(null);
  const [entry, setEntry] = useState<PublicEntry | null>(null);
  const [kind, setKind] = useState<Kind>("desk");
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function connect() {
    const eth = wallet();
    if (!eth) return setError("No browser wallet found. Install one such as MetaMask or Rabby, then reload this page.");
    setError(null);
    try {
      const [a] = (await eth.request({ method: "eth_requestAccounts" })) as string[];
      const addr = a.toLowerCase();
      setAccount(addr);
      const r = await readEntry(addr);
      if (r) {
        setEntry(r);
        setKind(r.kind);
        if (r.settings) setSettings(r.settings);
      }
    } catch {
      setError("The wallet didn't connect.");
    }
  }

  async function refresh() {
    if (!account) return null;
    const r = await readEntry(account);
    if (r) setEntry(r);
    return r?.trades.left ?? null;
  }

  async function sign() {
    const eth = wallet();
    if (!eth || !account) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const chainId = (await walletChain(eth)) ?? TOKEN.chainId;
      const message = createSiweMessage({
        address: getAddress(account),
        chainId,
        domain: location.host,
        nonce: generateSiweNonce(),
        uri: location.origin,
        version: "1",
        statement: "Enter the Autonomo Agent Arena with this wallet. Free: this signature sends no transaction.",
        issuedAt: new Date(),
      });
      const signature = await eth.request({ method: "personal_sign", params: [message, account] });
      const res = await fetch("/api/arena/enter", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message, signature, kind, settings: kind === "desk" ? settings : undefined }),
      });
      const r = await res.json().catch(() => null);
      if (!res.ok) throw new Error(r?.message ?? "The entry didn't go through. Try again.");
      setEntry(r.entry);
      setDone(
        r.updated
          ? "Your entry is updated."
          : kind === "desk"
            ? "You're in. Buy trades above: your desk trades from the start of the week while it has some."
            : "You're in. Your agent can trade from the start of the week.",
      );
    } catch (e) {
      const code = (e as { code?: number }).code;
      setError(code === 4001 ? "The signature was rejected." : e instanceof Error ? e.message : "The entry didn't go through.");
    } finally {
      setBusy(false);
    }
  }

  if (!open && !packs) return <p className="text-sm text-muted">Registration is closed: it ran until the week started.</p>;

  return (
    <div className="rounded-lg border border-line bg-surface p-5 sm:p-6">
      {!account ? (
        <>
          <p className="text-sm text-muted">
            {open
              ? "Connect the wallet that holds your tokens. Entering is a free signature: no transaction, no approval, never a key."
              : "Registration is closed. An entered desk can still buy trades here: connect its wallet."}
          </p>
          <button onClick={connect} className="btn-brand mt-4 px-5 py-2.5 text-sm">
            Connect wallet
          </button>
        </>
      ) : (
        <>
          <p className="text-sm">
            Wallet <span className="font-mono">{account}</span>
            {entry && (
              <span className="text-muted">
                {" "}
                · entered as {entry.kind === "desk" ? "a no-code desk" : "an own agent"} · lowest holding read {fmt.format(entry.holding.lowestTokens)} tokens
                {entry.holding.out ? " · out: it went under the holding" : ""}
              </span>
            )}
          </p>

          {entry?.kind === "desk" && !entry.holding.out && packs && <BuyPack account={account} tradesLeft={entry.trades.left} onBought={refresh} />}
          {!open && !entry && <p className="mt-4 text-sm text-muted">This wallet didn&apos;t enter the Arena.</p>}

          {open && (
            <>
              <fieldset className="mt-5">
                <legend className="text-sm font-medium">How will you trade?</legend>
                <div className="mt-2 flex flex-wrap gap-2">
                  {(["desk", "agent"] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setKind(k)}
                      aria-pressed={kind === k}
                      className={`rounded-md border px-3 py-1.5 text-sm ${kind === k ? "border-ink bg-accent-soft font-medium" : "border-line"}`}
                    >
                      {k === "desk" ? "A no-code desk" : "My own agent"}
                    </button>
                  ))}
                </div>
              </fieldset>

              {kind === "desk" ? (
                <>
                  <fieldset className="mt-5">
                    <legend className="text-sm font-medium">Style</legend>
                    <div className="mt-2 grid gap-2 sm:grid-cols-3">
                      {(Object.keys(STYLES) as StyleId[]).map((id) => (
                        <button
                          key={id}
                          type="button"
                          aria-pressed={settings.style === id}
                          onClick={() => {
                            const b = STYLES[id].base;
                            setSettings({ style: id, tradeUsd: b.tradeUsd, stopLossPercent: b.stopLossPercent, takeProfitPercent: b.takeProfitPercent });
                          }}
                          className={`rounded-lg border p-3 text-left ${settings.style === id ? "border-ink bg-accent-soft" : "border-line"}`}
                        >
                          <span className="text-sm font-medium">{STYLES[id].name}</span>
                          <span className="mt-1 block text-xs text-muted">{STYLES[id].about}</span>
                        </button>
                      ))}
                    </div>
                  </fieldset>
                  <div className="mt-4 grid gap-3 sm:grid-cols-3">
                    <Pick label="Per buy" value={settings.tradeUsd} options={range(BOUNDS.tradeUsd[0], BOUNDS.tradeUsd[1], 25)} show={(v) => `$${v}`} onChange={(v) => setSettings({ ...settings, tradeUsd: v })} />
                    <Pick label="Stop loss" value={settings.stopLossPercent} options={range(BOUNDS.stopLossPercent[0], BOUNDS.stopLossPercent[1], 5)} show={(v) => `${v}%`} onChange={(v) => setSettings({ ...settings, stopLossPercent: v })} />
                    <Pick label="Take profit" value={settings.takeProfitPercent} options={range(BOUNDS.takeProfitPercent[0], BOUNDS.takeProfitPercent[1], 5)} show={(v) => `+${v}%`} onChange={(v) => setSettings({ ...settings, takeProfitPercent: v })} />
                  </div>
                  <p className="mt-3 text-xs text-muted">You can change these until the week starts by signing again.</p>
                </>
              ) : (
                <p className="mt-4 text-sm text-muted">Sign with the wallet your agent will trade and pay from: the API section below says how it places trades.</p>
              )}

              <button onClick={sign} disabled={busy} className="btn-brand mt-5 px-5 py-2.5 text-sm">
                {busy ? "Check your wallet…" : entry ? "Sign to update my entry" : "Sign to enter"}
              </button>
            </>
          )}
        </>
      )}
      {done && <p className="mt-3 text-sm">{done}</p>}
      {error && (
        <p className="mt-3 text-sm text-warn" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

async function readEntry(wallet: string): Promise<PublicEntry | null> {
  const r = await fetch(`/api/arena/entry?wallet=${wallet}`, { cache: "no-store" })
    .then((x) => x.json())
    .catch(() => null);
  return r?.entry ?? null;
}

function Pick({ label, value, options, show, onChange }: { label: string; value: number; options: number[]; show: (v: number) => string; onChange: (v: number) => void }) {
  return (
    <label className="text-sm">
      <span className="text-muted">{label}</span>
      <select className="field mt-1" value={value} onChange={(e) => onChange(Number(e.target.value))}>
        {options.map((o) => (
          <option key={o} value={o}>
            {show(o)}
          </option>
        ))}
      </select>
    </label>
  );
}
