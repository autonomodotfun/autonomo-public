"use client";

import { useState } from "react";
import { CopyButton } from "@/components/copy-button";
import { linkMessage, quotaMessage, unlinkMessage } from "@/lib/quota/quota-messages";

type Eip1193 = { request(args: { method: string; params?: unknown[] }): Promise<unknown> };
const browserWallet = () => (globalThis as { ethereum?: Eip1193 }).ethereum;

type Quota = {
  wallet: string;
  holder: string;
  day: string;
  calls: number;
  used: number;
  left: number;
  measuredDay: string;
  averageTokens: number;
  holderAverageTokens: number;
  expires: string;
  /** Only while linking is on. */
  agents?: { agent: string; linkedAt: string }[];
  maxAgents?: number;
  linkedBy?: string[];
};

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const whole = (n: number) => Math.floor(n).toLocaleString("en-US");
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const utcDay = () => new Date().toISOString().slice(0, 10);

async function readQuota(address: string): Promise<{ quota: Quota } | { message: string }> {
  const res = await fetch(`/api/v1/quota/${address}`, { cache: "no-store" });
  const body = (await res.json().catch(() => null)) as { data?: Quota; message?: string } | null;
  if (res.ok && body?.data) return { quota: body.data };
  return { message: body?.message ?? "That wallet couldn't be checked just now. Try again in a moment." };
}

/**
 * The holder page's box: check any wallet's calls for today; with a browser wallet connected, get today's pass and,
 * while `linking` is on, link or unlink agent wallets. Every signature is free and sends no transaction.
 */
export function QuotaCheck({ symbol, linking }: { symbol: string; linking: boolean }) {
  const [address, setAddress] = useState("");
  const [account, setAccount] = useState<string | null>(null);
  const [quota, setQuota] = useState<Quota | null>(null);
  const [pass, setPass] = useState<{ pass: string; expires: string } | null>(null);
  const [agent, setAgent] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function check(addr: string) {
    if (!ADDRESS.test(addr)) return setError("That isn't a wallet address. It starts with 0x and has 40 more characters.");
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await readQuota(addr.toLowerCase());
      if ("quota" in r) setQuota(r.quota);
      else {
        setQuota(null);
        setError(r.message);
      }
    } finally {
      setBusy(false);
    }
  }

  async function connect() {
    const eth = browserWallet();
    if (!eth) return setError("No browser wallet found. Install one such as MetaMask or Rabby, then reload this page.");
    try {
      const [a] = (await eth.request({ method: "eth_requestAccounts" })) as string[];
      const addr = a.toLowerCase();
      setAccount(addr);
      setAddress(addr);
      setPass(null);
      await check(addr);
    } catch {
      setError("The wallet didn't connect.");
    }
  }

  /** Asks the connected wallet to sign, then posts the signature. Returns the answer's body, or null after an error. */
  async function signAndSend(message: string, url: string, body: Record<string, string>) {
    const eth = browserWallet();
    if (!eth || !account) return null;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const signature = (await eth.request({ method: "personal_sign", params: [message, account] })) as string;
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, signature }) });
      const r = (await res.json().catch(() => null)) as { data?: Record<string, unknown>; message?: string } | null;
      if (!res.ok) throw new Error(r?.message ?? "That didn't go through. Try again.");
      return r?.data ?? {};
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "The wallet didn't sign.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function getPass() {
    if (!account) return;
    const data = await signAndSend(quotaMessage(account, utcDay()), `/api/v1/quota/${account}`, {});
    if (data && typeof data.pass === "string") setPass({ pass: data.pass, expires: String(data.expires) });
  }

  async function link() {
    if (!account) return;
    const a = agent.trim().toLowerCase();
    if (!ADDRESS.test(a)) return setError("The agent's wallet address starts with 0x and has 40 more characters.");
    const issued = new Date().toISOString();
    const data = await signAndSend(linkMessage(account, a, issued), `/api/v1/quota/${account}/agents`, { agent: a, issued, action: "link" });
    if (data) {
      setAgent("");
      setNotice(`${short(a)} is linked. It signs its own daily message to get a pass on your calls.`);
      await check(account);
    }
  }

  async function unlink(a: string) {
    if (!account) return;
    const issued = new Date().toISOString();
    const data = await signAndSend(unlinkMessage(account, a, issued), `/api/v1/quota/${account}/agents`, { agent: a, issued, action: "unlink" });
    if (data) {
      setNotice(`${short(a)} is unlinked. Its pass stopped working at once.`);
      await check(account);
    }
  }

  const own = quota && account && quota.wallet === account;
  const isHolder = quota && quota.holder === quota.wallet;
  const agents = quota?.agents ?? [];
  const maxAgents = quota?.maxAgents ?? 0;

  return (
    <div className="mt-4 max-w-3xl rounded-lg border border-line p-5 text-sm">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void check(address.trim());
        }}
        className="flex flex-col gap-2 sm:flex-row"
      >
        <input
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder="0x… wallet address"
          aria-label="Wallet address"
          spellCheck={false}
          className="min-w-0 flex-1 rounded-md border border-line bg-bg px-3 py-2 font-mono text-sm"
        />
        <button type="submit" disabled={busy} className="rounded-md border border-line px-4 py-2 hover:text-ink disabled:opacity-50">
          Check
        </button>
        {!account && (
          <button type="button" onClick={() => void connect()} disabled={busy} className="rounded-md bg-accent px-4 py-2 text-bg disabled:opacity-50">
            Connect wallet
          </button>
        )}
      </form>

      {error && <p className="mt-3 text-red-500">{error}</p>}
      {notice && <p className="mt-3 text-muted">{notice}</p>}

      {quota && (
        <div className="mt-5 space-y-4">
          <div className="grid gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-3">
            <Cell label={`Calls on ${quota.day}`} value={quota.calls > 0 ? String(quota.calls) : "None"} />
            <Cell label="Used" value={String(quota.used)} />
            <Cell label="Left until midnight UTC" value={`${quota.left}/${quota.calls}`} />
          </div>
          {isHolder ? (
            <p className="text-muted">
              Held {whole(quota.averageTokens)} {symbol} on average on {quota.measuredDay}.
              {quota.calls === 0 && " The calls start at 1,000,000 on average over a whole UTC day."}
            </p>
          ) : (
            <p className="text-muted">
              Linked as an agent by <span className="font-mono">{short(quota.holder)}</span>: it uses that holder&apos;s calls,
              from {whole(quota.holderAverageTokens)} {symbol} held on average on {quota.measuredDay}.
            </p>
          )}

          {linking && isHolder && (agents.length > 0 || own) && (
            <div>
              <p className="text-xs text-faint">
                Linked agents ({agents.length} of {maxAgents})
              </p>
              {agents.length === 0 ? (
                <p className="mt-1 text-muted">None yet.</p>
              ) : (
                <ul className="mt-1 space-y-1">
                  {agents.map((a) => (
                    <li key={a.agent} className="flex items-center justify-between gap-3">
                      <span className="truncate font-mono">{a.agent}</span>
                      {own && (
                        <button type="button" onClick={() => void unlink(a.agent)} disabled={busy} className="shrink-0 underline hover:text-ink disabled:opacity-50">
                          Unlink
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {own && agents.length < maxAgents && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void link();
                  }}
                  className="mt-3 flex flex-col gap-2 sm:flex-row"
                >
                  <input
                    value={agent}
                    onChange={(e) => setAgent(e.target.value)}
                    placeholder="0x… agent wallet"
                    aria-label="Agent wallet address"
                    spellCheck={false}
                    className="min-w-0 flex-1 rounded-md border border-line bg-bg px-3 py-2 font-mono text-sm"
                  />
                  <button type="submit" disabled={busy} className="rounded-md border border-line px-4 py-2 hover:text-ink disabled:opacity-50">
                    Link agent
                  </button>
                </form>
              )}
            </div>
          )}

          {own && quota.calls > 0 && (
            <div>
              {pass ? (
                <div className="rounded-md border border-line p-3">
                  <p className="text-xs text-faint">Today&apos;s pass, until {pass.expires.slice(0, 16).replace("T", " ")} UTC</p>
                  <p className="mt-1 font-mono text-xs break-all">{pass.pass}</p>
                  <CopyButton text={pass.pass} label="today's pass" className="mt-2" />
                </div>
              ) : (
                <button type="button" onClick={() => void getPass()} disabled={busy} className="rounded-md bg-accent px-4 py-2 text-bg disabled:opacity-50">
                  Sign for today&apos;s pass
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Cell({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-bg p-3">
      <p className="text-xs text-faint">{label}</p>
      <p className="mt-1 font-mono text-lg">{value}</p>
    </div>
  );
}
