import "server-only";
import { and, like, lt, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { webVisitorId } from "@/lib/agent/agent-limits";

// The rate limit for the hosted MCP server: requests per address per minute. It is open to everyone and costs no
// model usage, so the limit only has to stop a loop or a flood. Counted in router_hits, the per-minute counter table
// the Router already has, under keys that start with "mcp:", so no new table is needed.

export const MCP_PER_MINUTE = 60;
const MINUTE = 60_000;
const { routerHits } = schema;

/** Counts this request and says whether its address is past the limit for the current minute. */
export async function mcpOverLimit(headers: Headers, now = Date.now()) {
  try {
    const db = await getDb();
    const key = `mcp:${webVisitorId(headers)}`;
    const [row] = await db
      .insert(routerHits)
      .values({ key, minute: new Date(Math.floor(now / MINUTE) * MINUTE) })
      .onConflictDoUpdate({ target: [routerHits.key, routerHits.minute], set: { n: sql`${routerHits.n} + 1` } })
      .returning({ n: routerHits.n });
    // Old minutes are cleared now and then, so the table stays small without a scheduled job.
    if (row.n === 1 && Math.random() < 0.05) {
      await db.delete(routerHits).where(and(like(routerHits.key, "mcp:%"), lt(routerHits.minute, new Date(now - 60 * MINUTE))));
    }
    return row.n > MCP_PER_MINUTE;
  } catch (e) {
    // The tools only read public data, so a counter that can't be reached lets the request through.
    console.error("mcp rate limit failed", e);
    return false;
  }
}
