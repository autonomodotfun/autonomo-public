import type { ReactNode } from "react";

/** A date and time the way the admin pages show them: 2026-11-14 09:30, in UTC. */
export const when = (d: Date) => d.toISOString().slice(0, 16).replace("T", " ");

/** One labelled line of a card. */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-3 sm:grid-cols-[7rem_1fr]">
      <dt className="text-faint">{label}</dt>
      <dd className="min-w-0 font-mono break-all">{children}</dd>
    </div>
  );
}

/** A section's title and what it's for. */
export function Title({ children, about }: { children: ReactNode; about?: ReactNode }) {
  return (
    <>
      <h2 className="text-lg font-semibold">{children}</h2>
      {about && <p className="mt-1 max-w-3xl text-sm text-muted">{about}</p>}
    </>
  );
}

export function Tag({ tone, children }: { tone: "ok" | "warn" | "muted"; children: ReactNode }) {
  const color = tone === "ok" ? "border-green-600 text-green-700 dark:border-green-400 dark:text-green-400" : tone === "warn" ? "border-warn text-warn" : "border-line text-muted";
  return <span className={`rounded-full border px-2 py-0.5 ${color}`}>{children}</span>;
}
