import Link from "next/link";
import { PageHead } from "@/components/page-head";
import { AppButtons } from "./app-buttons";

// What /connect shows to someone who came by themselves, not from an app: how to add Autonomo to theirs.

const STEPS = [
  { title: "Ask something free", text: "\u201cUse Autonomo to find APIs about token risk.\u201d No wallet needed." },
  { title: "Then something paid", text: "\u201cUse Autonomo to show the newest launches on Robinhood Chain.\u201d Your app shows a Connect button." },
  { title: "Pick a budget", text: "5, 25 or 100 USDG, or your own amount, confirmed in your wallet, with a little ETH on Robinhood Chain for the network fee." },
];

export function StartPage() {
  return (
    <div className="mx-auto max-w-3xl px-4 pb-24 sm:px-6">
      <PageHead label="Connect" title="Use Autonomo in your AI app">
        Ask Claude, Cursor, ChatGPT or Grok about tokens, wallets and markets. Answers cost a few cents, from a budget you set.
      </PageHead>

      <AppButtons />

      <h2 className="heading mt-14 text-2xl">Once it&apos;s added</h2>
      <ol className="mt-6 grid gap-8 sm:grid-cols-3">
        {STEPS.map((s, i) => (
          <li key={s.title}>
            <p className="font-mono text-xs text-accent">{i + 1}</p>
            <p className="mt-2 font-semibold text-ink">{s.title}</p>
            <p className="mt-1 text-sm leading-relaxed text-muted">{s.text}</p>
          </li>
        ))}
      </ol>

      <p className="mt-10 border-t border-line pt-6 text-sm leading-relaxed text-muted">
        Your money stays in your wallet until an answer arrives, and the app can&apos;t send, swap or withdraw it. Stop at any time on{" "}
        <Link href="/connect/apps" className="text-ink underline underline-offset-2">
          Connected apps
        </Link>
        . More in the{" "}
        <Link href="/docs/mcp-hosted#connect-app" className="text-ink underline underline-offset-2">
          guide
        </Link>
        .
      </p>
    </div>
  );
}
