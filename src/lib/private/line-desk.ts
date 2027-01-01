import { generateSecretKey } from "nostr-tools/pure";
import { minuteBudget } from "@/lib/flood/flood-limits";
import {
  cutParts,
  frame,
  getPublicKey,
  NOTE_BYTES,
  MAX_CALLS,
  MAX_PARTS,
  open,
  PART_BYTES,
  readEvent,
  seal,
  shared,
  signed,
  type LineEvent,
  type Message,
  type Shared,
} from "@/lib/private/line-rules";
import { HOLDER_CALL, HOLDER_LIST, readHolderCall, type HolderAsk, type HolderCall } from "@/lib/private/holder-rules";
import { readCallBody, type CreditProof, type PrivateCallBody } from "@/lib/private/pass-rules";

// Autonomo's end of the private line: opens the calls that arrive through the relays, hands them to the site, and sends
// the answers back the same way. It holds one key and nothing else: no wallet, no database, no API key.
//
// Everything about a call stays in memory and is gone minutes later. Nothing here writes a question, a caller's key or an
// answer to a log. Keep it that way.

/** What the site answered. `credits` is its X-Autonomo-Credits header, or null when it gave none. */
export type DeskAnswer = { status: number; credits: "kept" | "spent" | null; type: string; text: string };

export type DeskDeps = {
  secret: Uint8Array;
  /** Sends an event to these relays. `paid`: for a call whose proofs hold, so ahead of what anyone could ask for. */
  publish: (event: LineEvent, relays: number[], paid: boolean) => void;
  /** Hands the call to the site (POST /api/private/call). */
  forward: (call: PrivateCallBody) => Promise<DeskAnswer>;
  /** The root of the first `count` passes, or null when that many aren't known here. */
  rootAt: (count: number) => Promise<bigint | null>;
  /** Whether a proof holds. Checked here first: the site slows down whoever sends it bad proofs, and everyone on the line
   * comes to it from this one address. */
  holds: (call: PrivateCallBody, proof: CreditProof, root: bigint) => boolean;
  /** Holders' calls (holder-desk.ts), when they are on. */
  holders?: {
    /** The list of holders and the APIs they can call, or null while there is none. */
    list: () => string | null;
    /** What is wrong with a call's day or week, before its proof is looked at. */
    late: (call: HolderCall) => DeskAnswer | null;
    holds: (call: HolderCall) => Promise<boolean>;
    /** Hands the question to the site, without the proof. */
    forward: (ask: HolderAsk) => Promise<DeskAnswer>;
  };
  now?: () => number;
};

/** Events older or newer than this are dropped, so one caught on its way can't be played back later. */
const WINDOW_S = 180;
/** A caller's keys and answers are kept this long after their last message. */
const KEEP_MS = 5 * 60_000;
/** More than four relays can bring in KEEP_MS under the budget below, so a flood of new lines never pushes out someone in the middle of a call. */
const MAX_CALLERS = 40_000;
/** Calls at the site at the same time, and how many may wait for their turn. */
const AT_ONCE = 20;
const MAX_WAITING = 100;
/** Answers kept for callers who missed a part, in characters. */
const MAX_KEPT = 64 * 1024 * 1024;
/** How many times lost parts are sent again. One short message must not make the desk send megabytes forever. */
const MAX_RESENT = 8;
/** How often a caller hears that their call is still being worked on. */
const WORKING_MS = 8_000;

type Call = { parts: string[] | null; head: Record<string, unknown>; resent: number; paid: boolean };
type Caller = { id: string; key: Shared; mine: Uint8Array; first: Shared; relays: Set<number>; last: number; calls: Map<number, Call> };

export function lineDesk(deps: DeskDeps) {
  const now = deps.now ?? Date.now;
  const me = getPublicKey(deps.secret);
  const callers = new Map<string, Caller>();
  /** Events already handled, and until when that has to be remembered. */
  const seen = new Map<string, number>();
  /** Checking a signature and opening a message takes a few milliseconds of the one thread there is. Each relay has a
   * budget of its own, so one that floods us, or lets others do it, doesn't silence the rest. */
  const reads = new Map<number, ReturnType<typeof minuteBudget>>();
  const mayRead = (relay: number) => {
    let b = reads.get(relay);
    if (!b) reads.set(relay, (b = minuteBudget(1_500, now)));
    return b.take();
  };
  const checks = minuteBudget(1_200, now);
  /** The list goes out in a few large messages, once a day to each holder. */
  const lists = minuteBudget(300, now);
  let kept = 0;
  let busy = 0;
  let closing = false;
  const line: (() => void)[] = [];

  function tell(c: Caller, head: Record<string, unknown>, payload: string, size: number, { key = c.key, paid = false }: { key?: Shared; paid?: boolean } = {}) {
    const event = seal({ secret: deps.secret, to: c.id, key, message: frame(head, payload, size), at: now() / 1000 });
    deps.publish(event, [...c.relays], paid);
  }
  const refuse = (status: number, error: string, message: string): DeskAnswer => ({ status, credits: "kept", type: "application/json", text: JSON.stringify({ error, message }) });

  function sendParts(c: Caller, n: number, a: Call, have: Set<number> = new Set()) {
    a.parts?.forEach((part, i) => {
      if (!have.has(i)) tell(c, { is: "part", n, i, of: a.parts!.length, ...a.head }, part, PART_BYTES, { paid: a.paid });
    });
  }

  const turn = () => (busy < AT_ONCE ? (busy++, Promise.resolve()) : new Promise<void>((go) => line.push(go)));
  function done() {
    const next = line.shift();
    if (next) next();
    else busy--;
  }

  async function answerTo(call: PrivateCallBody, a: Call): Promise<DeskAnswer> {
    if (line.length >= MAX_WAITING) return refuse(429, "busy", "Too many private calls right now. Your credits are kept.");
    await turn();
    try {
      const root = await deps.rootAt(call.count).catch(() => null);
      if (root === null) return refuse(503, "try_again", "The list of passes can't be read right now. Your credits are kept.");
      for (const p of call.proofs) {
        // Counted one by one, and the first bad one ends it: a false call with ten proofs costs one check, not ten.
        if (!checks.take()) return refuse(429, "busy", "Too many private calls right now. Your credits are kept.");
        if (!deps.holds(call, p, root)) return refuse(402, "bad_proof", "A proof doesn't hold for this question and this list of passes.");
        // Each takes some 25 ms: others get their turn in between.
        await new Promise((go) => setTimeout(go, 0));
      }
      a.paid = true;
      return await deps.forward(call);
    } finally {
      done();
    }
  }

  async function answerHolder(raw: unknown, a: Call): Promise<DeskAnswer> {
    const { holders } = deps;
    if (!holders) return refuse(503, "off", "Free private calls for holders are off right now, or just starting. Try again in a few minutes.");
    if ((raw as { v: unknown }).v === HOLDER_LIST) {
      if (!lists.take()) return refuse(429, "busy", "Too many readers right now. Try again in a minute.");
      const text = holders.list();
      return text === null ? refuse(503, "try_again", "Today's list of holders isn't ready yet. Try again in a few minutes.") : { status: 200, credits: "kept", type: "application/json", text };
    }
    const read = readHolderCall(raw);
    if (!read.ok) return refuse(400, "bad_request", read.error);
    const { call } = read;
    if (line.length >= MAX_WAITING) return refuse(429, "busy", "Too many private calls right now. Your calls are kept.");
    await turn();
    try {
      const late = holders.late(call);
      if (late) return late;
      if (!checks.take()) return refuse(429, "busy", "Too many private calls right now. Your calls are kept.");
      const holds = await holders.holds(call).catch(() => null);
      if (holds === null) return refuse(503, "try_again", "Proofs can't be checked right now. Your calls are kept.");
      if (!holds) return refuse(402, "bad_proof", "The proof doesn't hold for this question and this list of holders.");
      a.paid = true;
      return await holders.forward({ api: call.api, path: call.path, query: call.query, tags: call.tags });
    } finally {
      done();
    }
  }

  async function run(c: Caller, n: number, payload: string) {
    const a: Call = { parts: null, head: {}, resent: 0, paid: false };
    c.calls.set(n, a);
    tell(c, { is: "working", n }, "", NOTE_BYTES);
    const tick = setInterval(() => {
      c.last = now();
      tell(c, { is: "working", n }, "", NOTE_BYTES, { paid: a.paid });
    }, WORKING_MS);
    let said: DeskAnswer;
    try {
      let raw: unknown = null;
      try {
        raw = JSON.parse(payload);
      } catch {
        // Refused just below.
      }
      const v = raw && typeof raw === "object" ? (raw as { v?: unknown }).v : null;
      if (v === HOLDER_CALL || v === HOLDER_LIST) said = await answerHolder(raw, a);
      else {
        const body = readCallBody(raw);
        said = body.ok ? await answerTo(body.call, a) : refuse(400, "bad_request", body.error);
      }
    } catch {
      // The site may have got the call before the connection broke: nobody knows whether the credits were spent.
      said = { status: 502, credits: null, type: "application/json", text: JSON.stringify({ error: "lost", message: "The answer was lost between Autonomo's own servers." }) };
    } finally {
      clearInterval(tick);
    }
    let parts = cutParts(said.text);
    if (parts.length > MAX_PARTS) {
      said = { ...said, status: 502, type: "application/json", text: JSON.stringify({ error: "too_large", message: "This answer is too large for the private line." }) };
      parts = cutParts(said.text);
    }
    c.last = now();
    a.head = { status: said.status, credits: said.credits, type: said.type.slice(0, 80) };
    a.parts = parts;
    kept += said.text.length;
    sendParts(c, n, a);
    tidy();
  }

  function forget(c: Caller) {
    for (const a of c.calls.values()) a.parts?.forEach((p) => (kept -= p.length));
    callers.delete(c.id);
  }

  /** Forgets what is over, and the callers unheard for longest when there is too much. */
  function tidy() {
    const t = now();
    for (const [id, until] of seen) if (until < t) seen.delete(id);
    const old = [...callers.values()].filter((c) => [...c.calls.values()].every((a) => a.parts)).sort((x, y) => x.last - y.last);
    for (const c of old) if (c.last + KEEP_MS < t || kept > MAX_KEPT || callers.size > MAX_CALLERS) forget(c);
  }

  function greet(e: LineEvent, relay: number) {
    let key: Shared;
    try {
      key = shared(deps.secret, e.pubkey);
    } catch {
      return;
    }
    if (closing || open(e, key)?.head.is !== "open") return;
    if (callers.size >= MAX_CALLERS) tidy();
    if (callers.size >= MAX_CALLERS) return;
    // A key for this caller alone, forgotten with them. If the desk's own key leaked one day, the questions recorded by a
    // relay before that still couldn't be read.
    const mine = generateSecretKey();
    const c: Caller = { id: e.pubkey, key: shared(mine, e.pubkey), mine, first: key, relays: new Set([relay]), last: now(), calls: new Map() };
    callers.set(c.id, c);
    opened(c);
  }
  const opened = (c: Caller) => tell(c, { is: "opened", key: getPublicKey(c.mine) }, "", NOTE_BYTES, { key: c.first });

  function missing(c: Caller, m: Message, n: number) {
    const a = c.calls.get(n);
    if (!a?.parts) return a && tell(c, { is: "working", n }, "", NOTE_BYTES, { paid: a.paid });
    if (a.resent++ >= MAX_RESENT) return;
    const have = Array.isArray(m.head.have) ? m.head.have.filter((i): i is number => Number.isInteger(i)) : [];
    sendParts(c, n, a, new Set(have));
  }

  return {
    key: me,
    /** An event from a relay: checks it, and does what it asks. */
    hear(raw: unknown, relay: number) {
      const e = readEvent(raw, me);
      if (!e || Math.abs(e.created_at - now() / 1000) > WINDOW_S) return;
      const c = callers.get(e.pubkey);
      if (seen.has(e.id)) {
        // The same message through another relay: the answer can go back that way too.
        c?.relays.add(relay);
        return;
      }
      if (!mayRead(relay)) return;
      // Checked before it is remembered: a relay could otherwise block a message with a false copy of it.
      if (!signed(e)) return;
      seen.set(e.id, (e.created_at + WINDOW_S + 1) * 1000);
      if (!c) return greet(e, relay);
      c.relays.add(relay);
      c.last = now();
      const m = open(e, c.key);
      // Opened twice: our first answer got lost.
      if (!m) return open(e, c.first)?.head.is === "open" ? opened(c) : undefined;
      const n = m.head.n;
      if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > MAX_CALLS) return;
      if (m.head.is === "call" && !c.calls.has(n)) void run(c, n, m.payload);
      else if (m.head.is === "call" || m.head.is === "missing") missing(c, m, n);
    },
    tidy,
    /** Takes no new callers. Those with a line open can still finish. */
    close() {
      closing = true;
    },
    /** Counts only, for the desk's own log. */
    state: () => ({ callers: callers.size, busy, waiting: line.length, seen: seen.size, kept }),
  };
}
