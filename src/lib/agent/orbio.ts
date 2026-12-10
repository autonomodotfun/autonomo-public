import "server-only";
import Anthropic from "@anthropic-ai/sdk";

// Orbio (orbio.so) sells model usage on Robinhood Chain, paid from a CREDIT balance. Its gateway also answers in the
// Anthropic Messages shape, so the same SDK and the same requests run there: only the base URL, the credential and the
// model id change. Two credentials reach it from here:
//
//   ORBIO_API_KEY   Autonomo's own Orbio key (an account key, sk-orbio-…), for the research agent's summary. Without it
//                   the summary is written through Anthropic directly, as before.
//   A visitor's token, from Sign in with Orbio (orbio-connect.ts), for Playground questions paid from their balance.

/** The gateway's base for Anthropic-shaped clients, which add /v1/messages themselves. Called directly: a redirect drops the header. */
export const ORBIO_GATEWAY = "https://api.orbio.so/api";

/** Autonomo's own Orbio key, or null when it isn't set. */
export const orbioKey = () => process.env.ORBIO_API_KEY?.trim() || null;

/**
 * Orbio's id for one of our model names: "claude-opus-5-5" is "anthropic/claude-opus-5.5" there. An id that already
 * names its provider (it has a slash) is Orbio's own and is kept as it is.
 */
export function orbioModel(model: string) {
  if (model.includes("/")) return model;
  const m = model.match(/^claude-([a-z]+)-(\d+)-(\d+)$/);
  return m ? `anthropic/claude-${m[1]}-${m[2]}.${m[3]}` : `anthropic/${model}`;
}

/**
 * A client for Orbio's gateway that sends `token` as a Bearer credential. Passing it in code means the SDK reads no
 * key from the environment, so Autonomo's Anthropic key is never sent to Orbio.
 */
export const orbioClient = (token: string, timeout: number) => new Anthropic({ baseURL: ORBIO_GATEWAY, authToken: token, timeout, maxRetries: 1 });

/** Orbio's refusal code from a failed request ("insufficient_quota", "invalid_api_key"…), or null. */
export function orbioErrorCode(e: unknown): string | null {
  if (!(e instanceof Anthropic.APIError)) return null;
  const body = e.error as { error?: { code?: unknown; type?: unknown } } | undefined;
  const code = body?.error?.code ?? body?.error?.type;
  return typeof code === "string" ? code : null;
}

/** What went wrong, for the logs, without anything a provider put in a URL. */
export const failureOf = (e: unknown) =>
  e instanceof Anthropic.APIError ? `${e.status ?? "no status"} ${orbioErrorCode(e) ?? ""}`.trim() : String((e as Error)?.name ?? e).replace(/https?:\/\/\S+/g, "<url>");
