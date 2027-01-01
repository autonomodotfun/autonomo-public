import { generateSecretKey } from "nostr-tools/pure";
import {
  CALL_BYTES,
  frame,
  getPublicKey,
  NOTE_BYTES,
  MAX_PARTS,
  open,
  readEvent,
  seal,
  shared,
  signed,
  type Line,
  type LineEvent,
  type Message,
  type Shared,
} from "@/lib/private/line-rules";
import { relayLink } from "@/lib/private/line-relay";

// The caller's end of the private line, for the page and the command line. A new key is made each time a line is opened,
// so two calls can't be tied together by it.
//
// When the line doesn't work this throws. It never falls back to calling the site directly: that would show the IP address
// the caller asked to hide.

/** Nobody answered, and nothing about the call was sent. */
export class NoLine extends Error {}
/** The call was sent and its answer didn't arrive. */
export class LostAnswer extends Error {}

export type OpenLine = {
  /** Sends a call's body, and gives the site's answer as if it came from the site. */
  send: (body: unknown) => Promise<Response>;
  close: () => void;
};

const OPEN_MS = 15_000;
/** Longer than the slowest call: the site gives an API 55 seconds, twice at most with the wait in line. */
const ANSWER_MS = 130_000;
/** Without a word from the desk for this long, the message is sent again. The desk says it is working every 8 seconds. */
const QUIET_MS = 5_000;
const WORKING_MS = 20_000;

type Part = { i: number; of: number; status: number; credits: "kept" | "spent" | null; type: string; text: string };

function readPart(m: Message): Part | null {
  const { i, of, status, credits, type } = m.head;
  if (typeof i !== "number" || typeof of !== "number" || typeof status !== "number") return null;
  if (!Number.isInteger(of) || of < 1 || of > MAX_PARTS || !Number.isInteger(i) || i < 0 || i >= of) return null;
  if (!Number.isInteger(status) || status < 200 || status > 599) return null;
  return { i, of, status, credits: credits === "kept" || credits === "spent" ? credits : null, type: typeof type === "string" ? type : "application/json", text: m.payload };
}

export async function openLine(
  line: Line,
  o: {
    /** The time in milliseconds. Relays turn away events a minute off, so the page takes the time from the chain. */
    now?: () => number;
    openMs?: number;
    answerMs?: number;
    quietMs?: number;
    /** The size every call on this line is filled up to. */
    callBytes?: number;
  } = {},
): Promise<OpenLine> {
  const now = o.now ?? Date.now;
  const quietMs = o.quietMs ?? QUIET_MS;
  const secret = generateSecretKey();
  const me = getPublicKey(secret);
  const firstKey = shared(secret, line.key);
  let key: Shared | null = null;
  let n = 0;
  let onMessage: (m: Message) => void = () => {};
  let onOpened: () => void = () => {};
  /** Asks at once for what may have been missed while a relay was away. */
  let catchUp: () => void = () => {};
  const seen = new Set<string>();

  function heard(raw: unknown) {
    const e = readEvent(raw, me);
    if (!e || e.pubkey !== line.key || seen.has(e.id) || !signed(e)) return;
    seen.add(e.id);
    if (key) {
      const m = open(e, key);
      if (m) onMessage(m);
      return;
    }
    const m = open(e, firstKey);
    if (m?.head.is !== "opened" || typeof m.head.key !== "string" || !/^[0-9a-f]{64}$/.test(m.head.key)) return;
    try {
      key = shared(secret, m.head.key);
    } catch {
      return;
    }
    onOpened();
  }

  const say = (head: Record<string, unknown>, payload: string, size: number, k: Shared) => {
    const event: LineEvent = seal({ secret, to: line.key, key: k, message: frame(head, payload, size), at: now() / 1000 });
    // To every relay: one that loses messages then costs nothing.
    return links.map((l) => l.send(event)).some(Boolean);
  };
  const knock = () => !key && say({ is: "open" }, "", NOTE_BYTES, firstKey);
  const links = line.relays.map((url) => relayLink({ url, me, from: line.key, heard, ready: () => void setTimeout(() => (key ? catchUp() : knock()), 0) }));
  const close = () => links.forEach((l) => l.close());

  await new Promise<void>((there, fail) => {
    const again = setInterval(knock, 2_000);
    const end = setTimeout(() => {
      clearInterval(again);
      const connected = links.some((l) => l.up());
      close();
      fail(new NoLine(connected ? "Autonomo's end of the private line doesn't answer right now. Your question wasn't sent." : "None of the relays can be reached from here. Your question wasn't sent."));
    }, o.openMs ?? OPEN_MS);
    onOpened = () => {
      clearInterval(again);
      clearTimeout(end);
      there();
    };
  });

  function send(body: unknown): Promise<Response> {
    const id = ++n;
    const payload = JSON.stringify(body);
    return new Promise((give, fail) => {
      const parts = new Map<number, Part>();
      let last = Date.now();
      let working = false;
      const end = () => {
        clearInterval(look);
        clearTimeout(over);
        onMessage = () => {};
        catchUp = () => {};
      };
      const post = () => say({ is: "call", n: id }, payload, o.callBytes ?? CALL_BYTES, key!);
      const over = setTimeout(() => {
        end();
        fail(new LostAnswer("The answer didn't arrive."));
      }, o.answerMs ?? ANSWER_MS);
      const look = setInterval(() => {
        const quiet = Date.now() - last;
        if (quiet < (working && !parts.size ? Math.max(quietMs, WORKING_MS) : quietMs)) return;
        remind();
      }, Math.min(500, quietMs));
      const remind = () => {
        last = Date.now();
        if (parts.size) say({ is: "missing", n: id, have: [...parts.keys()] }, "", NOTE_BYTES, key!);
        // The desk does a call once, however often it hears it.
        else post();
      };
      catchUp = remind;
      onMessage = (m) => {
        if (m.head.n !== id) return;
        last = Date.now();
        if (m.head.is === "working") return void (working = true);
        const p = m.head.is === "part" ? readPart(m) : null;
        if (!p) return;
        parts.set(p.i, p);
        if (parts.size < p.of) return;
        end();
        const text = Array.from({ length: p.of }, (_, i) => parts.get(i)!.text).join("");
        // 204 and 205 can't have a body, and no API here answers with them.
        const status = p.status === 204 || p.status === 205 || p.status === 304 ? 200 : p.status;
        give(new Response(text, { status, headers: { "content-type": p.type, ...(p.credits ? { "x-autonomo-credits": p.credits } : {}) } }));
      };
      try {
        post();
      } catch (e) {
        end();
        fail(e);
      }
    });
  }

  return { send, close };
}
