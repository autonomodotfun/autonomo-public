// One payment pays for one call (one-call.ts).
// Run: npx tsx --conditions=react-server --test src/lib/payments/one-call.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { paymentKey, paymentTaken, takePayment } from "./one-call";

const from = "0xAbC0000000000000000000000000000000000001";
const header = (payload: unknown) => Buffer.from(JSON.stringify({ x402Version: 2, payload })).toString("base64");
const usdg = (nonce: string, who = from) => header({ signature: "0x1", authorization: { from: who, nonce } });
const headers = (value: string, name = "payment-signature") => new Headers({ [name]: value });

test("a second call with the same payment is turned away until the first is over", () => {
  const release = takePayment(headers(usdg("0x07")));
  assert.ok(release);
  assert.equal(takePayment(headers(usdg("0x07"))), null);
  assert.equal(takePayment(headers(usdg("0x0007", from.toLowerCase()))), null, "however it is written");
  assert.equal(takePayment(headers(usdg("0x07"), "x-payment")), null, "in either header");
  takePayment(headers(usdg("0x08")))!();
  release();
  const again = takePayment(headers(usdg("0x07")));
  assert.ok(again, "a call the API failed can be sent again with its payment");
  again();
});

test("calls that carry no payment never wait for each other", () => {
  for (const h of [new Headers(), headers("not base64 json"), headers(header(null)), headers(usdg("seven")), headers(usdg(""))]) {
    assert.ok(takePayment(h));
    assert.ok(takePayment(h));
  }
});

test("a Permit2 payment has a number too", () => {
  assert.equal(paymentKey(header({ permit2Authorization: { from, nonce: "12" } })), `${from.toLowerCase()}:12`);
});

test("the answer says what to do", async () => {
  const res = paymentTaken();
  assert.deepEqual([res.status, res.headers.get("retry-after"), (await res.json()).error], [409, "5", "payment_in_use"]);
});
