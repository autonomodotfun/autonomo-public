import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { connectionCookie, exchangeCode, OrbioAuthError, orbioConnectEnabled, PKCE_COOKIE, safeBack } from "@/lib/agent/orbio-connect";
import { cookieOptions, unseal } from "@/lib/auth/session";

// Where Orbio sends the visitor back: checks the state, swaps the code for their tokens and keeps them in the
// encrypted connection cookie, then returns to the Playground with ?orbio=connected (or cancelled, or failed).

export async function GET(request: Request) {
  const url = new URL(request.url);
  const pkce = unseal<{ v: string; s: string; b: string }>((await cookies()).get(PKCE_COOKIE)?.value);
  const back = safeBack(pkce?.b ?? null);
  const done = (outcome: "connected" | "cancelled" | "failed") => {
    const to = new URL(back, url.origin);
    to.searchParams.set("orbio", outcome);
    const res = NextResponse.redirect(to);
    res.cookies.set(PKCE_COOKIE, "", cookieOptions(0));
    return res;
  };

  if (!orbioConnectEnabled() || !pkce) return done("failed");
  if (url.searchParams.get("error")) return done(url.searchParams.get("error") === "access_denied" ? "cancelled" : "failed");
  const code = url.searchParams.get("code");
  if (!code || url.searchParams.get("state") !== pkce.s) return done("failed");

  try {
    const connection = await exchangeCode(code, pkce.v, `${url.origin}/api/orbio/callback`);
    const res = done("connected");
    res.cookies.set(connectionCookie(connection));
    return res;
  } catch (e) {
    console.error(`orbio: sign-in failed (${e instanceof OrbioAuthError ? e.message : (e as Error)?.name})`);
    return done("failed");
  }
}
