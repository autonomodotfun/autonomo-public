// What the "List your API" page and its reader (listing-reader.ts) say to each other: one JSON object per line, so
// each box fills in as soon as it's known. Nothing here touches the server, so the page can import it.

/** The lowest price we ever suggest, in dollars. A creator can still type a lower one. */
export const SUGGESTED_PRICE_MIN = 0.02;
export const SUGGESTED_PRICE_MAX = 1;

/** A question for the API, and the GET call that answers it: what comes after the address, starting with / or ?. */
export type Example = { question: string; path: string };

export type ListingRequest = {
  address: string;
  header: string;
  secret: string;
  /** A path to call instead of the address alone, for an API that only answers on some. */
  path?: string;
  /** Set when the boxes are filled in already and only the call is made again, with a key for instance. */
  again?: boolean;
  /** The question to try, from an earlier reading. */
  example?: Example | null;
  /** With `again`: only sees whether the API takes the key, without the AI. */
  keyOnly?: boolean;
};

export type ListingEvent =
  /** What's happening now. */
  | { type: "step"; step: "call" | "docs" | "ask" }
  /** The address can't be used as it is. Ends the reading. `path`: another path of the API may still work. */
  | { type: "fix"; text: string; path?: boolean }
  /** The API answered. `unsure`: with a 4xx, which is fine when the address alone isn't one of its paths. */
  | { type: "answered"; url: string; name: string; ms: number; status: number; unsure: boolean; refused: boolean; text: string }
  | { type: "draft"; name: string; description: string; priceUsd: string; example: Example | null }
  /** An agent asked the API a question, and this is what came back. */
  | { type: "tried"; question: string; answer: string }
  /** The boxes couldn't be filled in, and why. The creator fills them in. */
  | { type: "note"; text: string }
  | { type: "ping" }
  | { type: "done" };
