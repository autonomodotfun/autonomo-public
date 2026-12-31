// The private line, end to end: a caller, relays that run here, the desk, and the site's real handler for private calls
// with real proofs on a real Postgres in memory. Only the chain and the API are stand-ins. No outside network.
// Run: npx tsx --conditions=react-server --import ./scripts/test-setup.mjs --test src/lib/private/line.test.ts

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import type { Duplex } from "node:stream";
import { after, test } from "node:test";
import vm from "node:vm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { finalizeEvent, generateSecretKey } from "nostr-tools/pure";
import { schema, type DB } from "@/db";
import type { Gateway } from "@/db/schema";
import { LostAnswer, NoLine, openLine } from "@/lib/private/line-client";
import { lineDesk, type DeskAnswer, type DeskDeps } from "@/lib/private/line-desk";
import { relayLink } from "@/lib/private/line-relay";
import {
  CALL_BYTES,
  cutParts,
  frame,
  getPublicKey,
  LINE_KIND,
  MAX_CALLS,
  MAX_EVENT_CHARS,
  NOTE_BYTES,
  open,
  PART_BYTES,
  PART_ROOM,
  readEvent,
  readLine,
  seal,
  shared,
  signed,
  unframe,
  type Line,
  type LineEvent,
} from "@/lib/private/line-rules";
import { askPrivately, type PassState } from "@/lib/private/pass-ask";
import { commitmentOf, makeCall, newSecret, packProof, type Prove } from "@/lib/private/pass-client";
import { CREDITS_HEADER, privateCall } from "@/lib/private/pass-gateway";
import { passList } from "@/lib/private/pass-list";
import type { PassHome, PrivateCallBody } from "@/lib/private/pass-rules";
import { verifyCredit } from "@/lib/private/pass-verify";
import { blankPg } from "../../../scripts/test-pg.mjs";

// ---------- a small relay ----------

type Peer = { say: (m: unknown) => void; subs: Map<string, { "#p"?: string[]; authors?: string[]; kinds?: number[] }>; cut: () => void };
/** What a relay may do wrong: return false to lose the event, or another event to send in its place. */
type Meddle = (e: LineEvent, nth: number) => boolean | LineEvent;

/** A relay on this computer: passes each event to whoever asked for its address, and remembers what it saw. */
async function relay(meddle: Meddle = () => true) {
  const saw: LineEvent[] = [];
  const peers = new Set<Peer>();
  const heard = new Map<string, number>();
  const server = createServer();
  server.on("upgrade", (req: IncomingMessage, socket: Duplex) => {
    const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const say = (m: unknown) => {
      const b = Buffer.from(JSON.stringify(m));
      const head = b.length < 126 ? Buffer.from([0x81, b.length]) : b.length < 65536 ? Buffer.from([0x81, 126, b.length >> 8, b.length & 255]) : assert.fail("too long for a relay");
      if (!socket.destroyed) socket.write(Buffer.concat([head, b]));
    };
    const peer: Peer = { say, subs: new Map(), cut: () => socket.destroy() };
    peers.add(peer);
    let buf = Buffer.alloc(0);
    socket.on("data", (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (buf.length < 6) return;
        let n = buf[1] & 127;
        let at = 2;
        if (n === 126) [n, at] = [buf.readUInt16BE(2), 4];
        if (buf.length < at + 4 + n) return;
        const mask = buf.subarray(at, at + 4);
        const data = Buffer.from(buf.subarray(at + 4, at + 4 + n).map((x, i) => x ^ mask[i & 3]));
        const op = buf[0] & 15;
        buf = buf.subarray(at + 4 + n);
        if (op === 8) return void socket.end();
        if (op !== 1) continue;
        const m = JSON.parse(data.toString()) as [string, never, never];
        if (m[0] === "REQ") {
          peer.subs.set(m[1], m[2]);
          say(["EOSE", m[1]]);
        } else if (m[0] === "CLOSE") peer.subs.delete(m[1]);
        else if (m[0] === "EVENT") pass(m[1], say);
      }
    });
    socket.on("error", () => {});
    socket.on("close", () => peers.delete(peer));
  });
  function pass(e: LineEvent, say: Peer["say"]) {
    saw.push(e);
    const to = e.tags[0][1];
    const nth = (heard.get(to) ?? 0) + 1;
    heard.set(to, nth);
    say(["OK", e.id, true, ""]);
    const out = meddle(e, nth);
    if (out) deliver(out === true ? e : out);
  }
  function deliver(e: LineEvent) {
    for (const p of peers) for (const [name, f] of p.subs) if (f["#p"]?.includes(e.tags[0][1]) && (!f.authors || f.authors.includes(e.pubkey))) p.say(["EVENT", name, e]);
  }
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const close = () => {
    peers.forEach((p) => p.cut());
    server.close();
  };
  closing.push(close);
  return { url: `ws://127.0.0.1:${port}`, saw, peers, deliver, close, cut: () => peers.forEach((p) => p.cut()) };
}
const closing: (() => void)[] = [];
after(() => closing.forEach((c) => c()));

// ---------- a desk on those relays ----------

const OK: DeskAnswer = { status: 200, credits: "spent", type: "application/json", text: '{"light":"green"}' };
function desk(relays: { url: string }[], over: Partial<DeskDeps> = {}) {
  const secret = generateSecretKey();
  const calls: PrivateCallBody[] = [];
  const d = lineDesk({
    secret,
    publish: (e, to) => to.forEach((i) => links[i].send(e)),
    rootAt: async () => 1n, holds: () => true,
    ...over,
    forward: async (c) => {
      calls.push(c);
      return over.forward ? over.forward(c) : OK;
    },
  });
  const links = relays.map((r, i) => relayLink({ url: r.url, me: d.key, heard: (e) => d.hear(e, i) }));
  closing.push(() => links.forEach((l) => l.close()));
  const line: Line = { key: d.key, relays: relays.map((r) => r.url) };
  return { d, line, calls, secret, stop: () => links.forEach((l) => l.close()) };
}
const FAST = { openMs: 5_000, answerMs: 8_000, quietMs: 250 };

const TOKEN = "0x000000000000000000000000000000000000dead";
const HOME: PassHome = { chainId: 4663, contract: "0x00000000000000000000000000000000000000aa" };
const RISK = { api: "token-risk", path: `/risk/${TOKEN}`, query: "" };
const point = "1".padEnd(76, "0");
/** A body of the right shape. Its proofs prove nothing. */
const body = (path = RISK.path, credits = 1): PrivateCallBody => ({
  v: 1,
  ...RISK,
  path,
  count: 1,
  proofs: Array.from({ length: credits }, (_, i) => ({ credit: i, nullifier: String(1000 + i), points: Array(8).fill(point) as string[] })),
});

// ---------- the rules ----------

test("a message has the same size whatever it says, and comes back whole", () => {
  for (const payload of ["", "x", "é".repeat(100), '{"a":" \\n "}', "line\nbreak  ", "🙂".repeat(50)]) {
    const m = frame({ is: "call", n: 1 }, payload, CALL_BYTES);
    assert.equal(Buffer.byteLength(m), CALL_BYTES);
    const back = unframe(m);
    assert.equal(back?.payload, payload);
    assert.equal(back?.head.is, "call");
  }
  assert.throws(() => frame({}, "x".repeat(NOTE_BYTES), NOTE_BYTES), /doesn't fit/);
  for (const bad of ["", "x", "{}", "{}\n", '{"bytes":-1}\nx', '{"bytes":9}\nx', '{"bytes":1.5}\nxx', "[]\nx", "null\nx", '{"bytes":1}\né', " ".repeat(600) + "\n"]) assert.equal(unframe(bad), null, bad);
});

test("the largest call a pass can make fits in a message", () => {
  const big = { ...body("/" + "a".repeat(600), 10), api: "a".repeat(100), query: "q".repeat(2000), count: 65_536 };
  big.proofs = big.proofs.map((p) => ({ credit: 99 - p.credit, nullifier: "9".repeat(77), points: Array(8).fill("9".repeat(77)) as string[] }));
  assert.equal(Buffer.byteLength(frame({ is: "call", n: MAX_CALLS }, JSON.stringify(big), CALL_BYTES)), CALL_BYTES);
});

test("an answer is cut between characters, and every part fits", () => {
  for (const text of ["", "a", "a".repeat(PART_ROOM), "a".repeat(PART_ROOM + 1), "é".repeat(PART_ROOM), "a" + "🙂".repeat(PART_ROOM), "漢".repeat(20_000)]) {
    const parts = cutParts(text);
    assert.equal(parts.join(""), text);
    for (const p of parts) frame({ is: "part", n: MAX_CALLS, i: 63, of: 64, status: 200, credits: "spent", type: "x".repeat(80) }, p, PART_BYTES);
  }
});

test("a line with wrong settings is an error, and none at all is none", () => {
  const key = "ab".repeat(32);
  assert.equal(readLine(undefined, undefined), null);
  assert.equal(readLine("", " , "), null);
  assert.deepEqual(readLine(key.toUpperCase(), "wss://a.example, wss://b.example,wss://a.example"), { key, relays: ["wss://a.example", "wss://b.example"] });
  assert.ok(readLine(key, "ws://127.0.0.1:7000"));
  for (const [k, r] of [["", "wss://a.example"], [key, ""], ["xyz", "wss://a.example"], [key, "ws://a.example"], [key, "https://a.example"], [key, "wss://u:p@a.example"], [key, "nonsense"], [key, "wss://a,wss://b,wss://c,wss://d,wss://e"]]) assert.throws(() => readLine(k, r), Error, `${k} ${r}`);
});

test("an event that isn't exactly ours is dropped", () => {
  const [me, you] = [generateSecretKey(), generateSecretKey()];
  const to = getPublicKey(you);
  const key = shared(me, to);
  const e = seal({ secret: me, to, key, message: frame({ is: "open" }, "", NOTE_BYTES), at: Date.now() / 1000 });
  const plain = JSON.parse(JSON.stringify(e)) as Record<string, unknown>;
  const read = readEvent(plain, to);
  assert.ok(read && signed(read) && open(read, shared(you, getPublicKey(me)))?.head.is === "open");
  const wrong = [null, "x", [], { ...plain, kind: 1 }, { ...plain, id: "zz" }, { ...plain, pubkey: 5 }, { ...plain, sig: "00" }, { ...plain, created_at: "1" }, { ...plain, content: "x".repeat(MAX_EVENT_CHARS + 1) }, { ...plain, tags: [] }, { ...plain, tags: [["p", to], ["p", to]] }, { ...plain, tags: [["e", to]] }, { ...plain, tags: [["p", getPublicKey(me)]] }];
  for (const w of wrong) assert.equal(readEvent(w, to), null, JSON.stringify(w)?.slice(0, 80));
  // Changed on its way: the shape is right, the signature isn't.
  for (const c of [{ created_at: e.created_at + 1 }, { content: e.content.slice(0, -8) + "AAAAAAA=" }, { pubkey: getPublicKey(generateSecretKey()) }, { id: "00".repeat(32) }]) {
    const r = readEvent({ ...plain, ...c }, to);
    assert.ok(r && !signed(r), JSON.stringify(c).slice(0, 60));
  }
  // The library marks events it has checked with a symbol. One that comes with the mark is still checked.
  const marked = Object.assign(e, { content: e.content.slice(0, -8) + "AAAAAAA=" });
  assert.equal(signed(readEvent(marked, to)!), false);
  assert.equal(open(readEvent(plain, to)!, shared(generateSecretKey(), to)), null);
});

// ---------- the line ----------

test("a call goes through and comes back, and a relay learns neither the question nor the answer", async () => {
  const [a, b] = [await relay(), await relay()];
  const { line, calls } = desk([a, b], { forward: async () => ({ ...OK, text: JSON.stringify({ word: "marmalade" }) }) });
  const l = await openLine(line, FAST);
  const res = await l.send(body());
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-autonomo-credits"), "spent");
  assert.deepEqual(await res.json(), { word: "marmalade" });
  l.close();
  // Sent to two relays, done once.
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], body());
  const seen = JSON.stringify([a.saw, b.saw]);
  for (const s of ["marmalade", "token-risk", TOKEN, "proofs", "open", "part"]) assert.ok(!seen.includes(s), s);
});

test("a cheap call and a dear one look the same to a relay", async () => {
  const r = await relay();
  const { line } = desk([r]);
  const sizes = async (b: unknown) => {
    const l = await openLine(line, FAST);
    const from = r.saw.length;
    await l.send(b);
    l.close();
    return r.saw.slice(from).map((e) => e.content.length);
  };
  assert.deepEqual(await sizes(body("/x", 1)), await sizes(body("/" + "y".repeat(500), 10)));
});

test("each line uses a new key, and so does the desk for each caller", async () => {
  const r = await relay();
  const { line, d } = desk([r]);
  const lines = [await openLine(line, FAST), await openLine(line, FAST)];
  for (const l of lines) await l.send(body());
  lines.forEach((l) => l.close());
  assert.equal(new Set(r.saw.filter((e) => e.pubkey !== d.key).map((e) => e.pubkey)).size, 2);
});

test("someone with the desk's key can't read a call a relay recorded before", async () => {
  const r = await relay();
  const { line, d, secret } = desk([r]);
  const l = await openLine(line, FAST);
  await l.send(body());
  l.close();
  const caller = r.saw.find((e) => e.pubkey !== d.key)!.pubkey;
  const stolen = shared(secret, caller);
  const read = r.saw.map((e) => open(e, stolen)?.head.is ?? null);
  assert.deepEqual([...new Set(read)].sort(), ["open", "opened", null].sort());
});

test("a long answer arrives whole, also when relays lose parts of it", async () => {
  const text = JSON.stringify({ rows: Array.from({ length: 9_000 }, (_, i) => `row ${i} é🙂`) });
  assert.ok(cutParts(text).length > 8);
  const r = await relay((_e, nth) => nth % 4 !== 3);
  const { line, calls } = desk([r], { forward: async () => ({ ...OK, text }) });
  const l = await openLine(line, FAST);
  const res = await l.send(body());
  assert.equal(await res.text(), text);
  l.close();
  assert.equal(calls.length, 1);
});

test("a call whose first messages are lost is sent again and done once", async () => {
  // The first two events to every address are lost: the opening, its answer, then the call or the first "working".
  const r = await relay((_e, nth) => nth > 2);
  const { line, calls } = desk([r]);
  const l = await openLine(line, { ...FAST, openMs: 12_000 });
  assert.equal((await l.send(body())).status, 200);
  l.close();
  assert.equal(calls.length, 1);
});

test("a dead relay in the list changes nothing", async () => {
  const [dead, r] = [await relay(), await relay()];
  dead.close();
  const { line } = desk([dead, r]);
  const l = await openLine(line, FAST);
  assert.equal((await l.send(body())).status, 200);
  l.close();
});

test("a connection that drops in the middle of a call comes back, and so does the answer", async () => {
  const r = await relay();
  let go = () => {};
  const { line, calls } = desk([r], { forward: () => new Promise((give) => (go = () => give(OK))) });
  const l = await openLine(line, { ...FAST, answerMs: 40_000 });
  const res = l.send(body());
  while (!calls.length) await new Promise((x) => setTimeout(x, 20));
  r.cut();
  go();
  assert.equal((await res).status, 200);
  l.close();
  assert.equal(calls.length, 1);
});

test("no relay, or no desk: it says so before anything about the call is sent", async () => {
  const gone = await relay();
  gone.close();
  await assert.rejects(openLine({ key: getPublicKey(generateSecretKey()), relays: [gone.url] }, { ...FAST, openMs: 700 }), (e) => e instanceof NoLine && /None of the relays/.test(e.message));
  const r = await relay();
  await assert.rejects(openLine({ key: getPublicKey(generateSecretKey()), relays: [r.url] }, { ...FAST, openMs: 700 }), (e) => e instanceof NoLine && /doesn't answer/.test(e.message));
});

test("an answer that never comes is an error, not a direct call", async (t) => {
  const direct = t.mock.method(globalThis, "fetch", async () => assert.fail("went straight to the site"));
  const r = await relay();
  const { line, stop } = desk([r]);
  const l = await openLine(line, { ...FAST, answerMs: 900 });
  stop();
  await assert.rejects(l.send(body()), LostAnswer);
  l.close();
  assert.equal(direct.mock.callCount(), 0);
});

// ---------- hostile relays and callers ----------

test("a relay that changes messages, or answers in the desk's place, is ignored", async () => {
  const liar = generateSecretKey();
  const r = await relay((e) => {
    const false1 = { ...e, content: e.content.slice(0, 40) + (e.content[40] === "A" ? "B" : "A") + e.content.slice(41) };
    const false2 = finalizeEvent({ kind: LINE_KIND, created_at: e.created_at, tags: e.tags, content: e.content }, liar) as LineEvent;
    // The false copies come first, one of them under the real one's id.
    r.deliver(false1);
    r.deliver(false2);
    return true;
  });
  const { line, calls } = desk([r]);
  const l = await openLine(line, FAST);
  assert.deepEqual(await (await l.send(body())).json(), { light: "green" });
  l.close();
  assert.equal(calls.length, 1);
});

test("a call caught by a relay and played again is done once, and refused when it is old", async () => {
  let t = Date.now();
  const sent: LineEvent[] = [];
  const secret = generateSecretKey();
  const calls: unknown[] = [];
  const d = lineDesk({ secret, now: () => t, publish: (e) => void sent.push(e), rootAt: async () => 1n, holds: () => true, forward: async (c) => (calls.push(c), OK) });
  const me = generateSecretKey();
  const write = (head: Record<string, unknown>, payload: string, size: number, key: Uint8Array) => seal({ secret: me, to: d.key, key, message: frame(head, payload, size), at: t / 1000 });
  const first = write({ is: "open" }, "", NOTE_BYTES, shared(me, d.key));
  d.hear(first, 0);
  assert.equal(sent.length, 1);
  const key = shared(me, String(open(sent[0], shared(me, d.key))!.head.key));
  const call = write({ is: "call", n: 1 }, JSON.stringify(body()), CALL_BYTES, key);
  for (let i = 0; i < 5; i++) d.hear(call, 0);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls.length, 1);
  const before = sent.length;
  // Later, once the desk forgot both the caller and the events.
  t += 11 * 60_000;
  d.tidy();
  assert.deepEqual([d.state().callers, d.state().seen, d.state().kept], [0, 0, 0]);
  for (const e of [first, call]) d.hear(e, 0);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual([calls.length, sent.length], [1, before]);
  // An event from the future waits for nobody either.
  t -= 20 * 60_000;
  d.hear(call, 0);
  assert.equal(sent.length, before);
});

test("the same message through a second relay is answered on both", async () => {
  const sent: number[][] = [];
  const d = lineDesk({ secret: generateSecretKey(), publish: (_e, to) => void sent.push(to), rootAt: async () => 1n, holds: () => true, forward: async () => OK });
  const me = generateSecretKey();
  const write = () => seal({ secret: me, to: d.key, key: shared(me, d.key), message: frame({ is: "open" }, "", NOTE_BYTES), at: Date.now() / 1000 });
  const e = write();
  d.hear(e, 0);
  d.hear(e, 2);
  assert.deepEqual(sent, [[0]]);
  await new Promise((r) => setTimeout(r, 1_050));
  d.hear(write(), 0);
  assert.deepEqual(sent[1], [0, 2]);
});

test("proofs that don't hold never reach the site, so nobody else on the line is slowed down for them", async () => {
  const r = await relay();
  const { line, calls } = desk([r], { holds: () => false });
  const l = await openLine(line, FAST);
  const res = await l.send(body());
  assert.equal(res.status, 402);
  assert.equal(res.headers.get("x-autonomo-credits"), "kept");
  for (const junk of [{}, null, [], "x", { ...body(), extra: 1 }]) assert.equal((await l.send(junk)).status, 400);
  l.close();
  assert.equal(calls.length, 0);
});

test("when the chain can't be read, or the site is lost on the way, the caller hears the truth about the credits", async () => {
  const r = await relay();
  const one = async (over: Partial<DeskDeps>) => {
    const { line } = desk([r], over);
    const l = await openLine(line, FAST);
    const res = await l.send(body());
    l.close();
    return [res.status, res.headers.get("x-autonomo-credits")];
  };
  assert.deepEqual(await one({ rootAt: async () => null }), [503, "kept"]);
  assert.deepEqual(await one({ rootAt: async () => Promise.reject(new Error("rpc")) }), [503, "kept"]);
  // Nobody knows whether the site had the call: it can't say "kept".
  assert.deepEqual(await one({ forward: async () => Promise.reject(new Error("reset")) }), [502, null]);
  assert.deepEqual(await one({ forward: async () => ({ ...OK, text: "x".repeat(2_000_000) }) }), [502, "spent"]);
});

test("one caller can't take more than the calls of a line, or make the desk send the same parts forever", async () => {
  const sent: LineEvent[] = [];
  const calls: unknown[] = [];
  const d = lineDesk({ secret: generateSecretKey(), publish: (e) => void sent.push(e), rootAt: async () => 1n, holds: () => true, forward: async (c) => (calls.push(c), { ...OK, text: "x".repeat(PART_ROOM * 3) }) });
  const me = generateSecretKey();
  const first = shared(me, d.key);
  d.hear(seal({ secret: me, to: d.key, key: first, message: frame({ is: "open" }, "", NOTE_BYTES), at: Date.now() / 1000 }), 0);
  const key = shared(me, String(open(sent[0], first)!.head.key));
  const say = (head: Record<string, unknown>, payload = "", size = NOTE_BYTES) => d.hear(seal({ secret: me, to: d.key, key, message: frame(head, payload, size), at: Date.now() / 1000 }), 0);
  for (const n of [0, -1, 1.5, "1", null, 13, 1e9]) say({ is: "call", n }, JSON.stringify(body()), CALL_BYTES);
  for (let n = 1; n <= MAX_CALLS + 5; n++) say({ is: "call", n }, JSON.stringify(body()), CALL_BYTES);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(calls.length, MAX_CALLS);
  const before = sent.length;
  for (let i = 0; i < 50; i++) say({ is: "missing", n: 1, have: [i % 3, "x", -1] });
  assert.equal(sent.length - before, 8 * 2);
});

test("false calls cost one check each, and answers to real ones are sent ahead of the rest", async () => {
  const sent: { e: LineEvent; paid: boolean }[] = [];
  const t = 1_800_000_000_000;
  let real = false;
  let checked = 0;
  const d = lineDesk({ secret: generateSecretKey(), now: () => t, publish: (e, _to, paid) => void sent.push({ e, paid }), rootAt: async () => 1n, holds: () => (checked++, real), forward: async () => OK });
  const call = async () => {
    const me = generateSecretKey();
    const first = shared(me, d.key);
    d.hear(seal({ secret: me, to: d.key, key: first, message: frame({ is: "open" }, "", NOTE_BYTES), at: t / 1000 }), 0);
    const key = shared(me, String(open(sent.at(-1)!.e, first)!.head.key));
    const from = sent.length;
    d.hear(seal({ secret: me, to: d.key, key, message: frame({ is: "call", n: 1 }, JSON.stringify(body("/x", 10)), CALL_BYTES), at: t / 1000 }), 0);
    while (open(sent.at(-1)!.e, key)?.head.is !== "part") await new Promise((r) => setTimeout(r, 2));
    return { status: open(sent.at(-1)!.e, key)!.head.status, paid: sent.slice(from).map((s) => s.paid) };
  };
  for (let i = 0; i < 125; i++) assert.deepEqual(await call(), { status: 402, paid: [false, false] });
  assert.equal(checked, 125);
  real = true;
  assert.deepEqual(await call(), { status: 200, paid: [false, true] });
  // 1,200 checks a minute, then calls are turned away. 135 are used, so 106 more calls of ten proofs fit.
  for (let i = 0; i < 106; i++) assert.equal((await call()).status, 200);
  assert.equal((await call()).status, 429);
  assert.equal(checked, 1_200);
});

test("a relay that floods the desk silences only itself, and a desk that is stopping lets calls finish", async () => {
  const t = 1_800_000_000_000;
  const sent: LineEvent[] = [];
  let finish = () => {};
  const d = lineDesk({ secret: generateSecretKey(), now: () => t, publish: (e) => void sent.push(e), rootAt: async () => 1n, holds: () => true, forward: () => new Promise((give) => (finish = () => give(OK))) });
  const caller = (relay: number) => {
    const me = generateSecretKey();
    const e = seal({ secret: me, to: d.key, key: shared(me, d.key), message: frame({ is: "open" }, "", NOTE_BYTES), at: t / 1000 });
    const before = d.state().callers;
    d.hear(e, relay);
    return { me, e, heard: d.state().callers > before };
  };
  const junk = JSON.parse(JSON.stringify(caller(1).e)) as LineEvent;
  for (let i = 0; i < 1_600; i++) d.hear({ ...junk, id: i.toString(16).padStart(64, "0") }, 0);
  assert.equal(caller(0).heard, false);
  const c = caller(1);
  assert.equal(c.heard, true);

  const key = shared(c.me, String(open(sent.at(-1)!, shared(c.me, d.key))!.head.key));
  d.close();
  d.hear(seal({ secret: c.me, to: d.key, key, message: frame({ is: "call", n: 1 }, JSON.stringify(body()), CALL_BYTES), at: t / 1000 }), 1);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(caller(1).heard, false);
  assert.equal(d.state().busy, 1);
  finish();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(d.state().busy, 0);
  assert.equal(open(sent.at(-1)!, key)?.head.status, 200);
});

test("a flood of messages stops at the desk's budget, and calls past the line's end are refused with their credits", async () => {
  const sent: LineEvent[] = [];
  let t = 1_800_000_000_000;
  const d = lineDesk({ secret: generateSecretKey(), now: () => t, publish: (e) => void sent.push(e), rootAt: async () => 1n, holds: () => true, forward: () => new Promise(() => {}) });
  const callers = Array.from({ length: 125 }, () => {
    const me = generateSecretKey();
    const first = shared(me, d.key);
    d.hear(seal({ secret: me, to: d.key, key: first, message: frame({ is: "open" }, "", NOTE_BYTES), at: t / 1000 }), 0);
    return { me, key: shared(me, String(open(sent.at(-1)!, first)!.head.key)) };
  });
  sent.length = 0;
  for (const c of callers) d.hear(seal({ secret: c.me, to: d.key, key: c.key, message: frame({ is: "call", n: 1 }, JSON.stringify(body()), CALL_BYTES), at: t / 1000 }), 0);
  await new Promise((r) => setTimeout(r, 100));
  const s = d.state();
  assert.deepEqual([s.busy, s.waiting], [20, 100]);
  const refused = sent.flatMap((e) => callers.map((c) => open(e, c.key)).filter((m) => m?.head.is === "part"));
  assert.equal(refused.length, 5);
  assert.ok(refused.every((m) => m!.head.status === 429 && m!.head.credits === "kept"));
  // Junk with a false signature takes from the budget, and the next minute starts over.
  const junk = readEvent(JSON.parse(JSON.stringify(sent[0])), sent[0].tags[0][1])!;
  for (let i = 0; i < 3_000; i++) d.hear({ ...junk, tags: [["p", d.key]], id: i.toString(16).padStart(64, "0"), created_at: Math.floor(t / 1000) }, 0);
  const open1 = () => {
    const me = generateSecretKey();
    const n = d.state().callers;
    d.hear(seal({ secret: me, to: d.key, key: shared(me, d.key), message: frame({ is: "open" }, "", NOTE_BYTES), at: t / 1000 }), 0);
    return d.state().callers - n;
  };
  assert.equal(open1(), 0);
  t += 60_000;
  assert.equal(open1(), 1);
});

// ---------- the whole way, with real proofs ----------

(globalThis as { self?: unknown }).self ??= globalThis;
vm.runInThisContext(readFileSync("public/private/snarkjs-0.8.1.min.js", "utf8"));
const snarkjs = (globalThis as unknown as { snarkjs: { groth16: Record<string, (...a: unknown[]) => Promise<never>> } }).snarkjs;
const [wasm, zkey] = ["wasm", "zkey"].map((x) => new Uint8Array(readFileSync(`public/private/semaphore-16.${x}`)));
const prove: Prove = async (input) => {
  const r = (await snarkjs.groth16.fullProve(input, wasm, zkey, undefined, undefined, { singleThread: true })) as { proof: never; publicSignals: string[] };
  return { points: packProof(r.proof), values: r.publicSignals };
};

test("a pass pays for a call through the relays, with the site's own handler at the other end", async () => {
  const mine = newSecret();
  const list = [commitmentOf(newSecret()), commitmentOf(mine), commitmentOf(newSecret())];
  const db = drizzle(blankPg(), { schema });
  await migrate(db, { migrationsFolder: "drizzle" });
  const read = passList({ count: async () => list.length, commitments: async (from, max) => list.slice(from, from + max) });
  const g = { id: 1, slug: "token-report", name: "Token Report", owner: "official", status: "active", priceUsd: "0.2", upstreamUrl: "https://tools.autonomo.fun/v1" } as unknown as Gateway;
  const headers: string[] = [];
  let down = true;
  const site = (b: PrivateCallBody) =>
    privateCall(new Request("https://autonomo.fun/api/private/call", { method: "POST", headers: { "x-forwarded-for": "203.0.113.9" }, body: JSON.stringify(b) }), {
      home: HOME,
      db: async () => db as unknown as DB,
      gateway: async (slug) => (slug === g.slug ? g : null),
      official: () => true,
      forward: async (_g, request) => {
        headers.push(...request.headers.keys());
        return down ? new Response('{"error":"down"}', { status: 500 }) : Response.json({ report: "full" });
      },
      rootAt: (n) => read.rootAt(n),
    });
  const r = await relay();
  const { line } = desk([r], {
    rootAt: (n) => read.rootAt(n),
    holds: (c, p, root) => verifyCredit(HOME, root, { api: c.api, path: c.path, query: c.query }, p),
    forward: async (c) => {
      const res = await site(c);
      return { status: res.status, credits: res.headers.get(CREDITS_HEADER) as "kept" | "spent" | null, type: res.headers.get("content-type")!, text: await res.text() };
    },
  });
  const question = { api: "token-report", path: `/report/${TOKEN}`, query: "" };
  let pass: PassState = { secret: mine, used: [], shown: [] };
  const l = await openLine(line, { ...FAST, answerMs: 60_000, quietMs: 3_000 });
  const ask = () => askPrivately({ home: HOME, pass, list, question, cost: 10, prove, send: l.send, save: (p) => (pass = p) });
  const failed = await ask();
  assert.deepEqual([failed.status, failed.kept, pass.used.length], [500, true, 0]);
  down = false;
  const got = await ask();
  assert.deepEqual([got.status, got.kept, got.body, pass.used.length], [200, false, { report: "full" }, 10]);
  // The same pass on another device, which doesn't know what was used: the used credits are replaced on the same line.
  pass = { secret: mine, used: Array.from({ length: 100 }, (_, i) => i).filter((i) => !pass.used.includes(i)).slice(0, 80), shown: [] };
  const again = await ask();
  assert.equal(again.status, 200);
  // A damaged proof stops at the desk.
  const bad = await makeCall({ home: HOME, secret: mine, list, question, credits: [0], prove });
  bad.proofs[0].nullifier = "12345";
  const refused = await l.send(bad);
  assert.equal(refused.status, 402);
  l.close();
  assert.deepEqual([...new Set(headers)], ["accept"]);
  assert.ok(!JSON.stringify(r.saw).includes("report"));
});
