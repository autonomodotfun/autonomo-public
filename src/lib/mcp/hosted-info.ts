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

/** The server in an mcp.json, for Cursor and other apps that take a server address. */
export const MCP_JSON = `{
  "mcpServers": {
    "autonomo": { "url": "${MCP_URL}" }
  }
}`;

/** The agent keys page, where a developer opens an allowance (an agent key) for an agent with no wallet. */
export const ALLOWANCE_PAGE = "/mcp/allowance";
