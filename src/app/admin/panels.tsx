import type { ReactNode } from "react";

// Every section of /admin is three panels side by side, like the "List your API" page: pick something, look at it,
// decide. Together they're as wide as the site's header. Below xl they're one column, where a list and what's picked
// from it take turns: `away` leaves a panel out there.

/** The panels, down to the footer (whose top margin is taken back). */
export function Panels({ children }: { children: ReactNode }) {
  return (
    <div className="-mb-24 border-line text-base max-xl:border-b xl:mx-auto xl:grid xl:min-h-[calc(100dvh-8.625rem)] xl:max-w-6xl xl:grid-cols-[20rem_28rem_minmax(0,1fr)] xl:px-6 xl:text-[17px]">{children}</div>
  );
}

/**
 * One of the three. `n` is its place, `aside` what's on the right of its title. `list` keeps the first panel's list on
 * the screen beside a long second one, scrolling by itself. `live`: false while there's nothing to show in it.
 */
export function Panel({
  n,
  title,
  aside,
  back,
  away = false,
  live = true,
  list = false,
  children,
}: {
  n: 1 | 2 | 3;
  title: ReactNode;
  aside?: ReactNode;
  back?: ReactNode;
  away?: boolean;
  live?: boolean;
  list?: boolean;
  children?: ReactNode;
}) {
  const place = n === 1 ? "xl:border-l-0 xl:pr-7 xl:pl-0" : n === 2 ? "xl:px-7" : "xl:pr-0 xl:pl-7";
  return (
    <section
      aria-labelledby={`panel-${n}`}
      className={`min-w-0 border-line px-4 sm:px-6 xl:border-l ${place} ${n > 1 ? "max-xl:border-t" : ""} ${back ? "max-xl:border-t-0" : ""} ${away || !live ? "max-xl:hidden" : ""}`}
    >
      <div className={`flex flex-col py-6 xl:py-9 ${n === 2 ? "" : "xl:sticky xl:top-18"} ${list ? "xl:h-[calc(100dvh-8.625rem)]" : ""}`}>
        {back && <div className="mb-4 xl:hidden">{back}</div>}
        <div className="flex items-baseline justify-between gap-4">
          <h2 id={`panel-${n}`} className={`min-w-0 text-lg font-semibold tracking-tight break-words xl:text-[22px] ${live ? "" : "text-muted"}`}>
            <span className={`mr-2.5 ${live ? "text-accent" : ""}`}>{n}</span>
            {title}
          </h2>
          {aside && <div className="shrink-0">{aside}</div>}
        </div>
        {children && <div className={`mt-4 flex min-w-0 flex-col gap-5 xl:mt-6 ${list ? "min-h-0 flex-1" : ""}`}>{children}</div>}
      </div>
    </section>
  );
}

/** A list to pick from. In a `list` panel it's the part that scrolls. */
export const Picks = ({ children }: { children: ReactNode }) => <ul className="-mx-3.5 min-h-0 xl:flex-1 xl:overflow-y-auto xl:[scrollbar-width:thin]">{children}</ul>;

/** The look of one line of `Picks`. */
export const pickClass = (on: boolean) => `flex w-full items-center gap-3.5 border-t px-3.5 py-3 text-left ${on ? "border-transparent bg-surface shadow-[inset_3px_0_0_var(--color-brand)]" : "border-line hover:bg-surface"}`;

/** What a line of `Picks` says: a name, a word under it, and how it stands on the right. */
export function PickText({ name, about, state }: { name: ReactNode; about: ReactNode; state?: ReactNode }) {
  return (
    <>
      <span className="min-w-0 flex-1">
        <span className="block font-semibold break-words">{name}</span>
        <span className="block text-base text-muted">{about}</span>
      </span>
      {state && <span className="shrink-0 text-base">{state}</span>}
    </>
  );
}

/** Lines of facts: what it is on the left, the fact on the right. */
export const Facts = ({ children }: { children: ReactNode }) => <dl>{children}</dl>;
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-5 border-t border-line py-2.5 first:border-0">
      <dt className="shrink-0 text-ink/80">{label}</dt>
      <dd className="min-w-0 text-right break-words">{children}</dd>
    </div>
  );
}

/** A box with its name above it, and what's on the right of the name. */
export function Field({ label, aside, children }: { label: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <label className="block">
        <span className="mb-1.5 block text-base text-ink/90">{label}</span>
        {children}
      </label>
      {aside && <div className="mt-1.5 text-base">{aside}</div>}
    </div>
  );
}

/** How a box to type in looks. */
export const box = "block min-h-12 w-full rounded-md border border-faint/60 bg-surface px-3.5 text-base placeholder:text-muted";
/** The same for an address, a path or a wallet. */
export const codeBox = `${box} font-mono`;

/** A title inside a panel. */
export const Sub = ({ children }: { children: ReactNode }) => <h3 className="font-semibold">{children}</h3>;

/** A plain sentence. */
export const Note = ({ warn = false, children }: { warn?: boolean; children: ReactNode }) => <p className={`text-base break-words ${warn ? "text-warn" : "text-ink/80"}`}>{children}</p>;

/** How a small underlined step looks. */
export const quiet = "cursor-pointer underline decoration-faint underline-offset-4 hover:decoration-ink";
