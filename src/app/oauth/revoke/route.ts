import { getDb } from "@/db";
import { clientRedirects } from "@/lib/connect/connect-rules";
import { revokeToken } from "@/lib/connect/connect-store";
import { answer, connectOn, fieldsOf, off, preflight, refuse } from "@/lib/connect/http";

// POST /oauth/revoke: an app ends its own connection (RFC 7009). An unknown token gets the same answer as a known one.
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!connectOn()) return off();
  const f = await fieldsOf(request);
  if (!f?.token) return refuse("invalid_request", "token is missing.");
  if (!clientRedirects(f.client_id)) return refuse("invalid_client", "This client isn't registered here.", 401);
  try {
    await revokeToken(await getDb(), f.token, f.client_id);
    return answer({});
  } catch (e) {
    console.error("oauth revoke failed", (e as Error)?.name);
    return refuse("temporarily_unavailable", "Try again in a moment.", 503);
  }
}
export { preflight as OPTIONS };
