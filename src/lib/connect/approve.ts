import { isHex, keccak256, type Hex } from "viem";
import type { DB } from "@/db";
import { approveMessage, disconnectMessage, freeMessage } from "@/lib/connect/connect-messages";
import { answerUrl, checkRequest, freshProof, type AuthRequest } from "@/lib/connect/connect-rules";
import { addGrant, disconnectAll } from "@/lib/connect/connect-store";
import { FREE_GRANT_MS, freeGrantId } from "@/lib/connect/free-calls";
import type { Standing } from "@/lib/quota/quota-standing";
import { allowanceId, over, type Allowance } from "@/lib/mcp/allowance-rules";

// The user's yes on /connect, and their "disconnect every app". Both come from the page with a proof that the sender
// holds the key: the secret made in that browser a moment ago, or the wallet's signature. So another site can't send
// them for the user, and no cookie or session is involved.

export type ApproveDeps = {
  db: DB;
  contract: string;
  issuer: string;
  now: () => Date;
  allowanceOf(id: Hex): Promise<Allowance>;
  /** Wallets with code included (EIP-1271, 6492). */
  verify(p: { address: Hex; message: string; signature: Hex }): Promise<boolean>;
  /** A wallet's free holder calls today. Null while they are off: then only a budget can be connected. */
  standing: ((wallet: string) => Promise<Standing>) | null;
};
type Out = { ok: true; body: Record<string, unknown> } | { ok: false; status: number; message: string };
const no = (status: number, message: string): Out => ({ ok: false, status, message });

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;
const signatureOk = (s: unknown): s is Hex => isHex(s) && s.length <= 20_000;

export async function approve(body: Record<string, unknown>, deps: ApproveDeps): Promise<Out> {
  // The request is checked again here: what the page was opened with isn't trusted because the page showed it.
  const check = checkRequest((body.request ?? {}) as Record<string, unknown>, deps.issuer);
  if (!check.ok) return no(400, check.message);
  const { request } = check;
  const { owner, keyHash, secret, signature, issued } = body;
  if (body.free === true) return approveFree(request, body, deps);
  if (typeof owner !== "string" || !ADDRESS.test(owner) || typeof keyHash !== "string" || !HASH.test(keyHash)) return no(400, "The key is missing.");

  if (typeof secret === "string") {
    if (!HASH.test(secret) || keccak256(secret as Hex).toLowerCase() !== keyHash.toLowerCase()) return no(401, "This isn't that key.");
  } else {
    if (!freshProof(issued, deps.now().getTime()) || !signatureOk(signature)) return no(401, "The signature is missing or too old. Sign again.");
    const message = approveMessage({ app: request.app, owner, keyHash, challenge: request.challenge, issued });
    if (!(await deps.verify({ address: owner as Hex, message, signature }).catch(() => false))) return no(401, "The signature isn't this wallet's.");
  }

  const id = allowanceId(owner.toLowerCase() as Hex, keyHash.toLowerCase() as Hex);
  let a: Allowance;
  try {
    a = await deps.allowanceOf(id);
  } catch {
    return no(503, "The chain can't be read right now. Your key is fine: try again in a moment.");
  }
  if (a.owner.toLowerCase() !== owner.toLowerCase()) return no(409, "The chain doesn't show this key yet. Try again in a few seconds.");
  const ended = over(a, deps.now());
  if (ended) return no(409, "This key is closed or has ended. Choose another.");

  const code = await addGrant(
    deps.db,
    { contract: deps.contract, allowanceId: id, owner, keyHash, app: request.app.name, clientId: request.clientId, redirectUri: request.redirectUri, challenge: request.challenge, endsAt: new Date(Number(a.expiry) * 1000) },
    deps.now(),
  );
  return { ok: true, body: { redirect: answerUrl(request.redirectUri, { code, state: request.state, issuer: deps.issuer }) } };
}

/** Connects a wallet's free holder calls: no key and no money, only the wallet's signature for this app and request. */
async function approveFree(request: AuthRequest, { owner, signature, issued }: Record<string, unknown>, deps: ApproveDeps): Promise<Out> {
  if (!deps.standing) return no(404, "Holder calls aren't switched on.");
  if (typeof owner !== "string" || !ADDRESS.test(owner)) return no(400, "The wallet is missing.");
  if (!freshProof(issued, deps.now().getTime()) || !signatureOk(signature)) return no(401, "The signature is missing or too old. Sign again.");
  const message = freeMessage({ app: request.app, owner, challenge: request.challenge, issued });
  if (!(await deps.verify({ address: owner as Hex, message, signature }).catch(() => false))) return no(401, "The signature isn't this wallet's.");

  const s = await deps.standing(owner.toLowerCase());
  if (!s.ok) return no(s.status, s.message);
  if (s.calls === 0) return no(403, "This wallet has no holder calls today. Pick a budget instead.");

  const code = await addGrant(
    deps.db,
    { contract: deps.contract, allowanceId: freeGrantId(owner), owner, keyHash: "", app: request.app.name, clientId: request.clientId, redirectUri: request.redirectUri, challenge: request.challenge, endsAt: new Date(deps.now().getTime() + FREE_GRANT_MS) },
    deps.now(),
  );
  return { ok: true, body: { redirect: answerUrl(request.redirectUri, { code, state: request.state, issuer: deps.issuer }) } };
}

export async function disconnect(body: Record<string, unknown>, deps: Pick<ApproveDeps, "db" | "now" | "verify">): Promise<Out> {
  const { owner, issued, signature } = body;
  if (typeof owner !== "string" || !ADDRESS.test(owner)) return no(400, "The wallet is missing.");
  if (!freshProof(issued, deps.now().getTime()) || !signatureOk(signature)) return no(401, "The signature is missing or too old. Sign again.");
  if (!(await deps.verify({ address: owner as Hex, message: disconnectMessage({ owner, issued }), signature }).catch(() => false))) return no(401, "The signature isn't this wallet's.");
  return { ok: true, body: { disconnected: await disconnectAll(deps.db, owner, deps.now()) } };
}
