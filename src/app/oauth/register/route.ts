import { register } from "@/lib/connect/connect-rules";
import { answer, bodyOf, connectOn, off, preflight, refuse } from "@/lib/connect/http";

// POST /oauth/register: an app introduces itself (RFC 7591). Nothing is stored: the client id carries the redirect
// addresses, signed. Only addresses of known apps, or of the user's own computer, are taken (connect-rules.ts).
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!connectOn()) return off();
  const body = await bodyOf(request);
  let asked: { redirect_uris?: unknown } | null = null;
  try {
    asked = body === null ? null : JSON.parse(body);
  } catch {
    asked = null;
  }
  if (!asked || typeof asked !== "object") return refuse("invalid_client_metadata", "Send the client's metadata as JSON.");
  const client = register(asked.redirect_uris);
  if (!client) return refuse("invalid_redirect_uri", "None of these redirect addresses belongs to an app Autonomo knows. Ask us to add yours.");
  return answer(
    {
      client_id: client.clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      redirect_uris: client.redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    201,
  );
}
export { preflight as OPTIONS };
