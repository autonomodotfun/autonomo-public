import type { ReactNode } from "react";
import { PageLink } from "@/components/page-link";

// The top every page shares: a label, a big short title, one sentence anyone understands, one main action with at most
// one quiet link, and one live number. Details go further down the page, or into a <HowItWorks> fold.

type Go = { href: string; label: string };

export function PageHead({
  label,
  title,
  children,
  action,
  link,
  live,
  aside,
  below,
}: {
  /** Where the visitor is, in a few words. */
  label: string;
  title: ReactNode;
  /** The one sentence: 20 words at most. */
  children: ReactNode;
  action?: Go;
  link?: Go;
  /** One number that shows the place is real and busy, with what it counts in a few words. */
  live?: { kicker: string; value: string; note: ReactNode };
  /** Something else for that place, in a box of its own: the token's address. */
  aside?: ReactNode;
  /** Something to use right away, under the sentence: a search box. */
  below?: ReactNode;
}) {
  return (
    <header className="grid gap-10 pt-14 pb-12 sm:pt-20 sm:pb-16 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end lg:gap-16 lg:pt-24">
      <div className="min-w-0">
        <p className="font-mono text-xs tracking-wide text-accent uppercase">{label}</p>
        <h1 className="heading page-title mt-4">{title}</h1>
        <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted">{children}</p>
        {(action || link) && (
          <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-3">
            {action && (
              <PageLink href={action.href} className="btn-brand flex h-12 items-center px-6 text-sm">
                {action.label}
              </PageLink>
            )}
            {link && (
              <PageLink href={link.href} className="text-sm text-muted underline-offset-4 hover:text-ink hover:underline">
                {link.label} <span aria-hidden>→</span>
              </PageLink>
            )}
          </div>
        )}
        {below && <div className="mt-8">{below}</div>}
      </div>
      {live && (
        <div className="border-l-4 border-brand py-1.5 pl-5 lg:w-72">
          <p className="flex items-center gap-2 font-mono text-[11px] tracking-wide text-faint uppercase">
            <span aria-hidden className="size-2 rounded-full bg-green-600 dark:bg-green-400" />
            {live.kicker}
          </p>
          <p className="heading mt-3 text-5xl leading-none">{live.value}</p>
          <p className="mt-3 text-[15px] leading-snug text-muted">{live.note}</p>
        </div>
      )}
      {aside && <div className="min-w-0 lg:w-[29.5rem]">{aside}</div>}
    </header>
  );
}

/** A section's title, with one plain sentence under it and an optional quiet link on the right. */
export function SectionHead({ title, children, link }: { title: ReactNode; children?: ReactNode; link?: Go }) {
  return (
    <div className="reveal flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
      <div className="min-w-0">
        <h2 className="heading section-title">{title}</h2>
        {children && <p className="mt-3 max-w-2xl text-muted">{children}</p>}
      </div>
      {link && (
        <PageLink href={link.href} className="text-sm text-muted underline-offset-4 hover:text-ink hover:underline">
          {link.label} <span aria-hidden>→</span>
        </PageLink>
      )}
    </div>
  );
}

/** Something most visitors don't need, one click away: a full table, a long explanation. */
export function Fold({ title, children, className = "" }: { title: ReactNode; children: ReactNode; className?: string }) {
  return (
    <details className={`reveal group rounded-lg border border-line bg-surface ${className}`}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 font-semibold [&::-webkit-details-marker]:hidden">
        {title}
        <span aria-hidden className="font-mono text-lg leading-none text-muted transition-transform group-open:rotate-45">
          +
        </span>
      </summary>
      <div className="border-t border-line">{children}</div>
    </details>
  );
}

/** The long explanation a page used to open with, folded away under its plain sentence. */
export function HowItWorks({ title = "How this works", children, className }: { title?: string; children: ReactNode; className?: string }) {
  return (
    <Fold title={title} className={className}>
      <div className="max-w-3xl space-y-3 px-5 py-4 text-[15px] leading-relaxed text-muted">{children}</div>
    </Fold>
  );
}
