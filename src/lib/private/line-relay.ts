import { LINE_KIND, MAX_EVENT_CHARS, type LineEvent } from "@/lib/private/line-rules";

// One connection to one relay (NIP-01), for both ends of the private line, in a browser and in Node. It asks for the
// events written to one key, sends events, and connects again when the connection drops.
//
// A relay is a stranger. All it can do here is lose messages: whatever it sends is checked by the caller of `heard`.

export type RelayLink = {
  /** Sends an event, and says whether the connection was there to take it. */
  send: (e: LineEvent) => boolean;
  /** Whether the relay is connected and was asked for our events. */
  up: () => boolean;
  close: () => void;
};

const FIRST_WAIT_MS = 1_000;
const LAST_WAIT_MS = 60_000;
const STEADY_MS = 30_000;
/** A connection that says nothing for this long is taken as dead, when it is being watched. */
const BEAT_MS = 25_000;
/** A few events' worth. What a relay may send at once. */
const MAX_MESSAGE_CHARS = MAX_EVENT_CHARS + 2_048;

export function relayLink(a: {
  url: string;
  /** Our own key: the events we want are written to it. */
  me: string;
  /** Only events by this key, when set. */
  from?: string;
  heard: (event: unknown) => void;
  /** Called each time the relay is connected and listening for us. */
  ready?: () => void;
  /** The relay refused an event or our request, in its own words. */
  refused?: (why: string) => void;
  /** Asks the relay for a sign of life now and then. For connections that stay open. */
  watch?: boolean;
  now?: () => number;
}): RelayLink {
  const now = a.now ?? Date.now;
  let ws: WebSocket | null = null;
  let listening = false;
  let closed = false;
  let fails = 0;
  let last = 0;
  let since = 0;
  let again: ReturnType<typeof setTimeout> | undefined;
  let beat: ReturnType<typeof setInterval> | undefined;

  const say = (m: unknown[]) => {
    if (ws?.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(m));
    return true;
  };

  function drop(from: WebSocket) {
    if (from !== ws) return;
    ws = null;
    listening = false;
    clearInterval(beat);
    try {
      from.close();
    } catch {
      // Already gone.
    }
    if (closed) return;
    // A connection that held a while was a good one. One the relay keeps ending isn't tried every second.
    if (since && now() - since > STEADY_MS) fails = 0;
    since = 0;
    // Longer after each failure, and never at the same moment as everyone else.
    const wait = Math.min(LAST_WAIT_MS, FIRST_WAIT_MS * 2 ** Math.min(fails++, 10));
    again = setTimeout(connect, wait / 2 + Math.random() * (wait / 2));
  }

  function connect() {
    let s: WebSocket;
    try {
      s = new WebSocket(a.url);
    } catch {
      return;
    }
    ws = s;
    last = now();
    s.onopen = () => {
      if (s !== ws) return;
      // No `since`: relays don't keep these events, and a phone's clock can be wrong.
      say(["REQ", "line", { kinds: [LINE_KIND], "#p": [a.me], ...(a.from ? { authors: [a.from] } : {}) }]);
      listening = true;
      since = now();
      a.ready?.();
    };
    s.onmessage = ({ data }) => {
      if (s !== ws || typeof data !== "string" || data.length > MAX_MESSAGE_CHARS) return;
      last = now();
      let m: unknown;
      try {
        m = JSON.parse(data);
      } catch {
        return;
      }
      if (!Array.isArray(m)) return;
      if (m[0] === "EVENT" && m[1] === "line") a.heard(m[2]);
      else if (m[0] === "EOSE" && m[1] === "beat") say(["CLOSE", "beat"]);
      else if (m[0] === "OK" && m[2] === false) a.refused?.(String(m[3] ?? ""));
      else if (m[0] === "CLOSED" && m[1] === "line") {
        a.refused?.(String(m[2] ?? ""));
        fails = Math.max(fails, 4);
        drop(s);
      }
    };
    s.onclose = () => drop(s);
    s.onerror = () => drop(s);
    if (a.watch) {
      clearInterval(beat);
      beat = setInterval(() => {
        if (now() - last > 3 * BEAT_MS) return drop(s);
        // A request for an event that can't exist: every relay answers that there is none.
        say(["REQ", "beat", { ids: ["0".repeat(64)], limit: 1 }]);
      }, BEAT_MS);
    }
  }

  connect();
  return {
    send: (e) => say(["EVENT", e]),
    up: () => listening && ws?.readyState === WebSocket.OPEN,
    close() {
      closed = true;
      clearTimeout(again);
      clearInterval(beat);
      const s = ws;
      ws = null;
      listening = false;
      s?.close();
    },
  };
}
