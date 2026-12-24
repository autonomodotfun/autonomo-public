import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { BetaMessageStreamParams } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { inArray } from "drizzle-orm";
import { getDb, schema } from "@/db";
import type { AgentUsage } from "@/lib/agent/agent-events";
import { recordQuestion, reserveListingRead, type Allowance } from "@/lib/agent/agent-limits";
import { searchProjects } from "@/lib/directory/queries";
import { RESERVED_SLUGS, testUpstream, type UpstreamTest } from "@/lib/gateway/gateway";
import { ANSWER_CHARS, checkRead, checkWritten, messageText, readRequest, writeRequest } from "@/lib/gateway/listing-ai";
import { afterTest } from "@/lib/gateway/listing-check";
import { findDocs } from "@/lib/gateway/listing-docs";
import { SUGGESTED_PRICE_MAX, SUGGESTED_PRICE_MIN, type Example, type ListingEvent, type ListingRequest } from "@/lib/gateway/listing-events";
import { readAddress } from "@/lib/launch-draft";

// Reads an API for "List your API": calls it once, reads its docs, writes the boxes, and then asks it a real question
// the way an agent would. Each part is sent to the page as soon as it's there. The model never gets the creator's key,
// and nothing is saved here. Daily limits are in agent-limits.ts; when they're used up, or without ANTHROPIC_API_KEY,
// the call is still made and the creator fills in the boxes.

const MODEL_TIMEOUT_MS = 40_000;
// A first call, and one more when the API's own answer shows how to ask it properly.
const TRIES = 2;
const RETRY_WITHIN_MS = 5_000;
const NO_AI = "The AI couldn't read this one, so fill in the boxes yourself.";

export type ReaderDeps = {
  call: typeof testUpstream;
  docs: typeof findDocs;
  /** Null when no model is set up here. */
  send: ((request: BetaMessageStreamParams) => Promise<Anthropic.Beta.BetaMessage>) | null;
  reserve: (owner: string) => Promise<Allowance>;
  record: typeof recordQuestion;
  /** The first of these paid addresses that nobody has, or the first of them when all are taken. */
  freeSlug: (slugs: string[]) => Promise<string>;
  /** What APIs about a topic charge per call, in dollars. */
  prices: (topic: string) => Promise<number[]>;
  now: () => Date;
};

async function freeSlug(slugs: string[]) {
  const db = await getDb();
  const t = schema.gateways;
  const taken = new Set((await db.select({ slug: t.slug }).from(t).where(inArray(t.slug, slugs))).map((r) => r.slug));
  return slugs.find((s) => !taken.has(s) && !RESERVED_SLUGS.has(s)) ?? slugs[0];
}

async function prices(topic: string) {
  const { rows } = await searchProjects({ q: topic, category: "service", page: 1, limit: 50 });
  return rows.flatMap((p) => (p.minPriceUsd === null ? [] : [Number(p.minPriceUsd)])).filter((n) => n > 0);
}

function defaultDeps(): ReaderDeps {
  const client = process.env.ANTHROPIC_API_KEY ? new Anthropic({ timeout: MODEL_TIMEOUT_MS, maxRetries: 1 }) : null;
  return {
    call: testUpstream,
    docs: findDocs,
    send: client && ((request) => client.beta.messages.create({ ...request, stream: false })),
    reserve: reserveListingRead,
    record: recordQuestion,
    freeSlug,
    prices,
    now: () => new Date(),
  };
}

const ROUND = [0.02, 0.025, 0.03, 0.04, 0.05, 0.075, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.75, 1];

/** A price to suggest: the middle of what similar APIs charge, rounded, and never below SUGGESTED_PRICE_MIN. */
export function suggestPrice(similar: number[]): string {
  const sorted = [...similar].sort((a, b) => a - b);
  // One or two prices say nothing about what's usual.
  const middle = sorted.length >= 3 ? sorted[Math.floor(sorted.length / 2)] : 0;
  const wanted = Math.min(SUGGESTED_PRICE_MAX, Math.max(SUGGESTED_PRICE_MIN, middle));
  return String(ROUND.reduce((best, r) => (Math.abs(r - wanted) < Math.abs(best - wanted) ? r : best)));
}

/** The answer without the creator's key in it, in case their API repeats what it was sent. */
export function withoutKey(text: string, secret: string) {
  const parts = [secret, ...secret.split(/\s+/)].filter((p) => p.length >= 6);
  return parts.reduce((t, p) => t.replaceAll(p, "[key]"), text);
}

const isPage = (t: UpstreamTest) => (t.ok ? t.status < 400 && /html/i.test(t.contentType ?? "") : t.redirect === true);

export async function readListing(owner: string, ask: ListingRequest, send: (e: ListingEvent) => void, gone: () => boolean = () => false, deps: ReaderDeps = defaultDeps()) {
  const read = readAddress(ask.address);
  if (!read.ok) return send({ type: "fix", text: read.error });
  let auth = ask.header && ask.secret ? { header: ask.header, secret: ask.secret } : undefined;

  send({ type: "step", step: "call" });
  let at = read;
  const from = deps.now().getTime();
  let first = await deps.call(at.url, ask.path ?? "", auth);
  // A connection that fails right away often works the second time.
  if (!first.ok && !first.redirect && deps.now().getTime() - from < RETRY_WITHIN_MS) first = await deps.call(at.url, ask.path ?? "", auth);
  const pasted = !ask.again && isPage(first);
  if (!first.ok && !pasted) return send({ type: "fix", text: first.error, path: true });

  // Counted before the model runs, whatever comes of it.
  const usage: AgentUsage = { model: "", inputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0 };
  const allowance = deps.send && (!ask.again || ask.example) ? await deps.reserve(owner).catch((e) => (console.error("listing reader limit:", e), null)) : null;
  const model = deps.send && allowance?.ok ? deps.send : null;
  let useful = false;
  const run = async (request: BetaMessageStreamParams) => {
    const m = await model!(request);
    usage.model = m.model;
    usage.inputTokens += m.usage.input_tokens;
    usage.cachedTokens += m.usage.cache_read_input_tokens ?? 0;
    usage.cacheWriteTokens += m.usage.cache_creation_input_tokens ?? 0;
    usage.outputTokens += m.usage.output_tokens;
    return messageText(m);
  };

  const today = () => deps.now().toISOString().slice(0, 16).replace("T", " ");

  /** Tells the page the API answered, or what to fix. False ends the reading. */
  const answered = async (t: UpstreamTest) => {
    const after = afterTest(t, Boolean(auth));
    if (!t.ok || after.next === "fix") {
      send({ type: "fix", text: after.text, path: true });
      return false;
    }
    const slug = await deps.freeSlug([at.slug, `${at.slug.slice(0, 36)}-api`, `${at.slug.slice(0, 38)}-2`, `${at.slug.slice(0, 38)}-3`]).catch(() => at.slug);
    send({ type: "answered", url: at.url, name: at.name, slug, ms: t.ms, status: t.status, unsure: Boolean(after.unsure), refused: after.next === "key", text: after.text });
    return true;
  };

  try {
    let refused = false;
    let example = ask.again ? (ask.example ?? null) : null;

    // An address that opens a web page is taken as the API's docs, when there's a model to read them.
    if (!pasted || !model) {
      if (!first.ok) return send({ type: "fix", text: first.error });
      if (!(await answered(first))) return;
      refused = first.status === 401 || first.status === 403;
    }

    if (!ask.again) {
      if (!model) return send({ type: "note", text: allowance && !allowance.ok ? allowance.detail : NO_AI });
      send({ type: "step", step: "docs" });
      const pages = await deps.docs(at.url, pasted);
      if (gone()) return;
      const input = { today: today(), address: at.url, pasted_a_page: pasted, answer: first.ok && !pasted ? withoutKey(first.preview, ask.secret) : "", pages };
      const written = pages.length || input.answer ? checkWritten(await run(writeRequest(input)).catch((e) => (console.error("listing reader:", e instanceof Error ? e.message : e), null)), input) : null;
      if (gone()) return;

      if (pasted) {
        const found = written?.address ? readAddress(written.address) : null;
        if (!found?.ok) return send({ type: "fix", text: "That opens a web page, not an API. Paste the address your API's calls start with.", path: true });
        // The key was typed for the address that was pasted, so it never goes to another host the docs name.
        if (new URL(found.url).host !== new URL(at.url).host) auth = undefined;
        at = found;
        first = await deps.call(at.url, "", auth);
        if (!(await answered(first)) || !first.ok) return;
        refused = first.status === 401 || first.status === 403;
      }

      const similar = written?.topic ? await deps.prices(written.topic).catch(() => []) : [];
      example = written?.example ?? null;
      useful = Boolean(written?.description);
      send({ type: "draft", name: written?.name ?? "", description: written?.description ?? "", priceUsd: suggestPrice(similar), example });
      if (!useful) send({ type: "note", text: NO_AI });
    }

    for (let i = 0; i < TRIES && model && example && !refused && !gone(); i++) {
      send({ type: "step", step: "ask" });
      const { question, path }: Example = example;
      const got = await deps.call(at.url, path, auth, ANSWER_CHARS);
      if (!got.ok) return;
      if (got.status === 401 || got.status === 403) {
        // The address alone answers without a key, but its real calls don't.
        await answered(got);
        return;
      }
      const input = { today: today(), address: at.url, path, question, status: got.status, answer: withoutKey(got.preview, ask.secret) };
      const result = checkRead(await run(readRequest(input)).catch((e) => (console.error("listing reader:", e instanceof Error ? e.message : e), null)));
      if (result.answer && got.status < 400) {
        useful = true;
        return send({ type: "tried", question, answer: result.answer });
      }
      example = result.retry;
    }
  } finally {
    if (allowance?.ok) {
      await deps
        .record({ surface: "listing", subject: allowance.subject, outcome: useful ? "answer" : "fail", usage: usage.model ? usage : null, receipts: [] })
        .catch((e) => console.error("couldn't record a listing reading", e));
    }
  }
}
