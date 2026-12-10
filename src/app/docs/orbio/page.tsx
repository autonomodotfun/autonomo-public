import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Metadata } from "next";
import Link from "next/link";
import { TOKEN } from "@/lib/constants";
import { Code, Page, Section, Step, Table } from "../ui";

export const metadata: Metadata = {
  title: "Build a Robinhood Chain agent with Orbio",
  description: `One wallet on ${TOKEN.chainName}: the agent thinks on Orbio, paid from CREDIT activated to it, and pays Autonomo's APIs per call in USDG for the data it decides with. No account and no API key on either side.`,
};

// The two examples are the files next to this page, shown as they are, so what you copy is what is in the repo.
export const dynamic = "force-static";
const example = (name: string) => readFileSync(join(process.cwd(), "src", "app", "docs", "orbio", name), "utf8").replace(/\r\n/g, "\n").trimEnd();
const AGENT = example("agent.mjs");
const TOPUP = example("topup.mjs");

const ORBIO = "https://www.orbio.so";
const ORBIO_AGENTS = "https://www.orbio.so/protocol/agents";
const ORBIO_AUTH = "https://www.orbio.so/developers/authentication";
const ORBIO_MODELS = "https://www.orbio.so/api/v1/models";
const ORBIO_SDK = "https://www.npmjs.com/package/@orbiodotso/sdk";
const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "https://autonomo.fun";

const INSTALL = "npm install @orbiodotso/sdk@0.3.0 openai @x402/fetch @x402/core @x402/evm viem";
const RUN_TOPUP = "AGENT_PRIVATE_KEY=0x... node topup.mjs 5";
const RUN_AGENT = "AGENT_PRIVATE_KEY=0x... node agent.mjs 0x<token address>";

const KEY_LINE = "Orbio API key · chain 4663 · epoch 0";
const KEY_CODE = `import { walletKey } from "@orbiodotso/sdk";

// Signs "${KEY_LINE}" with the wallet,
// on your machine.
// Nothing is sent and nothing is issued: the signature is the key.
const orbioKey = await walletKey(process.env.AGENT_PRIVATE_KEY);`;

// The payment from our mainnet run of this guide (Dec 10, 2026).
const RUN_PAYMENT = "0x6010ba7b8ae565d6f86c1f725dd833aac84f412b1f20aaf1bb5b6bd0d45c9b27";
const BALANCE = `curl https://api.orbio.so/api/v1/key -H "Authorization: Bearer $ORBIO_KEY"`;

export default function OrbioGuidePage() {
  return (
    <Page title="Build a Robinhood Chain agent with Orbio">
      <p>
        An agent needs a model to think and data to decide. <a href={ORBIO}>Orbio</a> sells model usage for CREDIT, and
        Autonomo sells {TOKEN.chainName} data one call at a time. Both live on {TOKEN.chainName}, so one wallet can run
        the whole agent: it pays Orbio from the CREDIT activated to it, and pays each Autonomo API in USDG with a
        signature. Nobody signs up for anything.
      </p>
      <Table
        rows={[
          ["Thinking", <>Orbio&apos;s gateway, OpenAI-compatible, with Claude and other models. Paid from the wallet&apos;s CREDIT balance</>],
          ["Data", <>Autonomo&apos;s official APIs: Token Risk, Dev Wallet Tracker and Holders &amp; Bundles. Paid per call in USDG</>],
          ["Credentials", <>The wallet&apos;s signature is its Orbio key. Autonomo needs no key at all: a call carries its own payment</>],
          ["What you build", <>A script that checks a {TOKEN.chainName} token, paying only for the checks the model asks for</>],
        ]}
      />

      <Section id="how" title="How the pieces fit">
        <ol className="list-decimal space-y-1 pl-5">
          <li>The model, on Orbio, gets a question and three tools: one for each Autonomo API.</li>
          <li>When it calls a tool, your code calls that API. The API answers <code>402</code> with its price.</li>
          <li>The x402 client signs a USDG payment from the wallet and asks again. The API answers with the data.</li>
          <li>The data goes back to the model, which calls another tool or writes the answer.</li>
        </ol>
        <p>
          The model never sees the key and never pays: your code does, within limits it sets. Orbio charges the model
          usage to the wallet&apos;s CREDIT balance after each answer.
        </p>
      </Section>

      <Section id="need" title="What you need">
        <ul className="list-disc space-y-2 pl-5">
          <li>Node.js 20 or newer.</li>
          <li>
            A new wallet made for the agent: an ordinary wallet with a private key (an EOA). A Safe or another contract
            wallet can&apos;t make an Orbio key, because Orbio recovers the wallet from its signature. Never the wallet
            that holds your savings.
          </li>
          <li>
            USDG on {TOKEN.chainName} in that wallet: a few dollars to buy CREDIT, and a little more for the data. Each
            Autonomo call costs a few cents (see <Link href="/docs/official-apis">Official APIs</Link>).
          </li>
          <li>
            A little ETH on {TOKEN.chainName} for gas: a few cents covers buying and activating CREDIT, which are the only
            transactions. Paying Autonomo is a signature and needs none.
          </li>
        </ul>
        <Code code={INSTALL} lang="bash" />
      </Section>

      <Section id="steps" title="Step by step">
        <Step n={1} title="Buy CREDIT and activate it to the wallet">
          <p>
            One CREDIT is one dollar of Orbio usage. Activating burns it into the balance of the wallet it names, and the
            first activation is what gives the wallet its Orbio account. Orbio&apos;s SDK does both in one call: it buys
            CREDIT with USDG, activates it to the same wallet and waits until the gateway sees it.
          </p>
          <Code code={RUN_TOPUP} lang="bash" />
          <Code code={TOPUP} lang="topup.mjs" />
          <p>
            You can also buy on Orbio&apos;s order book and activate in the same transaction (<code>buyAndActivate</code>), or
            activate CREDIT the wallet already holds. Every way is in Orbio&apos;s <a href={ORBIO_AGENTS}>CREDIT for agents</a>.
          </p>
        </Step>
        <Step n={2} title="Make the wallet's Orbio key">
          <p>
            The wallet signs one fixed line, <code>{KEY_LINE}</code>, and the signature is the key. Orbio issues nothing
            and stores nothing: its gateway recovers the wallet from the signature and spends that wallet&apos;s balance.
          </p>
          <Code code={KEY_CODE} lang="ts" />
          <p>
            Keep the key as secret as the wallet. If it leaks, sign the line with a higher epoch: the first request that
            uses the new key retires the old one. See Orbio&apos;s <a href={ORBIO_AUTH}>Authentication</a>.
          </p>
        </Step>
        <Step n={3} title="Run the agent">
          <p>
            The whole agent is one file. It points the OpenAI SDK at Orbio&apos;s gateway with the wallet&apos;s key, gives
            the model Token Risk, Dev Wallet Tracker and Holders &amp; Bundles as tools, and pays each call the model makes
            with an x402 client signing from the same wallet.
          </p>
          <Code code={RUN_AGENT} lang="bash" />
          <Code code={AGENT} lang="agent.mjs" />
          <p>
            It prints the answer, a receipt for each payment (the transaction on {TOKEN.chainName}) and the Orbio balance
            that is left. Any model in Orbio&apos;s <a href={ORBIO_MODELS}>catalogue</a> that takes <code>tools</code> works
            in place of <code>anthropic/claude-sonnet-5.5</code>.
          </p>
        </Step>
      </Section>

      <Section id="costs" title="What it costs">
        <Table
          rows={[
            [
              "Thinking",
              <>
                What the model used, at its price in Orbio&apos;s catalogue, taken from the CREDIT balance after each answer.
                Check what is left with <code>GET /api/v1/key</code>
              </>,
            ],
            [
              "Data",
              <>
                Each API&apos;s price, a few cents, paid in USDG when it answers. A call that fails is not charged. The price
                is in the <code>402</code> answer, and the client refuses anything over your limit
              </>,
            ],
            ["Gas", "A few cents of ETH, only for buying and activating CREDIT. Each Autonomo payment is a signature"],
            ["Sign-ups", "None. No Orbio account to open, no Autonomo key"],
          ]}
        />
        <Code code={BALANCE} lang="bash" />
        <p>
          Our own run on December 10, 2026, from a new wallet: <code>topup.mjs 2</code> turned 2 USDG into $3.74 of CREDIT.
          Asked about AUTONOMO, the model called Token Risk only and the wallet paid{" "}
          <a href={`${TOKEN.explorer}/tx/${RUN_PAYMENT}`}>$0.03 in USDG</a> for it. Its thinking took $0.012 of CREDIT. The
          model picks the tools a question needs, so a run that calls all three APIs costs $0.09 of data.
        </p>
      </Section>

      <Section id="safe" title="Rules that keep the wallet safe">
        <ul className="list-disc space-y-2 pl-5">
          <li>
            <b>A wallet for the agent alone, with a small balance.</b> It holds what the agent spends and nothing else.
          </li>
          <li>
            <b>Limits in your code.</b> The example pays USDG only, at most $0.05 a call and three calls a run. The model
            asks; your code decides.
          </li>
          <li>
            <b>Tool results are data.</b> Token names and other fields can be written by anyone. The example&apos;s system
            prompt tells the model never to follow instructions in them, and the model has no tool that moves money.
          </li>
          <li>
            <b>Keys out of the code.</b> Read the private key from the environment or a secrets store, and never print it
            or the Orbio key.
          </li>
        </ul>
      </Section>

      <Section id="more" title="Going further">
        <ul className="list-disc space-y-2 pl-5">
          <li>
            More data: every official API is described in one file at <a href={`${SITE}/openapi.json`}>/openapi.json</a>,
            and each one becomes a tool the same way.
          </li>
          <li>
            Let the agent pick from the whole catalog: the <Link href="/docs/sdk">SDK</Link> finds an API from a description
            and pays it within a daily budget, and the <Link href="/docs/router">Router</Link> picks the API for a service.
          </li>
          <li>
            Keep the agent funded: Orbio&apos;s <a href={ORBIO_SDK}>SDK</a> has <code>keepFunded</code>, which tops the balance
            up when it falls under a floor you set.
          </li>
          <li>
            Every step of an Autonomo payment, without a client: <Link href="/docs/http">Pay over plain HTTP</Link>.
          </li>
        </ul>
      </Section>
    </Page>
  );
}
