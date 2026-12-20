// Offline tests for the Ask agent's tools and the Telegram bot's routing: no network, no payments.
// Run: npx tsx --conditions=react-server --test src/lib/agent/agent-tools.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { AGENT_TOOLS, UNTRUSTED_TEXT_TOOLS } from "@/lib/agent/agent-tools";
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
  const short = AGENT_TOOLS.holders_bundles.forModel!(full) as ReturnType<typeof bigHoldersAnswer> & Record<string, unknown>;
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
  assert.equal(AGENT_TOOLS.holders_bundles.forModel!(error), error);
  assert.equal(AGENT_TOOLS.holders_bundles.forModel!("text"), "text");
});

test("a page's long lists are cut for the model, with a count of what was left out, and its text is whole", () => {
  const page = {
    url: "https://demo.xyz/", title: "Demo", text: "word ".repeat(500).trim(), words: 500,
    headings: Array.from({ length: 40 }, (_, i) => ({ level: 2, text: `Heading ${i}` })),
    links: { count: 80, outside: 3, accounts: { x: ["https://x.com/demo"] }, emails: [], list: Array.from({ length: 80 }, (_, i) => ({ url: `https://demo.xyz/p${i}`, kind: "site" })) },
    addresses: { count: 30, list: Array.from({ length: 30 }, (_, i) => ({ address: `0x${String(i).padStart(40, "0")}`, in: ["link"] })) },
    flags: [{ code: "several_addresses", severity: "info", text: "…" }],
  };
  const short = AGENT_TOOLS.page_reader.forModel!(page) as typeof page & { links: { listNotShown: number }; addresses: { listNotShown: number } };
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
  assert.equal(AGENT_TOOLS.page_reader.forModel!(error), error);
  // An answer from before these lists existed passes through with empty ones.
  const old = AGENT_TOOLS.page_reader.forModel!({ url: "https://a.b/", text: "hello" }) as { links: { list: unknown[] } };
  assert.deepEqual(old.links.list, []);
});

test("only the two long answers are trimmed, and the two outside checks are treated as untrusted text", () => {
  assert.deepEqual(Object.entries(AGENT_TOOLS).filter(([, t]) => t.forModel).map(([n]) => n), ["holders_bundles", "page_reader"]);
  assert.ok(UNTRUSTED_TEXT_TOOLS.has("endpoint_health") && UNTRUSTED_TEXT_TOOLS.has("website_check"));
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
    ["stock-company", "company", "/company?symbol=AAPL"],
    ["macro-brief", "macro", "/macro"],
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
  assert.equal(text.split("\n")[1], "• 18 of the 18 buyers no longer hold what they bought: 16.492% of the supply left their wallets without a sale");
  assert.match(text, /Biggest buyer: 0xf1ca3f…, \+\$52 net \(1\.32% of the supply\), holds none of it now\n/);
  assert.match(text, /Biggest seller: 0x4390e5…, -\$484 net \(15\.492% of the supply\), sold tokens it never bought here\n/);
  assert.match(text, /First-hour buyers: 12 of 30 have sold everything, 18 more moved tokens away/);
  assert.match(text, /Data, not financial advice\.$/);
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
