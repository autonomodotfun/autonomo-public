// What the homepage and the guide (/docs/mcp-hosted) say about the hosted MCP server: its address, its tools and how
// to add it. hosted.test.ts checks this tool list against the server's own.

export const MCP_URL = "https://autonomo.fun/mcp";

/** The tools the server lists to any client (with no agent key), in the guide's order. */
export const HOSTED_TOOLS: { name: string; paid: boolean; about: string }[] = [
  { name: "find_apis", paid: false, about: "Search the APIs on Autonomo: slug, price and the path to call." },
  { name: "get_price", paid: false, about: "The price of one call, in whole tokens. With payer, the price for that wallet." },
  { name: "how_to_pay", paid: false, about: "The ways to pay for a given call." },
  { name: "token_report", paid: true, about: "Everything on a token in one call, with a green, orange or red light." },
  { name: "holders_bundles", paid: true, about: "Who really holds a token: shared funders, snipers, same-block buyers." },
  { name: "dev_wallet", paid: true, about: "What a token's creator did: bought, sold, still held, funded by, launched before." },
  { name: "token_risk", paid: true, about: "Rug-risk check, scored low, medium or high." },
  { name: "new_launches", paid: true, about: "The newest token launches." },
  { name: "call_api", paid: true, about: "Any API listed on Autonomo, by slug and path." },
];

/** Adds the server to Claude Code. */
export const CLAUDE_CODE_ADD = `claude mcp add --transport http autonomo ${MCP_URL}`;

/**
 * Adds the server to Claude Code with an agent key, so its paid tools are paid from that key. For the user, not the
 * folder it is run in: without --scope user, Claude Code has the server in that one folder only.
 */
export const claudeCodeAddWithKey = (agentKey: string, url: string = MCP_URL) =>
  `claude mcp add --scope user --transport http autonomo ${url} --header "Authorization: Bearer ${agentKey}"`;

/** The server in an mcp.json, for Cursor and other apps that take a server address. */
export const MCP_JSON = `{
  "mcpServers": {
    "autonomo": { "url": "${MCP_URL}" }
  }
}`;

/** The agent keys page, where a developer opens an allowance (an agent key) for an agent with no wallet. */
export const ALLOWANCE_PAGE = "/mcp/allowance";

/**
 * What goes under the price list a paid tool answers with when nothing paid for the call. The list alone is for x402
 * clients; most people reach this server from an app that can't pay it, and need to know there is another way.
 * `badKey`: the request had an Authorization header that isn't an agent key. The header itself is never repeated.
 */
export const unpaidNote = (page: string, badKey: boolean) =>
  badKey
    ? `This call wasn't paid. The Authorization header sent with it isn't an Autonomo agent key: a key starts with 0x, has a dot in the middle, and is 107 characters long. A key that was cut short has to be copied again in full; a new one, with a spending limit, is made at ${page} and takes its place. Nothing was charged.`
    : `This call wasn't paid. An x402 client can pay one of the options above. Without an x402 client, an agent key works: its owner makes one with a spending limit at ${page} and puts it in this server's connection settings, as the header "Authorization: Bearer <key>". The money stays in the owner's wallet and each answered call is paid from it. A key can spend, so it belongs in those settings, not in a chat. Nothing was charged.`;
