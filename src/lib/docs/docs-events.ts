// What the docs agent sends to /docs/search while it answers, one JSON object per line (shared by the agent, its route
// and the page).

import type { DocsSource } from "@/lib/docs/docs-text";

/** An earlier question and answer in the same conversation, sent back with a follow-up. */
export type DocsTurn = { question: string; answer: string };

export type DocsEvent =
  /** Sent during long waits so nothing along the way closes a quiet connection. Carries no information. */
  | { type: "ping" }
  /** A piece of the answer as the model writes it. */
  | { type: "text"; delta: string }
  /** The whole answer, which replaces the pieces; the docs it links to; and the questions left today. */
  | { type: "answer"; text: string; sources: DocsSource[]; left: number | null }
  /** No answer, and why. */
  | { type: "fail"; detail: string };

/** Earlier turns a follow-up may carry, and how long each part may be. */
export const DOCS_HISTORY_TURNS = 4;
export const DOCS_QUESTION_CHARS = 500;
export const DOCS_ANSWER_CHARS = 6_000;
