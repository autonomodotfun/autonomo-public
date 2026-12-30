"use client";

import { useState } from "react";
import { APPS, useCopyAddress } from "@/app/connect/app-buttons";
import { CopyButton } from "@/components/copy-button";
import { PageLink } from "@/components/page-link";
import { TOKEN } from "@/lib/constants";

// Under an answer: how to ask the same thing in the visitor's own AI app, where Autonomo stays (src/lib/connect). One line
// until it is opened. When the day's free questions are used, it is open, since that is the way to go on.

export function AskInApp({ text, used, what, free }: { text: string; /** The day's free ones are used. */ used: boolean; what: "questions" | "reports"; /** Holders have free calls there. */ free: boolean }) {
  const [opened, setOpened] = useState(false);
  const { copied, copy } = useCopyAddress();
  if (!opened && !used) {
    return (
      <p className="mt-4">
        <button type="button" onClick={() => setOpened(true)} className="min-h-11 text-left text-base text-ink underline decoration-faint underline-offset-4 hover:decoration-ink">
          Ask this in your own Claude, ChatGPT, Grok or Cursor
        </button>
      </p>
    );
  }
  return (
    <section className={`mt-8 rounded-lg border bg-surface p-4 sm:p-6 ${used ? "border-brand" : "border-line"}`}>
      <h3 className="heading text-2xl">{used ? "Keep going in your own AI app" : "Ask this in your own AI app"}</h3>
      <p className="mt-2 max-w-3xl text-base text-pretty text-muted">
        {used && `Today's free ${what} here are used. `}
        Add Autonomo once, and your app can use the same APIs whenever you ask.{" "}
        {free ? <>{TOKEN.symbol} holders sign once and use their holder calls every day. Others set a budget, from 1&nbsp;USDG.</> : <>You set a budget, from 1&nbsp;USDG.</>}
      </p>
      <ol className="mt-5 grid gap-6 lg:grid-cols-2 lg:gap-8">
        <li>
          <p className="text-base font-medium">1. Add it to your app</p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            {APPS.map((app) => (
              <a
                key={app.name}
                href={app.href}
                {...(app.href.startsWith("https:") && { target: "_blank", rel: "noopener noreferrer" })}
                onClick={app.copies && (() => copy(app.name))}
                aria-label={app.copies ? `Copy our address and open ${app.name}` : `Add to ${app.name}`}
                className={`flex min-h-12 items-center justify-center text-base ${app.main ? "btn-brand tracking-normal normal-case" : "rounded-md border border-line font-medium hover:border-faint"}`}
              >
                {app.name}
              </a>
            ))}
          </div>
          <p className="mt-2 text-sm text-muted" aria-live="polite">
            {copied
              ? `Address copied. ${APPS.find((a) => a.name === copied)?.about} Then press Connect.`
              : `Then press Connect in your app and ${free ? "connect your wallet" : "pick a budget"}. Done already? Go to step 2.`}
          </p>
        </li>
        <li className="min-w-0">
          <p className="text-base font-medium">2. Paste the question</p>
          <div className="mt-3 flex items-start gap-3 rounded-md border border-line bg-bg p-3">
            <p className="min-w-0 flex-1 text-base leading-relaxed [overflow-wrap:anywhere] select-all">{text}</p>
            <CopyButton text={text} label="Copy the question" className="min-h-11 shrink-0 cursor-pointer rounded-md border border-line px-4 text-base font-medium hover:border-faint" />
          </div>
          <p className="mt-2 text-sm text-muted">{free ? "Holder calls come first. Past them, each answer costs a few cents, from your budget." : "Each answer costs a few cents, from your budget."}</p>
        </li>
      </ol>
      <p className="mt-5 text-sm text-muted">
        <PageLink href="/connect" className="underline decoration-faint underline-offset-4 hover:text-ink">
          How connecting works
        </PageLink>
      </p>
    </section>
  );
}
