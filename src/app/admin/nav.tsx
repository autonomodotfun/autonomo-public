"use client";

import { useLinkStatus } from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useTransition } from "react";
import { Link } from "./link";
import { Spinner } from "./spinner";

export const SECTIONS = [
  { href: "/admin", label: "Review" },
  { href: "/admin/apis", label: "APIs" },
  { href: "/admin/directory", label: "Directory" },
  { href: "/admin/payouts", label: "Payouts" },
  { href: "/admin/router", label: "Router" },
  { href: "/admin/desk", label: "Desk" },
  { href: "/admin/history", label: "History" },
] as const;

/** The sections of /admin. The one being opened turns until it's there. `waiting` sits beside Review. */
export function AdminNav({ waiting }: { waiting: React.ReactNode }) {
  const path = usePathname();
  return (
    <nav aria-label="Admin sections" className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <ul className="flex gap-1 border-b border-line text-sm whitespace-nowrap">
        {SECTIONS.map(({ href, label }) => {
          const current = path === href;
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={current ? "page" : undefined}
                className={`-mb-px inline-flex items-center gap-2 border-b-2 px-3 py-2 ${current ? "border-brand font-medium text-ink" : "border-transparent text-muted hover:text-ink"}`}
              >
                {label}
                {href === "/admin" && waiting}
                <Opening />
              </Link>
            </li>
          );
        })}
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
export function RefreshButton() {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() => start(() => router.refresh())}
      className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-line px-3 py-1.5 text-sm hover:border-faint disabled:cursor-wait disabled:opacity-60"
    >
      {pending && <Spinner />}
      {pending ? "Refreshing…" : "Refresh"}
    </button>
  );
}
