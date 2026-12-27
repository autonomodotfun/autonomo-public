// x402 over MCP for the hosted server, as a pass-through to the gateway. This file settles nothing and holds no
// wallet: the gateway at /x/<slug><path> prices, verifies and settles every call exactly as it does for any client.
//
// The x402 MCP transport (the x402 Foundation's spec, which Coinbase's @x402/mcp client follows):
//   1. The client calls a paid tool with no payment. The answer is a tool error whose structuredContent is the
//      PaymentRequired object, also given as JSON in the first text item.
//   2. The client signs one of its `accepts` and calls the same tool again, the payment in _meta["x402/payment"].
//   3. The answer is the tool's result, with the settlement in _meta["x402/payment-response"].
//
// Here step 1 is the gateway's own 402, passed on unchanged: the PAYMENT-REQUIRED header, decoded. In step 2 the
// payment goes to the gateway in the PAYMENT-SIGNATURE header, and its PAYMENT-RESPONSE comes back in _meta. So the
// amounts, the payees, the 95/5 split, the burn, the holder price and "nothing is charged when the API fails" are the
// gateway's, unchanged, and a creator API is paid to its own splitter.

import { FEEDBACK_HEADER } from "@/lib/feedback/feedback-rules";

export const PAYMENT_META = "x402/payment";
export const PAYMENT_RESPONSE_META = "x402/payment-response";

/** The holder price is asked for by naming the paying wallet on the unpaid request, as with the gateway itself. */
export const PAYER_HEADER = "X-Autonomo-Payer";

/** An API's answer larger than this is cut, so one call can't fill a model's context. */
export const MAX_ANSWER_CHARS = 400_000;

/** An API's answer as a tool gives it: JSON laid out, anything else as text, cut at MAX_ANSWER_CHARS with a notice. */
export function answerText(body: string): string {
  let out = body;
  try {
    out = JSON.stringify(JSON.parse(body), null, 1);
  } catch {
    // Not JSON: passed on as text.
  }
  return out.length > MAX_ANSWER_CHARS ? `${out.slice(0, MAX_ANSWER_CHARS)}\n[The answer was cut at ${MAX_ANSWER_CHARS.toLocaleString("en-US")} characters.]` : out;
}
/** A payment payload is a few hundred bytes; anything far bigger isn't one. */
const MAX_PAYMENT_CHARS = 16_000;

type Text = { type: "text"; text: string };
export type ToolResult = {
  content: Text[];
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
  [key: string]: unknown;
};

export type PaymentRequired = {
  x402Version?: number;
  error?: string;
  resource?: { url?: string; description?: string; mimeType?: string };
  accepts: { scheme?: string; network: string; asset: string; amount: string; payTo: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

/** A message for the agent, as opposed to an unexpected failure. */
export class Stop extends Error {}
export const fail = (message: string): never => {
  throw new Stop(message);
};

export const text = (value: string, isError = false): ToolResult => ({ content: [{ type: "text", text: value }], ...(isError ? { isError } : {}) });

/** A base64 JSON header (PAYMENT-REQUIRED, PAYMENT-RESPONSE), or null when it is missing or not one. */
export function decodeHeader(value: string | null): Record<string, unknown> | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64").toString("utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export const isPaymentRequired = (v: unknown): v is PaymentRequired =>
  !!v && typeof v === "object" && Array.isArray((v as PaymentRequired).accepts) && (v as PaymentRequired).accepts.length > 0;

/** The payment the client put in the request's _meta, checked for shape only: the gateway verifies it. */
export function paymentFrom(meta: Record<string, unknown> | undefined): Record<string, unknown> | null {
  const p = meta?.[PAYMENT_META];
  if (p === undefined || p === null) return null;
  if (typeof p !== "object" || Array.isArray(p)) fail("The payment in _meta[\"x402/payment\"] should be an x402 payment payload.");
  const json = JSON.stringify(p);
  if (json.length > MAX_PAYMENT_CHARS) fail("The payment in _meta[\"x402/payment\"] is too large to be one.");
  return p as Record<string, unknown>;
}

/** The tool result that asks for payment, in the transport's shape: structuredContent plus the same JSON as text. */
export const paymentRequiredResult = (required: PaymentRequired, meta?: Record<string, unknown>): ToolResult => ({
  structuredContent: required,
  content: [{ type: "text", text: JSON.stringify(required) }],
  isError: true,
  ...(meta ? { _meta: meta } : {}),
});

const rateLine = (link: string) =>
  `Optional and free, once within 24 hours: whether this answer was right can be told to its provider with rate_answer (code ${link.split("/").pop()}), or by opening ${link}/good or ${link}/bad?why=stale.`;

const UPDATING = "Autonomo is being updated right now. Please check back later.";

/**
 * One call to a gateway address, unpaid or with the client's payment, turned into a tool result. `url` must already
 * have passed the URL guard (gatewayUrl in hosted.ts).
 */
export async function passThrough({
  url,
  payment,
  payer,
  fetch: doFetch = fetch,
}: {
  url: string;
  payment: Record<string, unknown> | null;
  payer?: string | null;
  fetch?: typeof fetch;
}): Promise<ToolResult> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (payer) headers[PAYER_HEADER] = payer;
  if (payment) headers["PAYMENT-SIGNATURE"] = Buffer.from(JSON.stringify(payment)).toString("base64");
  // A paid call waits for the API and the settlement: the gateway allows itself 60 s for both.
  const res = await doFetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(payment ? 65_000 : 20_000) });

  const settlement = decodeHeader(res.headers.get("payment-response"));
  const meta = settlement ? { [PAYMENT_RESPONSE_META]: settlement } : undefined;

  if (res.status === 402) {
    let required: unknown = decodeHeader(res.headers.get("payment-required"));
    if (required) await res.body?.cancel();
    else {
      try {
        required = JSON.parse(await res.text());
      } catch {
        required = null;
      }
    }
    if (!isPaymentRequired(required)) fail("The API asked for payment but gave no price list.");
    return paymentRequiredResult(required as PaymentRequired, meta);
  }

  const body = await res.text();
  if (res.status >= 200 && res.status < 300) {
    // The link to rate a paid answer, when feedback is on. After the answer, which stays the first item.
    const rate = res.headers.get(FEEDBACK_HEADER);
    const more: Text[] = rate ? [{ type: "text", text: rateLine(rate) }] : [];
    return { content: [{ type: "text", text: answerText(body) }, ...more], ...(meta ? { _meta: meta } : {}) };
  }

  if (res.status === 503 && res.headers.get("retry-after")) return { ...text(UPDATING, true), ...(meta ? { _meta: meta } : {}) };
  if (res.status === 404 && !payment) return text("No such API or path. find_apis gives each API's slug and path.", true);
  let message = "";
  try {
    const parsed = JSON.parse(body);
    message = typeof parsed?.message === "string" ? parsed.message : typeof parsed?.error === "string" ? parsed.error : "";
  } catch {
    // No JSON message.
  }
  const settled = settlement?.success === true;
  const charged = payment ? (settled ? " The payment settled." : " Nothing was charged.") : "";
  const what = `The API answered ${res.status}${message ? `: ${message.slice(0, 300)}` : "."}`;
  return { ...text(`${what}${charged}`, true), ...(meta ? { _meta: meta } : {}) };
}
