import "server-only";
import { gt, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";

// The listing form takes a post from anyone, with no sign-in, and each one is a row a person reviews by hand. This is
// the ceiling on how many it takes in a day from everyone together, so a flood of automated posts can't fill the
// review list or the table. A real day brings a handful.
//
// Env:
//   SUBMISSIONS_DAILY   Optional: listing requests accepted per 24 hours from everyone together (default 100).

const DAY_MS = 24 * 3600_000;
/** How long one server instance takes the ceiling as still reached before it counts again. */
const FULL_FOR_MS = 60_000;

let fullUntil = 0;

export function submissionsDaily() {
  const n = Number(process.env.SUBMISSIONS_DAILY);
  return Number.isInteger(n) && n > 0 ? n : 100;
}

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
