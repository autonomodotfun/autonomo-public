"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { usePrivy } from "@privy-io/react-auth";
import { CopyButton } from "@/components/copy-button";
import { shortAddr } from "@/lib/gateway/gateway-format";
import { CopyIcon, Tick, Wallet } from "./icons";

// Who is signed in, in one row: their wallet's address with a button to copy it, and the way out. The address is what
// the session holds and where their APIs get paid unless they choose a Safe, however they signed in.

type Props = { owner: string };

/** Whether the session is over. It isn't when the request didn't get through, such as with no connection. */
const endSession = () => fetch("/api/auth/logout", { method: "POST" }).then(
  (res) => res.ok,
  () => false,
);

/** For a wallet sign-in, on a deployment without Privy. */
export function Account(props: Props) {
  return <Row {...props} signOut={endSession} />;
}

/** With Privy: signs out of both Privy and the Autonomo session. */
export function PrivyAccount(props: Props) {
  const { logout } = usePrivy();
  return <Row {...props} signOut={async () => (await Promise.all([endSession(), logout().catch(() => {})]))[0]} />;
}

function Row({ owner, signOut }: Props & { signOut: () => Promise<boolean> }) {
  const router = useRouter();
  const [leaving, leave] = useTransition();
  const [failed, setFailed] = useState(false);
  return (
    <section aria-label="Your account" className="flex items-center gap-3.5 sm:gap-4">
      <span aria-hidden className="grid size-11 shrink-0 place-items-center rounded-full bg-brand text-on-brand max-[350px]:hidden sm:size-[52px]">
        <Wallet />
      </span>
      <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
        <p className="truncate font-mono text-[17px] font-semibold sm:text-xl" title={owner}>
          <span className="sr-only">Signed in with wallet </span>
          {shortAddr(owner)}
        </p>
        <CopyButton
          text={owner}
          label="Copy your wallet address"
          caption={<><CopyIcon /><span className="max-sm:hidden">Copy</span></>}
          done={<><Tick /><span className="max-sm:hidden">Copied</span></>}
          className="relative flex h-8 shrink-0 cursor-pointer items-center gap-2 rounded-md px-2 text-[15px] text-muted after:absolute after:-inset-1.5 hover:bg-line hover:text-ink"
        />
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
        className="h-11 shrink-0 cursor-pointer rounded-md border border-line px-4 text-[15px] font-medium hover:border-faint disabled:opacity-50 sm:h-10"
      >
        {leaving ? "Signing out…" : failed ? "Try again" : "Sign out"}
      </button>
    </section>
  );
}
