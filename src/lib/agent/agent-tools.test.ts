// Offline tests for the Ask agent's tools and the Telegram bot's routing: no network, no payments.
// Run: npx tsx --conditions=react-server --test src/lib/agent/agent-tools.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { chartForModel, gpuSizeForModel, newsForModel, shorten, swapForModel } from "@/lib/agent/agent-answers";
import { AGENT_SLUGS, AGENT_TOOLS, ToolInputError, toolDefinitions, UNTRUSTED_TEXT_TOOLS } from "@/lib/agent/agent-tools";
import { answerFrom, exampleQuestion, gatewayPath, intentKeywords } from "@/lib/agent/playground";
import EXAMPLES from "@/lib/gateway/bazaar-examples.json";

const TOKEN = "0x41b57f6273b5a78cf9125ce6800f415738e0bba0";
const wallet = (i: number) => `0x${i.toString(16).padStart(40, "0")}`;

/** A Holders & Bundles answer as big as the API makes them: 30 holders, many groups, 40 snipers. */
function bigHoldersAnswer() {
  return {
    token: { address: TOKEN, name: "Test", symbol: "TEST", holders: 2400 },
    creator: wallet(999),
    flags: [
      { severity: "warn", text: "12 wallets bought 31.0% of the supply in the first 15 seconds and still hold 18.2%" },
      { severity: "warn", text: "3 groups of top holders share a first funder and hold 22.4% together: probably the same person, not proven" },
    ],
    summary: { poolLaunchBurnPercent: 41.2, unknownContractsPercent: 3, largestWalletPercent: 6.1, top10WalletsPercent: 33.4, snipersBoughtPercent: 31, snipersStillHoldPercent: 18.2, linkedGroupsPercent: 22.4 },
    topHolders: Array.from({ length: 30 }, (_, i) => ({ address: wallet(i + 1), percent: 6 - i * 0.1, kind: "wallet", firstFunder: wallet(500 + (i % 4)), label: null })),
    linkedGroups: Array.from({ length: 9 }, (_, i) => ({ funder: wallet(500 + i), wallets: [wallet(i + 1), wallet(i + 2), wallet(i + 3)], percent: 4.2 })),
    servicesIgnored: [],
    snipers: {
      windowSeconds: 15,
      count: 40,
      boughtPercent: 31,
      stillHoldPercent: 18.2,
      windowFullyRead: true,
      buyers: Array.from({ length: 40 }, (_, i) => ({ address: wallet(700 + i), tx: `0x${"ab".repeat(32)}`, secondsAfterLaunch: i % 15, boughtPercent: 0.8, stillHoldsPercent: 0.4, otherLaunchesSniped: [wallet(800 + i)] })),
    },
    sameBlockBuyers: Array.from({ length: 8 }, (_, i) => ({ block: 1000 + i, wallets: [wallet(700 + i), wallet(701 + i), wallet(702 + i)] })),
    repeatSnipersChecked: true,
    explorer: `https://robinhoodchain.blockscout.com/token/${TOKEN}`,
    note: "Read from public on-chain data. Not financial advice.",
  };
}

test("a full Holders & Bundles answer is shortened to fit, keeping the flags, the summary and the largest holders", () => {
  const full = bigHoldersAnswer();
  assert.ok(JSON.stringify(full).length > 8_000, "the sample is big enough to have been cut before");
  const short = AGENT_TOOLS.holders_bundles.forModel!(full, {}) as ReturnType<typeof bigHoldersAnswer> & Record<string, unknown>;
  assert.ok(JSON.stringify(short).length < 8_000, `fits under the cut: ${JSON.stringify(short).length} characters`);
  assert.deepEqual(short.flags, full.flags);
  assert.deepEqual(short.summary, full.summary);
  assert.equal(short.topHolders.length, 10);
  assert.equal(short.topHolders[0].address, full.topHolders[0].address);
  assert.equal(short.topHoldersNotShown, 20);
  assert.equal(short.linkedGroupsNotShown, 4);
  assert.equal((short.snipers as unknown as { buyersNotShown: number }).buyersNotShown, 35);
  assert.equal(short.snipers.count, 40, "the totals stay whole");
  assert.equal(short.sameBlockBuyersNotShown, 5);
});

test("anything that isn't a Holders & Bundles answer passes through the trim unchanged", () => {
  const error = { error: "not_found", message: "No token found at this address on Robinhood Chain." };
  assert.equal(AGENT_TOOLS.holders_bundles.forModel!(error, {}), error);
  assert.equal(AGENT_TOOLS.holders_bundles.forModel!("text", {}), "text");
});

test("a page's long lists are cut for the model, with a count of what was left out, and its text is whole", () => {
  const page = {
    url: "https://demo.xyz/", title: "Demo", text: "word ".repeat(500).trim(), words: 500,
    headings: Array.from({ length: 40 }, (_, i) => ({ level: 2, text: `Heading ${i}` })),
    links: { count: 80, outside: 3, accounts: { x: ["https://x.com/demo"] }, emails: [], list: Array.from({ length: 80 }, (_, i) => ({ url: `https://demo.xyz/p${i}`, kind: "site" })) },
    addresses: { count: 30, list: Array.from({ length: 30 }, (_, i) => ({ address: `0x${String(i).padStart(40, "0")}`, in: ["link"] })) },
    flags: [{ code: "several_addresses", severity: "info", text: "…" }],
  };
  const short = AGENT_TOOLS.page_reader.forModel!(page, {}) as typeof page & { links: { listNotShown: number }; addresses: { listNotShown: number } };
  assert.equal(short.text, page.text);
  assert.equal(short.links.list.length, 20);
  assert.equal(short.links.listNotShown, 60);
  assert.deepEqual(short.links.accounts, page.links.accounts, "the accounts are kept whole");
  assert.equal(short.links.count, 80);
  assert.equal(short.addresses.list.length, 10);
  assert.equal(short.addresses.listNotShown, 20);
  assert.equal(short.headings.length, 15);
  assert.deepEqual(short.flags, page.flags);
  const error = { error: "page_error", message: "The page answered 404." };
  assert.equal(AGENT_TOOLS.page_reader.forModel!(error, {}), error);
  // An answer from before these lists existed passes through with empty ones.
  const old = AGENT_TOOLS.page_reader.forModel!({ url: "https://a.b/", text: "hello" }, {}) as { links: { list: unknown[] } };
  assert.deepEqual(old.links.list, []);
});

// The gateways listed with a $AUTONOMO price on Dec 24, 2026.
const LISTED = [
  "new-launches", "token-lookup", "token-risk", "holders-bundles", "buyers-sellers", "token-report", "insider-check", "safe-swap", "pool-depth", "token-chart",
  "stock-token-gap", "stock-company", "address-profile", "wallet-check", "wallet-portfolio", "trader-profile", "dev-wallet", "tx-preview", "tx-explainer",
  "payment-check", "gas-now", "endpoint-health", "website-check", "page-reader", "tokyo-futuro-job-finder", "stoa-safety", "stoa-quote", "paparazzi", "latens-size", "kestrel",
];

test("the agent has a tool for all 30 listed APIs, and the model is only offered the ones that are live", () => {
  assert.equal(LISTED.length, 30);
  assert.deepEqual(LISTED.filter((slug) => !AGENT_SLUGS.has(slug)), []);
  assert.equal(toolDefinitions(new Set(LISTED)).length, 30);
  assert.deepEqual(toolDefinitions(new Set(["kestrel", "gas-now"])).map((t) => t.name), ["gas_now", "kestrel"]);
  for (const name of Object.keys(AGENT_TOOLS)) assert.match(name, /^[a-z_]{1,64}$/);
});

const A = "0x92a99FBD386F87277b6009BFF4C56728Ec5f7354";
const B = "0x68aa21699247a5f0b90661c50004e426507fe9f8";
const a = A.toLowerCase();
const USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";
const AUTONOMO = "0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96";

/** The path a tool builds, after checking the input the way the agent does. */
async function pathOf(tool: string, input: Record<string, unknown>) {
  const parsed = AGENT_TOOLS[tool].input.safeParse(input);
  assert.ok(parsed.success, `${tool} takes ${JSON.stringify(input)}: ${parsed.success ? "" : parsed.error.message}`);
  return AGENT_TOOLS[tool].path(parsed.data);
}

test("each new tool builds the address its API documents", async () => {
  const cases: [string, Record<string, unknown>, string][] = [
    ["token_report", { address: A }, `/report/${a}`],
    ["insider_check", { address: A }, `/insider/${a}`],
    ["insider_check", { address: A, twins: true }, `/insider/${a}?depth=full`],
    ["buyers_sellers", { address: A }, `/buyers/${a}`],
    ["buyers_sellers", { address: A, window: "7d" }, `/buyers/${a}?window=7d`],
    ["pool_depth", { address: A }, `/depth/${a}`],
    ["pool_depth", { address: A, sizes: [100, 2500] }, `/depth/${a}?sizes=100,2500`],
    ["token_chart", { address: A }, `/chart/${a}?interval=1h&limit=48`],
    ["token_chart", { address: A, interval: "4h", limit: 30, indicators: ["rsi", "ema20"] }, `/chart/${a}?interval=4h&limit=30&indicators=rsi,ema20`],
    ["stoa_safety", { address: A }, `/${a}`],
    ["stoa_quote", { token_in: "ETH", token_out: AUTONOMO, amount: "0.5" }, `/quote?chain=robinhood&sellToken=native&buyToken=${AUTONOMO}&amount=500000000000000000`],
    ["safe_swap", { token_in: USDG, token_out: AUTONOMO, amount: "10", wallet: A }, `/swap/quote?token_in=${USDG}&token_out=${AUTONOMO}&amount_in=10000000&taker=${a}`],
    ["stock_token_gap", { stock: "aapl" }, "/gap?symbol=AAPL"],
    ["stock_token_gap", { stock: A }, `/gap/${a}`],
    ["stock_company", { stock: "TSLA" }, "/company?symbol=TSLA"],
    ["address_profile", { address: A, chain: "base" }, `/address/${a}?chain=base`],
    ["address_profile", { address: A }, `/address/${a}`],
    ["wallet_check", { address: A }, `/wallet-check/${a}`],
    ["key_exposure", { address: A }, `/exposure/${a}`],
    ["trader_profile", { address: A }, `/trader/${a}`],
    ["sell_check", { token: AUTONOMO, wallet: A }, `/sell-check/${AUTONOMO}?wallet=${a}`],
    ["sell_check", { token: AUTONOMO, wallet: A, pct: 25 }, `/sell-check/${AUTONOMO}?wallet=${a}&pct=25`],
    ["sell_check", { token: AUTONOMO, wallet: A, amount: "1500" }, `/sell-check/${AUTONOMO}?wallet=${a}&amount=1500`],
    ["trade_check", { side: "buy", token: AUTONOMO, wallet: A, usd: 19.99, pay: "usdg" }, `/trade/buy/${AUTONOMO}?wallet=${a}&usd=19.99&pay=usdg`],
    ["trade_check", { side: "sell", token: AUTONOMO, wallet: A, pct: 50, receive: "eth" }, `/trade/sell/${AUTONOMO}?wallet=${a}&pct=50&receive=eth`],
    ["token_compare", { tokens: [AUTONOMO, A], usd: 250 }, `/compare?tokens=${AUTONOMO},${a}&usd=250`],
    ["kestrel", { address: A }, `/${a}`],
    ["paparazzi_news", {}, ""],
    ["paparazzi_news", { about: "stock tokens" }, "?q=stock%20tokens"],
    ["gpu_sizer", { model: "llama-3.3-70b" }, "?model=llama-3.3-70b&quant=q4_k_m&mode=inference&ctx=32768&hours=4"],
  ];
  for (const [tool, input, path] of cases) assert.equal(await pathOf(tool, input), path, tool);
});

test("inputs that could reach another address, spend on a wrong amount or carry a written transaction are refused", async () => {
  const refused: [string, Record<string, unknown>][] = [
    ["kestrel", { address: `${A}/../../pay` }],
    ["token_report", { address: A, chain: "base" }],
    ["pool_depth", { address: A, sizes: [1] }],
    ["token_chart", { address: A, indicators: ["ema1"] }],
    ["token_chart", { address: A, indicators: ["rsi&limit=500"] }],
    ["stock_company", { stock: "AAPL&x=1" }],
    ["stoa_quote", { token_in: "ETH", token_out: A, amount: "0" }],
    ["stoa_quote", { token_in: "ETH", token_out: A, amount: "-1" }],
    ["safe_swap", { token_in: "ETH", token_out: A, amount: "1" }],
    ["gpu_sizer", { model: "llama&hours=1" }],
    ["sell_check", { token: A }],
    ["sell_check", { token: A, wallet: `${B}&pct=1` }],
    ["trade_check", { side: "buy", token: A, wallet: B, usd: 50_001 }],
    ["trade_check", { side: "swap", token: A, wallet: B, usd: 5 }],
    ["token_compare", { tokens: [A] }],
    ["token_compare", { tokens: Array.from({ length: 11 }, () => A) }],
    ["tx_preview", { from: A, calls: [{ to: B, data: "0x123", value: "0" }] }],
  ];
  for (const [tool, input] of refused) assert.equal(AGENT_TOOLS[tool].input.safeParse(input).success, false, `${tool} ${JSON.stringify(input)}`);
  await assert.rejects(pathOf("stoa_quote", { token_in: "ETH", token_out: "ETH", amount: "1" }), ToolInputError);
  await assert.rejects(pathOf("safe_swap", { token_in: USDG, token_out: A, amount: "1.0000001", wallet: A }), /more decimals/);
  await assert.rejects(pathOf("trade_check", { side: "buy", token: A, wallet: B }), /needs usd/);
  await assert.rejects(pathOf("trade_check", { side: "buy", token: A, wallet: B, usd: 5, pct: 10 }), /for a sale/);
  await assert.rejects(pathOf("trade_check", { side: "sell", token: A, wallet: B, usd: 5 }), /for a buy/);
  await assert.rejects(pathOf("sell_check", { token: A, wallet: B, pct: 10, amount: "5" }), /not both/);
  await assert.rejects(pathOf("token_compare", { tokens: [A, A.toLowerCase()] }), /two different/);
});

test("Tx Preview encodes a transfer itself, or passes on the call the reader gave, never both", async () => {
  const sent = async (input: Record<string, unknown>) => JSON.parse(Buffer.from((await pathOf("tx_preview", input)).slice("/preview?request=".length), "base64url").toString());
  // The same request the question "0x… sends 0.01 USDG to 0x…" makes.
  assert.equal(await pathOf("tx_preview", { from: A, transfers: [{ token: "USDG", to: B, amount: "0.01" }] }), gatewayPath("tx-preview", exampleQuestion("tx-preview", "")));
  assert.deepEqual(await sent({ from: A, transfers: [{ token: "ETH", to: B, amount: "0.5" }] }), { chain: "robinhood", from: a, calls: [{ to: B, data: "0x", value: "500000000000000000" }] });
  const usdc = await sent({ from: A, chain: "base", transfers: [{ token: "USDC", to: B, amount: "2.5" }] });
  assert.equal(usdc.chain, "base");
  assert.equal(usdc.calls[0].to, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
  assert.ok(usdc.calls[0].data.endsWith((2_500_000).toString(16)));
  const own = [{ to: B, data: "0x12345678", value: "7" }];
  assert.deepEqual((await sent({ from: A, calls: own })).calls, own);
  await assert.rejects(pathOf("tx_preview", { from: A }), /one of the two/);
  await assert.rejects(pathOf("tx_preview", { from: A, calls: own, transfers: [{ token: "ETH", to: B, amount: "1" }] }), /one of the two/);
  await assert.rejects(pathOf("tx_preview", { from: A, transfers: [{ token: "USDC", to: B, amount: "1" }] }), /USDC is on Base/);
  await assert.rejects(pathOf("tx_preview", { from: A, chain: "base", transfers: [{ token: "USDG", to: B, amount: "1" }] }), /On Base only/);
});

/** An example answer with each of its lists grown to `n` rows, as a busy token or wallet would give. */
function grown(v: unknown, n: number): unknown {
  if (Array.isArray(v)) return v.length && typeof v[0] === "object" ? Array.from({ length: n }, (_, i) => grown(v[i % v.length], 3)) : v;
  return v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, grown(x, n)])) : v;
}

test("a long answer from any of the new APIs fits what the model reads, with what matters most first", async () => {
  const first: Record<string, string> = {
    new_launches: "count", token_report: "verdict", insider_check: "verdict", buyers_sellers: "symbol", pool_depth: "token", token_chart: "chain", stock_company: "company",
    address_profile: "summary", wallet_check: "summary", key_exposure: "summary", trader_profile: "wallet", tx_preview: "explanation",
  };
  for (const [tool, key] of Object.entries(first)) {
    const full = grown((EXAMPLES as Record<string, unknown>)[AGENT_TOOLS[tool].slug], 25);
    const short = await AGENT_TOOLS[tool].forModel!(full, {});
    const size = JSON.stringify(short).length;
    assert.ok(size < 8_000, `${tool}: ${size} characters of ${JSON.stringify(full).length}`);
    assert.equal(Object.keys(short as object)[0], key, tool);
    const error = { error: "not_found", message: "Nothing here." };
    assert.equal(await AGENT_TOOLS[tool].forModel!(error, {}), error, tool);
  }
  const buyers = (await AGENT_TOOLS.buyers_sellers.forModel!(grown(EXAMPLES["buyers-sellers"], 10), {})) as { top_buyers: unknown[]; top_buyersNotShown: number };
  assert.deepEqual([buyers.top_buyers.length, buyers.top_buyersNotShown], [5, 5]);
  // Cut once by its own list and again to fit: the count still says how many there were.
  const long = { notes: Array.from({ length: 40 }, (_, i) => `${i} ${"word ".repeat(60)}`), few: [1, 2] };
  const cut = shorten({ lists: { notes: 30 } })(long) as { notes: string[]; notesNotShown: number; few: number[] };
  assert.equal(cut.notes.length + cut.notesNotShown, 40);
  assert.ok(cut.notes.length < 30 && cut.notes[0].startsWith("0 "));
  assert.deepEqual(cut.few, [1, 2]);
});

test("a chart keeps its newest candles and says what happened over all of them", () => {
  const candles = Array.from({ length: 200 }, (_, i) => ({ time: `t${i}`, open: i + 1, high: i + 2, low: i === 3 ? 0.5 : i + 1, close: i + 2, volume_usd: 10, trades: 1 }));
  const short = chartForModel({ interval: "1h", candles, indicators: { rsi: candles.map((_, i) => i) } }) as {
    over_all_candles: Record<string, unknown>;
    newest_candles: unknown[][];
    indicators_newest_values: { rsi: number[] };
  };
  assert.deepEqual(short.over_all_candles, { count: 200, from: "t0", to: "t199", high: 201, low: 0.5, change_pct: 20000, volume_usd: 2000 });
  assert.equal(short.newest_candles.length, 48);
  assert.equal(short.newest_candles.at(-1)![0], "t199");
  assert.equal(short.indicators_newest_values.rsi.at(-1), 199);
});

test("a swap's amount out is given in whole tokens, never guessed when the token's decimals can't be read", async () => {
  const quote = { quote_id: "secret", verdict: "caution", flags: [], expected_out: "1500000", min_out: "1485000", next: "Build it" };
  const fields: [string, string][] = [["expected_out", "out"], ["min_out", "least"]];
  const short = (await swapForModel(fields, async () => 6)(quote, { token_out: USDG })) as Record<string, unknown>;
  assert.deepEqual([short.out, short.least, short.quote_id, short.next], ["1.5", "1.485", undefined, undefined]);
  // Stoa may nest its quote one level down.
  assert.equal(((await swapForModel([["amountOut", "out"]], async () => 18)({ quote: { amountOut: "2000000000000000000" } }, { token_out: A })) as { out: string }).out, "2");
  const unread = (await swapForModel(fields, async () => Promise.reject(new Error("rpc")))(quote, { token_out: A })) as Record<string, unknown>;
  assert.equal(unread.out, undefined);
  assert.match(String(unread.amounts_note), /smallest unit/);
});

test("the agent is told when Latens answered for another model or setting than the one asked about", () => {
  const answer = (input: object) => ({ input, vram_breakdown: { total_required_vram_gb: 62.5 }, ecosystem_token: { symbol: "$LTNS" }, matches: Array.from({ length: 20 }, () => ({ provider_display_name: "Vast.ai", hourly_compute_usd: 0.4 })) });
  const used = { presetId: "llama-3.3-70b", workload: "inference", quantization: "q4_k_m", contextTokens: 32768, durationHours: 4 };
  const right = gpuSizeForModel(answer(used), { model: "llama-3.3-70b", quant: "q4_k_m", mode: "inference" }) as Record<string, unknown> & { offers: unknown[] };
  assert.equal(right.warning, undefined);
  assert.equal(right.offers.length, 6);
  assert.equal(right.offersNotShown, 14);
  assert.ok(!JSON.stringify(right).includes("LTNS"));
  const wrong = gpuSizeForModel(answer(used), { model: "qwen3-32b", context: 8192 }) as { warning: string };
  assert.match(wrong.warning, /model qwen3-32b became llama-3\.3-70b, context length 8192 became 32768/);
});

test("news is cut to the newest stories, wherever the answer keeps them", () => {
  const stories = Array.from({ length: 30 }, (_, i) => ({ headline: `Story ${i}`, summary: "word ".repeat(300) }));
  for (const answer of [stories, { stories }, { data: stories, total: 30 }]) {
    const short = newsForModel(answer) as { stories: { headline: string; summary: string }[]; storiesNotShown: number };
    assert.deepEqual([short.stories.length, short.stories[0].headline, short.storiesNotShown], [8, "Story 0", 22]);
    assert.ok(JSON.stringify(short).length < 8_000);
  }
  assert.deepEqual(newsForModel({ error: "down" }), { error: "down" });
});

test("text from outside websites and from other teams' servers is treated as untrusted", () => {
  for (const name of ["endpoint_health", "website_check", "token_report", "stoa_safety", "stoa_quote", "kestrel", "paparazzi_news", "gpu_sizer"]) assert.ok(UNTRUSTED_TEXT_TOOLS.has(name), name);
  for (const name of UNTRUSTED_TEXT_TOOLS) assert.ok(AGENT_TOOLS[name], name);
});

test("each new API's example question routes to that API, with the path it needs", () => {
  const cases: [string, string, string][] = [
    ["dev-wallet", "dev", "/dev/0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96"],
    ["holders-bundles", "holders", "/holders/0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96"],
    ["buyers-sellers", "buyers", "/buyers/0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96"],
    ["token-report", "report", "/report/0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96"],
    ["insider-check", "insider", "/insider/0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96"],
    ["address-profile", "profile", "/address/0x92a99fbd386f87277b6009bff4c56728ec5f7354"],
    ["trader-profile", "trader", "/trader/0x992fa058ee0285461c262491626ec9f2d897436e"],
    ["stock-token-gap", "gap", "/gap?symbol=AAPL"],
    ["token-chart", "chart", "/chart/0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96?interval=1h&limit=50&indicators=rsi,ema20"],
    ["pool-depth", "depth", "/depth/0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96?sizes=100"],
    ["tx-preview", "preview", `/preview?request=${Buffer.from(JSON.stringify({ chain: "robinhood", from: "0x92a99fbd386f87277b6009bff4c56728ec5f7354", calls: [{ to: "0x5fc5360d0400a0fd4f2af552add042d716f1d168", data: "0xa9059cbb00000000000000000000000068aa21699247a5f0b90661c50004e426507fe9f80000000000000000000000000000000000000000000000000000000000002710", value: "0" }] })).toString("base64url")}`],
    ["payment-check", "payment", "/payment/0x01295eba2c428270708417f658d9a4a2f0fb08bfecd1d1229e0b0752c7bfd612"],
    ["gas-now", "gas", "/gas"],
    ["endpoint-health", "endpoint", `/endpoint?url=${encodeURIComponent("https://autonomo.fun/x/token-lookup")}`],
    ["website-check", "website", `/site?url=${encodeURIComponent("autonomo.fun")}`],
    ["token-lookup", "lookup", "/price/0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96"],
    ["wallet-check", "approvals", "/wallet-check/0x098b716b8aaf21512996dc57eb0615e2383e2f96"],
    ["key-exposure", "exposure", "/exposure/0x92a99fbd386f87277b6009bff4c56728ec5f7354"],
    ["stock-company", "company", "/company?symbol=AAPL"],
    ["macro-brief", "macro", "/macro"],
    ["sell-check", "sell", "/sell-check/0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96?wallet=0x000000000000000000000000000000000000dead&amount=10000"],
    ["trade-check", "trade", "/trade/buy/0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96?wallet=0x68aa21699247a5f0b90661c50004e426507fe9f8&usd=5"],
    ["token-compare", "compare", "/compare?tokens=0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96,0x39dbed3a2bd333467115de45665cc57f813c4571&usd=100"],
    ["public-data", "bls", "/data/bls?series=CUUR0000SA0,LNS14000000"],
  ];
  for (const [slug, keyword, path] of cases) {
    const question = exampleQuestion(slug, slug);
    assert.ok(intentKeywords(question).includes(keyword), `${slug}: "${question}" → ${intentKeywords(question).join(", ")}`);
    assert.equal(gatewayPath(slug, question), path, slug);
  }
});

test("only Insider Check's own words lead to it, and twins or full depth ask for its deeper read", () => {
  const A = "0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96";
  const path = (q: string) => gatewayPath("insider-check", q);
  assert.equal(path(`Did the launch of ${A} exempt any wallets?`), `/insider/${A}`);
  assert.equal(path(`Which wallets were exempted at the launch of ${A}?`), `/insider/${A}`);
  assert.equal(path(`Who is behind ${A}? Check for twins`), `/insider/${A}?depth=full`);
  assert.equal(path(`Is the creator of ${A} a serial launcher? Full depth please`), `/insider/${A}?depth=full`);
  assert.equal(path(`Who holds ${A}?`), null);
  for (const q of [`Who really controls ${A}?`, `Insiders in ${A}`, `Insider check on ${A}, full depth`]) {
    const words = intentKeywords(q);
    assert.ok(words.includes("insider"), `${q} → ${words.join(", ")}`);
    assert.ok(!words.includes("depth"), `${q}: not Pool Depth`);
  }
  // Its words don't take over the others: a report, the creator, the holders and the pool keep their own APIs.
  assert.ok(!intentKeywords(`Full report on ${A}, operator included`).includes("insider"));
  for (const [q, word] of [[`What did the creator of ${A} launch before?`, "dev"], [`Bundles and snipers of ${A}`, "holders"], [`Slippage on ${A}`, "depth"]]) {
    const words = intentKeywords(q);
    assert.ok(words.includes(word) && !words.includes("insider"), `${q} → ${words.join(", ")}`);
  }
});

test("who is buying or selling a token goes to Buyers & Sellers, with the window it names; other questions keep their APIs", () => {
  const A = "0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96";
  const path = (q: string) => gatewayPath("buyers-sellers", q);
  const asks: [string, string][] = [
    [`Who is buying ${A}?`, `/buyers/${A}`],
    [`Biggest sellers of ${A} in the last hour`, `/buyers/${A}?window=1h`],
    [`Are whales selling ${A} this week?`, `/buyers/${A}?window=7d`],
    [`Is smart money buying ${A}?`, `/buyers/${A}`],
    [`Which wallets are accumulating ${A} over 7 days?`, `/buyers/${A}?window=7d`],
  ];
  for (const [q, want] of asks) {
    assert.equal(path(q), want, q);
    const words = intentKeywords(q);
    assert.ok(words.includes("buyers") && !words.includes("trader"), `${q} → ${words.join(", ")}`);
  }
  const others: [string, string][] = [
    [`What has the creator of ${A} bought and sold?`, "dev"], [`Who holds ${A}? Any same-block buyers or bundles?`, "holders"], [`Is ${A} safe to buy?`, "risk"],
    [`What has wallet ${A} traded, and did it make money?`, "trader"], [`Who really controls ${A}?`, "insider"], [`How much can I buy of ${A}?`, "depth"],
  ];
  for (const [q, word] of others) {
    const words = intentKeywords(q);
    assert.ok(words.includes(word) && !words.includes("buyers"), `${q} → ${words.join(", ")}`);
  }
  assert.equal(path(`What has wallet ${A} been buying?`), null);
});

test("a Buyers & Sellers answer says both sides, who no longer holds what they bought, and the biggest of each", () => {
  const example = EXAMPLES["buyers-sellers"];
  const text = answerFrom(example);
  assert.match(text, /^\$VELA, last 24 hours: 18 wallets buying, 1 selling, 11 in and out\. Bought \$2\.0K, sold \$1\.8K \(net \+\$142\)\.\n/);
  // Straight after the headline, so "18 buying" is never read alone.
  assert.equal(text.split("\n")[1], "• 18 of the 18 buyers no longer hold what they bought: 16.492% of the supply was sent on, or sold where we don't read");
  assert.match(text, /Biggest buyer: 0xf1ca3f…, \+\$52 net \(1\.32% of the supply\), holds none of it now\n/);
  assert.match(text, /Biggest seller: 0x4390e5…, -\$484 net \(15\.492% of the supply\), sold tokens it wasn't seen buying\n/);
  assert.match(text, /First-hour buyers: 12 of 30 have sold everything, 18 more moved tokens away/);
  assert.match(text, /Data, not financial advice\.$/);
  // Where the index can't know, nothing is said about the seller, and the reader hears how much of the trading is read.
  const partly = answerFrom({ ...example, top_sellers: [{ ...example.top_sellers[0], sold_unbought_tokens: null }], coverage: { ...example.coverage, volume_read_percent: 3.2 } });
  assert.ok(!/wasn't seen buying/.test(partly));
  assert.match(partly, /Only about 3% of its trading is on the exchanges we read\. Data, not financial advice\.$/);
  const quiet = answerFrom({ ...example, top_buyers: [], top_sellers: [], wallets: { ...example.wallets, trading: 0 } });
  assert.equal(quiet, "No wallet traded $VELA on Robinhood Chain in the last 24 hours.");
  // Buyers who hold what they bought: no such line. Balances unread: it says it couldn't check, never that they hold.
  const holding = { ...example, buyers_now: { ...example.buyers_now, holding: 18, moved_away: 0 }, top_buyers: [{ ...example.top_buyers[0], holds_now: example.top_buyers[0].net_tokens, moved_away_tokens: "0" }] };
  assert.ok(!/no longer hold|holds none|couldn't be checked/.test(answerFrom(holding)));
  assert.match(answerFrom({ ...example, buyers_now: null }), /\n• Whether the buyers still hold what they bought couldn't be checked this time\n/);
  // Only the biggest were checked, and a buyer that kept some.
  const part = { ...example, buyers_now: { ...example.buyers_now, checked: 10, moved_away: 4 }, top_buyers: [{ ...example.top_buyers[0], holds_now: "5", moved_away_tokens: "7" }] };
  assert.match(answerFrom(part), /• 4 of the 10 biggest buyers no longer hold what they bought/);
  assert.match(answerFrom(part), /Biggest buyer: .*, moved part of it away since\n/);
});

test("an Insider Check answer gives both answers, then the strongest reasons first", () => {
  const quiet = answerFrom(EXAMPLES["insider-check"]);
  assert.match(quiet, /^\$Inscribe: does the launcher control other wallets\? none found\. Has it launched before\? none found\.\n/);
  assert.match(quiet, /None found never means clean\. Data, not financial advice\.$/);
  const loud = answerFrom({
    ...EXAMPLES["insider-check"],
    symbol: "TEST",
    verdict: {
      control: "proven",
      serial: "probable",
      reasons: [
        { code: "same_block_buys", strength: "possible", text: "3 wallets bought 2.00% in block 9.", evidence: ["9"] },
        { code: "same_first_buy", strength: "probable", text: "1 other launch began with the same first buy, to the wei.", evidence: [] },
        { code: "exempted_wallets", strength: "proven", text: "The launch exempted 2 wallets from the anti-snipe tax beyond its own plumbing, and they bought 5.00% of the supply.", evidence: [] },
      ],
    },
    checks: { depth: "basic", incomplete: ["cashOut.names"] },
  });
  assert.match(loud, /^\$TEST: does the launcher control other wallets\? proven\. Has it launched before\? probable\.\n• proven: The launch exempted 2 wallets/);
  assert.match(loud, /\n• probable: 1 other launch began[^\n]*\n• possible: 3 wallets bought[^\n]*\nNot read in time: cashOut\.names\.\n/);
});

test("a Token Report is answered with its light and facts, not as a Risk Checker answer; asking for one wins over creator words", () => {
  const answer = answerFrom(EXAMPLES["token-report"]);
  assert.match(answer, /^\$AUTONOMO: GREEN\n• /);
  assert.match(answer, new RegExp(`${EXAMPLES["token-report"].holders.count} holders · risk low`));
  assert.doesNotMatch(answer, /rug risk:/);
  const q = "Full report on $AUTONOMO, creator included";
  assert.ok(intentKeywords(q).includes("report"), intentKeywords(q).join(", "));
  assert.ok(!intentKeywords(q).includes("dev"), intentKeywords(q).join(", "));
});

test("a Token Report's builder card is one line in HEY's words, always with HEY's link, and never a 0 HEY didn't measure", () => {
  const link = "https://heyresearch.xyz/project/test?utm_medium=partner_api";
  const base = EXAMPLES["token-report"];
  const shipping = answerFrom({ ...base, builder: { status: "Shipping", verifiedBuilder: true, appliesToToken: true, ships30d: 7, link } });
  assert.match(shipping, new RegExp(`\\nBuilder, from HEY Research Lab: Shipping · Verified Builder · 7 meaningful ships in 30 days · ${link.replace(/[?.]/g, "\\$&")}\\n`));
  const unmeasured = answerFrom({ ...base, builder: { status: "Not measured — no builder source linked", verifiedBuilder: false, appliesToToken: true, ships30d: null, link } });
  assert.match(unmeasured, /Builder, from HEY Research Lab: Not measured — no builder source linked · https:/);
  assert.doesNotMatch(unmeasured, /0 meaningful/);
  const other = answerFrom({ ...base, builder: { project: "Test", status: "Shipping", appliesToToken: false, link } });
  assert.match(other, /Test names another contract, so its research is about the project, not this token · https:/);
  assert.doesNotMatch(other, /Shipping/);
  assert.doesNotMatch(answerFrom({ ...base, builder: null }), /HEY Research Lab/);
  assert.doesNotMatch(answerFrom({ ...base, builder: { status: "Shipping" } }), /HEY Research Lab/); // no link, no line
});

test("asking what an address is goes to Address Profile; asking whether a token is safe still goes to the Risk Checker", () => {
  const SAFE = "0x92a99fbd386f87277b6009bff4c56728ec5f7354";
  for (const q of [`Is ${SAFE} a Safe?`, `Is ${SAFE} a contract or a wallet?`, `Profile this address ${SAFE}`, `Is ${SAFE} a proxy?`]) {
    assert.ok(intentKeywords(q).includes("profile"), `"${q}" → ${intentKeywords(q).join(", ")}`);
    assert.equal(gatewayPath("address-profile", q), `/address/${SAFE}`);
  }
  for (const q of [`Is ${TOKEN} a safe token?`, `Is ${TOKEN} safe?`, `Is ${TOKEN} a safe buy?`]) {
    assert.ok(intentKeywords(q).includes("risk"), `"${q}" → ${intentKeywords(q).join(", ")}`);
    assert.ok(!intentKeywords(q).includes("profile"), `"${q}" → ${intentKeywords(q).join(", ")}`);
  }
  const answer = answerFrom(EXAMPLES["address-profile"]);
  assert.match(answer, /^A verified contract, SafeProxy, .* a Safe 1\.5\.0: 2 of 2 owners must sign/);
});

test("a Stock Token's gap is asked by ticker or address; other questions with those words go where they went", () => {
  for (const [q, path] of [
    ["Is TSLA trading at a premium?", "/gap?symbol=TSLA"],
    ["What's the gap on $nvda?", "/gap?symbol=NVDA"],
    ["Is the P stock token at a discount?", "/gap?symbol=P"],
    ["reference price of 0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9", "/gap/0xaf3d76f1834a1d425780943c99ea8a608f8a93f9"],
  ]) {
    assert.ok(intentKeywords(q).includes("gap"), `"${q}" → ${intentKeywords(q).join(", ")}`);
    assert.equal(gatewayPath("stock-token-gap", q), path, q);
  }
  for (const q of ["What does gas cost on Robinhood Chain right now?", `Price of token ${TOKEN}`, `Who holds ${TOKEN}? Any gaps between holders?`, "Is there a discount for paying in $AUTONOMO?", "Show me the newest launches"]) {
    assert.ok(!intentKeywords(q).includes("gap"), `"${q}" → ${intentKeywords(q).join(", ")}`);
  }
  assert.equal(gatewayPath("stock-token-gap", "What is the gap?"), null);
  const answer = answerFrom(EXAMPLES["stock-token-gap"]);
  assert.match(answer, /^AAPL gap: [+-]?\d+\.\d\d% \(live\)\nPool \$\d+\.\d\d · Chainlink reference \$\d+\.\d\d\n/);
});

test("what a trade would cost goes to Pool Depth, with the sizes the question names", () => {
  const AAPL = "0xaf3d76f1834a1d425780943c99ea8a608f8a93f9";
  for (const [q, path] of [
    [`What's the slippage on a $1,000 buy of ${AAPL}?`, `/depth/${AAPL}?sizes=1000`],
    [`Pool depth of the stock token ${AAPL} at $250 and $5k`, `/depth/${AAPL}?sizes=250,5000`],
    [`How much can I sell of ${TOKEN} under 2% price impact?`, `/depth/${TOKEN}`],
    [`Round trip cost for ${TOKEN} with $2?`, `/depth/${TOKEN}`], // under the smallest size: the defaults
  ]) {
    assert.ok(intentKeywords(q).includes("depth"), `"${q}" → ${intentKeywords(q).join(", ")}`);
    assert.ok(!intentKeywords(q).includes("gap"), q);
    assert.equal(gatewayPath("pool-depth", q), path, q);
  }
  for (const q of [`Price of token ${TOKEN}`, `Is ${TOKEN} safe?`, `Full report on ${TOKEN}, slippage included`, "What is the price gap on the AAPL stock token?", "What's slippage?"]) {
    assert.ok(!intentKeywords(q).includes("depth"), `"${q}" → ${intentKeywords(q).join(", ")}`);
  }
  assert.equal(gatewayPath("pool-depth", `Price of token ${TOKEN}`), null);
  const answer = answerFrom(EXAMPLES["pool-depth"]);
  assert.match(answer, /^\$AUTONOMO pool depth at \$0\.0\d+, block \d+:\nBuy: \$100 costs \d\.\d\d% \(impact \d\.\d\d%\) · /);
  assert.match(answer, /\nUnder 2% price impact: buy up to \$\d+, sell up to \$\d+\n/);
  assert.match(answer, /Data, not financial advice\.$/);
  // A token nothing takes back says so, and an unknown transfer tax is never read as none.
  const stuck = answerFrom({ ...EXAMPLES["pool-depth"], sell: "unavailable", transfer_tax_pct: null });
  assert.match(stuck, /\nSell: unavailable\n/);
  assert.match(stuck, /Transfer tax: not checked\./);
});

test("a wallet's own sale or trade, and several tokens at once, each go to their own API", () => {
  const [T, W, U] = [AUTONOMO, "0x92a99fbd386f87277b6009bff4c56728ec5f7354", "0x39dbed3a2bd333467115de45665cc57f813c4571"];
  const asks: [string, string, string, string][] = [
    ["sell-check", "sell", `Can wallet ${W} sell half of its ${T}?`, `/sell-check/${T}?wallet=${W}&pct=50`],
    ["sell-check", "sell", `Could wallet ${W} sell 25% of ${T} now?`, `/sell-check/${T}?wallet=${W}&pct=25`],
    ["sell-check", "sell", `Run a sell check on ${T} for wallet ${W}`, `/sell-check/${T}?wallet=${W}`],
    ["trade-check", "trade", `Prepare a $1,000 buy of ${T} for wallet ${W}`, `/trade/buy/${T}?wallet=${W}&usd=1000`],
    ["trade-check", "trade", `Can you prepare to sell 1,500 of ${T} from wallet ${W}?`, `/trade/sell/${T}?wallet=${W}&amount=1500`],
    ["token-compare", "compare", `${T} vs ${U}: which costs less to trade?`, `/compare?tokens=${T},${U}`],
    ["token-compare", "compare", `Compare ${U} and $AUTONOMO for $5k`, `/compare?tokens=${T},${U}&usd=5000`],
  ];
  for (const [slug, word, q, path] of asks) {
    assert.ok(intentKeywords(q).includes(word), `"${q}" → ${intentKeywords(q).join(", ")}`);
    assert.equal(gatewayPath(slug, q), path, q);
  }
  // Without the wallet, the amount or a second token there is nothing to call, and other questions keep their APIs.
  assert.equal(gatewayPath("sell-check", `Can I sell ${T}?`), null);
  assert.equal(gatewayPath("trade-check", `Prepare a buy of ${T} for wallet ${W}`), null);
  assert.equal(gatewayPath("token-compare", `Compare ${T}`), null);
  assert.equal(gatewayPath("token-compare", `Compare wallet ${W} and wallet ${U}`), null);
  const others: [string, string][] = [
    [`How much can I sell of ${T}?`, "depth"], [`Who is selling ${T}?`, "sellers"], [`What has wallet ${W} traded, and did it make money?`, "trader"],
    [`Which approvals should wallet ${W} revoke before I sell?`, "approvals"], [`Price of ${T}`, "price"],
  ];
  for (const [q, word] of others) {
    const words = intentKeywords(q);
    assert.ok(words.includes(word) && !["sell", "trade", "compare"].some((w) => words.includes(w)), `${q} → ${words.join(", ")}`);
  }
});

test("Sell Check, Trade Check and Token Compare answers give the verdict, the numbers and what isn't fine", () => {
  const sell = EXAMPLES["sell-check"];
  assert.match(answerFrom(sell), /^Can this wallet sell \$AUTONOMO now\? Clear\.\nRun in a simulator, 10,000 would bring about 0\.000637 ETH \(\$0\.99\)\.\nBy size: 25% loses 3\.0% · 50% loses 3\.0%\nTrue for block \d+; the price isn't held\. Data, not financial advice\.$/);
  const twice = answerFrom({ ...sell, simulated: { sold: 4_884_333, receives: 14_834.655, in: "AI", receives_usd: 435.16, then: { sold: 14_834.655, of: "AI", receives: 435.16, in: "USDG", receives_usd: 435.16 } } });
  assert.match(twice, /AI, and that sold on 435(\.\d+)? USDG \(\$435/);
  const stuck = answerFrom({ ...sell, verdict: "blocked", simulated: null, parts: [{ pct: 100, fillable: false }], checks: [{ code: "sale", status: "stop", text: "The sale was refused." }] });
  assert.match(stuck, /now\? Blocked\.\nBy size: 100% can't be filled\n• The sale was refused\.\n/);
  const trade = EXAMPLES["trade-check"];
  const buy = answerFrom(trade);
  assert.match(buy, /^Buying \$AUTONOMO with 0\.00\d+ ETH \(\$5\.00\): clear\.\nAbout [\d,.]+ would arrive \(\$4\.\d\d\)\. Selling it right back would lose \d\.\d% in all\.\nThe unsigned transactions come with the API's own answer\. Nothing was signed or sent\.\n/);
  assert.ok(!/0x[0-9a-f]{8}/.test(buy), "no calldata in the answer");
  assert.match(answerFrom({ ...trade, verdict: "look_first", transactions: [], checks: [{ code: "gas", status: "warn", text: "Little ETH left." }] }), /: look first\.\n.*\n• Little ETH left\.\nNo transactions were prepared\.\n/);
  const sale = answerFrom({ ...trade, side: "sell", pays: undefined, sold_back: undefined, sells: { amount: 1000, usd: 0.1 }, receives: { amount: 0.0000637, in: "ETH", usd: 0.1, lost_pct: 3 } });
  assert.match(sale, /^Selling 1,000 \$AUTONOMO: clear\.\nAbout 0\.0000637 ETH would arrive \(\$0\.10\), 3\.0% under its value\.\n/);
  const compare = EXAMPLES["token-compare"];
  const text = answerFrom(compare);
  assert.match(text, /^2 tokens for \$100, all at block \d+:\n• \$AUTONOMO: .* · a round trip loses [\d.]+% · \$[\d.]+K to sell into · can be sold again\n• \$PONS: /);
  assert.match(text, /\nBy what a round trip costs, the least first: \$PONS, \$AUTONOMO\.\nThat is about cost, not which one to buy\./);
  const odd = answerFrom({ ...compare, tokens: [{ ...compare.tokens[0], sell_test: "refused" }, { token: "0x" + "ab".repeat(20), status: "unread" }], order: { cheapest_round_trip: [] } });
  assert.match(odd, /takes a buy and refuses the sale\n• 0xababab…: couldn't be read just now\nThat is about cost/);
  const side = answerFrom({ ...compare, tokens: [{ ...compare.tokens[0], flags: [{ code: "main_pool_unread" }, { code: "stock_pool_skipped" }] }, { ...compare.tokens[1], flags: [{ code: "stock_pool_skipped" }] }] });
  assert.match(side, /can be sold again · its main pool wasn't read, so these are a smaller pool's figures\n.*can be sold again · some of its pools couldn't be read just now\n/);
  const through = answerFrom({ ...compare, tokens: [{ ...compare.tokens[0], traded_against: "AI", flags: [{ code: "paid_in_token" }] }, compare.tokens[1]] });
  assert.match(through, /can be sold again · traded through \$AI\n/);
});

test("the AI never sees the transactions a Trade Check prepares", () => {
  const seen = JSON.stringify(AGENT_TOOLS.trade_check.forModel!(EXAMPLES["trade-check"], {}));
  assert.doesNotMatch(seen, /"transactions"|0x[0-9a-f]{8}…/);
  assert.ok(EXAMPLES["trade-check"].transactions.length, "the API's own answer has them");
  assert.match(seen, /"verdict":"clear"/);
});

test("a chart question goes to Token Chart with the candle length and indicators it names", () => {
  const path = (q: string) => gatewayPath("token-chart", q);
  const A = "0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96";
  assert.equal(path(`Daily candles for ${A} with MACD, sma 50 and vwap`), `/chart/${A}?interval=1d&limit=50&indicators=macd,sma50,vwap`);
  assert.equal(path(`15 minute chart of ${A}`), `/chart/${A}?interval=15m&limit=50`);
  assert.equal(path(`4h candlesticks of ${A}, EMA-200 and ema 201`), `/chart/${A}?interval=4h&limit=50&indicators=ema200`);
  assert.equal(path(`Chart of ${A} on the 1M`), `/chart/${A}?interval=1h&limit=50`); // a month isn't a minute
  assert.equal(path(`What is the price of ${A}?`), null);
  assert.equal(path("Show me a chart"), null);
  for (const q of [`RSI of ${A}`, "Hourly chart of $AUTONOMO"]) assert.ok(intentKeywords(q).includes("chart"), q);
  // Depth and report words keep their own APIs.
  assert.ok(!intentKeywords(`Slippage on ${A}, and its chart`).includes("chart"));
  assert.ok(!intentKeywords(`Full report on ${A} with a chart`).includes("chart"));
  const answer = answerFrom(EXAMPLES["token-chart"]);
  assert.match(answer, /^\$AUTONOMO, 3 candles of 1h on Robinhood Chain, block \d+:\nLast \$/);
  assert.match(answer, /\nRSI \d+\.\d · EMA20 \$/);
  assert.match(answer, /Data, not financial advice\.$/);
  const empty = answerFrom({ ...EXAMPLES["token-chart"], candles: [], pools: [], indicators: { rsi: [] }, coverage: { first_trade: null, complete: false } });
  assert.match(empty, /\nNo trades in this window\.\nRSI needs more history\nOlder trades are still being read/);
  const partly = answerFrom({ ...EXAMPLES["token-chart"], coverage: { first_trade: null, complete: false, volume_read_percent: 3, not_read: [{ paired_with: "USDG", exchange: "aero", pools: 2, volume_24h_usd: 4_000_000 }] } });
  assert.match(partly, /\nThese candles hold 3% of its last day's volume\. It also trades against USDG on aero, which isn't in here\.\n/);
  assert.doesNotMatch(partly, /still being read/);
});

test("the data APIs: a wallet's checks, a Stock Token's company, U.S. macro and agency data each go to their own API", () => {
  const W = "0x098b716b8aaf21512996dc57eb0615e2383e2f96";
  const AAPL = "0xaf3d76f1834a1d425780943c99ea8a608f8a93f9";
  // Wallet Check, and the cheaper OFAC lookup when only the list is asked about.
  assert.equal(gatewayPath("wallet-check", `Is it safe to pay ${W}?`), `/wallet-check/${W}`);
  assert.equal(gatewayPath("wallet-check", `Which approvals should ${W} revoke on Base?`), `/wallet-check/${W}?chain=base`);
  assert.equal(gatewayPath("wallet-check", `What does ${W} hold?`), null);
  assert.equal(gatewayPath("wallet-check", "Is $AUTONOMO sanctioned?"), null, "a wallet, not the token by name");
  assert.ok(intentKeywords(`Is ${W} on the OFAC list?`).includes("ofac"));
  assert.ok(!intentKeywords(`Is ${W} on the OFAC list?`).includes("approvals"));
  assert.ok(intentKeywords(`Is ${W} sanctioned, and is it safe to pay?`).includes("approvals"));
  assert.ok(!intentKeywords(`Is ${W} safe to pay?`).includes("risk"), "a wallet to pay isn't a token's rug risk");
  // Key Exposure needs a wallet and a word about its key; a quantum question alone names no wallet.
  assert.equal(gatewayPath("key-exposure", `Is ${W}'s public key exposed?`), `/exposure/${W}`);
  assert.equal(gatewayPath("key-exposure", `Is ${W} safe to pay?`), null);
  assert.equal(gatewayPath("key-exposure", "Are my keys visible to a quantum computer?"), null);
  assert.deepEqual(intentKeywords(`Has ${W} revealed keys on chain?`), ["key", "exposure"]);
  // Stock Company by ticker or Stock Token address; EPS and CEO aren't tickers.
  assert.equal(gatewayPath("stock-company", "What's the EPS of AAPL?"), "/company?symbol=AAPL");
  assert.equal(gatewayPath("stock-company", `Insider selling at ${AAPL}?`), `/company/${AAPL}`);
  assert.equal(gatewayPath("stock-company", "What is the price gap on AAPL?"), null);
  assert.ok(intentKeywords("Latest SEC filings of TSLA").includes("company"));
  assert.ok(intentKeywords("What is the price gap on the AAPL stock token?").includes("gap"), "gap questions stay with the Gap");
  // "Insiders" beside a ticker is the company's; beside an address alone it is Insider Check's, unless the company is asked.
  assert.ok(intentKeywords("Are AAPL insiders selling?").includes("company"));
  assert.ok(intentKeywords(`What has the company behind ${AAPL} filed, and are insiders selling?`).includes("company"));
  assert.ok(intentKeywords(`Insiders in ${W}`).includes("insider"));
  // Macro Brief, or Public Data's Treasury curve when days are named.
  assert.equal(gatewayPath("macro-brief", "Is the yield curve inverted?"), "/macro");
  assert.equal(gatewayPath("macro-brief", `Price of ${W}`), null);
  assert.ok(intentKeywords("Latest CPI and unemployment").includes("inflation"));
  assert.ok(intentKeywords("Treasury yields for the last 10 days").includes("treasury"));
  // Public Data's four sources.
  assert.equal(gatewayPath("public-data", "Treasury yield curve over the last 10 days"), "/data/treasury?days=10");
  assert.equal(gatewayPath("public-data", "Treasury yield curve over the last 90 days"), "/data/treasury?days=20");
  assert.equal(gatewayPath("public-data", `Is ${W} on OFAC's SDN list?`), `/data/ofac?address=${W}`);
  assert.equal(gatewayPath("public-data", "SEC filings of MSFT"), "/data/sec?ticker=MSFT");
  assert.equal(gatewayPath("public-data", "Revenue and net income of BRK.B from the SEC"), "/data/sec?ticker=BRK.B&what=figures");
  assert.equal(gatewayPath("public-data", "What's new?"), null);
});

test("the data APIs' answers: the summary and what stands out, each with its period and the agency's notice", () => {
  const wallet = answerFrom(EXAMPLES["wallet-check"]);
  assert.match(wallet, /^On OFAC's sanctions list\. /);
  assert.match(wallet, /\n• OFAC lists it under LAZARUS GROUP \(DPRK3\)\n/);
  assert.match(wallet, /\nOFAC's list of \d{4}-\d{2}-\d{2}\.$/);
  const withApproval = answerFrom({
    ...EXAMPLES["wallet-check"],
    approvals: { ...EXAMPLES["wallet-check"].approvals, live: [{ kind: "erc20", symbol: "USDC", amount: "unlimited", at_risk: 81.816095, spender: { address: "0xb13c", name: "True Yield Dollar" }, flags: [{ code: "unlimited", severity: "medium" }] }] },
  });
  assert.match(withApproval, /\n• unlimited USDC approved to True Yield Dollar, 81\.8161 at risk now \(unlimited\)\n/);

  const key = { summary: "Its public key is visible: it sent a transaction on Base.", verdict: "visible", chainsRead: ["robinhood"], chainsIncomplete: ["base"] };
  assert.equal(answerFrom(key), `${key.summary}\nNot read in full: base.\nA visible public key is normal for a wallet in use. It isn't a leaked private key.`);
  assert.equal(answerFrom({ ...key, summary: "No trace.", verdict: "no_trace_found", chainsIncomplete: [] }), "No trace.");

  const company = answerFrom(EXAMPLES["stock-company"]);
  assert.match(company, /^Apple Inc\. \(AAPL Stock Token\), Nasdaq · Electronic Computers\n/);
  assert.match(company, /\nYear to 2026-09-26: revenue \$478\.8B · net income \$132\.2B · EPS \$8\.98\n/);
  assert.match(company, /\nInsiders on the market, 90 days: 0 buys · 28 sells \(\$143\.6M\), 24 under a 10b5-1 plan, from 15 of 27 filings\n/);
  assert.match(company, /Data, not financial advice\.$/);

  const macro = answerFrom(EXAMPLES["macro-brief"]);
  assert.match(macro, /^US inflation \(2026-11\): CPI 3\.68% a year · core 2\.89% · -0\.08% on the month\n/);
  assert.match(macro, /\nJobs \(2026-11\): unemployment 4% \(4\.1% before\) · payrolls -6k \(preliminary\)\n/);
  assert.match(macro, /\nTreasury yields \(2026-12-11\): 3m 4\.37% · 2y 4\.74% · 10y 4\.88% · 30y 5\.26%; 10y-2y \+14 bps\n/);
  assert.match(macro, /BLS\.gov cannot vouch for the data/);

  const data = answerFrom(EXAMPLES["public-data"]);
  assert.match(data, /^2026-12-11: 3m 4\.37% · 2y 4\.74% · 10y 4\.88% · 30y 5\.26%\n2026-12-10: /);
  assert.match(data, /The agency doesn't endorse this service\.$/);
  const ofac = answerFrom({ source: "ofac", address: "0x1", listed: false, entries: [], notices: ["n"], sourceInfo: {} });
  assert.equal(ofac, "0x1 isn't on OFAC's sanctions list (which isn't exhaustive).\nn");
});

test("a transaction to preview is taken as its JSON or as a transfer in words, and nothing else is guessed", () => {
  const A = "0x92a99fbd386f87277b6009bff4c56728ec5f7354";
  const B = "0x68aa21699247a5f0b90661c50004e426507fe9f8";
  const asked = (q: string) => {
    const path = gatewayPath("tx-preview", q);
    return path ? JSON.parse(Buffer.from(path.replace("/preview?request=", ""), "base64url").toString("utf8")) : null;
  };
  const request = { chain: "base", from: A, calls: [{ to: B, data: "0x", value: "1" }] };
  const json = `Simulate this transaction: ${JSON.stringify(request)} please`;
  assert.deepEqual(asked(json), request);
  // Its addresses and words say nothing about which API to pick.
  for (const q of [json, `Dry run: ${A} sends 1 ETH to ${B}, is it safe?`, `Would it revert if ${A} transfers 2.5 USDC to ${B}`]) assert.deepEqual(intentKeywords(q), ["preview", "simulate"], q);
  assert.deepEqual(asked(`Preview: ${A} sends 0.5 ETH to ${B}`), { chain: "robinhood", from: A, calls: [{ to: B, data: "0x", value: "500000000000000000" }] });
  assert.equal(asked(`Preview: ${A} sends 0.5 ETH to ${B} on Base`).chain, "base");
  assert.equal(asked(`Preview: ${A} sends 2.5 USDC to ${B}`).chain, "base");
  for (const q of [`Preview ${A}`, `What does ${A} hold? Preview it`, `Preview: ${A} sends 0.1234567 USDG to ${B}`, `Preview: ${A} sends 5 DOGE to ${B}`, 'Preview {"from":"0x1","calls":[]}', "Preview {broken}", `${A} sends 1 ETH to ${B}`, "preview"]) {
    assert.equal(asked(q), null, q);
    assert.ok(!intentKeywords(q).includes("simulate"), q);
  }
  const answer = answerFrom(EXAMPLES["tx-preview"]);
  assert.match(answer, /^It would succeed\.\nA preview of 2 calls from /);
  assert.match(answer, /\n⚠ It gives unlimited approval of USDG to KyberSwap router \(0x6131…37b5\)\.\n/);
  assert.match(answer, /not a security audit\. Data, not financial advice\.$/);
  assert.match(answerFrom({ ...EXAMPLES["tx-preview"], outcome: { result: "revert", calls: [] } }), /^It would revert\.\n/);
});

test("the $AUTONOMO price goes to Token Lookup with its address; the retired Token Price is not used", () => {
  for (const q of ["What's the current price of $AUTONOMO?", "price of autonomo", `Price of token ${TOKEN}`]) {
    assert.ok(intentKeywords(q).includes("lookup"), `"${q}" → ${intentKeywords(q).join(", ")}`);
  }
  assert.equal(gatewayPath("token-lookup", "How much is $AUTONOMO?"), "/price/0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96");
  assert.equal(AGENT_TOOLS.token_price, undefined);
  assert.ok(!Object.values(AGENT_TOOLS).some((t) => t.slug === "token-price"));
  assert.equal(AGENT_TOOLS.token_lookup.path({ address: "0xE83C85E1EAD16FCFE85401E2B337FB4FB5B5CC96" }), "/price/0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96");
});

test("a safety question about a token still goes to the risk check, not the website check", () => {
  const words = intentKeywords(`Is ${TOKEN} safe?`);
  assert.ok(words.includes("risk"), words.join(", "));
  assert.ok(!words.includes("website"), words.join(", "));
});
