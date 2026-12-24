import { MCP_URL } from "@/lib/mcp/hosted-info";

// The one-click link that adds the MCP server to Cursor.
//
// Format, from Cursor's docs (cursor.com/docs/context/mcp/install-links): the server's entry from mcp.json, as JSON,
// base64 encoded, in `config`, with the server's name in `name`.
//
// No wallet key goes in the link. The server starts without one, and its free tools work. The user adds the key
// afterwards, on their own computer.

export const MCP_SERVER_NAME = "autonomo";

/** What Cursor writes into its mcp.json under the server's name. */
export const MCP_SERVER_ENTRY = { command: "npx", args: ["-y", "autonomo-mcp"] };

const query = () =>
  `name=${MCP_SERVER_NAME}&config=${Buffer.from(JSON.stringify(MCP_SERVER_ENTRY)).toString("base64")}`;

/** Opens Cursor directly. For pages we serve ourselves. */
export const cursorDeeplink = () => `cursor://anysphere.cursor-deeplink/mcp/install?${query()}`;

/** The same through cursor.com, for places that drop links that aren't web links (the README on GitHub and npm). */
export const cursorWebLink = () => `https://cursor.com/install-mcp?${query()}`;

// ---------- The server people connect with a budget (src/lib/connect) ----------

/** Its address, which every app asks for. */
export const APP_MCP_URL = `${MCP_URL}/app`;

/**
 * Opens Claude's "Add custom connector" with the name and address filled in. The user confirms before anything is added.
 * Format from Claude's docs (claude.com/docs/connectors/building/directory-vs-custom, "Custom connector install link").
 */
export const claudeAddLink = () =>
  `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Autonomo&connectorUrl=${encodeURIComponent(APP_MCP_URL)}`;

/** Its own name in Cursor: "autonomo" is the local server above, whose entry can hold a wallet key. */
export const APP_SERVER_NAME = "autonomo-app";
export const cursorAppDeeplink = () =>
  `cursor://anysphere.cursor-deeplink/mcp/install?name=${APP_SERVER_NAME}&config=${encodeURIComponent(btoa(JSON.stringify({ url: APP_MCP_URL })))}`;

/** Where ChatGPT and Grok take a server's address. Neither has a link that fills it in (Dec 2026), so people paste it. */
export const CHATGPT_PLUGINS = "https://chatgpt.com/plugins";
export const GROK_CONNECTORS = "https://grok.com/connectors";
