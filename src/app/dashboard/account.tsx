"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { usePrivy } from "@privy-io/react-auth";
import { CopyButton } from "@/components/copy-button";
import { shortAddr } from "@/lib/gateway/gateway-format";
import { CopyIcon, Tick } from "./icons";

// Who is signed in, in one box: the name they know themselves by, their wallet with a copy button, and the way out.
// The session holds only the wallet's address. The name is what they signed in with, which Privy knows in the browser,
// so it joins a moment after the page does; a wallet sign-in has no name and shows the address in its place.

type Props = { owner: string; className?: string };

/** Whether the session is over. It isn't when the request didn't get through, such as with no connection. */
const endSession = () => fetch("/api/auth/logout", { method: "POST" }).then(
  (res) => res.ok,
  () => false,
);

/** For a wallet sign-in, on a deployment without Privy. */
export function Account(props: Props) {
  return <Box {...props} name={null} signOut={endSession} />;
}

/** With Privy: signs out of both Privy and the Autonomo session. */
export function PrivyAccount(props: Props) {
  const { user, logout } = usePrivy();
  // A browser can hold a Privy account and be signed in here with another wallet: that account's name isn't this one's.
  const theirs = user?.linkedAccounts.some((a) => a.type === "wallet" && a.address.toLowerCase() === props.owner);
  const name = theirs ? (user?.email?.address ?? user?.google?.email ?? (user?.twitter?.username ? `@${user.twitter.username}` : null)) : null;
  return <Box {...props} name={name} signOut={async () => (await Promise.all([endSession(), logout().catch(() => {})]))[0]} />;
}

function Box({ owner, name, signOut, className = "" }: Props & { name: string | null; signOut: () => Promise<boolean> }) {
  const router = useRouter();
  const [leaving, leave] = useTransition();
  const [failed, setFailed] = useState(false);
  return (
    <section aria-label="Your account" className={`flex items-center gap-3 rounded-xl border border-line bg-surface p-2.5 ${className}`}>
      <Face address={owner} className="size-11 max-[350px]:hidden" />
      <div className="min-w-0 flex-1">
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
        className="h-10 shrink-0 cursor-pointer rounded-md border border-line px-4 text-[15px] font-medium hover:border-faint disabled:opacity-50"
      >
        {leaving ? "Signing out…" : failed ? "Try again" : "Sign out"}
      </button>
    </section>
  );
}

/** A small picture made from an address, so an account is known at a glance: the same address, the same picture. */
function Face({ address, className }: { address: string; className: string }) {
  let h = 2166136261;
  for (const c of address) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  // Five rows of three squares, mirrored to five: each empty, half lit or lit.
  const squares = Array.from({ length: 15 }, (_, i) => {
    h = (h ^ (h << 13)) >>> 0;
    h ^= h >>> 17;
    h = (h ^ (h << 5)) >>> 0;
    return { x: i % 3, y: Math.floor(i / 3), light: [0, 0, 0.45, 1][h % 4] };
  });
  return (
    <span aria-hidden className={`block shrink-0 overflow-hidden rounded-lg bg-accent-soft ${className}`}>
      <svg viewBox="-1 -1 7 7" className="size-full text-brand" shapeRendering="crispEdges">
        {squares
          .filter((s) => s.light > 0)
          .map((s) => (
            <path key={`${s.x}${s.y}`} d={`M${s.x} ${s.y}h1v1h-1zM${4 - s.x} ${s.y}h1v1h-1z`} fill="currentColor" opacity={s.light} />
          ))}
      </svg>
    </span>
  );
}
