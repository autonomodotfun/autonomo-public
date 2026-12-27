"use client";

import { useState } from "react";
import { CopyButton } from "@/components/copy-button";
import { APP_MCP_URL, CHATGPT_PLUGINS, claudeAddLink, cursorAppDeeplink, GROK_CONNECTORS } from "@/data/mcp-install";

// One button per AI app, on the start page (/connect), in the guide (/docs/mcp-hosted) and under the Playground's answers.
// Claude and Cursor open with everything filled in. ChatGPT and Grok can't be given an address, so their button copies it
// and opens the right screen.

type AppRow = { name: string; label: string; href: string; about: string; copies?: true; main?: true };

export const APPS: AppRow[] = [
  { name: "Claude", label: "Add to Claude", href: claudeAddLink(), about: "Opens Claude with everything filled in. You confirm.", main: true },
  { name: "Cursor", label: "Add to Cursor", href: cursorAppDeeplink(), about: "Opens Cursor, which asks before it adds anything." },
  { name: "ChatGPT", label: "Copy and open", href: CHATGPT_PLUGINS, about: "Press +, choose Add custom MCP server and paste our address.", copies: true },
  { name: "Grok", label: "Copy and open", href: GROK_CONNECTORS, about: "Press New Connector, then Custom, and paste our address.", copies: true },
];

const BUTTON = "inline-flex h-11 shrink-0 items-center justify-center px-5 text-sm no-underline sm:w-44";

/** Copies our address on the way to an app that can't be given it in a link. `copied` is the app it was copied for. */
export function useCopyAddress() {
  const [copied, setCopied] = useState<string | null>(null);

  // The link opens by itself; the address is copied on the way.
  function copy(name: string) {
    navigator.clipboard?.writeText(APP_MCP_URL).then(
      () => setCopied(name),
      () => {}, // Blocked by the browser: the address is written out on /connect.
    );
  }
  return { copied, copy };
}

export function AppButtons() {
  const { copied, copy } = useCopyAddress();

  return (
    <ul className="list-none divide-y divide-line rounded-xl border border-line p-0">
      {APPS.map((app) => (
        <li key={app.name} className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
          <div className="min-w-0">
            <p className="font-semibold text-ink">{app.name}</p>
            <p className="mt-1 text-sm leading-relaxed text-muted" aria-live="polite">
              {copied === app.name && <span className="text-ink">Address copied. </span>}
              {app.about}
            </p>
          </div>
          <a
            href={app.href}
            // Cursor's link opens the app, not a page.
            {...(app.href.startsWith("https:") && { target: "_blank", rel: "noopener noreferrer" })}
            onClick={app.copies && (() => copy(app.name))}
            aria-label={app.copies ? `Copy our address and open ${app.name}` : undefined}
            className={app.main ? `btn-brand ${BUTTON}` : `${BUTTON} rounded-md border border-line font-medium text-ink hover:border-faint`}
          >
            {app.label}
          </a>
        </li>
      ))}
      <li className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
        <div className="min-w-0">
          <p className="font-semibold text-ink">Our address</p>
          <p className="mt-1 font-mono text-sm break-all text-muted select-all">{APP_MCP_URL}</p>
        </div>
        <CopyButton text={APP_MCP_URL} label="Copy our address" className={`${BUTTON} cursor-pointer rounded-md border border-line font-medium text-ink hover:border-faint`} />
      </li>
    </ul>
  );
}
