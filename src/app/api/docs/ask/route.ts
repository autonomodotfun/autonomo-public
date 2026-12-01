import { checkBotId } from "botid/server";
import { webVisitorId } from "@/lib/agent/agent-limits";
import { askDocsWithLimits } from "@/lib/docs/docs-agent";
import { DOCS_ANSWER_CHARS, DOCS_HISTORY_TURNS, DOCS_QUESTION_CHARS, type DocsEvent, type DocsTurn } from "@/lib/docs/docs-events";

// The docs agent on /docs/search: streams its answer (src/lib/docs/docs-agent.ts) to the page as NDJSON. Daily
// limits live in the agent.
export const maxDuration = 90;

// Questions per minute. The in-memory count is per server instance, so a Vercel Firewall rate limit rule on
// /api/docs/ask is what holds in production; this covers local dev and anything the rule lets through.
const MINUTE = 60_000;
const PING_MS = 10_000;
const recent = new Map<string, number[]>();

function tooFast(visitor: string) {
  const now = Date.now();
  const hits = (recent.get(visitor) ?? []).filter((t) => now - t < MINUTE);
  hits.push(now);
  recent.set(visitor, hits);
  if (recent.size > 5000) recent.clear();
  return hits.length > 5;
}

/**
 * Whether Vercel BotID says a browser running the search page sent this question (the page starts the check, see
 * src/app/docs/search/docs-search.tsx). A script sending questions from many addresses would get past the limits per
 * address and use up the day's questions for everyone; this turns it away first. Crawlers that say who they are
 * are turned away too: a question costs model usage. If BotID itself can't answer, the question goes on, and the
 * daily limits still cap the cost. Always a human in `next dev`.
 */
async function sentByBrowser() {
  try {
    const verdict = await checkBotId();
    return !verdict.isBot && !verdict.isVerifiedBot;
  } catch (e) {
    console.error("BotID check failed, letting the question through:", e);
    return true;
  }
}

const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

/** The earlier turns the page sent back, the last few only, each cut to size. Anything malformed is dropped. */
function readHistory(value: unknown): DocsTurn[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(-DOCS_HISTORY_TURNS)
    .map((t) => ({ question: text(t?.question, DOCS_QUESTION_CHARS), answer: text(t?.answer, DOCS_ANSWER_CHARS) }))
    .filter((t) => t.question && t.answer);
}

export async function POST(request: Request) {
  if (!(await sentByBrowser())) {
    return Response.json({ error: "Your browser didn't pass the bot check. Reload the page and ask again." }, { status: 403 });
  }
  const visitor = webVisitorId(request.headers);
  if (tooFast(visitor)) return Response.json({ error: "Too many questions, try again in a minute." }, { status: 429 });

  const body = (await request.json().catch(() => null)) as { question?: unknown; history?: unknown } | null;
  const question = text(body?.question, DOCS_QUESTION_CHARS);
  if (question.length < 3) return Response.json({ error: "Ask a question first." }, { status: 400 });
  const history = readHistory(body?.history);

  const encoder = new TextEncoder();
  let open = true;
  const stream = new ReadableStream({
    async start(controller) {
      const send = (e: DocsEvent) => {
        if (open) controller.enqueue(encoder.encode(JSON.stringify(e) + "\n"));
      };
      const keepAlive = setInterval(() => send({ type: "ping" }), PING_MS);
      try {
        await askDocsWithLimits(visitor, question, history, send);
      } finally {
        clearInterval(keepAlive);
      }
      if (open) controller.close();
    },
    cancel() {
      open = false;
    },
  });

  return new Response(stream, {
    headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" },
  });
}
