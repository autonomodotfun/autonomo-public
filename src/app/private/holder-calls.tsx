import { CopyButton } from "@/components/copy-button";
import { TOKEN } from "@/lib/constants";
import PACKAGE from "../../../mcp-private/package.json";
import { AVERAGE_DAYS, HOLDER_TIERS } from "@/lib/private/holder-rules";

// Free private calls for holders: what they are and how to set them up. They are made by a program on the holder's own
// computer (mcp-private), so there is nothing to connect here, on purpose: this page would learn the wallet.

/** One version, not the newest: whoever read the code then keeps running what they read. */
const ADD = `claude mcp add autonomo-private -e AUTONOMO_HOLDER_KEY_FILE=/path/to/key.txt -- npx -y ${PACKAGE.name}@${PACKAGE.version}`;
const tokens = (n: number) => n.toLocaleString("en-US");

export function HolderCalls() {
  return (
    <section id="holders" className="mt-14 scroll-mt-24">
      <h2 className="heading text-2xl">Local mode, free for holders</h2>
      <p className="mt-3 max-w-3xl text-muted">
        A small open-source program on your own computer proves that you hold {TOKEN.symbol}, without saying which wallet is yours. Nothing to buy, nothing to connect, and no
        request to this site.
      </p>
      <div className="mt-5 grid max-w-3xl gap-6 sm:grid-cols-2">
        <div className="rounded-lg border border-line">
          <table className="w-full text-left text-sm">
            <thead className="text-faint">
              <tr>
                <th className="px-4 py-3 font-normal">{TOKEN.symbol} held</th>
                <th className="px-4 py-3 font-normal">Calls a week</th>
              </tr>
            </thead>
            <tbody>
              {[...HOLDER_TIERS].reverse().map((t) => (
                <tr key={t.minTokens} className="border-t border-line">
                  <th scope="row" className="px-4 py-3 font-normal text-ink">
                    {tokens(t.minTokens)}
                  </th>
                  <td className="px-4 py-3 text-ink">{t.calls}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="border-t border-line px-4 py-3 text-sm text-faint">Your average over the last {AVERAGE_DAYS} days counts, so a new holder&apos;s calls come after a few days. Most answers take one call, a Token Report five.</p>
        </div>
        <ol className="list-decimal space-y-2 pl-5 text-muted">
          <li>Use a wallet that only holds {TOKEN.symbol}, never your main one. Its key stays on your computer.</li>
          <li>Save its private key in a file only you can read.</li>
          <li>Add the program to your AI app. For Claude Code, copy the line below.</li>
          <li>Ask: &ldquo;Check this token privately.&rdquo;</li>
          <li className="list-none text-sm text-faint">It needs Node.js 22 or newer on Linux or macOS, or WSL on Windows. Not on a phone.</li>
        </ol>
      </div>
      <div className="mt-5 max-w-3xl">
        <pre className="whitespace-pre-wrap rounded-lg border border-line p-4 font-mono [overflow-wrap:anywhere] text-sm text-ink">{ADD}</pre>
        <CopyButton text={ADD} label="Copy the line" className="mt-3 inline-flex min-h-11 items-center rounded-md border border-line px-4 text-sm text-ink hover:border-faint" />
      </div>
      <ul className="mt-5 max-w-3xl list-disc space-y-2 pl-5 text-muted">
        <li>Autonomo sees your question, and that one of the wallets on the list is asking. Not which one, nor how much it holds.</li>
        <li>The relays see your IP address and when you ask, not the question. Autonomo and a relay together could link your address to your question.</li>
        <li>The AI app you use sees your question and the answer.</li>
        <li>Asking about your own wallet says who you are. So does asking the same thing on this site.</li>
        <li>Calls start again on Monday, 00:00 UTC. All holders together also have a limit for the week, so the calls can run out sooner.</li>
      </ul>
    </section>
  );
}
