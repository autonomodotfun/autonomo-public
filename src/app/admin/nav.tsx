"use client";

import { useLinkStatus } from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useTransition } from "react";
import { Link } from "./link";
import { Spinner } from "./spinner";

export const SECTIONS = [
  { href: "/admin", label: "Waiting" },
  { href: "/admin/listings", label: "Listings" },
  { href: "/admin/payouts", label: "Payouts" },
  { href: "/admin/router", label: "Router" },
  { href: "/admin/desk", label: "Desk" },
  { href: "/admin/history", label: "History" },
] as const;

/** The sections of /admin, in one bar under the site's header, with Refresh at its end. The section being opened turns
 * until it's there. `waiting` sits beside the first. */
export function AdminNav({ waiting }: { waiting: React.ReactNode }) {
  const path = usePathname();
  return (
    <nav aria-label="Admin sections" className="border-b border-line">
      <ul className="mx-auto grid max-w-6xl grid-cols-4 px-2 text-base sm:flex sm:h-16 sm:gap-8 sm:px-6 xl:text-[17px]">
        {SECTIONS.map(({ href, label }) => {
          const current = path === href;
          return (
            <li key={href} className="grid sm:flex">
              <Link
                href={href}
                aria-current={current ? "page" : undefined}
                className={`inline-flex h-12 items-center justify-center gap-2 border-b-2 sm:-mb-px sm:h-16 ${current ? "border-brand font-semibold text-ink" : "border-transparent text-muted hover:text-ink"}`}
              >
                {label}
                {href === "/admin" && waiting}
                <Opening />
              </Link>
            </li>
          );
        })}
        <li className="grid sm:ml-auto sm:flex sm:items-center">
          <RefreshButton />
        </li>
      </ul>
    </nav>
  );
}

/** Inside a link: turns while the page it leads to loads. Takes its room only then. */
export function Opening() {
  const { pending } = useLinkStatus();
  return pending ? <Spinner className="size-3" /> : null;
}

/** Loads what's on the page again. */
function RefreshButton() {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() => start(() => router.refresh())}
      className="inline-flex cursor-pointer items-center justify-center gap-2 underline decoration-faint underline-offset-4 hover:decoration-ink disabled:cursor-wait disabled:opacity-60"
    >
      {pending && <Spinner />}
      Refresh
    </button>
  );
}
