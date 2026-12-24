import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { MCP_URL } from "@/lib/mcp/hosted-info";
import type { App } from "@/lib/connect/connect-messages";

// "Connect": signing in to Autonomo from an AI app (Claude, ChatGPT, Grok, Cursor…) instead of pasting an agent key.
// These are the rules, with no network and no database, so they can be tested.
//
// It is OAuth 2.1 as the MCP authorization spec asks for it. The app opens /connect, the user picks a budget and opens
// an agent key from their own wallet as on /mcp/allowance, and the app gets tokens that stand for that key at
// /mcp/app. Nothing about how a call is paid changes: the same contract, caps and charges (src/lib/mcp/allowance-*.ts).
//
// What keeps it safe:
//  - A code is only ever sent to an address on APPS below, or to the user's own computer. An app nobody listed can't
//    register, so a link made by a stranger can't send a victim's code to the stranger.
//  - PKCE (S256) is required, a code works once and for CODE_TTL_MS, and only with the address it was made for.
//  - Tokens are random and only their SHA-256 is kept, so the table holds nothing that can be used. The key's secret
//    isn't kept at all. An access token lasts an hour; a refresh token is replaced at each use, and an old one coming
//    back later ends the connection.
//  - A token can only make paid calls, within the key's caps on chain. Closing the key ends them all.
//
// OFF unless CONNECT=on, CONNECT_SECRET has 32 characters or more, and allowance mode is on.

export const CODE_TTL_MS = 5 * 60_000;
export const ACCESS_TTL_MS = 3_600_000;
/** A refresh whose answer got lost is sent again with the old token: this long after its use, it gets the same answer. */
export const REFRESH_GRACE_MS = 60_000;
/** How long a wallet's signature for approving or disconnecting is good for. */
export const PROOF_TTL_MS = 10 * 60_000;
export const SCOPE = "paid_calls";
export const RESOURCE_PATH = "/mcp/app";

const secret = () => (process.env.CONNECT_SECRET ?? "").trim();
/**
 * The site's own address, which the apps compare letter by letter. Fixed, not read from the request, so a Host header
 * can't change it. CONNECT_ISSUER is for a preview or a local run.
 */
export const issuer = () => process.env.CONNECT_ISSUER?.trim().replace(/\/+$/, "") || new URL(MCP_URL).origin;
export const connectSwitch = () => process.env.CONNECT?.trim() === "on" && secret().length >= 32;

// ---------- Apps ----------


type Known = { name: string; origin: string; path: RegExp };
/**
 * Where the known apps take their codes, from their own documentation as read in Dec 2026, and from the lists they
 * publish: cursor.com/oauth/mcp-client.json, grok.com/oauth/mcp-client.json and claude.ai/oauth/mcp-oauth-client-metadata.
 * Grok Bot signs in with Cursor's addresses, so those name both.
 */
const APPS: Known[] = [
  { name: "Claude", origin: "https://claude.ai", path: /^\/api\/mcp\/auth_callback$/ },
  { name: "Claude", origin: "https://claude.com", path: /^\/api\/mcp\/auth_callback$/ },
  { name: "ChatGPT", origin: "https://chatgpt.com", path: /^\/connector_platform_oauth_redirect$|^\/connector\/oauth\/[A-Za-z0-9_-]{1,100}$/ },
  { name: "Grok", origin: "https://grok.com", path: /^\/connectors-oauth-exchange-code\/?$/ },
  { name: "Grok", origin: "https://console.x.ai", path: /^\/connectors-oauth-exchange-code\/?$/ },
  { name: "Cursor or Grok Bot", origin: "https://www.cursor.com", path: /^\/(agents|bot)\/mcp\/oauth\/callback$/ },
];
/** Cursor's desktop callback, which Grok Bot's connectors use too. An app address, not a web one. */
const CURSOR_APP = "cursor://anysphere.cursor-mcp/oauth/callback";
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The app a redirect address belongs to, or null when a code must not be sent there. */
export function appOf(uri: unknown): App | null {
  if (typeof uri !== "string" || uri.length > 300 || /[\s\\#]/.test(uri)) return null;
  if (uri === CURSOR_APP) return { name: "Cursor or Grok Bot", host: "the app on your device", local: false };
  if (extraRedirects().includes(uri)) return { name: new URL(uri).hostname, host: new URL(uri).hostname, local: false };
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return null;
  }
  if (u.username || u.password || u.search) return null;
  if (u.protocol === "http:" && LOOPBACK.has(u.hostname)) return { name: "An app on this computer", host: u.host, local: true };
  const known = APPS.find((a) => a.origin === u.origin && a.path.test(u.pathname));
  return known ? { name: known.name, host: u.hostname, local: false } : null;
}

/** CONNECT_EXTRA_REDIRECTS: more exact https addresses, separated by commas, for an app that isn't listed yet. */
function extraRedirects() {
  return (process.env.CONNECT_EXTRA_REDIRECTS ?? "").split(",").map((s) => s.trim()).filter((s) => /^https:\/\/[^\s?#@]+$/.test(s));
}

/** Two redirect addresses are the same: exactly, or for the user's own computer with any port (RFC 8252, 7.3). */
export function sameRedirect(a: string, b: string) {
  if (a === b) return true;
  const [x, y] = [appOf(a), appOf(b)];
  if (!x?.local || !y?.local) return false;
  const [u, v] = [new URL(a), new URL(b)];
  return u.hostname === v.hostname && u.pathname === v.pathname;
}

// ---------- Registration ----------

const mac = (what: string, body: string) => createHmac("sha256", secret()).update(`connect:${what}:${body}`).digest("base64url");
const same = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * Registers an app (RFC 7591) without storing anything: its client id is its own list of redirect addresses, signed.
 * So a flood of registrations fills no table. Addresses that aren't allowed are left out; none left means no id.
 */
export function register(redirectUris: unknown): { clientId: string; redirectUris: string[] } | null {
  if (!Array.isArray(redirectUris) || redirectUris.length > 20) return null;
  const uris = [...new Set(redirectUris.filter((u): u is string => appOf(u) !== null))].slice(0, 6);
  if (!uris.length) return null;
  const body = Buffer.from(JSON.stringify(uris)).toString("base64url");
  return { clientId: `ac_${body}.${mac("client", body)}`, redirectUris: uris };
}

/** The redirect addresses in a client id of ours, or null. */
export function clientRedirects(clientId: unknown): string[] | null {
  if (typeof clientId !== "string" || clientId.length > 4_000 || !clientId.startsWith("ac_")) return null;
  const [body, sig, extra] = clientId.slice(3).split(".");
  if (!body || !sig || extra !== undefined || !same(sig, mac("client", body))) return null;
  try {
    return JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as string[];
  } catch {
    return null;
  }
}

// ---------- The authorization request ----------

export type AuthRequest = { clientId: string; redirectUri: string; state: string | null; challenge: string; app: App };
/**
 * `redirect` in a refusal: the address is good, so the app is told there. Without it the page says so itself: an
 * address that isn't known good is never sent anything.
 */
export type AuthCheck = { ok: true; request: AuthRequest } | { ok: false; message: string; redirect?: string };

/** Whether an app sent the user here. Anything of its request counts, so a broken one is still refused, not welcomed. */
export const fromAnApp = (params: Record<string, unknown>) =>
  ["client_id", "redirect_uri", "response_type", "code_challenge", "state", "resource"].some((k) => params[k] !== undefined);

/** Checks what an app opened /connect with (RFC 6749 4.1.1, RFC 7636, RFC 8707). */
export function checkRequest(params: Record<string, unknown>, issuer: string): AuthCheck {
  const one = (k: string) => (typeof params[k] === "string" ? (params[k] as string) : null);
  const registered = clientRedirects(one("client_id"));
  if (!registered) return { ok: false, message: "This link doesn't come from an app that is registered here. Go back to your AI app and connect again." };
  const redirectUri = one("redirect_uri") ?? (registered.length === 1 ? registered[0] : null);
  const app = appOf(redirectUri);
  if (!redirectUri || !app || !registered.some((r) => sameRedirect(r, redirectUri))) {
    return { ok: false, message: "This link would send you to an address the app didn't register, so it stops here." };
  }
  const state = one("state");
  const no = (error: string, message: string): AuthCheck => ({ ok: false, message, redirect: answerUrl(redirectUri, { error, state, issuer }) });
  if (state !== null && state.length > 4_000) return { ok: false, message: "This link is too long." };
  if (one("response_type") !== "code") return no("unsupported_response_type", "The app asked for something this page doesn't give.");
  const challenge = one("code_challenge");
  if (one("code_challenge_method") !== "S256" || !challenge || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return no("invalid_request", "The app's request is missing its protection (PKCE).");
  const resource = one("resource");
  if (resource !== null && !isResource(resource, issuer)) return no("invalid_target", "The app asked for another server.");
  return { ok: true, request: { clientId: one("client_id")!, redirectUri, state, challenge, app } };
}

export const resourceUrl = (issuer: string) => `${issuer}${RESOURCE_PATH}`;
export const isResource = (resource: string, issuer: string) => resource.replace(/\/$/, "") === resourceUrl(issuer);

/** The address the browser goes back to, with a code or an error, and `iss` in both (RFC 9207). */
export function answerUrl(redirectUri: string, a: { code?: string; error?: string; state: string | null; issuer: string }) {
  const u = new URL(redirectUri);
  if (a.code) u.searchParams.set("code", a.code);
  if (a.error) u.searchParams.set("error", a.error);
  if (a.state !== null) u.searchParams.set("state", a.state);
  u.searchParams.set("iss", a.issuer);
  return u.toString();
}

// ---------- Tokens ----------

export const newToken = (kind: "code" | "access") => `${{ code: "acc_", access: "aat_" }[kind]}${randomBytes(32).toString("base64url")}`;
/**
 * A refresh token names its connection and carries our mark: art_<connection>.<secret part>.<mark>. So one replaced long
 * ago is still known as that connection's, however many came after it (see useRefresh), and a made-up one never is.
 */
const refreshToken = (grant: number, part: string) => `art_${grant}.${part}.${mac("refresh", `${grant}.${part}`)}`;
export const firstRefresh = (grant: number) => refreshToken(grant, randomBytes(32).toString("base64url"));
/** The connection a refresh token was made for, or null when it isn't one of ours. */
export function grantOfRefresh(token: string): number | null {
  const [, grant, part, mark] = /^art_([1-9]\d{0,9})\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/.exec(token) ?? [];
  return mark && same(mark, mac("refresh", `${grant}.${part}`)) ? Number(grant) : null;
}
/**
 * The tokens that replace a refresh token, made from it with the secret instead of at random. So the same refresh sent
 * twice (its answer got lost, or an app sent two at once) gets the same answer, and nobody without the secret can work
 * out the next token from the last.
 */
export const nextTokens = (grant: number, refresh: string) => ({ access: `aat_${mac("next-access", refresh)}`, refresh: refreshToken(grant, mac("next-refresh", refresh)) });
export const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");
export const pkceOk = (verifier: unknown, challenge: string) =>
  typeof verifier === "string" && /^[A-Za-z0-9._~-]{43,128}$/.test(verifier) && same(createHash("sha256").update(verifier).digest("base64url"), challenge);

/** The access token of an Authorization header, or null. */
export function bearerOf(header: string | null | undefined) {
  return /^\s*Bearer\s+(aat_[A-Za-z0-9_-]{43})\s*$/i.exec(header ?? "")?.[1] ?? null;
}

// ---------- A wallet's signature ----------

/** Whether a signature's time is within PROOF_TTL_MS, a minute of clock difference allowed. */
export function freshProof(issued: unknown, now: number): issued is string {
  if (typeof issued !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z$/.test(issued)) return false;
  const at = Date.parse(issued);
  return at <= now + 60_000 && now - at <= PROOF_TTL_MS;
}

// ---------- Discovery ----------

export const protectedResource = (issuer: string) => ({
  resource: resourceUrl(issuer),
  authorization_servers: [issuer],
  scopes_supported: [SCOPE],
  bearer_methods_supported: ["header"],
  resource_name: "Autonomo",
});
export const authorizationServer = (issuer: string) => ({
  issuer,
  authorization_endpoint: `${issuer}/connect`,
  token_endpoint: `${issuer}/oauth/token`,
  registration_endpoint: `${issuer}/oauth/register`,
  revocation_endpoint: `${issuer}/oauth/revoke`,
  scopes_supported: [SCOPE],
  response_types_supported: ["code"],
  grant_types_supported: ["authorization_code", "refresh_token"],
  token_endpoint_auth_methods_supported: ["none"],
  revocation_endpoint_auth_methods_supported: ["none"],
  code_challenge_methods_supported: ["S256"],
  authorization_response_iss_parameter_supported: true,
});
/** The header that makes an app start signing in (RFC 9728). */
export const challengeHeader = (issuer: string, description: string) =>
  `Bearer error="invalid_token", error_description="${description}", resource_metadata="${issuer}/.well-known/oauth-protected-resource${RESOURCE_PATH}", scope="${SCOPE}"`;
