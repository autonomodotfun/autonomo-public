import { getDb } from "@/db";
import { clientRedirects, isResource, issuer } from "@/lib/connect/connect-rules";
import { useCode, useRefresh } from "@/lib/connect/connect-store";
import { answer, connectOn, fieldsOf, off, preflight, refuse } from "@/lib/connect/http";

// POST /oauth/token: a one-time code, or a refresh token, for new tokens (OAuth 2.1). Why a code or token is refused
// isn't said: the app only needs to know that the user has to connect again.
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!connectOn()) return off();
  const f = await fieldsOf(request);
  if (!f) return refuse("invalid_request", "Send the fields as a form.");
  if (!clientRedirects(f.client_id)) return refuse("invalid_client", "This client isn't registered here.", 401);
  if (f.resource && !isResource(f.resource, issuer())) return refuse("invalid_target", "These tokens are for another server.");
  try {
    if (f.grant_type === "authorization_code") {
      if (!f.code) return refuse("invalid_request", "code is missing.");
      const r = await useCode(await getDb(), { code: f.code, clientId: f.client_id, redirectUri: f.redirect_uri ?? null, verifier: f.code_verifier });
      return r.ok ? answer(r.tokens) : refuse("invalid_grant", "This code can't be used. Connect again.");
    }
    if (f.grant_type === "refresh_token") {
      if (!f.refresh_token) return refuse("invalid_request", "refresh_token is missing.");
      const r = await useRefresh(await getDb(), { refresh: f.refresh_token, clientId: f.client_id });
      return r.ok ? answer(r.tokens) : refuse("invalid_grant", "This connection has ended. Connect again.");
    }
  } catch (e) {
    console.error("oauth token failed", (e as Error)?.name);
    return refuse("temporarily_unavailable", "Try again in a moment.", 503);
  }
  return refuse("unsupported_grant_type", "Only authorization_code and refresh_token.");
}
export { preflight as OPTIONS };
