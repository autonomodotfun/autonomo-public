import "server-only";
import { and, eq, lt, sql } from "drizzle-orm";
import { schema, type DB } from "@/db";
import { factsFrom, isShareId, KEPT_MS, readTicket, shareId, TICKET_MS, type ShareFacts } from "@/lib/agent/report-share";

// Where shared reports are kept: one row each in desk_state, the table of small named values, so sharing needs no
// migration. To take one down, blank it rather than delete it, so the same visitor can't bring it back:
//   update desk_state set value = '' where name = 'report_share:<the id in the link>'
// It goes on its own once the link would have ended.

const { deskState } = schema;
const PREFIX = "report_share:";

/** Saves a report the visitor shared and gives its id. The same ticket always gives the same one. */
export async function saveShare(db: DB, ticket: string, facts: ShareFacts, now = new Date()): Promise<string> {
  const id = shareId(ticket);
  // Its age is the report's, not the moment it was shared.
  await db.insert(deskState).values({ name: PREFIX + id, value: JSON.stringify(facts), updatedAt: new Date(facts.at) }).onConflictDoNothing({ target: deskState.name });
  await db.delete(deskState).where(and(sql`starts_with(${deskState.name}, ${PREFIX})`, lt(deskState.updatedAt, new Date(now.getTime() - KEPT_MS))));
  return id;
}

export async function readShare(db: DB, id: string, now = Date.now()): Promise<ShareFacts | null> {
  if (!isShareId(id)) return null;
  const [row] = await db.select({ value: deskState.value }).from(deskState).where(eq(deskState.name, PREFIX + id)).limit(1);
  if (!row) return null;
  try {
    const facts = factsFrom(JSON.parse(row.value));
    return facts && now - facts.at < KEPT_MS ? facts : null;
  } catch {
    return null;
  }
}

// An AI app can't carry a ticket from one call to the next, it is too long to copy without a mistake. So for reports paid
// through the hosted MCP the ticket waits here, under the code the app is given. No page reads these rows, and they go
// after a day. They hold what the page would say, and nothing about who paid.
const WAITING = "report_ticket:";

/** Keeps a ticket for a day and gives its code, which is also the id its page would have. */
export async function keepTicket(db: DB, ticket: string, now = new Date()): Promise<string> {
  const code = shareId(ticket);
  await db.insert(deskState).values({ name: WAITING + code, value: ticket, updatedAt: now }).onConflictDoNothing({ target: deskState.name });
  await db.delete(deskState).where(and(sql`starts_with(${deskState.name}, ${WAITING})`, lt(deskState.updatedAt, new Date(now.getTime() - TICKET_MS))));
  return code;
}

/** Makes the page a code stands for. Null when there is no such report, it is too old, or its page was taken down. */
export async function shareByCode(db: DB, code: string, now = Date.now()): Promise<{ id: string; facts: ShareFacts } | null> {
  if (!isShareId(code)) return null;
  const [row] = await db.select({ value: deskState.value }).from(deskState).where(eq(deskState.name, WAITING + code)).limit(1);
  const facts = row ? readTicket(row.value, now) : null;
  if (!facts) return null;
  const id = await saveShare(db, row.value, facts, new Date(now));
  return (await readShare(db, id, now)) ? { id, facts } : null;
}
