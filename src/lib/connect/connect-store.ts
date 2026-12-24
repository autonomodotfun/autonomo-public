import { and, eq, gt, isNull, lt, or } from "drizzle-orm";
import { schema, type DB } from "@/db";
import { ACCESS_TTL_MS, CODE_TTL_MS, firstRefresh, grantOfRefresh, hashOf, newToken, nextTokens, pkceOk, REFRESH_GRACE_MS, SCOPE } from "@/lib/connect/connect-rules";

// Connections (connect_grants): one row per app a user connected. The rules are in connect-rules.ts. Only hashes of the
// codes and tokens are kept. Functions take the database, so tests run them on an in-memory Postgres.

const g = schema.connectGrants;
export type Grant = typeof g.$inferSelect;
export type Tokens = { access_token: string; token_type: "Bearer"; expires_in: number; refresh_token: string; scope: string };
export type TokenAnswer = { ok: true; tokens: Tokens } | { ok: false };

/** Records an approval and gives its one-time code. `endsAt` is the key's own end: no token outlives it. */
export async function addGrant(
  db: DB,
  p: { contract: string; allowanceId: string; owner: string; keyHash: string; app: string; clientId: string; redirectUri: string; challenge: string; endsAt: Date },
  now = new Date(),
): Promise<string> {
  const code = newToken("code");
  // Approvals whose code was never used, and connections long over, go now and then: no scheduled job needed.
  if (Math.random() < 0.05) {
    await db.delete(g).where(or(and(isNull(g.connectedAt), lt(g.codeExpiresAt, new Date(now.getTime() - 86_400_000))), lt(g.endsAt, new Date(now.getTime() - 30 * 86_400_000))));
  }
  await db.insert(g).values({
    contract: p.contract.toLowerCase(),
    allowanceId: p.allowanceId.toLowerCase(),
    owner: p.owner.toLowerCase(),
    keyHash: p.keyHash.toLowerCase(),
    app: p.app,
    clientHash: hashOf(p.clientId),
    redirectUri: p.redirectUri,
    challenge: p.challenge,
    codeHash: hashOf(code),
    codeExpiresAt: new Date(now.getTime() + CODE_TTL_MS),
    endsAt: p.endsAt,
  });
  return code;
}

const left = (until: Date, now: Date) => Math.max(1, Math.floor((until.getTime() - now.getTime()) / 1000));
const answer = (access: string, refresh: string, until: Date, now: Date): TokenAnswer => ({
  ok: true,
  tokens: { access_token: access, token_type: "Bearer", expires_in: left(until, now), refresh_token: refresh, scope: SCOPE },
});
/** An access token's end: an hour from now, or the key's own end when that is sooner. */
const accessEnd = (endsAt: Date, now: Date) => new Date(Math.min(now.getTime() + ACCESS_TTL_MS, endsAt.getTime()));

/**
 * Swaps a code for tokens, once. A code that comes back a second time ends the connection it made (RFC 6749 4.1.2).
 * `redirectUri` is checked when the app sends it. OAuth 2.1 left it out of this request, since PKCE, which every code
 * here has, does its work.
 */
export async function useCode(db: DB, p: { code: string; clientId: string; redirectUri: string | null; verifier: unknown }, now = new Date()): Promise<TokenAnswer> {
  const [row] = await db.select().from(g).where(eq(g.codeHash, hashOf(p.code))).limit(1);
  if (!row) return { ok: false };
  if (row.connectedAt) {
    await revoke(db, row.id, now);
    return { ok: false };
  }
  if (row.revokedAt || row.codeExpiresAt <= now || row.endsAt <= now) return { ok: false };
  if (row.clientHash !== hashOf(p.clientId) || (p.redirectUri !== null && row.redirectUri !== p.redirectUri) || !pkceOk(p.verifier, row.challenge)) return { ok: false };
  const [access, refresh, until] = [newToken("access"), firstRefresh(row.id), accessEnd(row.endsAt, now)];
  // The condition on connectedAt makes it once, also for two requests at the same moment.
  const done = await db.update(g).set({ accessHash: hashOf(access), accessExpiresAt: until, refreshHash: hashOf(refresh), connectedAt: now }).where(and(eq(g.id, row.id), isNull(g.connectedAt), isNull(g.revokedAt))).returning({ id: g.id });
  return done.length ? answer(access, refresh, until, now) : { ok: false };
}

/**
 * Swaps a refresh token for new tokens. The one before the last gets the same answer again for REFRESH_GRACE_MS after
 * it was replaced. Any other old one means someone else may hold this connection's tokens: it ends, and the user
 * connects again. That holds however many times the tokens were replaced since, so a thief can't outrun the app by
 * refreshing twice before it does.
 */
export async function useRefresh(db: DB, p: { refresh: string; clientId: string }, now = new Date()): Promise<TokenAnswer> {
  const id = grantOfRefresh(p.refresh);
  if (id === null) return { ok: false };
  const hash = hashOf(p.refresh);
  const next = nextTokens(id, p.refresh);
  const find = async () => (await db.select().from(g).where(eq(g.id, id)).limit(1))[0];
  let row = await find();
  if (!row || row.revokedAt || row.endsAt <= now || row.clientHash !== hashOf(p.clientId)) return { ok: false };
  if (row.refreshHash === hash) {
    const until = accessEnd(row.endsAt, now);
    const done = await db
      .update(g)
      .set({
        accessHash: hashOf(next.access),
        accessExpiresAt: until,
        // The access token in use keeps its hour, so calls already on their way don't fail.
        oldAccessHash: row.accessHash,
        oldAccessExpiresAt: row.accessExpiresAt,
        refreshHash: hashOf(next.refresh),
        oldRefreshHash: hash,
        refreshedAt: now,
      })
      .where(and(eq(g.id, row.id), eq(g.refreshHash, hash), isNull(g.revokedAt)))
      .returning({ id: g.id });
    if (done.length) return answer(next.access, next.refresh, until, now);
    // Another request with the same token was first: it is the old one now.
    row = await find();
    if (!row || row.revokedAt) return { ok: false };
  }
  const soon = row.oldRefreshHash === hash && row.refreshedAt !== null && now.getTime() - row.refreshedAt.getTime() <= REFRESH_GRACE_MS;
  if (soon && row.refreshHash === hashOf(next.refresh) && row.accessExpiresAt) return answer(next.access, next.refresh, row.accessExpiresAt, now);
  await revoke(db, row.id, now);
  return { ok: false };
}

/** The live connection an access token stands for, on the contract in use. */
export async function grantOf(db: DB, access: string, contract: string, now = new Date()): Promise<Grant | null> {
  const hash = hashOf(access);
  const [row] = await db
    .select()
    .from(g)
    .where(
      and(
        isNull(g.revokedAt),
        gt(g.endsAt, now),
        eq(g.contract, contract.toLowerCase()),
        or(and(eq(g.accessHash, hash), gt(g.accessExpiresAt, now)), and(eq(g.oldAccessHash, hash), gt(g.oldAccessExpiresAt, now))),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function revoke(db: DB, id: number, now = new Date()) {
  await db.update(g).set({ revokedAt: now }).where(and(eq(g.id, id), isNull(g.revokedAt)));
}

/** The app itself ends its connection, with either of its tokens (RFC 7009). */
export async function revokeToken(db: DB, token: string, clientId: string, now = new Date()) {
  const hash = hashOf(token);
  await db.update(g).set({ revokedAt: now }).where(and(eq(g.clientHash, hashOf(clientId)), isNull(g.revokedAt), or(eq(g.accessHash, hash), eq(g.refreshHash, hash))));
}

/** Ends every connection of a wallet's keys, codes not used yet included. Gives how many apps were connected. */
export async function disconnectAll(db: DB, owner: string, now = new Date()): Promise<number> {
  const rows = await db.update(g).set({ revokedAt: now }).where(and(eq(g.owner, owner.toLowerCase()), isNull(g.revokedAt), gt(g.endsAt, now))).returning({ connectedAt: g.connectedAt });
  return rows.filter((r) => r.connectedAt).length;
}
