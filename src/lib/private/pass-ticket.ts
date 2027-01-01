// A Token Report asked with a pass can get a public page, like one from the Playground. What makes that possible is the
// ticket: the few facts the page would show, signed by the site (src/lib/agent/report-share.ts). Private calls keep no
// record, so the ticket travels with the answer, in a field of its own, and nothing is saved unless its reader asks for
// the page. Shared by the site, the page and the local program, which take it out again before showing the answer.

const FIELD = "share_ticket";

/** The answer with its ticket in it, or as it was when it isn't an object. */
export function withTicket(answer: string, ticket: string): string {
  const d: unknown = JSON.parse(answer);
  return d && typeof d === "object" && !Array.isArray(d) ? JSON.stringify({ ...d, [FIELD]: ticket }) : answer;
}

/** The answer as the API gave it, and its ticket. */
export function splitTicket(answer: unknown): { body: unknown; ticket: string | null } {
  if (!answer || typeof answer !== "object" || Array.isArray(answer) || !Object.hasOwn(answer, FIELD)) return { body: answer, ticket: null };
  const { [FIELD]: ticket, ...body } = answer as Record<string, unknown>;
  return { body, ticket: typeof ticket === "string" ? ticket : null };
}
