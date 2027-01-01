import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { Hex } from "viem";
import { getDb } from "@/db";
import { appPayer, holderPayer, USED_UP } from "@/lib/connect/app-payer";
import { bearerOf, challengeHeader, issuer } from "@/lib/connect/connect-rules";
import { grantOf, revoke } from "@/lib/connect/connect-store";
import { freeCalls, isFreeGrant } from "@/lib/connect/free-calls";
import { freeCallsOn, freeDeps } from "@/lib/connect/free-chain";
import { connectOn } from "@/lib/connect/http";
import { sharer } from "@/lib/agent/report-share-mcp";
import { allowanceDeps } from "@/lib/mcp/allowance-chain";
import { rater, withFeedback } from "@/lib/feedback/feedback-mcp";
import { FREE_TOOLS, hostedServer, type AllowancePayer } from "@/lib/mcp/hosted";
import { mcpOverLimit, noteKnownKey } from "@/lib/mcp/limit";
import { cantPay } from "@/lib/mcp/payable";

// The MCP server for people: https://autonomo.fun/mcp/app, added to Claude, ChatGPT, Grok or Cursor as it is, with
// nothing to paste. The free tools work at once. The first paid call answers 401, the app shows its Connect button, the
// user picks a budget on /connect, and the app sends the call again (src/lib/connect/connect-rules.ts).
//
// It is an address of its own because the two ways to be refused don't mix: an x402 agent at /mcp needs the price list
// in a normal answer, and an app only starts signing in on a 401. /mcp is unchanged, and neither takes the other's
// credentials.
//
// A connected call is an agent key's call: the same payer, limits, lock and charges (src/lib/mcp/allowance-mode.ts).
// While free holder calls are on (src/lib/connect/free-calls.ts), a wallet that has some uses those first, and it can
// connect with a signature and no budget at all.

export const dynamic = "force-dynamic";
export const maxDuration = 150;
const MAX_BATCH = 10;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, accept, authorization, mcp-protocol-version, mcp-session-id, last-event-id",
  "Access-Control-Expose-Headers": "mcp-session-id, mcp-protocol-version, www-authenticate",
  "Cache-Control": "no-store",
};
const withCors = (res: Response) => {
  const headers = new Headers(res.headers);
  for (const [name, value] of Object.entries(CORS)) headers.set(name, value);
  return new Response(res.body, { status: res.status, headers });
};
const rpcError = (status: number, message: string, headers: Record<string, string> = {}, code = -32000) =>
  Response.json({ jsonrpc: "2.0", error: { code, message }, id: null }, { status, headers: { ...CORS, ...headers } });

type Message = { id?: unknown; method?: unknown; params?: { name?: unknown; _meta?: Record<string, unknown> | null } };
const needsUser = (m: Message) => m?.method === "tools/call" && !(typeof m.params?.name === "string" && FREE_TOOLS.has(m.params.name));
/** A call that is charged. `allowance` only reads what is left, `rate_answer` and `share_report` are free. */
const buys = (m: Message) => needsUser(m) && !["allowance", "rate_answer", "share_report"].includes(m.params?.name as string);

/** ChatGPT puts fields of its own on its tool calls ("openai/session", "openai/subject"…). */
const fromChatGpt = (messages: Message[]) => messages.length === 1 && Object.keys(messages[0]?.params?._meta ?? {}).some((k) => k.startsWith("openai/"));

/**
 * Asks the app to sign the user in: a 401 with where to do it. Claude starts only on that 401 and ignores the header on
 * a 200. ChatGPT starts from the tool's own answer, with the same address in `_meta`, and OpenAI says not to count on a
 * bare 401 during a call: so its calls get the same body as a normal answer. `sent`: the call came with a token that
 * isn't good (any more). That is a 401 for every app, since it is what makes one use its refresh token.
 */
function signIn(messages: Message[], why: string, sent = false) {
  const header = challengeHeader(issuer(), why);
  const id = messages.find(needsUser)?.id ?? null;
  const result = { content: [{ type: "text", text: `${why} Connect Autonomo to continue.` }], isError: true, _meta: { "mcp/www_authenticate": [header] } };
  return Response.json({ jsonrpc: "2.0", id, result }, { status: fromChatGpt(messages) && !sent ? 200 : 401, headers: { ...CORS, "WWW-Authenticate": header } });
}

/** Lists the tools as they are after connecting. It pays nothing: a call that needs the user never gets this far. */
const NOBODY: AllowancePayer = {
  call: async () => ({ content: [{ type: "text", text: "Connect Autonomo to continue." }], isError: true }),
  status: async () => ({ message: "Connect Autonomo to continue." }),
} as AllowancePayer;

export async function POST(request: Request) {
  const contract = connectOn();
  if (!contract) return rpcError(404, "Connecting an app isn't switched on.");
  let body: unknown;
  try {
    body = JSON.parse(await request.text());
  } catch {
    return rpcError(400, "Parse error: the body should be a JSON-RPC message.", {}, -32700);
  }
  const messages = (Array.isArray(body) ? body : [body]) as Message[];
  if (messages.length > MAX_BATCH) return rpcError(400, `At most ${MAX_BATCH} messages in one request.`, {}, -32600);

  const sent = request.headers.get("authorization");
  const token = bearerOf(sent);
  try {
    const db = await getDb();
    const grant = token ? await grantOf(db, token, contract) : null;
    // The key was read on chain when the user connected, so it is a real one.
    if (grant) noteKnownKey(grant.allowanceId);
    if (await mcpOverLimit(request.headers, Date.now(), grant?.allowanceId, Math.max(1, messages.length), true)) return rpcError(429, "Too many requests. Try again in a minute.", { "Retry-After": "60" });
    // A credential that isn't good is refused for every message, so the app refreshes it or asks the user again.
    if (sent && !grant) return signIn(messages, "This connection has ended.", true);
    const holders = freeCallsOn();
    if (!grant && messages.some(needsUser)) return signIn(messages, holders ? "This tool uses your holder calls or your budget." : "This tool is paid from your budget.");

    let allowance = NOBODY;
    let key = { id: "" };
    const free = grant && holders ? freeCalls({ owner: grant.owner, origin: issuer(), deps: freeDeps() }) : null;
    if (grant && isFreeGrant(grant)) {
      // Switched off since: the user is asked to connect again, with a budget. The connection stays, for when it's back.
      if (!free) return signIn(messages, "Holder calls are switched off.");
      allowance = holderPayer({ free, budget: null });
    } else if (grant) {
      const deps = allowanceDeps();
      const mine = { owner: grant.owner as Hex, keyHash: grant.keyHash as Hex, id: grant.allowanceId as Hex };
      const payer = withFeedback(appPayer({ key: mine, origin: issuer(), deps }), mine);
      key = mine;
      if (messages.some(buys)) {
        // A budget that is closed or used up can never pay again: the user is asked to connect with a new one. Asking
        // what is left still works, and gives an answer that was paid for but got lost. A holder whose budget is only used
        // up keeps the connection for the free calls, tomorrow's too. A budget its owner closed was meant to stop, so that
        // always ends the connection.
        const over = await payer.finished();
        if (over && !(free && over === USED_UP && (await free.today())?.calls !== 0)) {
          await revoke(db, grant.id);
          return signIn(messages, over);
        }
      }
      allowance = free ? holderPayer({ free, budget: payer }) : payer;
    }
    const server = hostedServer({ origin: issuer(), allowance, app: true, holders, rate: rater(key), cantPay: () => cantPay(key.id ? (key.id as Hex) : null), share: sharer(issuer()) });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    return withCors(await transport.handleRequest(request, { parsedBody: body }));
  } catch (e) {
    console.error("mcp app failed", (e as Error)?.name ?? e);
    return rpcError(500, "The server couldn't answer just now. Please try again.");
  }
}

export function GET(request: Request) {
  if (!connectOn()) return rpcError(404, "Connecting an app isn't switched on.");
  // A person who opens the address in a browser gets the page that explains it.
  if ((request.headers.get("accept") ?? "").includes("text/html")) return new Response(null, { status: 307, headers: { Location: "/docs/mcp-hosted#connect-app" } });
  return rpcError(405, "This server answers POST only.", { Allow: "POST, OPTIONS" });
}
export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });
