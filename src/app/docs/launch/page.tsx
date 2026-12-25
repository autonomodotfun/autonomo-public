import type { Metadata } from "next";
import Link from "next/link";
import { burnPercent } from "@/lib/payments/burn";
import { TOKEN } from "@/lib/constants";
import { baseCoverage } from "@/lib/gateway/gateway";
import { privyEnabled } from "@/lib/auth/privy";
import { verifiedAmount, verifiedEnabled } from "@/lib/trust/verified";
import { GroupLabel } from "../docs-nav";
import { NAV } from "../nav";
import { Section, Shot, Step } from "../ui";
import { PageLink } from "@/components/page-link";

export const metadata: Metadata = {
  title: "List your API from the dashboard",
  description: "Step by step: put your API behind an Autonomo gateway, set a price per call, test it and get it into the directory so AI agents find it.",
};

// The share a creator's splitter on Base keeps for the burn, fixed in contracts/base/src/BaseSplitter.sol (RESERVE_BPS).
const BASE_RESERVE_PERCENT = 5;

const SITE = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://autonomo.fun").replace(/\/+$/, "");
const HOST = SITE.replace(/^https?:\/\//, "");

export default function LaunchGuidePage() {
  const burn = burnPercent();
  // Creator APIs take USDC on Base on this deployment (Base splitters are set up).
  const base = baseCoverage() === "all";
  return (
    <article className="min-w-0 max-w-3xl">
      <p className="font-mono text-xs tracking-wide text-accent uppercase">
        <GroupLabel groups={NAV} fallback="Guide" />
      </p>
      <h1 className="heading page-title mt-2">List your API from the dashboard</h1>

      <div className="docs-body mt-6 space-y-4">
        <p>
          You already have an API. Autonomo puts a gateway in front of it: agents call the gateway, pay per call in USDG
          or {TOKEN.symbol} on {TOKEN.chainName}{base ? ", or in USDC on Base" : ""}, and the gateway forwards each paid
          request to your API. You don&apos;t change your code, and listing is free.
        </p>
        <div className="grid gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-3">
          <Card title="List" body="Sign in, paste your API's address or its docs, and type a price." />
          <Card title="Test" body="Check the gateway answers 402 with your price, then watch paid calls arrive." />
          <Card title="Get found" body="Ask to show it in the directory, so agents find your API in searches." />
        </div>

        <Section title="Before you start">
          <ul className="list-disc space-y-1 pl-5">
            <li>
              An API that&apos;s public and uses <code>https</code>, with a base URL like{" "}
              <code>https://api.example.com/v1</code>. No query string, and it must not redirect.
            </li>
            <li>If your API needs a key, have the header name (for example <code>X-API-Key</code>) and the key ready.</li>
            <li>
              {privyEnabled()
                ? "An email address, a Google or X account, or a wallet to sign in with. If you don't have a wallet, one is created for your earnings."
                : `A wallet that works on ${TOKEN.chainName}. You sign in with it and it gets paid.`}
              {base && " The same wallet address is paid on Base too, so there's nothing extra to set up for Base."}
            </li>
            <li>A price in mind, or take the one the page suggests.</li>
          </ul>
        </Section>

        <Section title="List it">
          <Step n={1} title="Sign in to the dashboard">
            <p>
              Open the <PageLink href="/dashboard">dashboard</PageLink> and sign in
              {privyEnabled() ? " with email, Google, X or a wallet. You can also sign in directly with a browser wallet." : " with your wallet."}{" "}
              Your APIs get paid at the wallet you sign in with, so keep using the same one.
            </p>
            <Shot src="/docs/launch/1-sign-in.png" width={1100} height={496} alt="The dashboard sign-in screen with a Sign in button" caption="The dashboard before you sign in." />
          </Step>
          <Step n={2} title="Paste its address or its docs">
            <p>
              Paste your API&apos;s address in the field and choose <b>List it</b>. If you already have an API here, choose{" "}
              <b>List another API</b> at the top instead. On the listing page you can also paste a link to your API&apos;s
              docs.
            </p>
            <p>
              An AI then reads your docs, writes the name and the description, and asks your API one real question the way an
              agent would. It takes about ten seconds. If it can&apos;t read your API, the page says so and you fill in the
              boxes yourself.
            </p>
            <Shot src="/docs/launch/2-dashboard.png" width={768} height={570} alt="The dashboard before your first API: how it works in three steps, and a field for your API's address with a List it button" caption="Your dashboard before the first API. The account you're signed in with is at the top." />
            <p>
              The address is where paid calls go: a call to <code>/x/your-api/forecast?city=Lisbon</code> is passed on to{" "}
              <code>&lt;your API&apos;s address&gt;/forecast?city=Lisbon</code>, with the same method and body. If your API
              can&apos;t be reached or fails, the page says why, and you can give it a path that does answer.
            </p>
          </Step>
          <Step n={3} title="Add its key, if it needs one">
            <p>
              If your API refuses the call, the page asks for its key: the name of the header your API reads it from, such as{" "}
              <code>X-API-Key</code>, and the key. With <code>Authorization</code>, most APIs want <code>Bearer</code> in front
              of the key. The key is encrypted, added to every paid call and never shown again. Agents never see it, and
              neither does the AI. <b>Test it</b> tells you now whether your API takes the key. If you skip that,{" "}
              <b>List it</b> tries the key before it lists anything.
            </p>
            <p>
              Some APIs answer at their bare address without a key but want one on their real paths. If no question was tried
              for you, type one of those paths under <b>Try a call</b> to find out. A call your API refuses isn&apos;t paid, so
              an API that&apos;s missing its key earns nothing.
            </p>
          </Step>
          <Step n={4} title="Type your price and check the rest">
            <p>The price is the one box left for you. The others are filled in, and you can change them:</p>
            <ul className="list-disc space-y-1 pl-5">
              <li>
                <b>Price per call:</b> one price in dollars, from $0.000001 to $100. The page suggests one, from $0.02 up.
                {burn ? ` ${burn}% of each payment is burned and you get the other ${100 - burn}%. Autonomo keeps none of it.` : " Payments go straight to your wallet, and Autonomo takes no cut."}
              </li>
              <li><b>Name:</b> what people and agents see, for example <i>Weather Forecasts</i>.</li>
              <li>
                <b>What it does:</b> up to 1,000 characters. Agents read it in the payment answer to decide whether to pay, so
                check that it&apos;s right and says what comes back.
              </li>
              <li>
                <b>Agents can pay with:</b> USDG, {TOKEN.symbol} or both on {TOKEN.chainName}
                {base ? ", and USDC on Base on top" : ""}. More ways to pay let more agents pay you.
              </li>
              <li>
                <b>Your paid address:</b> made from the name, so <i>Weather Forecasts</i> is <code>weather-forecasts</code>. You
                can type another: 3 to 40 lowercase letters, numbers or dashes that aren&apos;t taken yet. Agents call{" "}
                <code>{HOST}/x/your-api/…</code>
              </li>
              <li><b>You get paid at:</b> the wallet your payments go to.</li>
              <li>
                <b>Show it in the directory:</b> tick it to ask for that now, or ask later from your API&apos;s page. We check
                each API by hand first.
              </li>
            </ul>
            <Shot
              src="/docs/launch/3-ready.png"
              width={1216}
              height={840}
              alt="The listing page with three panels. Your API: its name, address and description. Your price: $0.02 per call, with USDG and USDC on Base ticked. List it: the paid address, the wallet that gets paid, a question an agent already asked the API with its answer, a tick for the directory, and the List it button"
              caption="The three panels for an example API, ready to go."
            />
            <p>
              <b>USDG</b> is a dollar stablecoin, and a payment is one signature for the agent. With <b>{TOKEN.symbol}</b>,
              agents pay your dollar price 20% lower, in tokens at the 24-hour average price. The amount is worked out again
              every day, so it never drifts from your dollar price, and the 20% off comes out of what you earn on those
              calls. Agents approve Permit2 once before their first {TOKEN.symbol} payment.
            </p>
            {base && (
              <p>
                With <b>USDC on Base</b>, agents on Base pay the same dollar price. You get {100 - BASE_RESERVE_PERCENT}% in
                USDC on Base, at the same wallet address, and {BASE_RESERVE_PERCENT}% goes to the burn, which happens on{" "}
                {TOKEN.chainName}. If your wallet is a Safe, it needs to exist on Base with the same signers, or Base is left
                off. See <a href="#base">how Base payments work</a>.
              </p>
            )}
          </Step>
          <Step n={5} title="Choose List it">
            <p>
              It takes a few seconds while the address is checked again. Then you land on your API&apos;s page with
              &ldquo;Your API is live&rdquo;, your paid address ready to copy, what you earn from each call, and the three
              things to do next: see what an agent sees, show it in the directory, and choose where you get paid. If
              something needs fixing, the page marks the box and says what.
            </p>
            <Shot src="/docs/launch/4-live.png" width={1008} height={447} alt="The API page right after listing, showing Your API is live, the gateway URL and earnings" caption="Right after listing: the gateway URL to share, and your earnings so far." />
          </Step>
          <p>
            <strong>Several APIs at one address?</strong> Use <PageLink href="/dashboard/bulk">List several at once</PageLink>.
            You enter the address and key once, then list the APIs, each with its own paid address and price: type them
            in, or paste a list. &ldquo;Check all&rdquo; applies the same rules as above and makes one free test call to
            each. Nothing is listed unless all of them pass, and you can ask to show all of them in the directory in the same
            go.
            {base ? " USDC on Base is switched on for each API that takes USDG; change it in that API's Settings." : ""}
          </p>
        </Section>

        <Section title="Check that it works">
          <Step n={6} title="See the price">
            <p>Call your gateway without paying. It should answer <code>402 Payment Required</code> with your price:</p>
            <pre className="overflow-x-auto rounded-lg border border-line bg-surface p-4 font-mono text-[13px]">
              curl -i {SITE}/x/your-api/
            </pre>
            <p>
              The same command, with your gateway URL, is under <b>Try it</b> on your API&apos;s page. Add the path your API
              expects after the slash.
            </p>
            <Shot src="/docs/launch/5-try-it.png" width={1008} height={153} alt="The Try it box with a curl command for the gateway" caption="The Try it box on your API's page." />
          </Step>
          <Step n={7} title="Make a paid call">
            <p>
              Pay for one call with any x402 client, such as the example in <Link href="/docs/agents#code">Pay from your own code</Link>{" "}
              or the <Link href="/docs/agents#mcp">MCP server</Link>. It appears under <b>Recent payments</b> on your API&apos;s page
              with the payer, what you earned and a link to the transaction.
            </p>
            <p>
              A payment only settles when your API answers successfully, with a status below 400. If your API fails, the
              agent isn&apos;t charged, and the call shows as not settled on your chart.
            </p>
          </Step>
        </Section>

        <Section title="Get found">
          <Step n={8} title="Ask for the directory">
            <p>
              Your gateway works straight away, but only people you give the URL to can find it. To be found, tick{" "}
              <b>Show it in the directory</b> when you list, or choose <b>Ask to show it</b> under <b>Directory</b> on your API&apos;s page. Once approved, it
              gets a project page in the <Link href="/projects">directory</Link> and appears in{" "}
              <Link href="/api-docs">/api/v1/gateways</Link>, which agents and the Autonomo MCP server search.
            </p>
            <Shot src="/docs/launch/6-listing.png" width={288} height={143} narrow alt="The Directory box with an Ask to show it button" caption="The Directory box, on the right of your API's page." />
          </Step>
          <Step n={9} title="Wait for review">
            <p>Requests are reviewed by hand. The box on your API&apos;s page shows where it&apos;s at:</p>
            <ul className="list-disc space-y-1 pl-5">
              <li><b>Waiting for review:</b> your request is in the queue.</li>
              <li><b>In the directory:</b> agents can now find your API.</li>
              <li><b>Not approved:</b> update the name, description or API, then ask again.</li>
            </ul>
            <p>
              What helps: a working API, a clear name, and a description that says exactly what an agent gets for its
              payment.
            </p>
          </Step>
        </Section>

        <Section title="Getting paid">
          <ul className="list-disc space-y-1 pl-5">
            <li>
              {burn ? (
                <>
                  Payments are settled by the <a href="#burn">burn splitter contract</a>: every paid call goes to your own
                  splitter, which sends {100 - burn}% to your wallet and burns {burn}%, usually within a day. Your dashboard
                  shows your share.
                </>
              ) : (
                "Payments go straight to your wallet, settled on-chain with each call."
              )}{" "}
              Autonomo settles every payment on {TOKEN.chainName} itself and pays the gas.
            </li>
            <li>
              Your API&apos;s page shows paid calls, USDG and {TOKEN.symbol} earned over 30 days and all time, how many paid
              attempts settled, a 14-day chart and every recent payment.
              {base ? " A line under your prices says whether USDC on Base is on, where it's paid, and why if it's off." : ""}
            </li>
            <li>
              Want your earnings in a multisig? See <Link href="/docs/safe">Get paid at a Safe</Link>.
            </li>
            {verifiedEnabled() && (
              <li>
                Hold about {verifiedAmount()} of {TOKEN.symbol} in the wallet your APIs pay and they show a Verified badge.
                The tokens stay yours. <Link href="/docs/token#verified">More on Verified</Link>.
              </li>
            )}
          </ul>
          {burn && (
            <div id="burn" className="scroll-mt-6 space-y-2 rounded-lg border border-line bg-surface p-4">
              <h3 className="font-medium">How the {burn}% burn works</h3>
              <ul className="list-disc space-y-1 pl-5 text-sm">
                <li>
                  Agents pay your own <b>splitter contract</b>, not your wallet directly. Nobody can take money out of it
                  except by splitting it the fixed way, and the {burn}% rate can&apos;t be changed.
                </li>
                <li>
                  When it splits, {100 - burn}% goes to your wallet. Of the rest, <b>{TOKEN.symbol}</b> is burned straight
                  away, and <b>USDG</b> goes to a buyback contract that buys {TOKEN.symbol} with it and burns that.
                </li>
                <li>
                  It splits as soon as a payment takes it to 1,000 {TOKEN.symbol} or 0.10 USDG, and a daily run also splits
                  anything from 100 {TOKEN.symbol}. Less than 0.10 USDG waits until more payments arrive.
                </li>
                <li>
                  Every burn is public: see the <Link href="/burn">burn page</Link> for each receipt, and{" "}
                  <Link href="/docs/token#burn">the full details</Link> for the contract addresses.
                </li>
              </ul>
            </div>
          )}
          {base && (
            <div id="base" className="scroll-mt-6 space-y-2 rounded-lg border border-line bg-surface p-4">
              <h3 className="font-medium">How Base payments work</h3>
              <ul className="list-disc space-y-1 pl-5 text-sm">
                <li>
                  Agents on Base pay your own <b>splitter on Base</b>, in USDC. Coinbase&apos;s facilitator settles the
                  payment, so neither you nor the agent pays gas for it.
                </li>
                <li>
                  When it splits, {100 - BASE_RESERVE_PERCENT}% goes to your wallet on Base and {BASE_RESERVE_PERCENT}% to
                  Autonomo&apos;s Safe on Base. It splits as soon as it holds 0.10 USDC, and a daily run catches the rest.
                </li>
                <li>
                  Base has no {TOKEN.symbol} to burn, so the same {BASE_RESERVE_PERCENT}% is burned on {TOKEN.chainName}{" "}
                  instead, from a pot of USDG that the {BASE_RESERVE_PERCENT}% collected on Base refills. The{" "}
                  <Link href="/burn">burn page</Link> shows Base payments and what was burned for them.
                </li>
                <li>
                  Your wallet can be paid on Base if it&apos;s a normal wallet, or a Safe with the same signers on Base. Other
                  contract wallets aren&apos;t, since they may not exist there.
                </li>
                <li>
                  To take Base payments, keep <b>USDC on Base</b> ticked under <b>Settings</b> on your API&apos;s page. Untick it
                  to stop; it applies within a minute.
                </li>
              </ul>
            </div>
          )}
        </Section>

        <Section title="Managing your API">
          <ul className="list-disc space-y-1 pl-5">
            <li>
              <b>Edit:</b> change the name, description, your API&apos;s address, key, price or payment options under{" "}
              <b>Settings</b> on your API&apos;s page.
              Changes apply to the very next call. Leave the key blank to keep the saved one.
            </li>
            <li>
              <b>Pause:</b> choose <b>Pause</b> and the gateway answers <code>503</code> without charging anyone, until you
              choose <b>Resume</b>.
            </li>
            <li>
              <b>Delete:</b> type the gateway name to confirm. The gateway URL stops working at once.
            </li>
          </ul>
        </Section>

        <Section title="Limits">
          <ul className="list-disc space-y-1 pl-5">
            <li>Requests up to 1 MB and responses up to 5 MB.</li>
            <li>Your API has 25 seconds to answer.</li>
            <li>GET, POST, PUT, PATCH and DELETE are forwarded. Redirects aren&apos;t followed.</li>
            <li>Your API must stay on https and resolve to a public address. This is checked on every call.</li>
          </ul>
        </Section>

        <Section title="Questions">
          <dl className="divide-y divide-line border-y border-line">
            {FAQ.map(([q, a]) => (
              <div key={q} className="py-4">
                <dt className="font-medium">{q}</dt>
                <dd className="mt-1 text-muted">{a}</dd>
              </div>
            ))}
          </dl>
        </Section>
      </div>
    </article>
  );
}

const FAQ: [string, React.ReactNode][] = [
  ["Does listing cost anything?", <>No. Listing your API and showing it in the directory are both free.</>],
  [
    "Do I need to change my API?",
    <>No. Agents pay the gateway, and your API receives normal requests with your key added. It never handles payments.</>,
  ],
  [
    "Can I list more than one API?",
    <>Yes. Each gets its own gateway URL, price and page, and they all show on your dashboard.</>,
  ],
  [
    "I already run x402 on my own server. Is this for me?",
    <>
      You don&apos;t need a gateway. Request a listing through the <Link href="/submit">listing form</Link> instead.
    </>,
  ],
  [
    "Where do I get help?",
    <>
      Ask on <a href="https://t.me/autonomodotfun">Telegram</a> or <a href="https://x.com/useautonomo">X</a>.
    </>,
  ],
];

function Card({ title, body }: { title: string; body: string }) {
  return (
    <div className="bg-bg p-4">
      <span className="font-medium text-ink">{title}</span>
      <span className="mt-1 block text-sm text-muted">{body}</span>
    </div>
  );
}
