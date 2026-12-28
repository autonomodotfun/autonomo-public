import "server-only";
import { and, like, lt, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { webVisitorId } from "@/lib/agent/agent-limits";

// The rate limit for the hosted MCP server: requests per minute, per address, or per agent key in allowance mode
// (AI providers' servers share addresses, so there the key is what tells callers apart). It costs no model usage, so
// the limit only has to stop a loop or a flood. Counted in router_hits, the per-minute counter table
// the Router already has, under keys that start with "mcp:", so no new table is needed.

export const MCP_PER_MINUTE = 60;
/**
 * Requests with an agent key, per address: higher, since a provider's servers carry many developers' keys, but there
 * all the same, so made-up keys can't be used to get past the limit per address.
 */
export const MCP_KEYED_PER_ADDRESS = 600;

// Keys this server instance has seen open a real allowance (allowance-mode.ts calls noteKnownKey). They skip the count
// per address: a provider's servers share their addresses among many developers, and made-up keys sent from the same
// address shouldn't get real ones refused. Each key keeps its own limit. Kept in memory, so a new instance counts a
// key per address until its first call or status read.
const known = new Map<string, number>();
const KNOWN_MS = 3_600_000;

export function noteKnownKey(id: string, now = Date.now()) {
  if (known.size > 10_000) known.clear();
  known.set(id, now + KNOWN_MS);
}

const isKnown = (id: string, now: number) => (known.get(id) ?? 0) > now;
const MINUTE = 60_000;

/**
 * Requests to /mcp/app before the user has connected, per address. Everyone's come from the AI provider's own few
 * addresses, and they only list tools and read public data, so 60 for all of Claude's users together would be too few.
 */
export const MCP_APP_PER_ADDRESS = 600;
const { routerHits } = schema;

// What this server instance knows already, so a flood costs no database write per request: the counters past their limit
// in the current minute, and its own count for when the database can't be reached.
let past = { minute: 0, keys: new Set<string>() };
let own = { minute: 0, counts: new Map<string, number>() };

/**
 * Counts this request, as `weight` calls (the messages in a JSON-RPC batch), and says whether its address (or agent
 * key, when given) is past the limit for this minute. `app`: it came to /mcp/app.
 */
export async function mcpOverLimit(headers: Headers, now = Date.now(), agentKeyId?: string, weight = 1, app = false) {
  const address = webVisitorId(headers);
  const at = Math.floor(now / MINUTE) * MINUTE;
  if (past.minute !== at) past = { minute: at, keys: new Set() };
  const byKey = agentKeyId ? `mcp:key:${agentKeyId}` : app ? `mcp:app:${address}` : `mcp:${address}`;
  const byKeyed = agentKeyId && !isKnown(agentKeyId, now) ? `mcp:keyed:${address}` : null;
  if (past.keys.has(byKey) || (byKeyed && past.keys.has(byKeyed))) return true;
  const limit = app && !agentKeyId ? MCP_APP_PER_ADDRESS : MCP_PER_MINUTE;
  try {
    const db = await getDb();
    const minute = new Date(at);
    const count = async (key: string) => {
      const [row] = await db
        .insert(routerHits)
        .values({ key, minute, n: weight })
        .onConflictDoUpdate({ target: [routerHits.key, routerHits.minute], set: { n: sql`${routerHits.n} + ${weight}` } })
        .returning({ n: routerHits.n });
      return row.n;
    };
    const [n, byAddress] = await Promise.all([count(byKey), byKeyed ? count(byKeyed) : 0]);
    if (n > limit) past.keys.add(byKey);
    if (byKeyed && byAddress > MCP_KEYED_PER_ADDRESS) past.keys.add(byKeyed);
    // Old minutes are cleared now and then, so the table stays small without a scheduled job.
    if (n === weight && Math.random() < 0.05) {
      await db.delete(routerHits).where(and(like(routerHits.key, "mcp:%"), lt(routerHits.minute, new Date(now - 60 * MINUTE))));
    }
    return n > limit || byAddress > MCP_KEYED_PER_ADDRESS;
  } catch (e) {
    // Without a key the tools only read public data, so while the counter can't be reached this instance counts by itself.
    // With one, a call can cost the operator gas, so it waits for the counter.
    console.error("mcp rate limit failed", e);
    if (agentKeyId) return true;
    if (own.minute !== at || own.counts.size > 10_000) own = { minute: at, counts: new Map() };
    const n = (own.counts.get(byKey) ?? 0) + weight;
    own.counts.set(byKey, n);
    return n > limit;
  }
}
