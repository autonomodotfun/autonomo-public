import { finalizeEvent, getPublicKey, verifyEvent, type VerifiedEvent } from "nostr-tools/pure";
import * as nip44 from "nostr-tools/nip44";

// The private line: private calls that reach Autonomo through public relays, so that Autonomo never sees the caller's IP
// address with the question. The rules both ends share.
//
// It is built on two public standards and adds no cryptography. Messages are Nostr events (NIP-01) of an ephemeral kind,
// which relays pass on without keeping them. Their content is encrypted with NIP-44.
//
// 1. The caller opens a line, with a key made for it. The desk (scripts/private-line.ts) answers with a key of its own,
//    made for this caller only.
// 2. The caller sends the call's body, proofs included. The desk checks the proofs and posts the body to the site's own
//    route, /api/private/call.
// 3. The desk sends the answer back in parts. A part that got lost is asked for again.
//
// Who sees what: a relay sees the caller's IP address, that they write to Autonomo, and when. It can't read a message.
// The desk and the site see the question, and the relays' addresses instead of the caller's. That holds as long as the
// relays are run by others: a relay run by Autonomo would hide nothing.

/** The kind of the line's events. In NIP-01's ephemeral range, and not used by another NIP. */
export const LINE_KIND = 24_663;

/** Messages come in three sizes, filled up with spaces, so a relay can't tell a $0.01 call from a Token Report. */
export const NOTE_BYTES = 512;
export const CALL_BYTES = 12_288;
export const PART_BYTES = 16_384;
/** What a part holds of the answer, next to its own first line. */
export const PART_ROOM = PART_BYTES - 384;
/** The largest answer the line carries: more than any official API gives. */
export const MAX_PARTS = 64;
/** The longest event either end reads: a full part, encrypted, and room for the rest of the event. */
export const MAX_EVENT_CHARS = 24_576;
/** How many calls one line is good for. A call that meets used credits asks again (pass-ask.ts). */
export const MAX_CALLS = 12;

/** Where the line is: the desk's public key, and the relays it listens on. */
export type Line = { key: string; relays: string[] };

const HEX32 = /^[0-9a-f]{64}$/;
const MAX_RELAYS = 4;

/** Reads PRIVATE_LINE_KEY and PRIVATE_LINE_RELAYS, or null when there is no line. Throws when they are wrong: a line that
 * half works would let people think their address is hidden. */
export function readLine(key: string | undefined, relays: string | undefined): Line | null {
  const k = key?.trim().toLowerCase() ?? "";
  const urls = [...new Set((relays ?? "").split(",").map((r) => r.trim()).filter(Boolean))];
  if (!k && !urls.length) return null;
  if (!HEX32.test(k)) throw new Error("PRIVATE_LINE_KEY must be the 64 characters that `private-line.ts key` shows.");
  if (!urls.length || urls.length > MAX_RELAYS) throw new Error(`PRIVATE_LINE_RELAYS must name 1 to ${MAX_RELAYS} relays.`);
  for (const u of urls) {
    const url = URL.canParse(u) ? new URL(u) : null;
    const local = url?.protocol === "ws:" && ["127.0.0.1", "localhost"].includes(url.hostname);
    if (!url || (url.protocol !== "wss:" && !local) || url.username || url.password) throw new Error(`A relay's address must start with wss://, not ${u.slice(0, 40)}`);
  }
  return { key: k, relays: urls };
}

// ---------- one message ----------

const utf8 = new TextEncoder();
const text = new TextDecoder("utf-8", { fatal: true });

/** A message as text of exactly `size` bytes: a line of JSON, the payload, then spaces. */
export function frame(head: Record<string, unknown>, payload: string, size: number) {
  const out = `${JSON.stringify({ ...head, bytes: utf8.encode(payload).length })}\n${payload}`;
  const over = size - utf8.encode(out).length;
  if (over < 0) throw new Error("This doesn't fit in a message.");
  return out + " ".repeat(over);
}

export type Message = { head: Record<string, unknown>; payload: string };

/** Reads a message, or null when it isn't one. */
export function unframe(message: string): Message | null {
  try {
    const cut = message.indexOf("\n");
    if (cut < 2 || cut > 512) return null;
    const head = JSON.parse(message.slice(0, cut)) as Record<string, unknown>;
    if (!head || typeof head !== "object" || Array.isArray(head)) return null;
    const rest = utf8.encode(message.slice(cut + 1));
    const n = head.bytes;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > rest.length) return null;
    return { head, payload: text.decode(rest.subarray(0, n)) };
  } catch {
    return null;
  }
}

/** Cuts an answer into parts that each fit a message, never inside a character. */
export function cutParts(answer: string): string[] {
  const all = utf8.encode(answer);
  const parts: string[] = [];
  let at = 0;
  do {
    let end = Math.min(at + PART_ROOM, all.length);
    // A byte of the form 10xxxxxx continues a character.
    while (end < all.length && (all[end] & 0xc0) === 0x80) end--;
    parts.push(text.decode(all.subarray(at, end)));
    at = end;
  } while (at < all.length);
  return parts;
}

// ---------- one event ----------

export type LineEvent = VerifiedEvent;
export type Shared = Uint8Array;

/** The key two ends share, from one's secret and the other's public key. Throws when that isn't a key. */
export const shared = (secret: Uint8Array, publicKey: string): Shared => nip44.getConversationKey(secret, publicKey);

/** Encrypts a message and signs the event that carries it. `at` is in seconds. */
export function seal(a: { secret: Uint8Array; to: string; key: Shared; message: string; at: number }): LineEvent {
  return finalizeEvent({ kind: LINE_KIND, created_at: Math.floor(a.at), tags: [["p", a.to]], content: nip44.encrypt(a.message, a.key) }, a.secret);
}

/** Reads what a relay sent as an event for `to`, or null. Its signature isn't checked here: see `signed`. */
export function readEvent(raw: unknown, to: string): LineEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const e = raw as Record<string, unknown>;
  const tags = e.tags as unknown;
  if (e.kind !== LINE_KIND || typeof e.id !== "string" || !HEX32.test(e.id) || typeof e.pubkey !== "string" || !HEX32.test(e.pubkey)) return null;
  if (typeof e.sig !== "string" || !/^[0-9a-f]{128}$/.test(e.sig) || !Number.isSafeInteger(e.created_at) || typeof e.content !== "string" || e.content.length > MAX_EVENT_CHARS) return null;
  if (!Array.isArray(tags) || tags.length !== 1 || !Array.isArray(tags[0]) || tags[0].length !== 2 || tags[0][0] !== "p" || tags[0][1] !== to) return null;
  // Copied field by field: nothing else a relay adds is carried along, the library's own "already checked" mark included.
  return { id: e.id, pubkey: e.pubkey, created_at: e.created_at as number, kind: LINE_KIND, tags: [["p", to]], content: e.content, sig: e.sig } as LineEvent;
}

/** Whether an event's id and signature are right. */
export function signed(e: LineEvent) {
  try {
    return verifyEvent(e);
  } catch {
    return false;
  }
}

/** Decrypts an event's message, or null when it wasn't written for this key, or was changed on its way. */
export function open(e: LineEvent, key: Shared): Message | null {
  try {
    return unframe(nip44.decrypt(e.content, key));
  } catch {
    return null;
  }
}

export { getPublicKey };
