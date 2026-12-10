import "server-only";
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { authEnabled, cookieOptions } from "@/lib/auth/session";

// Sign in with Orbio, for the Agent Playground. Once a visitor's free questions or reports for the day are used, they
// can connect their Orbio account and keep going: the model then runs on Orbio with their token, paid from their CREDIT
// balance plus the app fee set on Orbio's side, and the agent's wallet still pays the APIs, with receipts as before.
// OAuth 2.1 with PKCE (orbio.so/developers/docs). The tokens are the visitor's own and live only in an encrypted,
// httpOnly cookie: nothing is stored on our side.
//
// Env:
//   ORBIO_CLIENT_ID, ORBIO_CLIENT_SECRET  The app registered at orbio.so/developers/apps as a server app, with the
//                                         redirect URI <site>/api/orbio/callback. Without both, nothing here shows.
//   SESSION_SECRET                        Keys the cookie's encryption, as it keys sign-in sessions.
//   ORBIO_PLAYGROUND_DAILY, ORBIO_SITE_DAILY, ORBIO_MIN_BALANCE  Limits, in agent-limits.ts.

export const ORBIO_SITE = "https://www.orbio.so";
const ORBIO_API = "https://api.orbio.so/api/v1";
export const CONNECTION_COOKIE = "autonomo_orbio";
export const PKCE_COOKIE = "autonomo_orbio_pkce";
const CONNECTION_TTL_S = 30 * 24 * 3600;
export const PKCE_TTL_S = 10 * 60;
/** Who the visitor is (openid), model calls on their balance (inference) and reading that balance (balance). */
const SCOPE = "openid inference balance";
/** An access token lasts an hour; it's refreshed when less than this is left, so a question never starts on a dying one. */
const REFRESH_MARGIN_MS = 5 * 60_000;
const TIMEOUT_MS = 10_000;

export function orbioConnectEnabled() {
  return Boolean(process.env.ORBIO_CLIENT_ID?.trim() && process.env.ORBIO_CLIENT_SECRET?.trim()) && authEnabled();
}

/** A visitor's connection: the access and refresh tokens, when the access token expires (ms) and their Orbio id. */
export type OrbioConnection = { at: string; rt: string; exp: number; sub: string };

// -------------------------------------------------------------------------------------------------------- the cookie

const cookieKey = () => Buffer.from(hkdfSync("sha256", process.env.SESSION_SECRET!, "autonomo", "orbio-connection", 32));

/** AES-256-GCM, so the tokens can't be read or changed from the cookie. */
export function sealConnection(c: OrbioConnection) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", cookieKey(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(c), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

export function openConnection(value: string | undefined): OrbioConnection | null {
  if (!value || !authEnabled()) return null;
  try {
    const raw = Buffer.from(value, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", cookieKey(), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    const c = JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8")) as Partial<OrbioConnection>;
    return typeof c.at === "string" && typeof c.rt === "string" && typeof c.exp === "number" && typeof c.sub === "string" ? (c as OrbioConnection) : null;
  } catch {
    return null;
  }
}

export const connectionCookie = (c: OrbioConnection) => ({ name: CONNECTION_COOKIE, value: sealConnection(c), ...cookieOptions(CONNECTION_TTL_S) });
export const noConnectionCookie = () => ({ name: CONNECTION_COOKIE, value: "", ...cookieOptions(0) });

// ------------------------------------------------------------------------------------------------- sending them there

export function newPkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url"), state: randomBytes(16).toString("base64url") };
}

export function authorizeUrl(p: { challenge: string; state: string; redirectUri: string }) {
  const u = new URL(`${ORBIO_SITE}/oauth/authorize`);
  u.search = new URLSearchParams({
    response_type: "code",
    client_id: process.env.ORBIO_CLIENT_ID!.trim(),
    redirect_uri: p.redirectUri,
    scope: SCOPE,
    state: p.state,
    code_challenge: p.challenge,
    code_challenge_method: "S256",
  }).toString();
  return u.toString();
}

/** Where a visitor goes back to: a Playground address only, so the link can't send anyone elsewhere. */
export function safeBack(back: string | null) {
  return back && /^\/playground(\?[\w=&%-]*)?$/.test(back) ? back : "/playground";
}

// ------------------------------------------------------------------------------------------------------------ tokens

export class OrbioAuthError extends Error {}

type TokenAnswer = { access_token: string; refresh_token: string; expires_in?: number; id_token?: string };

async function tokenRequest(params: Record<string, string>): Promise<TokenAnswer> {
  const basic = Buffer.from(`${process.env.ORBIO_CLIENT_ID!.trim()}:${process.env.ORBIO_CLIENT_SECRET!.trim()}`).toString("base64");
  const res = await fetch(`${ORBIO_SITE}/api/oauth/token`, {
    method: "POST",
    headers: { authorization: `Basic ${basic}`, "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  const body = (await res.json().catch(() => null)) as (Partial<TokenAnswer> & { error?: string }) | null;
  if (!res.ok || typeof body?.access_token !== "string" || typeof body?.refresh_token !== "string") {
    throw new OrbioAuthError(typeof body?.error === "string" ? body.error : `token endpoint answered ${res.status}`);
  }
  return body as TokenAnswer;
}

/** The `sub` claim of an id_token. It came straight from Orbio's token endpoint over TLS, so it's read, not verified. */
export function subOf(idToken: string | undefined) {
  try {
    const claims = JSON.parse(Buffer.from(idToken?.split(".")[1] ?? "", "base64url").toString("utf8")) as { sub?: unknown };
    return typeof claims.sub === "string" && claims.sub ? claims.sub : null;
  } catch {
    return null;
  }
}

const connectionOf = (t: TokenAnswer, sub: string, now = Date.now()): OrbioConnection => ({
  at: t.access_token,
  rt: t.refresh_token,
  exp: now + (t.expires_in ?? 3600) * 1000,
  sub,
});

export async function exchangeCode(code: string, verifier: string, redirectUri: string) {
  const t = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier });
  const sub = subOf(t.id_token);
  if (!sub) throw new OrbioAuthError("no id_token");
  return connectionOf(t, sub);
}

/**
 * The connection with an access token good for a while, refreshed when needed. Refresh tokens are single use, and
 * Orbio treats a reused one as theft and disconnects, so the caller must save a changed connection before using it.
 * `null` means the visitor is no longer connected.
 */
export async function freshConnection(c: OrbioConnection, now = Date.now()): Promise<{ connection: OrbioConnection | null; changed: boolean }> {
  if (c.exp - now > REFRESH_MARGIN_MS) return { connection: c, changed: false };
  try {
    return { connection: connectionOf(await tokenRequest({ grant_type: "refresh_token", refresh_token: c.rt }), c.sub, now), changed: true };
  } catch (e) {
    // A refused refresh ends the connection; a network failure keeps it while the old token still works.
    if (e instanceof OrbioAuthError) {
      console.error(`orbio: refresh refused (${e.message})`);
      return { connection: null, changed: true };
    }
    console.error(`orbio: refresh failed (${(e as Error)?.name ?? "error"})`);
    return { connection: c.exp > now ? c : null, changed: false };
  }
}

/**
 * The visitor's connection for one request, refreshed when needed, and the cookie to set on the response when it
 * changed (a new token, or the connection ended). Nothing when Sign in with Orbio is off or they aren't connected.
 */
export async function requestConnection(cookieValue: string | undefined) {
  const saved = orbioConnectEnabled() ? openConnection(cookieValue) : null;
  if (!saved) return { connection: null, cookie: null };
  const { connection, changed } = await freshConnection(saved);
  return { connection, cookie: changed ? (connection ? connectionCookie(connection) : noConnectionCookie()) : null };
}

/** Disconnects the app from the visitor's account. Errors are ignored: the cookie is cleared either way. */
export async function revokeConnection(c: OrbioConnection) {
  const basic = Buffer.from(`${process.env.ORBIO_CLIENT_ID!.trim()}:${process.env.ORBIO_CLIENT_SECRET!.trim()}`).toString("base64");
  await fetch(`${ORBIO_SITE}/api/oauth/revoke`, {
    method: "POST",
    headers: { authorization: `Basic ${basic}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: c.rt }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => null);
}

export type OrbioAccount = { ok: true; balanceUsd: number | null; feePercent: number | null } | { ok: false; signedOut: boolean };

/**
 * The visitor's balance in dollars and our app fee in percent, as Orbio reports them. `signedOut` means Orbio no
 * longer takes the token: the visitor revoked the app or the token was rotated.
 */
export async function orbioAccount(accessToken: string): Promise<OrbioAccount> {
  try {
    const res = await fetch(`${ORBIO_API}/key`, { headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
    if (!res.ok) return { ok: false, signedOut: res.status === 401 || res.status === 403 };
    const body = (await res.json()) as { balance?: { available?: unknown }; app?: { fee_bps?: unknown } };
    const balance = body.balance?.available == null ? NaN : Number(body.balance.available);
    const fee = body.app?.fee_bps;
    return { ok: true, balanceUsd: Number.isFinite(balance) ? balance : null, feePercent: typeof fee === "number" ? fee / 100 : null };
  } catch {
    return { ok: false, signedOut: false };
  }
}
