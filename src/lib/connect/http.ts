import { connectSwitch } from "@/lib/connect/connect-rules";
import { allowanceEnv } from "@/lib/mcp/allowance-rules";

// What the /oauth routes share: the switch, their headers, and OAuth's error shape (RFC 6749, 5.2).

export const OAUTH_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, authorization, mcp-protocol-version",
  "Cache-Control": "no-store",
  Pragma: "no-cache",
};

/** The contract in use while connecting is on, or null. */
export function connectOn() {
  const env = allowanceEnv();
  return connectSwitch() && env.on && env.contract ? env.contract : null;
}

/**
 * Whether a new budget on /connect can also be in $AUTONOMO. Off unless CONNECT_AUTONOMO_BUDGETS=on. Only for new ones: a
 * key the wallet already has in $AUTONOMO can be connected either way.
 */
export const autonomoBudgetsOn = () => process.env.CONNECT_AUTONOMO_BUDGETS?.trim() === "on";

export const answer = (body: unknown, status = 200) => Response.json(body, { status, headers: OAUTH_HEADERS });
export const refuse = (error: string, description: string, status = 400) => answer({ error, error_description: description }, status);
export const off = () => refuse("not_found", "Connecting an app isn't switched on.", 404);
export const preflight = () => new Response(null, { status: 204, headers: OAUTH_HEADERS });

const MAX_BODY = 20_000;
/** A request's body as text, or null when it is too long. */
export async function bodyOf(request: Request) {
  const body = await request.text();
  return body.length > MAX_BODY ? null : body;
}
/** A form body (what OAuth asks for), or the same fields as JSON. */
export async function fieldsOf(request: Request): Promise<Record<string, string> | null> {
  const body = await bodyOf(request);
  if (body === null) return null;
  try {
    const entries = (request.headers.get("content-type") ?? "").includes("json") ? Object.entries(JSON.parse(body) as object) : [...new URLSearchParams(body)];
    return Object.fromEntries(entries.filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch {
    return null;
  }
}
