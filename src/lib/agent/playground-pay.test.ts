// The Agent Playground's wallet pays only $AUTONOMO, whatever else a price list offers. No network, no real wallet:
// the key is made here and a payment is only signed, never sent.
// Run: npx tsx --conditions=react-server --test src/lib/agent/playground-pay.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import type { PaymentRequired } from "@x402/core/types";
import { toClientEvmSigner } from "@x402/evm";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { payingClient } from "@/lib/agent/playground-pay";
import { TOKEN } from "@/lib/constants";

const PAY_TO = "0xc5675fD446E280BD0e5bC51C9D33B6CA66e0789E";
const USDG = { scheme: "exact", network: TOKEN.network, amount: "5000", asset: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", payTo: PAY_TO, maxTimeoutSeconds: 300, extra: { name: "Global Dollar", version: "1" } };
const AUTONOMO = { scheme: "exact", network: TOKEN.network, amount: (15n * 10n ** 18n).toString(), asset: TOKEN.address, payTo: PAY_TO, maxTimeoutSeconds: 300, extra: { assetTransferMethod: "permit2" } };
const USDC_BASE = { scheme: "exact", network: "eip155:8453", amount: "5000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: PAY_TO, maxTimeoutSeconds: 300, extra: { name: "USD Coin", version: "2" } };
type Offer = typeof USDG | typeof AUTONOMO | typeof USDC_BASE;

const account = privateKeyToAccount(generatePrivateKey());
const client = (limit: bigint) => payingClient(new ExactEvmScheme(toClientEvmSigner(account)), limit);
const list = (accepts: Offer[]) => ({ x402Version: 2, resource: { url: "https://autonomo.fun/x/gas-now/gas", description: "", mimeType: "application/json" }, accepts }) as PaymentRequired;
const pay = (limit: bigint, accepts: Offer[]) => client(limit).createPaymentPayload(list(accepts));

test("the Playground's wallet signs the $AUTONOMO price, wherever it stands in the list", async () => {
  const limit = BigInt(AUTONOMO.amount);
  for (const accepts of [[USDG, AUTONOMO, USDC_BASE], [AUTONOMO, USDG], [AUTONOMO]]) {
    const paid = await pay(limit, accepts);
    assert.equal(paid.accepted.asset, TOKEN.address);
    assert.equal(paid.accepted.amount, AUTONOMO.amount);
  }
});

// The x402 client pays USDG on Robinhood Chain without being told to (it is on the client's own list since
// @x402/evm 2.31.0), so "only $AUTONOMO" has to be said here and not left to that list.
test("it signs nothing when there is no $AUTONOMO price it may pay: never USDG or USDC instead", async () => {
  const limit = BigInt(AUTONOMO.amount);
  await assert.rejects(pay(limit, [USDG]), /nothing was paid/, "a USDG-only price list");
  await assert.rejects(pay(limit, [USDG, USDC_BASE]), /nothing was paid/, "USDG and USDC on Base");
  await assert.rejects(pay(limit - 1n, [USDG, AUTONOMO]), /nothing was paid/, "the $AUTONOMO price is over the limit, and USDG is offered");
  await assert.rejects(pay(limit - 1n, [AUTONOMO]), /maxAmountPerPayment/, "the $AUTONOMO price alone, over the limit");
  await assert.rejects(pay(limit, [USDC_BASE]), "a Base-only price list");
});
