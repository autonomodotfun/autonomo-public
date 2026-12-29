// Which paid addresses only test a payment or charge a fee. Real texts and addresses, from the directory on Dec 29, 2026.
// Run: npx tsx --test src/lib/directory/lead-line.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { isTestLine } from "@/lib/directory/lead-line";

test("tests of a payment and fees never speak for an API", () => {
  for (const [url, text] of [
    ["https://www.api-xpay.com/x402/ping", "Health check ping"],
    ["https://tariffmonkee.com/paid/ping", "Health and payment-path check. Returns server time and confirms the x402 payment settled."],
    ["https://api.402rates.com/v1/ping", "Paid GET /v1/ping with no query parameters or request body."],
    ["https://mimirapi.com/v1/ping", "Paid liveness probe for the MimirAPI counter."],
    ["https://x402.clashofcoins.com/x402/cheap-health", "Low-cost gateway health probe for real x402 settlement checks"],
    ["https://keyring-agent.blockchhub.link/api/send-native", "Pay the send-native execution fee (native coin transfer)"],
    ["https://theartillerist.com/api/v1/x402-trial", "Verify an agent wallet can complete an x402 v2 Base-USDC payment before purchasing company intelligence."],
    ["https://www.api-xpay.com/x402/payment", "Payment receipt with transaction details"],
    ["https://www.api-xpay.com/x402/time", "Current server time in UTC"],
    ["https://example.net/v1/sample", "Cheapest way to test this API and your x402 wallet."],
    ["https://laso.finance/auth", "Get a Firebase ID token for authenticating with the callable APIs"],
    ["https://stablestudio.dev/upload", "Get a client token for direct upload to Vercel Blob"],
    ["https://example.net/old", "Deprecated Bazaar listing. Use POST /api/v1/chat/completions/{model}."],
    ["https://example.net/anything", "Health check ping"],
    ["https://example.net/healthz?full=1", ""],
  ]) assert.equal(isTestLine(url, text), true, `${url} ${text}`);
});

test("services about health, pings or fees keep their place", () => {
  for (const [url, text] of [
    ["https://agent.pocket.network/v1/tool", "Dependency health across PyPI, npm, Go, Cargo, Maven, Composer, and NuGet"],
    ["https://autonomo.fun/x/endpoint-health", "Endpoint health: is an x402 API up and payable right now?"],
    ["https://example.net/mental-health", "Health news from public sources"],
    ["https://example.net/shipping", "Shipping rates for a parcel"],
    ["https://x402.clashofcoins.com/shop/x402/buy", "Agentic checkout for Clash of Coins"],
    ["https://example.net/fees", "Current gas fee on Base"],
    ["https://example.net/prices", "Get a token price for any chain"],
    ["https://example.net/time", "Current time in any city"],
    ["https://blockrun.ai/api/v1/chat/completions", "AI chat completions API - pay per request with USDC on Base"],
  ]) assert.equal(isTestLine(url, text), false, `${url} ${text}`);
});
