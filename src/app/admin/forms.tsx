"use client";

import Form from "next/form";
import { createContext, useContext, useState, useTransition } from "react";
import { useFormStatus } from "react-dom";
import type { ActionResult } from "@/lib/admin/review";
import { Spinner } from "./spinner";
import { useToast } from "./toasts";

// Every button in /admin goes through these, so each one shows a spinner from the click until the page has the
// result, can't be pressed twice, and says what came of it.

export type AdminAction = (form: FormData) => Promise<ActionResult>;

const Pending = createContext<{ pending: boolean; by: string | null }>({ pending: false, by: null });

/**
 * A form around an admin action. Its buttons are `SubmitButton`s. What was typed stays there when the action fails, and
 * when it succeeds unless `clears` is set.
 */
export function ActionForm<R extends ActionResult>({
  action,
  onDone,
  clears = false,
  children,
  ...rest
}: { action: (form: FormData) => Promise<R>; onDone?: (result: R) => void; clears?: boolean; children: React.ReactNode } & Omit<React.ComponentProps<"form">, "action" | "onSubmit">) {
  const [pending, start] = useTransition();
  const [by, setBy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();

  function submit(e: React.SubmitEvent<HTMLFormElement>) {
    // Handled here rather than by the action itself, which would clear what was typed, even after an error.
    e.preventDefault();
    if (pending) return;
    const submitter = e.nativeEvent instanceof SubmitEvent ? (e.nativeEvent.submitter as HTMLButtonElement | null) : null;
    const form = e.currentTarget;
    const data = new FormData(form, submitter);
    setBy(submitter?.id || null);
    setError(null);
    start(async () => {
      let result: R;
      try {
        result = await action(data);
      } catch (err) {
        console.error(err);
        setError("That didn't go through. Reload the page to see whether it was saved, then try again.");
        return;
      }
      if (result.ok) {
        toast(result);
        if (clears) form.reset();
      } else setError(result.message);
      onDone?.(result);
    });
  }

  return (
    <form {...rest} action={action as (form: FormData) => void} onSubmit={submit} aria-busy={pending}>
      <Pending value={{ pending, by }}>{children}</Pending>
      {error && (
        <p role="alert" className="mt-2 w-full text-base break-words text-warn">
          {error}
        </p>
      )}
    </form>
  );
}

const LOOKS = {
  brand: "btn-brand",
  plain: "rounded-md border border-faint/60 font-medium hover:border-faint",
  quiet: "underline decoration-faint underline-offset-4 hover:decoration-ink",
} as const;

/** A button that sends its form. While it does, it turns and reads `busy`; the form's other buttons wait. */
export function SubmitButton({
  children,
  busy,
  look = "plain",
  className = "min-h-12 px-5",
  ...rest
}: { children: React.ReactNode; busy: string; look?: keyof typeof LOOKS } & Omit<React.ComponentProps<"button">, "type">) {
  const { pending, by } = useContext(Pending);
  const status = useFormStatus();
  const waiting = pending || status.pending;
  // With several buttons in a form, only the pressed one turns.
  const turning = waiting && (!by || !rest.id || by === rest.id);
  return (
    <button {...rest} disabled={waiting || rest.disabled} className={`inline-flex cursor-pointer items-center justify-center gap-2 disabled:cursor-wait disabled:opacity-60 ${LOOKS[look]} ${className}`}>
      {turning && <Spinner />}
      {turning ? busy : children}
    </button>
  );
}

/** A setting that is on or off, as a line with its switch. Pressing it does what `action` does with `fields`. */
export function Switch({ label, note, on, action, fields }: { label: string; note?: string; on: boolean; action: AdminAction; fields: Record<string, string | number> }) {
  return (
    <ActionForm action={action} className="border-t border-line py-3.5 first:border-0">
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <div className="flex items-center justify-between gap-4">
        <span className="min-w-0">
          {label}
          {note && <span className="block text-base text-muted">{note}</span>}
        </span>
        <Knob label={label} on={on} />
      </div>
    </ActionForm>
  );
}

/** The switch itself. It moves when it's pressed, and turns until the page has the result. */
function Knob({ label, on }: { label: string; on: boolean }) {
  const { pending } = useContext(Pending);
  const shown = pending ? !on : on;
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={pending}
      className={`flex h-7 w-12.5 shrink-0 cursor-pointer items-center rounded-full p-0.75 transition-colors disabled:cursor-wait ${shown ? "justify-end bg-brand" : "bg-faint/50"}`}
    >
      <span className={`grid size-5.5 place-items-center rounded-full ${shown ? "bg-on-brand text-brand" : "bg-muted text-bg"}`}>{pending && <Spinner />}</span>
    </button>
  );
}

/** A search or lookup that changes the address. Its `SubmitButton` turns until the results are in. Nothing is loaded ahead (see link.tsx). */
export function LookupForm({ action, children, className }: { action: string; children: React.ReactNode; className?: string }) {
  return (
    <Form action={action} scroll={false} prefetch={false} className={className}>
      {children}
    </Form>
  );
}
