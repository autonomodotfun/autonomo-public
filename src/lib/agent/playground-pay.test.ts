// The Agent Playground's wallet pays only $AUTONOMO, whatever else a price list offers, and stops at its limits. No
// network, no real wallet: the key is made here and a payment is only signed, never sent.
// Run: npx tsx --conditions=react-server --test src/lib/agent/playground-pay.test.ts

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import type { PaymentRequired } from "@x402/core/types";
import { toClientEvmSigner } from "@x402/evm";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { migrate } from "drizzle-orm/pglite/migrator";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { getDb, schema } from "@/db";
import { payAndCall, payingClient, paymentLimit } from "@/lib/agent/playground-pay";
import { TOKEN } from "@/lib/constants";
import { OFFICIAL_OWNER } from "@/lib/directory/track-record";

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

test("another team's API can never be paid more than 3,000, even when the caller says it may be costly", () => {
  const whole = (limit: bigint) => Number(limit / 10n ** 18n);
  assert.equal(whole(paymentLimit({ outside: false, costly: false })), 5_000);
  assert.equal(whole(paymentLimit({ outside: false, costly: true })), 15_000);
  assert.equal(whole(paymentLimit({ outside: true, costly: false })), 3_000);
  assert.equal(whole(paymentLimit({ outside: true, costly: true })), 3_000);
});

// ---------- the limits, against a database of their own ----------
// Every payment here is one a limit refuses, or one stopped at the balance: the node is a stand-in on this computer that
// says every balance is 0.

const payerKey = generatePrivateKey();
const payer = privateKeyToAccount(payerKey);
const env = { ...process.env };
before(async () => {
  const migrations = resolve("drizzle");
  process.chdir(mkdtempSync(join(tmpdir(), "playground-pay-test-")));
  await migrate((await getDb()) as never, { migrationsFolder: migrations });
});
const node = createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => res.setHeader("content-type", "application/json").end(JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(body).id, result: `0x${"0".repeat(64)}` })));
});
before(() => new Promise<void>((done) => void node.listen(0, "127.0.0.1", done)));
after(() => {
  process.env = { ...env };
  node.closeAllConnections();
  node.close();
});

async function spentBefore(spent: { official?: number; outside?: number }) {
  const db = await getDb();
  await db.delete(schema.gateways);
  const add = async (slug: string, owner: string, amount = 0) => {
    const [g] = await db.insert(schema.gateways).values({ slug, owner, name: slug, upstreamUrl: "https://example.com", priceUsd: "0.01" }).returning({ id: schema.gateways.id });
    const call = { gatewayId: g.id, method: "GET", path: "/", status: 200, latencyMs: 1, asset: TOKEN.address, amount: String(BigInt(amount) * 10n ** 18n), payer: payer.address.toLowerCase(), settled: true };
    // One counts. The others are another wallet's, one that never settled, and one from two days ago.
    await db.insert(schema.gatewayCalls).values([
      call,
      { ...call, amount: String(10n ** 24n), payer: OFFICIAL_OWNER },
      { ...call, amount: String(10n ** 24n), settled: false },
      { ...call, amount: String(10n ** 24n), createdAt: new Date(Date.now() - 48 * 3_600_000) },
    ]);
  };
  await add("official", OFFICIAL_OWNER, spent.official);
  await add("outside", "0x1111111111111111111111111111111111111111", spent.outside);
}

test("payments stop at each limit: per payment, per day, and per day for other teams' APIs", async () => {
  Object.assign(process.env, { PLAYGROUND_AGENT_PRIVATE_KEY: payerKey, NEXT_PUBLIC_SITE_URL: "https://autonomo.fun", ROBINHOOD_RPC_URL: `http://127.0.0.1:${(node.address() as AddressInfo).port}` });
  delete process.env.PLAYGROUND_DAILY_AUTONOMO;

  /** Why a payment was refused, or "allowed" when it got past every limit to reading the wallet's balance. */
  const pay = async (slug: string, amount: number, costly = false) => {
    const paid = await payAndCall(`https://autonomo.fun/x/${slug}/a`, String(amount), { costly });
    assert.ok(!paid.ok, "nothing is ever paid here");
    return /out of \$AUTONOMO/.test(paid.error) ? "allowed" : paid.error;
  };

  await spentBefore({});
  assert.equal(await pay("official", 1_430), "allowed");
  assert.equal(await pay("outside", 715), "allowed");
  assert.match(await pay("official", 7_148), /above the agent's limit/);
  assert.equal(await pay("official", 7_148, true), "allowed");
  assert.match(await pay("outside", 3_001), /above the agent's limit/);
  assert.match(await pay("outside", 7_148, true), /above the agent's limit/);
  // An API that isn't in the directory gets the lower limits.
  assert.match(await pay("unknown", 3_001), /above the agent's limit/);

  // What went to other teams' APIs is counted apart: official ones still work after it's used up.
  await spentBefore({ outside: 7_950 });
  assert.match(await pay("outside", 71), /other teams' APIs/);
  assert.equal(await pay("official", 214), "allowed");

  await spentBefore({ official: 25_000, outside: 4_000 });
  assert.equal(await pay("outside", 715), "allowed");
  assert.match(await pay("official", 1_430), /today's budget/);
});
