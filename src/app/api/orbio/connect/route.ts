import { NextResponse } from "next/server";
import { authorizeUrl, newPkce, orbioConnectEnabled, PKCE_COOKIE, PKCE_TTL_S, safeBack } from "@/lib/agent/orbio-connect";
import { cookieOptions, seal } from "@/lib/auth/session";

// Sends the visitor to Orbio to sign in and approve the Playground (orbio-connect.ts). The PKCE verifier, the state and
// the page to come back to wait in a short-lived signed cookie.

export async function GET(request: Request) {
  const url = new URL(request.url);
  const back = safeBack(url.searchParams.get("back"));
  if (!orbioConnectEnabled()) return NextResponse.redirect(new URL(back, url.origin));
  const { verifier, challenge, state } = newPkce();
  const res = NextResponse.redirect(authorizeUrl({ challenge, state, redirectUri: `${url.origin}/api/orbio/callback` }));
  res.cookies.set(PKCE_COOKIE, seal({ v: verifier, s: state, b: back }, PKCE_TTL_S), cookieOptions(PKCE_TTL_S));
  return res;
}
