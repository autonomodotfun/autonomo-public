import type { Metadata } from "next";
import Link from "next/link";
import { PageLink } from "@/components/page-link";
import { TOKEN } from "@/lib/constants";
import { holderMinUsd } from "@/lib/payments/holder-rules";
import { passHome, passLine } from "@/lib/private/pass-chain";
import { holderCallsOn } from "@/lib/private/holder-gateway";
import { HOLDER_TIERS } from "@/lib/private/holder-rules";
import { PASS_CREDITS } from "@/lib/private/pass-rules";
import { Code, Faq, Page, Section, Step, Table } from "../ui";

// Private calls (src/lib/private). What is hidden and what isn't is the table on /private: when that changes, change this.

export const metadata: Metadata = {
  title: "Private calls",
  description: `Call Autonomo's official APIs without showing which wallet is asking: buy a pass once on ${TOKEN.chainName}, and each call proves you have one without saying which.`,
};

/** With the live contract, key and relays filled in, so it can be copied as it is. */
function client() {
  const [home, line] = [passHome(), passLine()];
  return `git clone https://github.com/autonomodotfun/autonomo-public && cd autonomo-public && npm ci

export PRIVATE_PASS_ADDRESS=${home?.contract ?? "<the contract>"}
export PRIVATE_LINE_KEY=${line?.key ?? "<the private line's key>"}
export PRIVATE_LINE_RELAYS=${line?.relays.join(",") ?? "<the relays, separated by commas>"}

npx tsx scripts/private-call.ts pass.txt token-risk /risk/<token> 1`;
}

export default function PrivateGuidePage() {
  return (
    <Page title="Private calls">
      <p>
        A normal paid call shows which wallet paid for it. With a private call, you buy a <b>pass</b> once, and every call then proves that you have a pass
        without saying which one. The proof is made on your own device.
      </p>
      <p>
        It works for Autonomo&apos;s own <Link href="/docs/official-apis">official APIs</Link> up to $0.20 a call. The page{" "}
        <Link href="/private">Private calls</Link> has the ones that need an address or nothing at all. The command line also takes those with more to fill in.
      </p>

      <Section title="Make a private call">
        <Step n={1} title="Make your pass and save it">
          <p>
            Open <Link href="/private">Private calls</Link> and press <b>Make my pass</b>. The pass is a secret made in your browser. Save the file first:
            nobody can recover it for you, and whoever has it can use it.
          </p>
        </Step>
        <Step n={2} title="Buy it">
          <p>
            A pass costs 2 USDG on {TOKEN.chainName}, or 1 USDG if you held ${holderMinUsd()} of {TOKEN.symbol} on average yesterday. You also need a little
            ETH there for gas. Your wallet asks twice: to approve the USDG, then to buy.
          </p>
        </Step>
        <Step n={3} title="Wait a while, then ask">
          <p>
            A call seconds after a purchase is easy to guess, so give it some time. Then choose an API, leave <b>Send it without my IP address</b> on, and
            press <b>Ask privately</b>. An answer takes a few seconds, a Token Report longer.
          </p>
        </Step>
      </Section>

      <Section title="What a call costs">
        <p>
          A pass holds {PASS_CREDITS} credits. A call costs one credit per 2 cents of the API&apos;s price, rounded down, and at least one. A call the API
          fails costs nothing.
        </p>
        <Table
          rows={[
            ["Most APIs, up to $0.03 a call", "1 credit"],
            ["Token Report, $0.20", "10 credits"],
            ["APIs above $0.20 a call", "Can't be paid with a pass"],
          ]}
        />
        <p>
          A credit comes to 2 cents, or 1 cent at the holder price. So a pass is about privacy, not always a lower price: an API that costs $0.01 also takes
          one credit. Half of every pass buys {TOKEN.symbol} and burns it.
        </p>
      </Section>

      <Section title="What stays hidden, and what doesn't">
        <Table
          rows={[
            ["Which wallet is asking", "Hidden from everyone, Autonomo included."],
            ["That your wallet bought a pass", "Visible. The purchase is on the chain."],
            ["Which API you call and what you ask", "Autonomo sees it, because it has to answer. The relays don't."],
            ["Your IP address", "The relays see it. Autonomo's host sees it when you open the page, but not next to your question. If you turn the relays off, it arrives with your question. Making a public link to a report goes straight to the site."],
            ["When you call", "Autonomo and the relays see it."],
          ]}
        />
        <p>
          You hide among everyone who bought a pass: the more passes are sold, the better it hides you. Asking about your own wallet says who you are. The
          relays are run by other people, and Autonomo and a relay together could link your address to your question.
        </p>
      </Section>

      <Section title="In your AI app">
        <p>
          The same pass works in Claude Code, Codex, Cursor and other apps that run local MCP servers. A small open-source program on your own computer keeps
          the pass, makes the proofs and sends your question through the relays. The line to add it is at{" "}
          <Link href="/private#ai">Private calls</Link>.
        </p>
        <p>
          It doesn&apos;t work through <PageLink href="/connect">Connect</PageLink>, on purpose. Connect runs on our server, so your pass would have to be there, and we
          could tell whose questions are whose. For the same reason it can&apos;t work in the Claude or ChatGPT phone apps, which only reach servers. On a phone, ask
          on the page.
        </p>
      </Section>

      <Section title="Share a Token Report">
        <p>
          After a private Token Report you can make a public page with its short result. The page doesn&apos;t say who made it. Making it connects to this site
          without the relays, so the site sees the IP address that wants a link to that report. If you would rather not, press <b>Copy as text</b>: that stays
          on your device.
        </p>
      </Section>

      <Section title="From the command line">
        <p>
          The client in the <a href="https://github.com/autonomodotfun/autonomo-public/blob/main/scripts/private-call.ts">public repo</a> never connects to
          this site when the private line&apos;s key and relays are set, as below. It needs Node.js 22 or newer.
        </p>
        <Code lang="bash" code={client()} />
        <p>
          <code>pass.txt</code> is the file you saved. The last number is what the call costs in credits: a wrong one is refused and costs nothing. The
          credits you used are kept in <code>pass.txt.used.json</code>, so use one copy of the two files at a time.
        </p>
      </Section>

      {holderCallsOn() && (
        <Section title="Local mode, free for holders">
          <p>
            Hold enough {TOKEN.symbol} and you don&apos;t need a pass. A small open-source program on your own computer proves that you hold it, without
            saying which wallet is yours. There is no purchase, so nothing about it is on the chain. The steps are at{" "}
            <Link href="/private#holders">Private calls</Link>.
          </p>
          <Table rows={[...HOLDER_TIERS].reverse().map((t) => [`${t.minTokens.toLocaleString("en-US")} ${TOKEN.symbol}`, `${t.calls} calls a week`])} />
          <p>
            What counts is your average balance at the last seven midnights, UTC. Most answers take one call, a Token Report five. Calls start again on
            Monday, 00:00 UTC. All holders together also have a limit for the week, so they can run out sooner.
          </p>
          <p>
            Autonomo sees your question, and that one of the wallets on the list is asking. Not which one. The relays see your IP address, not the question.
            The program is in the <a href="https://github.com/autonomodotfun/autonomo-public/tree/main/mcp-private">public repo</a>. It runs on Linux and
            macOS, and on Windows inside WSL.
          </p>
        </Section>
      )}

      <Section title="Questions">
        <Faq
          items={[
            ["How does the proof work?", "The contract keeps a public list of passes. Your device proves in zero knowledge that it knows the secret behind one of them, with Semaphore's circuit, and shows a stamp for the credit it spends. The stamp stops a credit from being spent twice and says nothing about whose it is."],
            ["What does Autonomo keep of a call?", "Its database keeps the stamps of used credits, and how many private calls each API answered per day. Not your question, your wallet or your address. Its host also keeps ordinary request logs for a short time, as for any visit."],
            ["Can I get my money back?", "No. The contract sends the money on when you buy, half to the burn and half to Autonomo, and can't return it."],
            ["I lost the file. Can you restore my pass?", "No. The secret never leaves your device, so nobody else has it."],
            ["How is this different from Gloam?", <>Gloam hides which wallet a payment comes from, one payment at a time, on any API that accepts it. A pass is bought once and pays for many calls to the official APIs. See <Link href="/docs/gloam">Pay privately with Gloam</Link>.</>],
          ]}
        />
      </Section>
    </Page>
  );
}
