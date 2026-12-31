// What the page makes of the site's answer about the holder price. No network.
// Run: npx tsx --conditions=react-server --import ./scripts/test-setup.mjs --test src/lib/private/holder-ask.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { askHolder } from "@/lib/private/holder-ask";

const WALLET = "0x000000000000000000000000000000000000dEaD";
const YES = { known: true, holder: true, until: "1900003600", signature: "0x12" };
/** A site that gives these answers in turn; an Error is a call that failed. */
function site(...answers: (object | number | Error)[]) {
  let asked = 0;
  const send = (async (url: string, o: RequestInit) => {
    assert.equal(url, "/api/private/holder");
    assert.deepEqual(JSON.parse(String(o.body)), { wallet: WALLET });
    const a = answers[asked++];
    if (a instanceof Error) throw a;
    return typeof a === "number" ? new Response("no", { status: a }) : Response.json(a);
  }) as typeof fetch;
  return { ask: () => askHolder(WALLET, send, 0), asked: () => asked };
}

test("a holder gets the signature, on one question", async () => {
  const s = site(YES);
  assert.deepEqual(await s.ask(), { is: "holder", until: 1_900_003_600n, signature: "0x12" });
  assert.equal(s.asked(), 1);
});

test("a clear no is a no, on one question", async () => {
  const s = site({ known: true, holder: false });
  assert.deepEqual(await s.ask(), { is: "not-holder" });
  assert.equal(s.asked(), 1);
});

test("couldn't tell, then an answer: the second one counts", async () => {
  assert.equal((await site({ known: false, holder: false }, YES).ask()).is, "holder");
  assert.equal((await site(new Error("offline"), YES).ask()).is, "holder");
  assert.equal((await site(500, { known: true, holder: false }).ask()).is, "not-holder");
});

test("couldn't tell twice is never a no", async () => {
  const unknown = { known: false, holder: false };
  for (const a of [unknown, 500, 404, new Error("offline"), {}, { known: true }, { known: true, holder: true }]) {
    const s = site(a, a);
    assert.deepEqual(await s.ask(), { is: "unknown" }, JSON.stringify(a));
    assert.equal(s.asked(), 2);
  }
});
