import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { hostedServer } from "@/lib/mcp/hosted";
import { mcpOverLimit } from "@/lib/mcp/limit";

// The hosted MCP server: https://autonomo.fun/mcp, for any MCP client that takes a URL (Streamable HTTP).
// Free tools, and paid tools paid per call by x402 over MCP and passed through to the gateway (src/lib/mcp/hosted.ts).
// It holds no wallet and settles nothing itself.
//
// Stateless: every request gets its own server and transport and a plain JSON answer, so nothing is kept between
// requests and any instance can answer. There are no sessions and no stream to hold open.

export const dynamic = "force-dynamic";
// A paid call waits for the gateway, which allows itself 60 s for the API and the settlement.
export const maxDuration = 90;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, GET, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, accept, authorization, mcp-protocol-version, mcp-session-id, last-event-id",
  "Access-Control-Expose-Headers": "mcp-session-id, mcp-protocol-version",
};

const withCors = (res: Response) => {
  const headers = new Headers(res.headers);
  for (const [name, value] of Object.entries(CORS)) headers.set(name, value);
  headers.set("Cache-Control", "no-store");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
};

const rpcError = (status: number, message: string, extra: Record<string, string> = {}) =>
  withCors(Response.json({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }, { status, headers: extra }));

async function handle(request: Request) {
  if (await mcpOverLimit(request.headers)) return rpcError(429, "Too many requests. Try again in a minute.", { "Retry-After": "60" });
  try {
    const server = hostedServer({ origin: new URL(request.url).origin });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    return withCors(await transport.handleRequest(request));
  } catch (e) {
    console.error("hosted mcp failed", e);
    return rpcError(500, "The server couldn't answer just now. Please try again.");
  }
}

export { handle as POST };

// A GET would open a stream for server messages and a DELETE would end a session. This server sends no messages of
// its own and keeps no sessions, so both are refused at once instead of holding a connection open. MCP clients
// expect that answer from a stateless server and carry on with POST.
const notAllowed = () => rpcError(405, "Method not allowed. This server answers POST only.", { Allow: "POST, OPTIONS" });

export { notAllowed as GET, notAllowed as DELETE };

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}
