import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { after } from "node:test";
import type { LineEvent } from "@/lib/private/line-rules";

// For tests only: a Nostr relay on this computer.

/** What to close when a test file is done. */
export const closing: (() => void)[] = [];
after(() => closing.forEach((c) => c()));

type Peer = { say: (m: unknown) => void; subs: Map<string, { "#p"?: string[]; authors?: string[]; kinds?: number[] }>; cut: () => void };
/** What a relay may do wrong: return false to lose the event, or another event to send in its place. */
type Meddle = (e: LineEvent, nth: number) => boolean | LineEvent;

/** A relay on this computer: passes each event to whoever asked for its address, and remembers what it saw. */
export async function relay(meddle: Meddle = () => true) {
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
