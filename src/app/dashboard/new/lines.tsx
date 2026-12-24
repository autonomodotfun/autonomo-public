import type { ReactNode } from "react";

// The parts of the list on "List your API": one line per thing, and the pills for what agents can pay with.

/** A quiet underlined button, for "Change" and the other small steps. */
export function Quiet({ className = "", ...props }: React.ComponentProps<"button">) {
  return (
    <button
      type="button"
      className={`min-h-11 text-base underline decoration-faint underline-offset-4 hover:decoration-ink disabled:opacity-50 ${className}`}
      {...props}
    />
  );
}

/** One line of the list: its name, its value (or the box to change it), and the button at the end. */
export function Line({ label, htmlFor, action, error, children }: { label: string; htmlFor?: string; action?: ReactNode; error?: string; children: ReactNode }) {
  const name = "col-span-2 text-base text-muted sm:col-span-1 sm:text-lg";
  return (
    <div className="grid min-h-19 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-5 border-b border-line py-3 sm:grid-cols-[11.5rem_minmax(0,1fr)_auto]">
      {htmlFor ? (
        <label htmlFor={htmlFor} className={name}>{label}</label>
      ) : (
        <p className={name}>{label}</p>
      )}
      <div className={`min-w-0 text-lg ${action ? "" : "col-span-2"}`}>
        {children}
        {error && <p className="mt-2 text-base text-warn" role="alert">{error}</p>}
      </div>
      {action}
    </div>
  );
}

/** A coin agents can pay with: on or off. */
export function Pill({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`min-h-11 rounded-full border px-4.5 text-base whitespace-nowrap ${on ? "border-brand bg-accent-soft" : "border-line text-muted hover:border-faint hover:text-ink"}`}
    >
      <span aria-hidden className={`mr-2 font-semibold ${on ? "text-accent" : ""}`}>{on ? "✓" : "+"}</span>
      {children}
    </button>
  );
}

/** What went wrong with a test call, under the box it came from. */
export function Problem({ children }: { children: ReactNode }) {
  return <p className="mt-4 max-w-3xl text-lg text-warn" role="alert">{children}</p>;
}
