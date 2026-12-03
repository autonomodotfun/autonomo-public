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
        <p role="alert" className="w-full text-sm break-words text-warn">
          {error}
        </p>
      )}
    </form>
  );
}

const LOOKS = {
  brand: "btn-brand",
  plain: "rounded-md border border-line hover:border-faint",
  quiet: "text-warn underline",
} as const;

/** A button that sends its form. While it does, it turns and reads `busy`; the form's other buttons wait. */
export function SubmitButton({
  children,
  busy,
  look = "plain",
  className = "px-3 py-1.5 text-sm",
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

/** A search or lookup that changes the address. Its `SubmitButton` turns until the results are in. Nothing is loaded ahead (see link.tsx). */
export function LookupForm({ action, children, className }: { action: string; children: React.ReactNode; className?: string }) {
  return (
    <Form action={action} scroll={false} prefetch={false} className={className}>
      {children}
    </Form>
  );
}
