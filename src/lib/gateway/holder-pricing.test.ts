// Offline tests for which price a gateway call gets: the list price or the holder price. The holding is stood in for,
// so nothing reads the chain and nothing is paid.
// Run: npx tsx --conditions=react-server --test src/lib/gateway/holder-pricing.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { generatePrivateKey } from "viem/accounts";
import type { Gateway } from "@/db/schema";
import type { HolderStatus } from "@/lib/payments/holder-price";

process.env.FACILITATOR_PRIVATE_KEY = generatePrivateKey();
process.env.CDP_API_KEY_ID = "test-key";
process.env.CDP_API_KEY_SECRET = "test-secret";
delete process.env.HOLDER_PRICE_USD;

const { OFFICIAL_OWNER } = await import("@/lib/directory/track-record");
const { gatewayOffers } = await import("@/lib/gateway/gateway");
const { holderPricingFor, paysHolderAmount } = await import("@/lib/gateway/holder-pricing");

const SAFE = "0x92a99FBD386F87277b6009BFF4C56728Ec5f7354";
const HOLDER = "0x1111111111111111111111111111111111111111";
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const TOKEN = "0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

const official = { owner: OFFICIAL_OWNER, priceUsd: "0.020000", acceptUsdg: true, autonomoAmount: "118", acceptBase: true } as unknown as Gateway;
const creator = { ...official, owner: "0x2222222222222222222222222222222222222222", acceptBase: false } as unknown as Gateway;

const status = (qualifies: boolean, plainWallet = true): HolderStatus => ({
  wallet: HOLDER, day: "2026-12-04", validOn: "2026-12-05", averageTokens: qualifies ? 150_000 : 10_000, averageUsd: qualifies ? 20.4 : 1.36,
  minUsd: 20, minTokens: 147_059, tokenUsd: 0.000136, qualifies, via: qualifies ? "autonomo" : null, partners: [], plainWallet,
});
const asked: string[] = [];
const holding = (s: HolderStatus | null) => async (wallet: string) => (asked.push(wallet), s);

const hinted = (wallet = HOLDER) => new Headers({ "x-autonomo-payer": wallet });
const paid = (from: string, accepted: Record<string, string>, permit2 = false) =>
  new Headers({
    "payment-signature": Buffer.from(
      JSON.stringify({ x402Version: 2, accepted, payload: permit2 ? { permit2Authorization: { from } } : { authorization: { from } } }),
    ).toString("base64"),
  });
const usdg = (amount: string) => ({ scheme: "exact", network: "eip155:4663", asset: USDG, amount, payTo: SAFE });

test("a holder is offered half of every option, Base included for a plain wallet", () => {
  const list = gatewayOffers(official, SAFE);
  const half = gatewayOffers(official, SAFE, { robinhood: true, base: true });
  assert.deepEqual(list.map((o) => o.atomic), ["20000", "118000000000000000000", "20000"]);
  assert.deepEqual(half.map((o) => o.atomic), ["10000", "59000000000000000000", "10000"]);
  assert.equal(half[0].kind === "usdg" && half[0].priceUsd, "0.01");
  assert.equal(half[1].kind === "autonomo" && half[1].amount, "59");
  const noBase = gatewayOffers(official, SAFE, { robinhood: true, base: false });
  assert.deepEqual(noBase.map((o) => o.atomic), ["10000", "59000000000000000000", "20000"], "a contract wallet pays the list price on Base");
});

test("creator APIs never get the holder price", async () => {
  assert.deepEqual(
    gatewayOffers(creator, null, { robinhood: true, base: true }).map((o) => o.atomic),
    gatewayOffers(creator, null).map((o) => o.atomic),
  );
  asked.length = 0;
  assert.deepEqual(await holderPricingFor(hinted(), creator, null, holding(status(true))), { pricing: null, asked: false });
  assert.equal(asked.length, 0, "the holding isn't even read");
});

test("the unpaid request names a wallet that qualifies: the 402 is at half", async () => {
  assert.deepEqual(await holderPricingFor(hinted(), official, SAFE, holding(status(true))), { pricing: { robinhood: true, base: true }, asked: true });
  assert.deepEqual(await holderPricingFor(hinted(), official, SAFE, holding(status(true, false))), { pricing: { robinhood: true, base: false }, asked: true });
});

test("a wallet with the Partner Pass only (PAPA, not the Autonomo-token) gets the same half price", async () => {
  const papaOnly: HolderStatus = {
    ...status(false),
    qualifies: true,
    via: "PAPA",
    partners: [{ symbol: "PAPA", partner: "Paparazzi", averageTokens: 1_200_000, minTokens: 1_000_000, qualifies: true }],
  };
  assert.deepEqual(await holderPricingFor(hinted(), official, SAFE, holding(papaOnly)), { pricing: { robinhood: true, base: true }, asked: true });
  assert.deepEqual(await holderPricingFor(hinted(), creator, null, holding(papaOnly)), { pricing: null, asked: false }, "official APIs only");
});

test("a wallet that doesn't qualify, or can't be read, sees the list price", async () => {
  assert.deepEqual(await holderPricingFor(hinted(), official, SAFE, holding(status(false))), { pricing: null, asked: true });
  assert.deepEqual(await holderPricingFor(hinted(), official, SAFE, holding(null)), { pricing: null, asked: true });
  assert.deepEqual(await holderPricingFor(new Headers(), official, SAFE, holding(status(true))), { pricing: null, asked: false }, "no wallet named");
  assert.deepEqual(await holderPricingFor(hinted("not-a-wallet"), official, SAFE, holding(status(true))), { pricing: null, asked: false });
});

test("a half-price payment is checked against the wallet that signed it, never the header", async () => {
  asked.length = 0;
  const signer = "0x3333333333333333333333333333333333333333";
  const headers = paid(signer, usdg("10000"));
  headers.set("x-autonomo-payer", HOLDER);
  await holderPricingFor(headers, official, SAFE, holding(status(true)));
  assert.deepEqual(asked, [signer]);
  const tokenPay = { scheme: "exact", network: "eip155:4663", asset: TOKEN, amount: "59000000000000000000", payTo: SAFE };
  asked.length = 0;
  assert.deepEqual(await holderPricingFor(paid(HOLDER, tokenPay, true), official, SAFE, holding(status(true))), { pricing: { robinhood: true, base: true }, asked: true });
  assert.deepEqual(asked, [HOLDER], "the Permit2 signer, for a payment in the token");
});

test("a non-holder paying half gets the list price, so its payment matches nothing and is refused", async () => {
  assert.deepEqual(await holderPricingFor(paid(HOLDER, usdg("10000")), official, SAFE, holding(status(false))), { pricing: null, asked: true });
});

test("a payment at the list price goes through without reading the holding", async () => {
  asked.length = 0;
  assert.deepEqual(await holderPricingFor(paid(HOLDER, usdg("20000")), official, SAFE, holding(status(true))), { pricing: null, asked: false });
  assert.equal(asked.length, 0);
});

test("only the halved amounts count as a holder payment", () => {
  const pay = (accepted: Record<string, string>) => ({ x402Version: 2, accepted, payload: {} });
  assert.equal(paysHolderAmount(official, SAFE, pay(usdg("10000"))), true);
  assert.equal(paysHolderAmount(official, SAFE, pay(usdg("20000"))), false, "the list price");
  assert.equal(paysHolderAmount(official, SAFE, pay(usdg("9999"))), false, "less than half");
  assert.equal(paysHolderAmount(official, SAFE, pay({ scheme: "exact", network: "eip155:8453", asset: USDC, amount: "10000", payTo: SAFE })), true, "USDC on Base");
  assert.equal(paysHolderAmount(official, SAFE, pay({ scheme: "exact", network: "eip155:8453", asset: USDG, amount: "10000", payTo: SAFE })), false, "wrong asset for the chain");
  assert.equal(paysHolderAmount(official, SAFE, { x402Version: 1, payload: {} }), false, "an x402 v1 payment names no amount");
});

test("the Agent Arena's calls keep their price: it already is the holder price", async () => {
  for (const slug of ["arena-pack", "arena-trade"]) {
    const arena = { ...official, slug } as unknown as Gateway;
    asked.length = 0;
    assert.deepEqual(await holderPricingFor(hinted(), arena, SAFE, holding(status(true))), { pricing: null, asked: false });
    assert.deepEqual(asked, [], "no holding is looked up");
    assert.deepEqual(gatewayOffers(arena, SAFE, { robinhood: true, base: true }).map((o) => o.atomic), gatewayOffers(arena, SAFE).map((o) => o.atomic));
  }
});

test("HOLDER_PRICE_USD=0 switches it off", async () => {
  process.env.HOLDER_PRICE_USD = "0";
  try {
    assert.deepEqual(await holderPricingFor(hinted(), official, SAFE, holding(status(true))), { pricing: null, asked: false });
    assert.deepEqual(gatewayOffers(official, SAFE, { robinhood: true, base: true }).map((o) => o.atomic), ["20000", "118000000000000000000", "20000"]);
  } finally {
    delete process.env.HOLDER_PRICE_USD;
  }
});
