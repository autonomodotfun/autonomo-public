import { CopyButton } from "@/components/copy-button";
import { PageLink } from "@/components/page-link";
import PACKAGE from "../../../mcp-private/package.json";

// How to use a bought pass from an AI app. It can't go through Connect, and this says why: Connect runs on our server,
// which would then hold the pass and know whose questions are whose. So a program on the buyer's computer does it
// (mcp-private, with AUTONOMO_PASS_FILE), and there is nothing to connect here.

const ADD = `claude mcp add autonomo-pass -e AUTONOMO_PASS_FILE=/path/to/autonomo-private-pass.txt -- npx -y ${PACKAGE.name}@${PACKAGE.version}`;

export function PassInAi() {
  return (
    <section id="ai" className="mt-14 scroll-mt-24">
      <h2 className="heading text-2xl">Use your pass in your AI app</h2>
      <p className="mt-3 max-w-3xl text-muted">
        A small open-source program on your own computer keeps the pass, makes the proofs and asks for you. Claude Code, Codex, Cursor and other apps that
        run local MCP servers can use it.
      </p>
      <ol className="mt-5 max-w-3xl list-decimal space-y-2 pl-5 text-muted">
        <li>Put the pass file you saved on your computer, where only you can read it.</li>
        <li>Add the program to your AI app, with the path to that file. For Claude Code, copy the line below.</li>
        <li>Ask: &ldquo;Check this token privately.&rdquo;</li>
      </ol>
      <div className="mt-5 max-w-3xl">
        <pre className="rounded-lg border border-line p-4 font-mono text-sm whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">{ADD}</pre>
        <CopyButton text={ADD} label="Copy the line" className="mt-3 inline-flex min-h-11 cursor-pointer items-center rounded-md border border-line px-4 text-sm text-ink hover:border-faint" />
      </div>
      <ul className="mt-5 max-w-3xl list-disc space-y-2 pl-5 text-muted">
        <li>
          <b className="font-medium text-ink">Not through Connect.</b> <PageLink href="/connect" className="text-ink underline underline-offset-4">Connect</PageLink> runs on our server. If your pass were
          there, we could tell whose questions are whose.
        </li>
        <li>
          <b className="font-medium text-ink">Not on a phone.</b> The Claude and ChatGPT phone apps only reach servers, not a program of yours. On a phone, ask on this page.
        </li>
        <li>The same pass works here and there. Each finds out by itself which credits the other used.</li>
        <li>The AI app you use sees your question and the answer.</li>
        <li>It needs Node.js 22 or newer on Linux or macOS, or WSL on Windows.</li>
      </ul>
    </section>
  );
}
