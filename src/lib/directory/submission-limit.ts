import "server-only";
import { createHmac } from "node:crypto";
import { gt, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";

// The listing form takes a post from anyone, with no sign-in, and each one is a row a person reviews by hand. Two
// ceilings keep a flood of automated posts from filling the review list or the table. A real day brings a handful.
//
//   For everyone together: so many in 24 hours.
//   For one visitor: a few in a day, so that one sender can't use up the day for everyone else. Many senders
//   together still could; the firewall's limit on posts to /submit and its challenge rule are for that.
//
// Env:
//   SUBMISSIONS_DAILY          Optional: listing requests accepted per 24 hours from everyone together (default 100).
//   SUBMISSIONS_VISITOR_DAILY  Optional: listing requests accepted per UTC day from one visitor (default 5).
//   SESSION_SECRET             Keys the hash of visitor ids. Without it only the ceiling for everyone applies.

const DAY_MS = 24 * 3600_000;
/** How long one server instance takes the ceiling as still reached before it counts again. */
const FULL_FOR_MS = 60_000;

let fullUntil = 0;

function envLimit(name: string, fallback: number) {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export const submissionsDaily = () => envLimit("SUBMISSIONS_DAILY", 100);
export const submissionsVisitorDaily = () => envLimit("SUBMISSIONS_VISITOR_DAILY", 5);

/** Whether one more listing request can be taken now. While the ceiling is reached, the database isn't asked again for a minute. */
export async function submissionsOpen(now = Date.now()) {
  if (fullUntil > now) return false;
  const db = await getDb();
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.submissions)
    .where(gt(schema.submissions.createdAt, new Date(now - DAY_MS)));
  if (n < submissionsDaily()) return true;
  fullUntil = now + FULL_FOR_MS;
  return false;
}

/**
 * Counts one listing request against the visitor's own share of the day. False when that share is used up.
 *
 * The count lives with the agent's daily counters (agent_limits), under a key made from a keyed hash of the
 * visitor's address, so the address itself is never stored; the agent clears counters older than a week. A count
 * that can't be read or written lets the request through: the ceiling for everyone still holds.
 */
export async function takeVisitorSubmission(visitorId: string, now = Date.now()) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) return true;
  const day = new Date(now).toISOString().slice(0, 10);
  const subject = createHmac("sha256", secret).update(`submit:${visitorId}`).digest("base64url").slice(0, 32);
  const t = schema.agentLimits;
  try {
    const db = await getDb();
    const [row] = await db
      .insert(t)
      .values({ key: `submit:${subject}:${day}`, day, count: 1 })
      .onConflictDoUpdate({ target: t.key, set: { count: sql`${t.count} + 1` }, where: sql`${t.count} < ${submissionsVisitorDaily()}` })
      .returning({ count: t.count });
    return Boolean(row);
  } catch (e) {
    console.error("listing form visitor count failed", e);
    return true;
  }
}
