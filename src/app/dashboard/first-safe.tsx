"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useWallets } from "@privy-io/react-auth";
import type { Hex } from "viem";
import { TOKEN } from "@/lib/constants";
import { safeMessageJson, safeSigner } from "@/lib/trust/safe-proof";
import { prepareFirstSafe, prepareSafeChange, requestSafeChange, setFirstSafe, type FirstSafeState } from "./actions";
import { onRobinhood } from "./bond-steps";

// Naming a Safe as the wallet that gets paid. The Safe itself has to say yes: its signers each sign the message here,
// one wallet at a time, and the server asks the Safe to confirm them (src/lib/trust/safe-proof.ts). Nobody can name a
// Safe they don't control. A first Safe then takes one more signature, from the sign-in wallet, and applies at once.
// A move to another Safe becomes a request for /admin.

type Eip1193 = { request(args: { method: string; params?: unknown[] }): Promise<unknown> };
/** Signs the plain message with the sign-in wallet. */
type Sign = (message: string) => Promise<string>;
/** The wallet to sign with as a Safe signer: one of `wanted` when one is connected, otherwise whichever is active. */
type PickSigner = (wanted: string[]) => Promise<{ provider: Eip1193; account: string }>;

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const injected = () => (globalThis as { ethereum?: Eip1193 }).ethereum;

const browserSigner: PickSigner = async () => {
  const eth = injected();
  if (!eth) throw new Error("No browser wallet found. Open a wallet that holds one of the Safe's signers, then try again.");
  const [account] = (await eth.request({ method: "eth_requestAccounts" })) as string[];
  if (!account) throw new Error("Your wallet didn't share an account. Unlock it, then try again.");
  return { provider: eth, account };
};

function useBrowserSign(owner: string): Sign {
  return async (message) => {
    const eth = injected();
    if (!eth) throw new Error("No browser wallet found. Open the wallet you signed in with, then try again.");
    const [account] = (await eth.request({ method: "eth_requestAccounts" })) as string[];
    if (account?.toLowerCase() !== owner) throw new Error(`Switch your wallet to ${short(owner)}, the one you signed in with.`);
    return (await eth.request({ method: "personal_sign", params: [message, account] })) as string;
  };
}

function usePrivyWallets(owner: string): { sign: Sign; pickSigner: PickSigner } {
  const { wallets, ready } = useWallets();
  return {
    sign: async (message) => {
      const wallet = wallets.find((w) => w.address.toLowerCase() === owner);
      if (!ready || !wallet) throw new Error(`Connect ${short(owner)}, the wallet you signed in with, then try again.`);
      const provider = await wallet.getEthereumProvider();
      return (await provider.request({ method: "personal_sign", params: [message, wallet.address] })) as string;
    },
    pickSigner: async (wanted) => {
      const wallet = ready ? wallets.find((w) => wanted.includes(w.address.toLowerCase())) : undefined;
      if (wallet) return { provider: (await wallet.getEthereumProvider()) as Eip1193, account: wallet.address };
      return browserSigner(wanted);
    },
  };
}

/** First Safe for owners who signed in with a browser wallet (Sign-In with Ethereum). */
export function FirstSafeBrowser({ owner }: { owner: string }) {
  return <SafeForm mode="first" owner={owner} sign={useBrowserSign(owner)} pickSigner={browserSigner} />;
}

/** First Safe for owners who signed in with Privy: signs with whichever of their wallets is the sign-in wallet. */
export function FirstSafePrivy({ owner }: { owner: string }) {
  const { sign, pickSigner } = usePrivyWallets(owner);
  return <SafeForm mode="first" owner={owner} sign={sign} pickSigner={pickSigner} />;
}

/** Moving to another Safe, for owners who signed in with a browser wallet. */
export function SafeChangeBrowser({ owner, pending }: { owner: string; pending: boolean }) {
  return <SafeForm mode="change" owner={owner} pending={pending} pickSigner={browserSigner} />;
}

/** Moving to another Safe, for owners who signed in with Privy. */
export function SafeChangePrivy({ owner, pending }: { owner: string; pending: boolean }) {
  const { pickSigner } = usePrivyWallets(owner);
  return <SafeForm mode="change" owner={owner} pending={pending} pickSigner={pickSigner} />;
}

type FormProps = { owner: string; pickSigner: PickSigner } & ({ mode: "first"; sign: Sign } | { mode: "change"; pending: boolean });

function SafeForm(props: FormProps) {
  const { owner, pickSigner, mode } = props;
  const router = useRouter();
  const [address, setAddress] = useState("");
  const [state, setState] = useState<FirstSafeState>({});
  // The Safe signers who have signed the message on screen, and their signatures.
  const [signed, setSigned] = useState<Record<string, string>>({});
  const [sent, setSent] = useState(false);
  const [checking, startCheck] = useTransition();
  const [busy, setBusy] = useState(false);

  const safe = state.safe;
  const have = Object.keys(signed).length;
  const enough = Boolean(safe && have >= safe.threshold);

  function check(e: React.FormEvent) {
    e.preventDefault();
    setSigned({});
    setSent(false);
    startCheck(async () => setState(await (mode === "first" ? prepareFirstSafe(address) : prepareSafeChange(address))));
  }

  /** Runs one step, showing what went wrong in words the owner can act on. */
  async function step(run: () => Promise<void>) {
    setBusy(true);
    setState((s) => ({ ...s, error: undefined }));
    try {
      await run();
    } catch (e) {
      const code = (e as { code?: number }).code;
      setState((s) => ({ ...s, error: code === 4001 ? "The signature request was rejected." : e instanceof Error ? e.message : "Signing failed." }));
    } finally {
      setBusy(false);
    }
  }

  const signAsSigner = () =>
    step(async () => {
      if (!safe || !state.message) return;
      const { provider, account } = await pickSigner(safe.owners.filter((o) => !signed[o]));
      const who = account.toLowerCase();
      if (!safe.owners.includes(who)) throw new Error(`Your wallet is on ${short(who)}, which isn't one of this Safe's signers. Switch to a signer in your wallet, then try again.`);
      if (signed[who]) throw new Error(`${short(who)} has already signed. Switch your wallet to another of the Safe's signers, then try again.`);
      await onRobinhood(provider);
      const signature = (await provider.request({ method: "eth_signTypedData_v4", params: [account, safeMessageJson(safe.address, TOKEN.chainId, state.message)] })) as string;
      const signer = await safeSigner(safe.address, TOKEN.chainId, state.message, signature as Hex).catch(() => null);
      if (signer !== who) throw new Error("That signature couldn't be matched to your wallet. Try again.");
      setSigned((s) => ({ ...s, [who]: signature }));
    });

  const finish = () =>
    step(async () => {
      if (!state.message || !state.token) return;
      const safeSigs = Object.values(signed);
      const result = props.mode === "first" ? await setFirstSafe(state.token, await props.sign(state.message), safeSigs) : await requestSafeChange(state.token, safeSigs);
      if (result.error) return setState((s) => ({ ...s, error: result.error }));
      if (mode === "change") {
        setState({});
        setSigned({});
        setAddress("");
        setSent(true);
      }
      router.refresh();
    });

  const id = mode === "first" ? "firstSafe" : "payTo";
  return (
    <div className="mt-4 grid gap-2 sm:max-w-xl">
      <form onSubmit={check} className="grid gap-2">
        <label htmlFor={id} className="font-medium">
          {props.mode === "first" ? "Get paid at a Safe (optional)" : props.pending ? "Change the requested Safe" : "Move payments to another Safe"}
        </label>
        <div className="flex flex-wrap gap-2">
          <input
            id={id}
            required
            value={address}
            onChange={(e) => {
              setAddress(e.target.value);
              if (state.safe || state.error) setState({});
              setSigned({});
            }}
            placeholder="0x… Safe address on Robinhood Chain"
            spellCheck={false}
            autoComplete="off"
            className="field min-w-0 flex-1 font-mono"
          />
          <button disabled={checking} className={safe ? "rounded-md border border-line px-3 py-2" : "btn-brand px-3 py-2"}>
            {checking ? "Checking…" : "Check Safe"}
          </button>
        </div>
      </form>

      {safe && (
        <div className="rounded-md border border-accent bg-accent-soft p-3">
          <p className="font-medium text-accent">
            Safe {safe.version}, {safe.threshold} of {safe.owners.length} signers
          </p>
          <ul className="mt-1 grid gap-0.5 font-mono text-xs break-all text-muted">
            {safe.owners.map((o) => (
              <li key={o}>
                {o}
                {o === owner && <span className="font-sans text-ink"> (your sign-in wallet)</span>}
                {signed[o] && <span className="font-sans font-medium text-accent"> · signed</span>}
              </li>
            ))}
          </ul>

          {!enough ? (
            <>
              <p className="mt-2 text-muted">
                The Safe has to agree, so {safe.threshold} of its signers each sign a message here. It&apos;s free and
                doesn&apos;t send a transaction. Open your wallet on one of the signers above and sign, then switch your
                wallet to the next signer and sign again.
              </p>
              <button onClick={signAsSigner} disabled={busy} className="btn-brand mt-3 px-3 py-2">
                {busy ? "Check your wallet…" : `Sign as a Safe signer (${have} of ${safe.threshold} signed)`}
              </button>
            </>
          ) : props.mode === "first" ? (
            <>
              <p className="mt-2 text-muted">
                The Safe&apos;s signers have signed. Now sign with your sign-in wallet to point all your APIs at this Safe.
                It&apos;s free and doesn&apos;t send a transaction. After this, changing it needs our approval.
              </p>
              <button onClick={finish} disabled={busy} className="btn-brand mt-3 px-3 py-2">
                {busy ? "Check your wallet…" : "Sign and set Safe"}
              </button>
            </>
          ) : (
            <>
              <p className="mt-2 text-muted">
                The Safe&apos;s signers have signed. Send the request, and your APIs keep paying your current Safe until
                it&apos;s approved.
              </p>
              <button onClick={finish} disabled={busy} className="btn-brand mt-3 px-3 py-2">
                {busy ? "Sending…" : "Send request"}
              </button>
            </>
          )}
        </div>
      )}

      {sent && (
        <p role="status" className="rounded-md border border-line bg-surface p-3">
          Request sent. Your APIs keep paying your current Safe until it&apos;s approved.
        </p>
      )}
      {state.error && (
        <p role="alert" className="text-warn">
          {state.error}
        </p>
      )}
      {mode === "first" ? (
        <p className="text-xs text-faint">Payments already made stay where they went.</p>
      ) : (
        <p className="text-xs text-faint">
          Your Safe holds your earnings, so moving away from it is checked by hand before it applies. Payments already made
          stay where they went. To go back to your sign-in wallet, ask us on{" "}
          <a href="https://t.me/autonomodotfun" className="underline hover:text-ink">
            Telegram
          </a>
          .
        </p>
      )}
    </div>
  );
}
