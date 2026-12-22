"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { usePrivy } from "@privy-io/react-auth";
import { CopyButton } from "@/components/copy-button";
import { shortAddr } from "@/lib/gateway/gateway-format";
import { CopyIcon, Exit, Tick, Wallet } from "./icons";

// Who is signed in, in one box: the name they know themselves by, their wallet with a copy button, and the way out.
// The session holds only the wallet's address. The name is what they signed in with, which Privy knows in the browser,
// so it joins a moment after the page does; a wallet sign-in has no name and shows the address in its place.

type Props = { owner: string };

/** Whether the session is over. It isn't when the request didn't get through, such as with no connection. */
const endSession = () => fetch("/api/auth/logout", { method: "POST" }).then(
  (res) => res.ok,
  () => false,
);

/** For a wallet sign-in, on a deployment without Privy. */
export function Account(props: Props) {
  return <Box {...props} name={null} ready signOut={endSession} />;
}

/** With Privy: signs out of both Privy and the Autonomo session. */
export function PrivyAccount(props: Props) {
  const { ready, user, logout } = usePrivy();
  // A browser can hold a Privy account and be signed in here with another wallet: that account's name isn't this one's.
  const theirs = user?.linkedAccounts.some((a) => a.type === "wallet" && a.address.toLowerCase() === props.owner);
  const name = theirs ? (user?.email?.address ?? user?.google?.email ?? (user?.twitter?.username ? `@${user.twitter.username}` : null)) : null;
  return <Box {...props} name={name} ready={ready} signOut={async () => (await Promise.all([endSession(), logout().catch(() => {})]))[0]} />;
}

/** `ready` says that `name` won't change any more: until then the circle beside it stays empty. */
function Box({ owner, name, ready, signOut }: Props & { name: string | null; ready: boolean; signOut: () => Promise<boolean> }) {
  const router = useRouter();
  const [leaving, leave] = useTransition();
  const [failed, setFailed] = useState(false);
  return (
    <section aria-label="Your account" className="flex min-h-[66px] items-center rounded-xl border border-line bg-surface">
      <span aria-hidden className="ml-3 grid size-10 shrink-0 place-items-center rounded-full bg-accent-soft text-lg leading-none font-semibold text-brand max-[350px]:hidden">
        {name ? name.match(/[\p{L}\p{N}]/u)?.[0].toUpperCase() : ready && <Wallet />}
      </span>
      <div className="mx-3 min-w-0 flex-1">
        <p className={`truncate text-base leading-tight font-medium ${name ? "" : "font-mono"}`} title={name ?? undefined}>
          <span className="sr-only">Signed in as </span>
          {name ?? shortAddr(owner)}
        </p>
        <p className="mt-0.5 flex items-center gap-1 text-[15px] leading-tight text-muted">
          {name ? <span className="font-mono">{shortAddr(owner)}</span> : "Your wallet"}
          <CopyButton
            text={owner}
            label="Copy your wallet address"
            caption={<CopyIcon />}
            done={<Tick />}
            className="relative grid size-6 shrink-0 cursor-pointer place-items-center rounded-md after:absolute after:-inset-2 hover:bg-line hover:text-ink"
          />
        </p>
      </div>
      <button
        type="button"
        disabled={leaving}
        onClick={() =>
          leave(async () => {
            const out = await signOut();
            setFailed(!out);
            if (out) router.refresh();
          })
        }
        className="flex shrink-0 cursor-pointer items-center gap-2 self-stretch rounded-r-[11px] border-l border-line px-4 text-[15px] text-muted hover:bg-line hover:text-ink focus-visible:-outline-offset-2! disabled:opacity-50"
      >
        <Exit />
        {leaving ? "Signing out…" : failed ? "Try again" : "Sign out"}
      </button>
    </section>
  );
}
