import { getDb } from "@/db";
import { postText, reportShareOn, shareFactsFromTokenReport, ticketFor } from "@/lib/agent/report-share";
import { keepTicket, shareByCode } from "@/lib/agent/report-share-store";
import type { Sharer } from "@/lib/mcp/hosted";

// Public links for Token Reports paid through the hosted MCP servers. The server works the facts out from the answer it
// just passed on, so an app can't have a page made for a report nobody was sold, nor change a word of it. Nothing is
// public until the app asks for the link, with the code that came with the report.

/** The answer is already paid for: it doesn't wait longer than this for a code. */
const PATIENCE_MS = 1_500;

/** Null while sharing is off. */
export function sharer(origin: string): Sharer | null {
  if (!reportShareOn()) return null;
  return {
    async offer(answer) {
      const ticket = ticketFor(shareFactsFromTokenReport(JSON.parse(answer), Date.now()));
      if (!ticket) return null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), PATIENCE_MS)));
      try {
        return await Promise.race([getDb().then((db) => keepTicket(db, ticket)), late]);
      } finally {
        clearTimeout(timer);
      }
    },
    async make(code) {
      const made = await shareByCode(await getDb(), code);
      return made ? { url: `${origin}/r/${made.id}`, post: postText(made.facts) } : null;
    },
  };
}
