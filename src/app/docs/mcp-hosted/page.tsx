import type { Metadata } from "next";
import Link from "next/link";
import { TOKEN } from "@/lib/constants";
import { allowanceEnv } from "@/lib/mcp/allowance-rules";
import { Code, Page, Section, Step, Table } from "../ui";

export const metadata: Metadata = {
  title: "Hosted MCP server",
  description:
    "Autonomo's MCP server by URL, https://autonomo.fun/mcp: find APIs and read prices for free, and pay per call with x402 over MCP from an agent's own wallet. Nothing to install, no key on our side.",
};

const MCP_URL = "https://autonomo.fun/mcp";

const TOOLS: [string, string][] = [
  ["find_apis", "Free. Search the APIs on Autonomo: slug, price and the path to call."],
  ["get_price", "Free. The price of one call, in whole tokens. With payer, the price for that wallet."],
  ["how_to_pay", "Free. The ways to pay for a given call."],
  ["token_report", "Paid. Everything on a token in one call, with a green, orange or red light."],
  ["holders_bundles", "Paid. Who really holds a token: shared funders, snipers, same-block buyers."],
  ["dev_wallet", "Paid. What a token's creator did: bought, sold, still held, funded by, launched before."],
  ["token_risk", "Paid. Rug-risk check, scored low, medium or high."],
  ["new_launches", "Paid. The newest token launches."],
  ["call_api", "Paid. Any API listed on Autonomo, by slug and path."],
];

const CLAUDE_CODE = `claude mcp add --transport http autonomo ${MCP_URL}`;

const MCP_JSON = `{
  "mcpServers": {
    "autonomo": { "url": "${MCP_URL}" }
  }
}`;

const X402_CLIENT = `import { createx402MCPClient } from "@x402/mcp";
import { toClientEvmSigner } from "@x402/evm";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createPublicClient, defineChain, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const RPC = "${TOKEN.rpcUrl}";
const robinhood = defineChain({
  id: 4663,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [RPC] } },
});
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";

// A wallet made only for the agent, holding a little USDG on Robinhood Chain.
const account = privateKeyToAccount(process.env.AGENT_WALLET_KEY);
const signer = toClientEvmSigner(account, createPublicClient({ chain: robinhood, transport: http(RPC) }));

const client = createx402MCPClient({
  name: "my-agent",
  version: "1.0.0",
  schemes: [{ network: "eip155:4663", client: new ExactEvmScheme(signer, { rpcUrl: RPC }) }],
  // Pay in USDG only, at most $0.50 a call (USDG has 6 decimals).
  spendControls: {
    allowedAssets: [{ network: "eip155:4663", asset: USDG, maxAmountPerPayment: "500000" }],
    maxAmountPerPayment: false,
  },
  onPaymentRequested: async ({ paymentRequired }) => {
    console.log("Paying", paymentRequired.accepts[0].amount, "for", paymentRequired.resource?.url);
    return true; // return false to refuse
  },
});

await client.connect(new StreamableHTTPClientTransport(new URL("${MCP_URL}")));

// Named after the wallet that pays, so a holder is quoted the holder price.
const result = await client.callTool("token_report", { token: "0x…", payer: account.address });
console.log(result.content[0].text);
console.log("Paid in", result.paymentResponse?.transaction);`;

// With an allowance (below): the agent key goes in AUTONOMO_AGENT_KEY, and each provider's servers call this server.
const ASK = "How risky is the token 0x… on Robinhood Chain?";

const CLAUDE_ALLOWANCE = `curl https://api.anthropic.com/v1/messages \\
  -H "content-type: application/json" \\
  -H "x-api-key: $ANTHROPIC_API_KEY" \\
  -H "anthropic-version: 2026-10-21" \\
  -H "anthropic-beta: mcp-client-2025-11-20,server-side-fallback-2026-07-01" \\
  -d @- <<EOF
{
  "model": "claude-opus-5-5",
  "max_tokens": 16000,
  "fallbacks": "default",
  "messages": [{ "role": "user", "content": "${ASK}" }],
  "mcp_servers": [{
    "type": "url",
    "url": "${MCP_URL}",
    "name": "autonomo",
    "authorization_token": "$AUTONOMO_AGENT_KEY"
  }],
  "tools": [{ "type": "mcp_toolset", "mcp_server_name": "autonomo" }]
}
EOF`;

const OPENAI_ALLOWANCE = `curl https://api.openai.com/v1/responses \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer $OPENAI_API_KEY" \\
  -d @- <<EOF
{
  "model": "gpt-6.3-astra",
  "input": "${ASK}",
  "tools": [{
    "type": "mcp",
    "server_label": "autonomo",
    "server_url": "${MCP_URL}",
    "authorization": "$AUTONOMO_AGENT_KEY",
    "require_approval": "never"
  }]
}
EOF`;

const GROK_ALLOWANCE = `curl https://api.x.ai/v1/responses \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer $XAI_API_KEY" \\
  -d @- <<EOF
{
  "model": "grok-4.7",
  "input": [{ "role": "user", "content": "${ASK}" }],
  "tools": [{
    "type": "mcp",
    "server_label": "autonomo",
    "server_url": "${MCP_URL}",
    "authorization": "$AUTONOMO_AGENT_KEY"
  }]
}
EOF`;

export default function HostedMcpPage() {
  return (
    <Page title="Hosted MCP server">
      <p>
        Autonomo&apos;s MCP server also runs at <code>{MCP_URL}</code> (Streamable HTTP). There is nothing to install and no
        key to give us: the free tools work from any MCP client, and the paid tools are paid per call with x402 over
        MCP, from your agent&apos;s own wallet. To run the server on your own computer instead, with the wallet key kept
        there, see the <Link href="/docs/agents#mcp">local MCP server</Link>.
      </p>
      <Table mono rows={TOOLS} />

      <Section id="connect" title="Connect">
        <p>Claude Code:</p>
        <Code code={CLAUDE_CODE} lang="bash" />
        <p>Cursor and other apps that take a server address:</p>
        <Code code={MCP_JSON} lang="json" />
        <p>
          From an app, the free tools find APIs and show prices. A paid tool answers with its price list instead of
          the data, because the app has no wallet to pay it with. To pay, call the server from your agent&apos;s own
          code, as below.
        </p>
      </Section>

      <Section id="x402" title="Pay per call with x402">
        <p>
          A paid tool works like an x402 API, inside MCP. Called without a payment, it answers with the price list. Your
          client signs one option and calls the same tool again, with the payment in the request&apos;s{" "}
          <code>_meta[&quot;x402/payment&quot;]</code>. The answer carries the data, and the settlement in{" "}
          <code>_meta[&quot;x402/payment-response&quot;]</code>.
        </p>
        <p>
          The server holds no wallet and settles nothing itself: it hands the payment to the API&apos;s gateway, which
          checks it, calls the API and settles only if the API answered. So the prices, the holder price and &ldquo;no
          charge when the API fails&rdquo; are the same as for a direct call. Each payment goes to the API&apos;s own
          payee.
        </p>
        <Step n={1} title="Fund a wallet for your agent">
          <p>
            A new wallet just for the agent, with a little USDG on {TOKEN.chainName}. {TOKEN.symbol} on {TOKEN.chainName}{" "}
            and USDC on Base work too: register their networks with the client as well.
          </p>
        </Step>
        <Step n={2} title="Call a paid tool with an x402 MCP client">
          <p>
            With Coinbase&apos;s <code>@x402/mcp</code> client (Node.js 20 or later):
          </p>
          <Code code="npm install @x402/mcp @x402/core @x402/evm @modelcontextprotocol/sdk viem" lang="bash" />
          <Code code={X402_CLIENT} lang="js" />
        </Step>
      </Section>

      {allowanceEnv().on && (
        // Shown once allowance mode is on (src/lib/mcp/allowance-rules.ts). The three examples follow each provider's
        // remote MCP docs as read on Dec 13, 2026: Claude's MCP connector, and the mcp tool of OpenAI's and xAI's
        // Responses APIs.
        <Section id="allowance" title="Without a wallet: an allowance">
          <p>
            When the AI provider&apos;s servers call this server (the Grok API, OpenAI, Claude), there is no wallet to sign
            with. Open an allowance on the <Link href="/playground/allowance">allowance page</Link> instead: you set a
            total, a cap per call, a cap per day and an end date, and the money stays in your wallet. You get an agent
            key, shown once.
          </p>
          <p>
            Give the provider this server&apos;s address and the agent key, as below. Each paid call that answers is
            charged from your wallet to the API&apos;s payee, one public transaction per call. The <code>allowance</code>{" "}
            tool shows what is left. Close the allowance on the same page at any time.
          </p>
          <p>
            The caps hold per allowance, not per wallet. The contract caps each allowance&apos;s total at 50 USDG or
            360,000 {TOKEN.symbol} for now, but a wallet can open several allowances, and what they can take adds up.
          </p>
          <p>
            The AgentAllowance contract hasn&apos;t had an outside audit yet; one is planned. Until then, keep allowances
            small: one can never take more than its total cap.
          </p>
          <p>Claude (Messages API, MCP connector):</p>
          <Code code={CLAUDE_ALLOWANCE} lang="bash" />
          <p>OpenAI (Responses API):</p>
          <Code code={OPENAI_ALLOWANCE} lang="bash" />
          <p>The Grok API (Responses API):</p>
          <Code code={GROK_ALLOWANCE} lang="bash" />
          <p>
            Put the agent key in as it is, without &ldquo;Bearer&rdquo;: the provider sends it in the{" "}
            <code>Authorization</code> header, and the server reads it with or without that word. From your own MCP
            client, send <code>Authorization: Bearer &lt;agent key&gt;</code>. To let the model use only some of the
            tools, list them in <code>allowed_tools</code> (OpenAI, Grok) or in the toolset&apos;s <code>configs</code>{" "}
            (Claude).
          </p>
        </Section>
      )}

      <Section id="cost" title="What a call costs">
        <p>
          The API&apos;s own price, the same as a direct call: a Token Report is $0.20, most other calls are $0.01 to
          $0.03. <code>find_apis</code> and <code>get_price</code> give the current prices. A wallet that held $20 of{" "}
          {TOKEN.symbol} on average the day before pays half on official APIs (
          <Link href="/docs/token#holder-price">holder price</Link>): name it in <code>payer</code>. The settlement is paid
          by Autonomo&apos;s facilitator, so the agent&apos;s wallet needs no ETH for USDG. Your AI provider bills you
          separately for the model.
        </p>
      </Section>
    </Page>
  );
}
