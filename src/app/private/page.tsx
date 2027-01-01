import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageHead } from "@/components/page-head";
import { reportShareOn } from "@/lib/agent/report-share";
import { TOKEN } from "@/lib/constants";
import { listAutonomoGateways } from "@/lib/directory/queries";
import { isOfficial } from "@/lib/gateway/gateway";
import { OFFICIAL_PATHS } from "@/lib/gateway/official-paths";
import { holderMinUsd } from "@/lib/payments/holder-rules";
import { retrySoon } from "@/lib/prerender";
import { holderCallsOn } from "@/lib/private/holder-gateway";
import { holderPassOn, passHome, passLine } from "@/lib/private/pass-chain";
import { passCredits } from "@/lib/private/pass-gateway";
import { PASS_CREDITS } from "@/lib/private/pass-rules";
import { HolderCalls } from "./holder-calls";
import { PassInAi } from "./pass-in-ai";
import { PrivatePass, type PassApi } from "./private-pass";

// Private calls (src/lib/private): buy a pass, then ask the official APIs without showing which wallet asks. The page
// answers 404 until PRIVATE_PASS or HOLDER_PRIVATE_CALLS is on, and shows the one that is. What it says is hidden, and
// what isn't, is the table below: when either changes, change the table.

export function generateMetadata(): Metadata {
  if (!passHome() && !holderCallsOn()) return { robots: { index: false } };
  return { title: "Private calls", description: "Call Autonomo's APIs without showing which wallet is asking.", referrer: "no-referrer" };
}

export const revalidate = 300;

/** Need a query, which the page has no fields for. Sell Check and Trade Check ask for the caller's own wallet, which would say who is asking. */
const NEEDS_QUERY = new Set(["sell-check", "trade-check", "token-compare", "tx-preview", "endpoint-health", "website-check", "page-reader", "tokyo-futuro-job-finder", "public-data", "safe-swap"]);

/** The APIs the page can ask: those with one path that takes one thing or nothing. The others take a pass from code. */
async function apis(): Promise<PassApi[]> {
  try {
    const all = await listAutonomoGateways();
    return all.flatMap((g) => {
      const credits = passCredits({ slug: g.slug, status: "active", priceUsd: g.priceUsd }, isOfficial(g));
      // The path that takes something first (/gap/:token), and only then the one without (/gap, which needs a query).
      const paths = OFFICIAL_PATHS[g.slug]?.filter((p) => p.split(":").length <= 2) ?? [];
      const path = paths.find((p) => p.includes(":")) ?? paths[0];
      if (!credits || !path || NEEDS_QUERY.has(g.slug)) return [];
      return [{ slug: g.slug, name: g.name, credits, path, needs: /:(\w+)/.exec(path)?.[1] ?? null }];
    });
  } catch {
    await retrySoon();
    return [];
  }
}

type Seen = "Hidden" | "Visible" | "In part";
/** What, for everyone, for Autonomo, and for a relay. */
const rows = (line: boolean): [string, Seen, Seen, Seen][] => [
  ["Which wallet is asking", "Hidden", "Hidden", "Hidden"],
  ["That your wallet bought a pass", "Visible", "Visible", "Visible"],
  ["Which API you call, and what you ask", "Hidden", "Visible", "Hidden"],
  ["When you call", "Hidden", "Visible", "Visible"],
  ["Your IP address", "Hidden", line ? "In part" : "Visible", "Visible"],
];

export default async function PrivatePage() {
  const home = passHome();
  const holders = holderCallsOn();
  if (!home) {
    if (!holders) notFound();
    return (
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <PageHead label="Private calls" title="Ask without showing your wallet">
          Holders of {TOKEN.symbol} get free calls each week. Each proves they hold it, without saying who they are.
        </PageHead>
        <HolderCalls />
      </div>
    );
  }
  const line = passLine();
  return (
    <div className="mx-auto max-w-6xl px-4 sm:px-6">
      <PageHead label="Private calls" title="Ask without showing your wallet">
        {holders ? (
          <>
            Buy a pass once, and each call proves you have one, without saying which. Holders of {TOKEN.symbol} also get free calls with{" "}
            <a href="#holders" className="text-ink underline underline-offset-4">
              local mode
            </a>
            .
          </>
        ) : (
          "Buy a pass once. Each call then proves you have one, without saying which."
        )}
      </PageHead>

      <PrivatePass home={home} apis={await apis()} holderPrice={holderPassOn()} holderUsd={holderMinUsd()} line={line} share={reportShareOn()} />

      <PassInAi />

      {holders && <HolderCalls />}

      <h2 className="heading mt-14 text-2xl">{holders ? "Who sees what with a pass" : "Who sees what"}</h2>
      <div className="mt-4 max-w-3xl overflow-x-auto rounded-lg border border-line">
        <table className="w-full min-w-[22rem] text-left text-sm">
          <thead className="text-faint">
            <tr>
              <th className="px-4 py-3 font-normal">
                <span className="sr-only">What</span>
              </th>
              <th className="px-3 py-3 font-normal">Everyone</th>
              <th className="px-3 py-3 font-normal">Autonomo</th>
              {line && <th className="px-3 py-3 font-normal">Relays</th>}
            </tr>
          </thead>
          <tbody>
            {rows(line !== null).map(([what, everyone, us, relays]) => (
              <tr key={what} className="border-t border-line">
                <th scope="row" className="px-4 py-3 font-normal text-ink">
                  {what}
                </th>
                {(line ? [everyone, us, relays] : [everyone, us]).map((v, i) => (
                  <td key={i} className={`px-3 py-3 ${v === "Hidden" ? "text-muted" : "text-warn"}`}>
                    {v}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2 className="heading mt-12 text-2xl">{holders ? "Good to know about the pass" : "Good to know"}</h2>
      <ul className="mt-4 max-w-3xl list-disc space-y-2 pl-5 text-muted">
        <li>You hide among everyone who bought a pass. The more passes sold, the better it hides you.</li>
        <li>Wait a while between buying a pass and using it. A call seconds after a purchase is easy to guess.</li>
        {line ? (
          <>
            <li>
              Through the relays, your question reaches Autonomo without your IP address. Autonomo&apos;s host still sees your address when you open this page,
              so a call made while few people are here can be guessed.
            </li>
            <li>The relays are run by other people. Autonomo and a relay together could link your address to your question.</li>
            <li>
              To never connect to this site, ask with the{" "}
              <a href="#ai" className="text-ink underline underline-offset-4">
                program on your computer
              </a>
              . Making a public link to a report does connect to it.
            </li>
          </>
        ) : (
          <li>
            Autonomo&apos;s host sees your IP address. If you buy and call from the same connection, it could link the two. Use a VPN or Tor for one of them if
            that matters to you.
          </li>
        )}
        <li>
          Before each call this page reads the list of passes from {TOKEN.chainName}&apos;s public node. The node sees your IP address and when you read it, not
          what you ask.
        </li>
        <li>Asking about your own wallet says who you are.</li>
        <li>
          A pass has {PASS_CREDITS} credits. Most calls cost one, a Token Report ten. A call the API fails costs nothing.
        </li>
        <li>Half of a pass&apos;s price buys {TOKEN.symbol} and burns it. Passes can&apos;t be refunded.</li>
        <li>The pass is a secret on your device. Save it: nobody can recover it, and whoever has it can use it.</li>
      </ul>
      {line && (
        <dl className="mt-6 max-w-3xl space-y-2 text-sm">
          <div>
            <dt className="text-faint">The private line&apos;s key</dt>
            <dd className="break-all font-mono text-muted">{line.key}</dd>
          </div>
          <div>
            <dt className="text-faint">Relays</dt>
            <dd className="break-all font-mono text-muted">{line.relays.join(", ")}</dd>
          </div>
        </dl>
      )}
      <p className="mt-6 max-w-3xl text-sm text-faint">
        The proofs use Semaphore&apos;s circuit. {line ? "Messages to the relays are encrypted with NIP-44, a public standard. " : ""}
      </p>
    </div>
  );
}
