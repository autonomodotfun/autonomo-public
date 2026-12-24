import type { ReactNode } from "react";

// The parts of the three panels on "List your API". Every box is the same size with the same text size.

/** A box to type in, or to read. `live`: false until the API has been read, when it's only an outline. */
export const boxClass = (live = true, wanted = false) =>
  `block w-full rounded-md border px-3.5 text-base xl:px-5 xl:text-[19px] placeholder:text-muted ${
    !live ? "border-dashed border-faint/60 bg-transparent" : wanted ? "border-brand bg-surface" : "border-faint/60 bg-surface"
  }`;
export const oneLineBox = "h-12 xl:h-15.5";

/** One of the three panels. On a phone, one that isn't live yet is only its title. */
export function Panel({ n, title, live = true, className = "", children }: { n: number; title: string; live?: boolean; className?: string; children: ReactNode }) {
  return (
    <section
      aria-labelledby={`panel-${n}`}
      className={`flex flex-col border-line px-4 py-6 sm:px-6 max-xl:not-first-of-type:border-t xl:border-l xl:px-7 xl:py-11 2xl:px-10 ${className}`}
    >
      <h2 id={`panel-${n}`} className={`text-lg font-semibold tracking-tight xl:text-[22px] ${live ? "" : "text-muted"}`}>
        <span className={`mr-2.5 ${live ? "text-accent" : ""}`}>{n}</span>
        {title}
      </h2>
      <fieldset disabled={!live} className={`mt-4 flex min-w-0 flex-1 flex-col gap-5 xl:mt-7 xl:gap-6 ${live ? "" : "text-muted [&_*]:text-inherit max-xl:hidden"}`}>
        {children}
      </fieldset>
    </section>
  );
}

/** A box with its name above it, what's on the right of the name, and what's wrong with it below. */
export function Field({ label, htmlFor, aside, error, className = "", children }: { label: string; htmlFor?: string; aside?: ReactNode; error?: string; className?: string; children: ReactNode }) {
  return (
    <div className={className}>
      <div className="mb-2 flex min-h-6 items-center justify-between gap-4 text-base text-ink/90 xl:text-[17px]">
        {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <p>{label}</p>}
        {aside && <div className="text-right whitespace-nowrap">{aside}</div>}
      </div>
      {children}
      {error && <Problem>{error}</Problem>}
    </div>
  );
}

/** A line of a checklist, the whole line of it to press. */
export function Tick({ on, live = true, onChange, children }: { on: boolean; live?: boolean; onChange: (on: boolean) => void; children: ReactNode }) {
  return (
    <label className={`flex items-center gap-3 xl:gap-3.5 xl:px-4.5! xl:text-[17px]! ${boxClass(live)} ${oneLineBox} ${live ? "cursor-pointer hover:border-faint" : ""} has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent`}>
      <input type="checkbox" checked={live && on} onChange={(e) => onChange(e.target.checked)} className="sr-only" />
      <span aria-hidden className={`grid size-6 shrink-0 place-items-center rounded-[5px] border text-sm font-bold ${live && on ? "border-brand bg-brand text-on-brand" : "border-faint"}`}>
        {live && on ? "✓" : ""}
      </span>
      <span className="min-w-0">{children}</span>
    </label>
  );
}

/** A quiet underlined button, for the small steps. */
export function Quiet({ className = "", ...props }: React.ComponentProps<"button">) {
  return <button type="button" className={`text-base underline decoration-faint underline-offset-4 hover:decoration-ink disabled:opacity-50 xl:text-[17px] ${className}`} {...props} />;
}

/** What went wrong, under the box it's about. */
export function Problem({ children }: { children: ReactNode }) {
  return <p className="mt-2 text-base text-warn xl:text-[17px]" role="alert">{children}</p>;
}

/** A plain sentence under a box. */
export const Note = ({ className = "", children }: { className?: string; children: ReactNode }) => <p className={`text-base text-ink/80 xl:text-[17px] ${className}`}>{children}</p>;
