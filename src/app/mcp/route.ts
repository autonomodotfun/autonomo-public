import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { rater, withFeedback } from "@/lib/feedback/feedback-mcp";
import { sharer } from "@/lib/agent/report-share-mcp";
import { allowanceDeps } from "@/lib/mcp/allowance-chain";
import { allowancePayer } from "@/lib/mcp/allowance-mode";
import { allowanceEnv, parseAgentKey } from "@/lib/mcp/allowance-rules";
import { hostedServer } from "@/lib/mcp/hosted";
import { mcpOverLimit } from "@/lib/mcp/limit";
import { cantPay } from "@/lib/mcp/payable";

// The hosted MCP server: https://autonomo.fun/mcp, for any MCP client that takes a URL (Streamable HTTP).
// Free tools, and paid tools paid per call by x402 over MCP and passed through to the gateway (src/lib/mcp/hosted.ts).
// It holds no wallet and settles nothing itself.
//
// Allowance mode (src/lib/mcp/allowance-mode.ts), on since Dec 13, 2026 (HOSTED_MCP_ALLOWANCE; audited
// by Kann, see ALLOWANCE_AUDIT_REPORT): a request carrying an agent key in its Authorization header has its paid calls
// charged to that key's on-chain allowance. Without the switch, the header is ignored and paid tools answer with their
// x402 price list.
//
// Stateless: every request gets its own server and transport and a plain JSON answer, so nothing is kept between
// requests and any instance can answer. There are no sessions and no stream to hold open.

export const dynamic = "force-dynamic";
// A paid call waits for the gateway, which allows itself 60 s for the API and the settlement. A call paid from an
// allowance can take longer (the price, the API, then the charge and its receipt): it stops waiting for its charge
// 100 s after it began (CALL_BUDGET_MS) and answers by about 120 s; its lock lasts 180 s (LOCK_MS).
export const maxDuration = 150;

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

const rpcError = (status: number, message: string, extra: Record<string, string> = {}, code = -32000) =>
  withCors(Response.json({ jsonrpc: "2.0", error: { code, message }, id: null }, { status, headers: extra }));

/** Messages in one request. JSON-RPC allows a batch; each message in it counts toward the rate limit. */
const MAX_BATCH = 10;

async function handle(request: Request) {
  const origin = new URL(request.url).origin;
  // The body is read here, so a batch counts as the number of calls in it, not as one request.
  let body: unknown;
  try {
    body = JSON.parse(await request.text());
  } catch {
    return rpcError(400, "Parse error: the body should be a JSON-RPC message.", {}, -32700);
  }
  const messages = Array.isArray(body) ? body.length : 1;
  if (messages > MAX_BATCH) return rpcError(400, `At most ${MAX_BATCH} messages in one request.`, {}, -32600);
  const keysOn = allowanceEnv().on;
  const authorization = request.headers.get("authorization")?.trim();
  const key = keysOn ? parseAgentKey(authorization) : null;
  if (await mcpOverLimit(request.headers, Date.now(), key?.id, Math.max(1, messages))) {
    return rpcError(429, "Too many requests. Try again in a minute.", { "Retry-After": "60" });
  }
  try {
    const allowance = key ? withFeedback(allowancePayer({ key, origin, deps: allowanceDeps() }), key) : null;
    const server = hostedServer({ origin, allowance, keys: keysOn ? { badKey: Boolean(authorization) && !key } : null, rate: rater(key), cantPay: key ? () => cantPay(key.id) : null, share: sharer(origin) });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    return withCors(await transport.handleRequest(request, { parsedBody: body }));
  } catch (e) {
    console.error("hosted mcp failed", e);
    return rpcError(500, "The server couldn't answer just now. Please try again.");
  }
}

export { handle as POST };

// A GET would open a stream for server messages and a DELETE would end a session. This server sends no messages of
// its own and keeps no sessions, so both are refused at once instead of holding a connection open. MCP clients
// expect that answer from a stateless server and carry on with POST.
const notAllowed = () => rpcError(405, "Method not allowed. This server answers POST only.", { Allow: "POST, OPTIONS", Vary: "Accept" });

// A person who opens the address in a browser asks for a web page (an MCP client's GET asks for text/event-stream):
// they are sent to the guide instead of the JSON refusal.
export function GET(request: Request) {
  if (request.headers.get("accept")?.includes("text/html")) {
    return new Response(null, { status: 307, headers: { Location: "/docs/mcp-hosted", Vary: "Accept", "Cache-Control": "no-store" } });
  }
  return notAllowed();
}

export { notAllowed as DELETE };

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}
