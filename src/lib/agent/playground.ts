import "server-only";
import { encodeFunctionData, erc20Abi, formatUnits, isAddress, parseUnits } from "viem";
import { TOKEN } from "@/lib/constants";
import { checkUpstream } from "@/lib/gateway/gateway";
import { USDG } from "@/lib/payments/payments";

// Words that say nothing about which API to pick.
const STOPWORDS = new Set(
  ("a an and are as at be by can could current currently do does for from get give how i in is it latest me my now " +
    "of on or please price prices show tell the this to today use using what whats what's when where which who why " +
    "will with would you your paid api apis need if one some right")
    .split(" "),
);

/** Search keywords from a plain-language question. "price" is kept only when it's the only word left. */
export function keywordsFrom(question: string) {
  const words = question
    .toLowerCase()
    .replace(/[^a-z0-9$\s-]/g, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^\$/, "").replace(/^-+|-+$/g, ""))
    .filter((w) => w.length > 1);
  const kept = [...new Set(words.filter((w) => !STOPWORDS.has(w)))].slice(0, 8);
  if (/\bprices?\b/.test(question.toLowerCase())) kept.push("price");
  return kept;
}

export type Offer = { token: string; amount: string; network: string; payTo?: string };

const KNOWN: Record<string, { symbol: string; decimals: number }> = {
  [USDG.address.toLowerCase()]: { symbol: "USDG", decimals: 6 },
  [TOKEN.address.toLowerCase()]: { symbol: "$AUTONOMO", decimals: 18 },
};

function toOffer(a: { amount?: string; maxAmountRequired?: string; asset?: string; network?: string; payTo?: string; extra?: { name?: string } }): Offer | null {
  const raw = a.amount ?? a.maxAmountRequired;
  if (!raw || !/^\d+$/.test(raw)) return null;
  const known = KNOWN[String(a.asset).toLowerCase()];
  // Unknown assets are almost always USDC (6 decimals) in the x402 catalogs.
  const symbol = known?.symbol ?? (/usd/i.test(a.extra?.name ?? "") || !a.extra?.name ? "USDC" : a.extra.name);
  return { token: symbol, amount: formatUnits(BigInt(raw), known?.decimals ?? 6), network: a.network ?? "", payTo: a.payTo };
}

function decodeHeader(value: string | null) {
  if (!value) return null;
  try {
    return JSON.parse(Buffer.from(value, "base64").toString("utf8"));
  } catch {
    return null;
  }
}

export type Quote = { ok: true; status: 402; offers: Offer[] } | { ok: false; status?: number; error: string };

/** Calls an endpoint without paying and reads the x402 price list from its 402 response. */
export async function quote(raw: string): Promise<Quote> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: "Not a valid URL" };
  }
  // Same public-address check as gateway upstreams; it's run on the origin because endpoints may carry a query.
  const safe = await checkUpstream(url.origin);
  if (!safe.ok) return { ok: false, error: safe.error };
  try {
    const res = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
      headers: { accept: "application/json", "user-agent": "AutonomoPlayground/1.0" },
    });
    if (res.status !== 402) {
      void res.body?.cancel().catch(() => {});
      return { ok: false, status: res.status, error: `Expected 402, got ${res.status}` };
    }
    let required = decodeHeader(res.headers.get("payment-required"));
    if (!required) {
      const text = (await res.text()).slice(0, 20_000);
      try {
        required = JSON.parse(text);
      } catch {
        required = null;
      }
    } else {
      void res.body?.cancel().catch(() => {});
    }
    const offers = (Array.isArray(required?.accepts) ? required.accepts : []).map(toOffer).filter(Boolean) as Offer[];
    if (!offers.length) return { ok: false, status: 402, error: "The 402 response had no price list" };
    return { ok: true, status: 402, offers: offers.slice(0, 4) };
  } catch (e) {
    return { ok: false, error: e instanceof Error && e.name === "TimeoutError" ? "The API didn't answer in time" : "Couldn't reach the API" };
  }
}

// How the playground calls each gateway: the path after /x/<slug> that answers a plain question.
// Gateways not listed here are called at their root. A null path means the question lacks a needed input.
const TX_HASH = /0x[0-9a-fA-F]{64}(?![0-9a-fA-F])/;
const ADDRESS = /0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/;
const HTTPS_URL = /https:\/\/[^\s<>"']+/i;

// $AUTONOMO by name, but not the autonomo.fun website.
const AUTONOMO_NAME = /\$?autonomo\b(?!\.)/i;

/** A contract or wallet address in the question (not part of a tx hash), or $AUTONOMO's when it's named. */
function addressIn(q: string, allowAutonomo = true) {
  const cleaned = q.replace(TX_HASH, " ").replace(HTTPS_URL, " ");
  return cleaned.match(ADDRESS)?.[0]?.toLowerCase() ?? (allowAutonomo && AUTONOMO_NAME.test(cleaned) ? TOKEN.address : null);
}

// Words that tell two APIs with the same input apart: a token address can go to the risk check, the creator's
// record or the holder list, a hash to the explainer or the payment check, a link to the reader or one of the checks.
const DEV_WORDS = /\b(devs?|developers?|creators?|deployers?)\b/i;
const HOLDER_WORDS = /\b(holders?|bundles?|bundled|snipers?|sniped|clusters?)\b/i;
const REPORT_WORDS = /\b(reports?|everything|deep dive|full check|due diligence)\b/i;
// Who is behind a launch: Insider Check, slower and dearer than the others, so only its own words lead to it.
const INSIDER_WORDS = /\b(operators?|who (really )?(controls?|runs?|is behind)|serial (launch(er|ers|es|ing)?|rugg?(er|ers)?|deployers?)|exempt(ed|ions?)?|anti-?snipe|insiders?|twins?)\b/i;
// Its deeper read: fee claims and bridge deposits made at the same moments.
const INSIDER_FULL_WORDS = /\b(twins?|depth=full|full depth|in full)\b/i;
// A wallet's trading record: Trader Profile. "trades" alone can be a token's trades, so only these lead to it.
const TRADER_WORDS = /\b(traders?|traded|trading (record|history)|track record|pnl|p&l|win rate|smart money|profitable|made money|make money|lost money)\b/i;
// Who is on each side of a token's trades: Buyers & Sellers. "buy" and "sell" alone ask about a price, a size or the risk,
// so it takes people doing it ("who is buying", "are whales selling") or the two sides by name.
const FLOW_WORDS =
  /\b(buyers?|sellers?|net (in|out)?flows?|token flows?|accumulat(e|es|ing|ion|ors?)|(buy|sell)(ing)? pressure|buying (or|and|vs\.?) selling|(who|who'?s|whales?|wallets?|people|smart money|traders?|anyone|everyone)\b[^.?!]{0,20}\b(buying|selling|dumping|bought|sold))\b/i;
// "What has wallet 0x… been buying?" is about the wallet, not a token.
const ONE_WALLET = /\bwallet\s+0x/i;
const flowAsked = (q: string) => FLOW_WORDS.test(q) && !ONE_WALLET.test(q);
/** The window a question about buyers and sellers names: "" for the API's own 24 hours. */
const flowWindow = (q: string) =>
  /\b(1 ?h|(last|past|this|an|one|1) hour|right now)\b/i.test(q) ? "?window=1h" : /\b(7 ?d(ays?)?|seven days|week)\b/i.test(q) ? "?window=7d" : "";
// What an address is. "safe" alone asks about risk, and so does "a safe token"; "a Safe" asks whether the address is
// a Safe multisig.
const PROFILE_WORDS =
  /\b(profile|what kind of address|what is (this|that) address|proxy|proxies|multisigs?|a safe\b(?!\s+(token|coin|bet|buy|to|investment|project|place|choice))|smart wallet|eip-?7702|delegates? to|contract or (a )?wallet|wallet or (a )?contract|is (this|that|it) a contract)\b/i;
// What a trade of a given size would cost. "liquidity" alone stays with the price and the checks, which show it.
const DEPTH_WORDS = /\b(depth|slippage|price impact|round[- ]trips?|how (much|big|large) (can|could) (i|you|we|one|anyone) (buy|sell)|(largest|biggest|max(imum)?) (buy|sell|size|trade))\b/i;

// A token's price over time, as candles. "price" alone stays with Token Lookup; these ask for its history.
const CHART_WORDS = /\b(charts?|candles?|candlesticks?|ohlcv?|rsi|macd|vwap|atr|[se]ma\s?-?\d{1,3}|moving averages?|price (history|action)|technical analysis)\b/i;
// The candle length a question names, the most specific first. "1M" is left alone: in many charting tools it is a month.
const CHART_INTERVALS: [RegExp, string][] = [
  [/\b(15[- ]?min(ute)?s?|15m)\b/i, "15m"],
  [/\b(5[- ]?min(ute)?s?|5m)\b/i, "5m"],
  [/\b(1[- ]?min(ute)?|one[- ]minute|minutes?)\b|\b1m\b/, "1m"],
  [/\b(4[- ]?hours?|4h|four[- ]hours?)\b/i, "4h"],
  [/\b(daily|1d|one[- ]day|per day|by day|days)\b/i, "1d"],
  [/\b(hourly|1h|one[- ]hour|by hour|hours)\b/i, "1h"],
];

/** Token Chart's query for a question: the candle length and the indicators it names, and 50 candles. */
function chartQueryIn(q: string) {
  const interval = CHART_INTERVALS.find(([words]) => words.test(q))?.[1] ?? "1h";
  const named = [...q.matchAll(/\b(rsi|macd|vwap|atr)\b|\b(sma|ema)\s?-?(\d{1,3})\b/gi)]
    .map((m) => (m[1] ? m[1].toLowerCase() : `${m[2].toLowerCase()}${Number(m[3])}`))
    .filter((name) => !/^[se]ma/.test(name) || (Number(name.slice(3)) >= 2 && Number(name.slice(3)) <= 200));
  const indicators = [...new Set(named)].slice(0, 6);
  return `?interval=${interval}&limit=50${indicators.length ? `&indicators=${indicators.join(",")}` : ""}`;
}

// Checks on a wallet before dealing with it: the sanctions list and the approvals it left open. A token's own risk stays
// with the Risk Checker.
const WALLET_CHECK_WORDS =
  /\b(sanction(s|ed)?|ofac|sdn|approvals?|allowances?|revokes?|revoking|permit2|drainers?|blacklist(ed)?|aml|(safe|ok|okay) to (pay|send to|receive from|sign for|deal with|trade with)|counterpart(y|ies))\b/i;
// The sanctions list alone: Public Data's OFAC lookup answers that, a full Wallet Check the rest.
const SANCTION_WORDS = /\b(sanction(s|ed)?|ofac|sdn|blacklist(ed)?)\b/i;
const BEYOND_SANCTIONS = /\b(approvals?|allowances?|revokes?|revoking|permit2|drainers?|to (pay|send|receive|sign|deal|trade))\b/i;
// Whether a wallet's public key can be seen on chain. "Quantum" is what makes most people ask.
const KEY_WORDS = /\b(public keys?|key exposure|keys? (is |are )?(already )?(visible|exposed|revealed)|(visible|exposed|revealed) keys?|quantum)\b/i;
// The company behind a Stock Token, from its SEC filings.
const COMPANY_WORDS = /\b(company|business|filings?|10-?k|10-?q|8-?k|insiders?|earnings|revenue|net income|fundamentals|financials|balance sheet|eps|edgar|sec)\b/i;
const FIGURE_WORDS = /\b(figures|financials|fundamentals|revenue|net income|earnings|eps|balance sheet)\b/i;
// U.S. macro numbers, from the BLS and the Treasury.
const MACRO_WORDS =
  /\b(inflation|cpi|consumer prices|unemployment|jobless|jobs report|payrolls?|nonfarm|labou?r market|yield curve|treasury (yields?|rates?)|treasuries|bond yields?|interest rates?|macro|recession|inverted|inversion)\b/i;
// A BLS series id: capitals, then capitals and digits, with a digit somewhere (CUUR0000SA0, LNS14000000).
const BLS_SERIES = /\b(?=[A-Z0-9]*\d)[A-Z]{2,4}[A-Z0-9]{5,20}\b/g;
const blsSeriesIn = (q: string) => (/\b(bls|series)\b/i.test(q) ? [...new Set(q.match(BLS_SERIES) ?? [])].slice(0, 5) : []);

/** Public Data's path for a question: BLS series ids, an address against OFAC's list, the Treasury curve over some
 * days, or a ticker's SEC filings or figures. Null when it names none of them. */
function publicDataIn(q: string) {
  const series = blsSeriesIn(q);
  if (series.length) return `/data/bls?series=${series.join(",")}`;
  const address = addressIn(q, false);
  if (address && SANCTION_WORDS.test(q)) return `/data/ofac?address=${address}`;
  if (/\b(yield curve|treasury|treasuries|par yields?)\b/i.test(q)) {
    const days = Number(q.match(/\b(\d{1,2})\s*(?:business |trading )?days?\b/i)?.[1] ?? 5);
    return `/data/treasury?days=${Math.min(Math.max(days, 1), 20)}`;
  }
  const stock = COMPANY_WORDS.test(q) ? stockIn(q) : null;
  if (stock && "symbol" in stock) return `/data/sec?ticker=${stock.symbol}${FIGURE_WORDS.test(q) ? "&what=figures" : ""}`;
  return null;
}

/** The dollar sizes a question names ($250, $1,000, $5k), as Pool Depth takes them, or nothing when it names none. */
function sizesIn(q: string) {
  const sizes = [...q.matchAll(/\$\s?(\d[\d,]*(?:\.\d{1,2})?)(k)?\b/gi)].map((m) => Number(m[1].replace(/,/g, "")) * (m[2] ? 1_000 : 1));
  const ok = [...new Set(sizes)].filter((n) => n >= 10 && n <= 50_000).slice(0, 6);
  return ok.length ? `?sizes=${ok.join(",")}` : "";
}

// A Stock Token's pool price against its reference. "gap", "premium" and "discount" count only beside a ticker or an
// address, which stockIn finds.
const GAP_WORDS = /\b(gaps?|premium|discount|reference price|stock tokens?|tokeni[sz]ed stocks?)\b/i;
// Words in capitals that aren't a ticker here.
const NOT_TICKERS = new Set([
  "A", "I", "US", "USA", "UK", "USD", "USDG", "USDC", "USDT", "ETH", "WETH", "API", "APIS", "NYSE", "SEC", "ETF", "OK", "DEX", "AUTONOMO", "BASE", "RH",
  "EPS", "CEO", "CFO", "COO", "CTO", "IPO", "OFAC", "SDN", "BLS", "CPI", "GDP", "FED", "FOMC", "AML", "KYC", "NFT", "EVM", "ADR", "ADS", "YOY",
]);

/** The Stock Token a question is about: an address, $AAPL, or a word in capitals. */
function stockIn(q: string) {
  const address = addressIn(q, false);
  if (address) return { address };
  const plain = q.replace(TX_HASH, " ").replace(HTTPS_URL, " ");
  const words = [...plain.matchAll(/\$([A-Za-z][A-Za-z.]{0,5})\b/g), ...plain.matchAll(/(?<![\w$.])([A-Z][A-Z.]{0,4})(?![\w])/g)];
  const symbol = words.map((m) => m[1].toUpperCase().replace(/\.+$/, "")).find((s) => !NOT_TICKERS.has(s));
  return symbol ? { symbol } : null;
}

// Several tokens against each other: Token Compare. A wallet beside them makes it another question.
const COMPARE_WORDS = /\b(compare|comparison|side by side|versus|vs)\b/i;
function compareIn(q: string) {
  if (!COMPARE_WORDS.test(q) || /\bwallets?\b/i.test(q)) return null;
  const plain = q.replace(TX_HASH, " ").replace(HTTPS_URL, " ");
  const named = AUTONOMO_NAME.test(plain) ? [TOKEN.address.toLowerCase()] : [];
  const tokens = [...new Set([...named, ...[...plain.matchAll(new RegExp(ADDRESS, "g"))].map((m) => m[0].toLowerCase())])];
  if (tokens.length < 2 || tokens.length > 10) return null;
  const usd = dollarsIn(q, 10_000);
  return `/compare?tokens=${tokens.join(",")}${usd ? `&usd=${usd}` : ""}`;
}

/** The first dollar amount a question names, from $1 up to the most an API takes. */
function dollarsIn(q: string, most: number) {
  const m = q.match(/\$\s?(\d[\d,]*(?:\.\d{1,2})?)(k)?\b/i);
  const usd = m ? Number(m[1].replace(/,/g, "")) * (m[2] ? 1_000 : 1) : 0;
  return usd >= 1 && usd <= most ? usd : null;
}

// One wallet's own trade: Trade Check prepares it, Sell Check says whether it can sell. Both need the wallet named as one
// ("wallet 0x…") and the token beside it.
const TRADE_WORDS = /\b(trade check|prepare|unsigned|to sign)\b/i;
const SELL_WORDS = /\bsell check\b|\b(can|could|able to|would|what if)\b[^?!]{0,90}\b(sell|selling)\b/i;
function walletTradeIn(q: string) {
  const wallet = q.replace(TX_HASH, " ").match(/\bwallet\s+(0x[0-9a-fA-F]{40})(?![0-9a-fA-F])/i)?.[1].toLowerCase();
  const token = wallet ? addressIn(q.replace(new RegExp(wallet, "gi"), " ")) : null;
  return wallet && token ? { wallet, token: token.toLowerCase() } : null;
}
/** How much of a holding a question wants to sell: "25%", "half" or "sell 1,500". All of it when it names none. */
function sizeOfSale(q: string) {
  const pct = q.match(/\b(\d{1,3}(?:\.\d{1,2})?)\s?%/)?.[1] ?? (/\bhalf\b/i.test(q) ? "50" : null);
  if (pct && Number(pct) > 0 && Number(pct) <= 100) return `&pct=${Number(pct)}`;
  const amount = q.match(/\bsell(?:ing)?\s+(\d[\d,]*(?:\.\d{1,18})?)\b(?!\s?%)/i)?.[1].replace(/,/g, "");
  return amount && Number(amount) > 0 ? `&amount=${amount}` : "";
}
function tradeIn(q: string) {
  const at = TRADE_WORDS.test(q) ? walletTradeIn(q) : null;
  if (!at) return null;
  if (/\b(buy|buying)\b/i.test(q)) {
    const usd = dollarsIn(q, 50_000);
    return usd ? `/trade/buy/${at.token}?wallet=${at.wallet}&usd=${usd}` : null;
  }
  return /\b(sell|selling|sale)\b/i.test(q) ? `/trade/sell/${at.token}?wallet=${at.wallet}${sizeOfSale(q)}` : null;
}
function saleIn(q: string) {
  const at = SELL_WORDS.test(q) && !tradeIn(q) ? walletTradeIn(q) : null;
  return at ? `/sell-check/${at.token}?wallet=${at.wallet}${sizeOfSale(q)}` : null;
}

// What a transaction would do before it's sent. The question has to carry the transaction (previewIn).
const PREVIEW_WORDS = /\b(previews?|previewing|simulat(e|es|ing|ion)|dry[- ]run|before (i|we|you) (sign|send)|would (this|it|that) revert)\b/i;
const TRANSFER_IN_WORDS = /(0x[0-9a-fA-F]{40})\s+(?:sends?|sending|transfers?|transferring|to send)\s+(\d+(?:\.\d{1,18})?)\s*(usdg|usdc|eth)\s+to\s+(0x[0-9a-fA-F]{40})(?![0-9a-fA-F])/i;
const USDC_BASE = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

/** Tx Preview's request in a question, as its ?request= value: the JSON it takes, or a transfer in words ("0x… sends 5
 * USDG to 0x…"). Null when the question doesn't ask for a preview or carries neither. */
function previewIn(q: string) {
  if (!PREVIEW_WORDS.test(q)) return null;
  const encoded = (request: unknown) => Buffer.from(JSON.stringify(request)).toString("base64url");
  const json = q.slice(q.indexOf("{"), q.lastIndexOf("}") + 1);
  if (json) {
    try {
      const request = JSON.parse(json);
      return isAddress(String(request.from), { strict: false }) && Array.isArray(request.calls) ? encoded(request) : null;
    } catch {
      return null;
    }
  }
  const m = q.match(TRANSFER_IN_WORDS);
  if (!m) return null;
  const [, from, amount, symbol, to] = m;
  const asset = symbol.toUpperCase();
  const decimals = asset === "ETH" ? 18 : 6;
  if ((amount.split(".")[1] ?? "").length > decimals) return null;
  const onBase = asset === "USDC" || (asset === "ETH" && /\bbase\b/i.test(q));
  const units = parseUnits(amount, decimals);
  const call =
    asset === "ETH"
      ? { to, data: "0x", value: String(units) }
      : { to: asset === "USDC" ? USDC_BASE : USDG.address.toLowerCase(), data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to.toLowerCase() as `0x${string}`, units] }), value: "0" };
  return encoded({ chain: onBase ? "base" : "robinhood", from: from.toLowerCase(), calls: [call] });
}

const PAYMENT_WORDS = /\b(paid|pay|payments?|settled?|settlement|receipt|x402)\b/i;
const ENDPOINT_WORDS = /\b(endpoints?|x402|402|payable|health|healthy|up|down)\b/i;
const SITE_WORDS = /\b(websites?|site|domains?|phishing|scam|legit|trust|trusted|safe)\b/i;
const DOMAIN = /\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/i;

const linkIn = (q: string) => q.match(HTTPS_URL)?.[0]?.replace(/[).,!?]+$/, "") ?? null;

const GATEWAY_PATHS: Record<string, (question: string) => string | null> = {
  "dev-wallet": (q) => {
    const address = addressIn(q);
    return address && DEV_WORDS.test(q) ? `/dev/${address}` : null;
  },
  "holders-bundles": (q) => {
    const address = addressIn(q);
    return address && HOLDER_WORDS.test(q) ? `/holders/${address}` : null;
  },
  "buyers-sellers": (q) => {
    const address = addressIn(q);
    return address && flowAsked(q) ? `/buyers/${address}${flowWindow(q)}` : null;
  },
  "token-report": (q) => {
    const address = addressIn(q);
    return address && REPORT_WORDS.test(q) ? `/report/${address}` : null;
  },
  "insider-check": (q) => {
    const address = addressIn(q);
    return address && INSIDER_WORDS.test(q) ? `/insider/${address}${INSIDER_FULL_WORDS.test(q) ? "?depth=full" : ""}` : null;
  },
  "address-profile": (q) => {
    const address = addressIn(q);
    return address ? `/address/${address}` : null;
  },
  "stock-token-gap": (q) => {
    const stock = GAP_WORDS.test(q) ? stockIn(q) : null;
    if (!stock) return null;
    return stock.address ? `/gap/${stock.address}` : `/gap?symbol=${stock.symbol}`;
  },
  "pool-depth": (q) => {
    const address = addressIn(q);
    return address && DEPTH_WORDS.test(q) ? `/depth/${address}${sizesIn(q)}` : null;
  },
  "sell-check": saleIn,
  "trade-check": tradeIn,
  "token-compare": compareIn,
  "token-chart": (q) => {
    const address = addressIn(q);
    return address && CHART_WORDS.test(q) ? `/chart/${address}${chartQueryIn(q)}` : null;
  },
  "tx-preview": (q) => {
    const request = previewIn(q);
    return request ? `/preview?request=${request}` : null;
  },
  "wallet-check": (q) => {
    const address = addressIn(q, false);
    return address && WALLET_CHECK_WORDS.test(q) ? `/wallet-check/${address}${/\bbase\b/i.test(q) ? "?chain=base" : ""}` : null;
  },
  "key-exposure": (q) => {
    const address = addressIn(q, false);
    return address && KEY_WORDS.test(q) ? `/exposure/${address}` : null;
  },
  "stock-company": (q) => {
    const stock = COMPANY_WORDS.test(q) ? stockIn(q) : null;
    if (!stock) return null;
    return "address" in stock ? `/company/${stock.address}` : `/company?symbol=${stock.symbol}`;
  },
  "macro-brief": (q) => (MACRO_WORDS.test(q) ? "/macro" : null),
  "public-data": publicDataIn,
  "payment-check": (q) => {
    const hash = q.match(TX_HASH)?.[0];
    if (!hash || !PAYMENT_WORDS.test(q)) return null;
    // "…to 0x… for 0.01 USDG" turns the answer into a yes or no on that receipt.
    const params = new URLSearchParams();
    const to = addressIn(q, false);
    const amount = q.replace(TX_HASH, " ").match(/(\d+(?:\.\d+)?)\s*(usdg|\$?autonomo)\b/i);
    if (to) params.set("to", to);
    if (amount) {
      params.set("amount", amount[1]);
      params.set("asset", amount[2].replace("$", "").toLowerCase());
    }
    const query = params.toString();
    return `/payment/${hash.toLowerCase()}${query ? `?${query}` : ""}`;
  },
  "gas-now": (q) => (/\bgas\b/i.test(q) ? "/gas" : null),
  "endpoint-health": (q) => {
    const url = linkIn(q);
    return url && ENDPOINT_WORDS.test(q) ? `/endpoint?url=${encodeURIComponent(url)}` : null;
  },
  "website-check": (q) => {
    const target = linkIn(q) ?? q.replace(TX_HASH, " ").match(DOMAIN)?.[0] ?? null;
    return target && SITE_WORDS.test(q) ? `/site?url=${encodeURIComponent(target)}` : null;
  },
  "new-launches": () => "/launches?limit=10",
  "token-risk": (q) => {
    const address = addressIn(q);
    return address ? `/risk/${address}` : null;
  },
  "token-lookup": (q) => {
    const address = addressIn(q);
    return address ? `/price/${address}` : null;
  },
  "tx-explainer": (q) => {
    const hash = q.match(TX_HASH)?.[0];
    return hash ? `/tx/${hash.toLowerCase()}` : null;
  },
  "wallet-portfolio": (q) => {
    const address = addressIn(q, false);
    return address ? `/portfolio/${address}` : null;
  },
  "trader-profile": (q) => {
    const address = addressIn(q, false);
    return address ? `/trader/${address}` : null;
  },
  "page-reader": (q) => {
    const url = q.match(HTTPS_URL)?.[0]?.replace(/[).,!?]+$/, "");
    return url ? `/page?url=${encodeURIComponent(url)}` : null;
  },
  "ostrapad-offer-finder": (q) => `/offers?q=${encodeURIComponent(q.trim().slice(0, 200))}`,
  "tokyo-futuro-job-finder": (q) => `/jobs?q=${encodeURIComponent(q.trim().slice(0, 200))}`,
};

// The path to call after /x/<slug>, shown to outside agents (MCP server, /api/v1/gateways).
export const GATEWAY_USAGE: Record<string, string> = {
  "new-launches": "/launches?limit=10",
  "token-risk": "/risk/<token contract address>",
  "token-lookup": "/price/<token contract address>",
  "tx-explainer": "/tx/<transaction hash>",
  "wallet-portfolio": "/portfolio/<wallet address>",
  "trader-profile": "/trader/<wallet address> (Robinhood Chain; the trades seen since the Smart Money index started, at most 30 days; optional: ?sort=size for the largest positions first)",
  "page-reader": "/page?url=<url-encoded https:// link>",
  "ostrapad-offer-finder": "/offers?q=<what you need done>",
  "tokyo-futuro-job-finder": "/jobs?q=<the work you're after> (optional: &min_reward=<ZENI>&max_reward=<ZENI>&sort=new|reward&limit=<1-20>&agent_id=<ERC-8004 id>)",
  "dev-wallet": "/dev/<token contract address>",
  "holders-bundles": "/holders/<token contract address>",
  "buyers-sellers": "/buyers/<token contract address> (Robinhood Chain; optional: ?window=1h|24h|7d, 24h when left out)",
  "token-report": "/report/<token contract address> (optional: ?since=<unix seconds> for the creator's token moves after that time)",
  "address-profile": "/address/<any address> (optional: ?chain=base)",
  "stock-token-gap": "/gap?symbol=<ticker> or /gap/<Stock Token address> (Robinhood Chain only; optional: &explain=1 or ?explain=1)",
  "pool-depth": "/depth/<token contract address> (Robinhood Chain only; optional: ?sizes=<up to 6 dollar sizes, 10 to 50000, separated by commas>)",
  "sell-check": "/sell-check/<token contract address>?wallet=<wallet address> (Robinhood Chain only; wallet is the one that holds the tokens; optional: &pct=<share of what it holds, 100 when left out> or &amount=<number of tokens>, &max_cost_pct=<loss in percent to flag, 5 when left out>)",
  "trade-check": "/trade/buy/<token contract address>?wallet=<wallet address>&usd=<dollars> or /trade/sell/<token contract address>?wallet=<wallet address> (Robinhood Chain only; wallet is the one that will sign; optional on a buy: &pay=auto|eth|usdg; on a sale: &pct=<share> or &amount=<number of tokens>, &receive=auto|eth|usdg; on both: &slippage_bps=<1 to 500>, &max_cost_pct=<loss in percent to flag>; answers in up to 25 seconds)",
  "token-compare": "/compare?tokens=<2 to 10 token contract addresses, separated by commas> (Robinhood Chain only; optional: &usd=<dollars to compare for, 1 to 10000, 100 when left out>)",
  "insider-check": "/insider/<token contract address> (the Robinhood Chain launchpad only; optional: ?depth=full adds twins; answers in up to 50 seconds; priced above the default per-call cap of 0.5 USDG)",
  "token-chart": "/chart/<token contract address> (Robinhood Chain only; optional: ?interval=1m|5m|15m|1h|4h|1d&limit=<1 to 500>&indicators=<up to 6 of sma<n>, ema<n>, rsi, macd, atr, vwap>)",
  "wallet-check": "/wallet-check/<wallet address> (optional: ?chain=base)",
  "key-exposure": "/exposure/<wallet or Safe address>",
  "stock-company": "/company?symbol=<ticker> or /company/<Stock Token address> (Robinhood's Stock Tokens only)",
  "macro-brief": "/macro",
  "public-data": "/data/sec?ticker=<ticker> or /data/ofac?address=<any address> or /data/bls?series=<BLS series ids> or /data/treasury?days=<days> (sec: add &what=figures for key figures; bls: 1 to 5 series ids, separated by commas; treasury: 1 to 20 days)",
  "tx-preview": '/preview?request=<URL-encoded JSON: {"chain":"robinhood","from":"0x…","calls":[{"to":"0x…","data":"0x…","value":"0"}]}> (1 to 3 unsigned calls, value in wei, chain robinhood or base; or POST the same JSON to /preview)',
  "payment-check": "/payment/<transaction hash> (optional: ?to=<address>&amount=<number>&asset=usdg|autonomo)",
  "gas-now": "/gas",
  "endpoint-health": "/endpoint?url=<url-encoded https:// link> (optional: &method=POST)",
  "website-check": "/site?url=<website link or domain>",
  "safe-swap": "/swap/quote?token_in=<token contract address>&token_out=<token contract address>&amount_in=<amount in the token's smallest unit>&taker=<the wallet that will swap> (optional: &slippage_bps=<basis points, 100 when left out, at most 500>; then build it with /swap/build/<quote_id>)",
  // Creator APIs, from their listing and a paid test call.
  "stoa-safety": "/<token contract address>",
  kestrel: "/<contract address> (a contract with verified source on Robinhood Chain; one it can't scan is an error and isn't charged)",
  "stoa-quote": "/quote?chain=robinhood&sellToken=<token contract address, or native for ETH>&buyToken=<token contract address>&amount=<amount in the sell token's smallest unit> (optional: &taker=<wallet> for ready-to-sign swap calldata)",
};

// What each gateway needs when the question doesn't include it.
export const MISSING_INPUT: Record<string, string> = {
  "dev-wallet": "a token contract address, and the word creator or dev",
  "holders-bundles": "a token contract address, and the word holders or bundles",
  "buyers-sellers": "a token contract address, and the word buyers or sellers",
  "token-report": "a token contract address, and the word report",
  "address-profile": "an address",
  "stock-token-gap": "a ticker such as AAPL or a Stock Token's address, and the word gap",
  "pool-depth": "a token contract address, and the word depth or slippage",
  "sell-check": "a token contract address, the word wallet with the address that holds it, and a question like can it sell",
  "trade-check": "a token contract address, the word wallet with the address that will sign, the word prepare, and buy with a dollar amount or sell",
  "token-compare": "2 to 10 token contract addresses, and the word compare",
  "token-chart": "a token contract address, and the word chart or candles",
  "insider-check": "a token contract address, and the word insiders or exempted",
  "wallet-check": "a wallet address, and a word like sanctions or approvals",
  "key-exposure": "a wallet or Safe address, and the words public key",
  "stock-company": "a ticker such as AAPL or a Stock Token's address, and a word like company, filings or insiders",
  "macro-brief": "a word like inflation, unemployment or yield curve",
  "public-data": "BLS series ids and the word series, an address and the word OFAC, a ticker and the word SEC, or the words yield curve",
  "tx-preview": "the word preview and the transaction: its JSON (chain, from, calls), or a transfer such as 0x… sends 5 USDG to 0x…",
  "payment-check": "a transaction hash, and the word payment",
  "gas-now": "the word gas",
  "endpoint-health": "an https:// link, and the word endpoint or x402",
  "website-check": "a website link or domain, and a word like safe or legit",
  "token-risk": "a token contract address",
  "token-lookup": "a token contract address",
  "tx-explainer": "a transaction hash",
  "wallet-portfolio": "a wallet address",
  "trader-profile": "a wallet address",
  "page-reader": "an https:// link",
};

// A question that shows off each known gateway; others get a generic one built from their name.
const EXAMPLE_QUESTIONS: Record<string, string> = {
  "new-launches": "What are the newest token launches?",
  "token-risk": "Is $AUTONOMO safe? Run a rug-risk check",
  "token-lookup": "What's the current price of $AUTONOMO?",
  "tx-explainer": "Explain transaction 0x7bd85b4da40a3cf8f5445faa3affac958661f33e4f3790abe288161af6615f07",
  "wallet-portfolio": "What does wallet 0xde87838695ba7151ae93ca24c96b2f5334f4988b hold?",
  "trader-profile": "What has wallet 0x992fa058ee0285461c262491626ec9f2d897436e traded on Robinhood Chain, and did it make money?",
  "page-reader": "Read this page: https://autonomo.fun/docs",
  "ostrapad-offer-finder": "Find an Ostrapad agent that writes a protocol risk report",
  "tokyo-futuro-job-finder": "Find a Tokyo Futuro job about counting payouts on the job board",
  "dev-wallet": "What did the creator of $AUTONOMO do with their tokens?",
  "holders-bundles": "Who holds $AUTONOMO? Check holders, bundles and snipers",
  "buyers-sellers": "Who is buying and who is selling $AUTONOMO today?",
  "token-report": "Give me a full report on $AUTONOMO",
  "address-profile": "What kind of address is 0x92a99FBD386F87277b6009BFF4C56728Ec5f7354?",
  "stock-token-gap": "What is the price gap on the AAPL stock token?",
  "pool-depth": "What is the pool depth of $AUTONOMO? What would a $100 buy lose to slippage?",
  // The burn address stands in for a holder: its tokens never move. The buy is for the wallet that covers gas for payments.
  "sell-check": "What would wallet 0x000000000000000000000000000000000000dEaD get if it could sell 10,000 $AUTONOMO now?",
  "trade-check": "Check a $5 buy of $AUTONOMO for wallet 0x68aa21699247a5f0b90661c50004e426507fe9f8 and prepare it to sign",
  "token-compare": "Compare $AUTONOMO and 0x39dbed3a2bd333467115de45665cc57f813c4571 for a $100 buy",
  "token-chart": "Show me the hourly chart of $AUTONOMO with RSI and EMA 20",
  "insider-check": "Who really controls $AUTONOMO's launch? Run an insider check",
  "wallet-check": "Is 0x098b716b8aaf21512996dc57eb0615e2383e2f96 on a sanctions list, and what approvals has it left open?",
  "key-exposure": "Is the public key of 0x92a99FBD386F87277b6009BFF4C56728Ec5f7354 already visible on chain?",
  "stock-company": "What has the company behind the AAPL stock token filed lately, and are insiders selling?",
  "safe-swap": "Quote a swap of 10 USDG to $AUTONOMO for wallet 0x92a99FBD386F87277b6009BFF4C56728Ec5f7354, and check the token first",
  "stoa-safety": "Can $AUTONOMO be sold again, and what tax does it charge?",
  "stoa-quote": "What would a swap of 10 USDG to $AUTONOMO give right now?",
  "kestrel": "Does a known exploit work on $AUTONOMO's contract? Ask Kestrel",
  "paparazzi": "What's the latest news on Robinhood Chain?",
  "latens-size": "How much GPU memory does llama-3.3-70b need, and what does it cost to rent?",
  "macro-brief": "What are US inflation and the yield curve doing right now?",
  "public-data": "Get the BLS series CUUR0000SA0 and LNS14000000",
  "tx-preview": "Preview this before I sign: 0x92a99FBD386F87277b6009BFF4C56728Ec5f7354 sends 0.01 USDG to 0x68aa21699247a5f0b90661c50004e426507fe9f8",
  "payment-check": "Did this payment settle? 0x01295eba2c428270708417f658d9a4a2f0fb08bfecd1d1229e0b0752c7bfd612",
  "gas-now": "What does gas cost on Robinhood Chain right now?",
  "endpoint-health": "Is this x402 endpoint up and payable? https://autonomo.fun/x/token-lookup",
  "website-check": "Is the website autonomo.fun safe?",
};

export function exampleQuestion(slug: string, name: string) {
  return EXAMPLE_QUESTIONS[slug] ?? `Use ${name}`;
}

export function gatewayPath(slug: string, question: string) {
  const path = GATEWAY_PATHS[slug];
  return path ? path(question) : "";
}

/** Keywords for gateways that need an input the plain keyword search wouldn't see. */
export function intentKeywords(question: string) {
  // The transaction to preview holds addresses of its own, which say nothing about which API to pick.
  if (previewIn(question)) return ["preview", "simulate"];
  const extra: string[] = [];
  const hasAddress = ADDRESS.test(question.replace(TX_HASH, " "));
  const hasLink = HTTPS_URL.test(question);
  // A link or a domain with a word like "safe" is a question about the website, not about a token.
  const aboutSite = SITE_WORDS.test(question) && (hasLink || (!hasAddress && DOMAIN.test(question.replace(TX_HASH, " "))));
  const aboutToken = hasAddress || AUTONOMO_NAME.test(question);
  const aboutPayment = TX_HASH.test(question) && PAYMENT_WORDS.test(question);
  if (TX_HASH.test(question)) extra.push(...(aboutPayment ? ["payment", "check", "settle"] : ["transaction", "explain", "explainer"]));
  if (hasLink && ENDPOINT_WORDS.test(question)) extra.push("endpoint", "health", "payable");
  else if (aboutSite) extra.push("website", "check", "domain", "phishing");
  else if (hasLink) extra.push("page", "read", "reader", "text");
  if (/\bgas\b/i.test(question)) extra.push("gas");
  if (/\b(ostrapad|hire|freelancers?)\b/i.test(question)) extra.push("ostrapad", "offer", "finder");
  if (/\b(tokyo|futuro|zeni)\b/i.test(question)) extra.push("tokyo", "futuro", "job", "finder");
  // These three are settled by now; an address beside them is a detail of the question, not a token to look up.
  if (aboutPayment || aboutSite || (hasLink && ENDPOINT_WORDS.test(question))) return extra;
  // BLS series ids, a wallet's sanctions and approvals, U.S. macro and the company behind a Stock Token are each named
  // by words of their own, so they come before the token questions an address or a ticker would otherwise go to.
  if (blsSeriesIn(question).length) return [...extra, "public", "data", "bls", "series"];
  if (hasAddress && KEY_WORDS.test(question)) return [...extra, "key", "exposure"];
  if (hasAddress && WALLET_CHECK_WORDS.test(question)) {
    const listOnly = SANCTION_WORDS.test(question) && !BEYOND_SANCTIONS.test(question);
    return [...extra, ...(listOnly ? ["ofac", "sanctions", "public", "data"] : ["wallet", "check", "sanctions", "approvals"])];
  }
  // A comparison names two tokens or more; a wallet's own trade names the wallet too. Each has one API.
  if (compareIn(question)) return [...extra, "token", "compare"];
  if (tradeIn(question)) return [...extra, "trade", "check", "prepare"];
  if (saleIn(question)) return [...extra, "sell", "check"];
  if (!hasAddress && MACRO_WORDS.test(question)) {
    const byDay = /\b\d{1,2}\s*(business |trading )?days?\b/i.test(question);
    return [...extra, ...(byDay ? ["treasury", "public", "data"] : ["macro", "inflation", "rates", "brief"])];
  }
  // Beside a token's address, "insiders" asks Insider Check about a launch; beside a ticker alone, a company's insiders.
  const companyAsked = COMPANY_WORDS.test(aboutToken ? question.replace(/\binsiders?\b/gi, " ") : question);
  if (companyAsked && stockIn(question) && !(aboutToken && REPORT_WORDS.test(question))) return [...extra, "stock", "company", "sec", "filings"];
  // A report covers the creator and the holders too, so asking for one wins over either. A ticker and no address is a
  // Stock Token: no other API reads tickers.
  // Depth words name one API, so they win over every other, a report aside. Insider words come first: "full depth"
  // there means Insider Check's deeper read, not a pool.
  if (aboutToken && INSIDER_WORDS.test(question) && !REPORT_WORDS.test(question)) extra.push("insider", "check", "control");
  // "Is smart money buying 0x…?" is about that token's buyers, not about one wallet's record.
  else if (hasAddress && TRADER_WORDS.test(question) && !REPORT_WORDS.test(question) && !flowAsked(question)) extra.push("trader", "trading", "record");
  else if (aboutToken && DEPTH_WORDS.test(question) && !REPORT_WORDS.test(question)) extra.push("pool", "depth");
  else if (aboutToken && CHART_WORDS.test(question) && !REPORT_WORDS.test(question)) extra.push("token", "chart", "candles");
  else if (GAP_WORDS.test(question) && stockIn(question) && !(aboutToken && (REPORT_WORDS.test(question) || DEV_WORDS.test(question) || HOLDER_WORDS.test(question)))) extra.push("stock", "gap");
  else if (aboutToken && REPORT_WORDS.test(question)) extra.push("token", "report");
  else if (aboutToken && DEV_WORDS.test(question)) extra.push("dev", "wallet", "tracker", "creator");
  else if (aboutToken && HOLDER_WORDS.test(question)) extra.push("holders", "bundles", "snipers");
  else if (aboutToken && flowAsked(question)) extra.push("buyers", "sellers");
  else if (hasAddress && PROFILE_WORDS.test(question)) extra.push("address", "profile");
  else if (/\b(safe|rug|risk|scam|legit)\b/i.test(question)) extra.push("risk", "rug");
  else if (hasAddress && /\b(wallet|portfolio|holdings?|holds?|balances?|owns?)\b/i.test(question)) extra.push("wallet", "portfolio");
  // A token by address, or $AUTONOMO by name, with nothing more specific asked: its price, from Token Lookup.
  else if (aboutToken) extra.push("token", "price", "lookup");
  return extra;
}

const usd = (n: number) => (n >= 0.01 ? `$${n.toFixed(4)}` : `$${n.toPrecision(3)}`);

const compactUsd = (n: number) =>
  n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(1)}K` : n >= 10 ? `$${n.toFixed(0)}` : `$${n.toFixed(2)}`;

/** A company's figure in its own unit: $478.8B, $8.98 a share, 3.8T TWD. */
function money(v: { value?: unknown; unit?: unknown } | null | undefined) {
  if (!v || typeof v.value !== "number") return null;
  const n = v.value;
  const unit = String(v.unit ?? "");
  const currency = unit.replace(/\/shares$/, "");
  const sign = n < 0 ? "-" : "";
  const a = Math.abs(n);
  const body = unit.endsWith("/shares") ? a.toFixed(2) : a >= 1e12 ? `${(a / 1e12).toFixed(2)}T` : a >= 1e9 ? `${(a / 1e9).toFixed(1)}B` : a >= 1e6 ? `${(a / 1e6).toFixed(1)}M` : a.toLocaleString("en-US");
  return currency === "USD" ? `${sign}$${body}` : `${sign}${body} ${currency}`;
}

const amountText = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 4 });

/** A company's key figures for one period, in one line: "Year to 2026-09-26: revenue $478.8B · net income …". */
function figuresLine(label: string, group: Record<string, any> | null | undefined) {
  if (!group) return "";
  const end = Object.values(group).find((v) => v?.periodEnd)?.periodEnd;
  const parts = [
    money(group.revenue) && `revenue ${money(group.revenue)}`,
    money(group.netIncome) && `net income ${money(group.netIncome)}`,
    money(group.epsDiluted) && `EPS ${money(group.epsDiluted)}`,
  ].filter(Boolean);
  return end && parts.length ? `${label} to ${end}: ${parts.join(" · ")}` : "";
}

const yields = (c: Record<string, any>) => ["3m", "2y", "10y", "30y"].filter((k) => typeof c[k] === "number").map((k) => `${k} ${c[k]}%`).join(" · ");

/**
 * A Token Report's builder card from HEY Research Lab, in one line: HEY's own status words and always its link, which is
 * HEY's one condition of use. A count HEY didn't measure is left out, never shown as 0. When the project names another
 * contract, the line says the research is about the project and gives none of its activity as this token's.
 */
function builderLine(b: Record<string, any> | null | undefined): string {
  if (!b || typeof b.link !== "string" || typeof b.status !== "string") return "";
  if (b.appliesToToken === false) return `Builder, from HEY Research Lab: ${b.project ?? "the project"} names another contract, so its research is about the project, not this token · ${b.link}`;
  const ships = typeof b.ships30d === "number" ? ` · ${b.ships30d} meaningful ship${b.ships30d === 1 ? "" : "s"} in 30 days` : "";
  return `Builder, from HEY Research Lab: ${b.status}${b.verifiedBuilder ? " · Verified Builder" : ""}${ships} · ${b.link}`;
}

/** A short answer from the data an API returned: a list for launch feeds, a sentence for prices. */
export function answerFrom(data: unknown): string {
  if (data && typeof data === "object") {
    const d = data as Record<string, any>;
    // Token Report: the light and the facts behind it, then the numbers. Checked before the Risk Checker's shape,
    // which a report's risk block also has.
    if (d.verdict && typeof d.verdict.light === "string" && d.token?.address) {
      const name = d.token.symbol ? `$${d.token.symbol}` : "This token";
      const facts = Array.isArray(d.verdict.facts) ? d.verdict.facts.map((f: string) => `• ${f}`) : [];
      const numbers = [
        typeof d.price?.marketCapUsd === "number" ? `${compactUsd(d.price.marketCapUsd)} mcap` : "",
        typeof d.price?.change24hPercent === "number" ? `${d.price.change24hPercent >= 0 ? "+" : ""}${d.price.change24hPercent.toFixed(1)}% in 24 h` : "",
        typeof d.holders?.count === "number" ? `${d.holders.count.toLocaleString("en-US")} holders` : "",
        typeof d.risk?.level === "string" ? `risk ${d.risk.level}` : "",
      ].filter(Boolean).join(" · ");
      return [`${name}: ${d.verdict.light.toUpperCase()}`, ...facts, numbers, builderLine(d.builder), d.disclaimer ?? "Data, not financial advice."]
        .filter(Boolean)
        .join("\n");
    }
    // Insider Check: its two answers, then the reasons behind them, the strongest first.
    if (d.verdict && typeof d.verdict.control === "string" && typeof d.verdict.serial === "string") {
      const name = d.symbol ? `$${d.symbol}` : "This token";
      const said = (v: string) => v.replace("_", " ");
      const order = ["proven", "probable", "possible"];
      const reasons = (Array.isArray(d.verdict.reasons) ? [...d.verdict.reasons] : [])
        .sort((a: Record<string, any>, b: Record<string, any>) => order.indexOf(a.strength) - order.indexOf(b.strength))
        .slice(0, 5)
        .map((r: Record<string, any>) => `• ${r.strength}: ${r.text}`);
      const late = Array.isArray(d.checks?.incomplete) && d.checks.incomplete.length ? `Not read in time: ${d.checks.incomplete.join(", ")}.` : "";
      return [
        `${name}: does the launcher control other wallets? ${said(d.verdict.control)}. Has it launched before? ${said(d.verdict.serial)}.`,
        ...reasons,
        late,
        "None found never means clean. Data, not financial advice.",
      ].filter(Boolean).join("\n");
    }
    // Wallet Check: its own sentence, then the listing, listed counterparties and the riskiest approvals.
    if (d.sanctions && typeof d.sanctions.listed === "boolean" && d.approvals && typeof d.summary === "string") {
      const lines: string[] = [d.summary];
      for (const e of (d.sanctions.entries ?? []).slice(0, 2)) lines.push(`• OFAC lists it under ${e.name}${e.programs?.length ? ` (${e.programs.join(", ")})` : ""}`);
      for (const c of (d.exposure?.listedCounterparties ?? []).slice(0, 2)) lines.push(`• Dealt with ${c.address}, listed under ${(c.listedAs ?? []).join(", ")}: ${c.sent} sent, ${c.received} received`);
      for (const a of (d.approvals.live ?? []).slice(0, 3)) {
        const what = a.kind === "nft_all" ? `every item of ${a.symbol ?? "a collection"}` : `${typeof a.amount === "number" ? amountText(a.amount) : a.amount} ${a.symbol ?? "tokens"}`;
        const now = typeof a.at_risk === "number" ? `, ${amountText(a.at_risk)} at risk now` : "";
        const flags = (a.flags ?? []).filter((f: Record<string, any>) => f.severity !== "low").map((f: Record<string, any>) => String(f.code).replace(/_/g, " "));
        lines.push(`• ${what} approved to ${a.spender?.name ?? a.spender?.address}${now}${flags.length ? ` (${flags.join(", ")})` : ""}`);
      }
      const listed = Date.parse(d.sanctions.list?.publishedAt ?? "");
      if (Number.isFinite(listed)) lines.push(`OFAC's list of ${new Date(listed).toISOString().slice(0, 10)}${d.sanctions.list.stale ? ", kept from an earlier read" : ""}.`);
      return lines.join("\n");
    }
    // Key Exposure: its own sentence, the chains it couldn't read in full, and what a visible key isn't.
    if (typeof d.verdict === "string" && Array.isArray(d.chainsRead) && typeof d.summary === "string") {
      const missed = d.chainsIncomplete?.length ? `Not read in full: ${d.chainsIncomplete.join(", ")}.` : "";
      const normal = d.verdict === "visible" ? "A visible public key is normal for a wallet in use. It isn't a leaked private key." : "";
      return [d.summary, missed, normal].filter(Boolean).join("\n");
    }
    // Stock Company: who it is, what stands out in its filings, its latest figures, what insiders did on the market.
    if (d.company && typeof d.company.cik === "number" && d.filings && d.insiders) {
      const c = d.company;
      const lines = [`${c.name}${d.token?.symbol ? ` (${d.token.symbol} Stock Token)` : ""}${c.exchanges?.length ? `, ${c.exchanges.join(", ")}` : ""}${c.industry ? ` · ${c.industry}` : ""}`];
      for (const f of (d.flags ?? []).slice(0, 3)) lines.push(`⚠ ${f.text} (${f.form}, filed ${f.filed})`);
      lines.push(figuresLine("Year", d.figures?.latestYear), figuresLine("Quarter", d.figures?.latestQuarter));
      const m = d.insiders.openMarket;
      if (m) {
        const side = (s: Record<string, number>, word: string) => `${s.transactions} ${word}${s.transactions === 1 ? "" : "s"}${s.transactions ? ` (${compactUsd(s.valueUsd)})` : ""}`;
        const read = d.insiders.complete ? "" : `, from ${d.insiders.filingsRead} of ${d.insiders.filings} filings`;
        lines.push(`Insiders on the market, ${d.insiders.windowDays} days: ${side(m.buys, "buy")} · ${side(m.sells, "sell")}${m.sellsUnderPlan ? `, ${m.sellsUnderPlan} under a 10b5-1 plan` : ""}${read}`);
      }
      const last = d.filings.recent?.[0];
      if (last) lines.push(`Latest filing: ${last.name ?? last.form}, ${last.filed}`);
      lines.push("From its SEC filings. Data, not financial advice.");
      return lines.filter(Boolean).join("\n");
    }
    // Macro Brief: inflation, jobs and the yield curve, each with its period, then the notice BLS asks for.
    if (d.inflation && d.labor && d.rates !== undefined && Array.isArray(d.notices)) {
      const i = d.inflation;
      const u = d.labor.unemploymentRate;
      const p = d.labor.payrollsChange;
      const r = d.rates;
      const lines = [
        i.cpiYoY ? `US inflation (${i.cpiYoY.period}): CPI ${i.cpiYoY.value}% a year${i.coreCpiYoY ? ` · core ${i.coreCpiYoY.value}%` : ""}${i.cpiMoM ? ` · ${i.cpiMoM.value}% on the month` : ""}` : "",
        u ? `Jobs (${u.period}): unemployment ${u.value}%${typeof u.previous === "number" ? ` (${u.previous}% before)` : ""}${p ? ` · payrolls ${p.value >= 0 ? "+" : ""}${p.value}k${p.preliminary ? " (preliminary)" : ""}` : ""}` : "",
        r ? `Treasury yields (${r.date}): ${yields(r.yields ?? {})}${typeof r.spreadsBps?.["10y-2y"] === "number" ? `; 10y-2y ${r.spreadsBps["10y-2y"] >= 0 ? "+" : ""}${r.spreadsBps["10y-2y"]} bps${r.inverted?.["10y-2y"] ? " (inverted)" : ""}` : ""}` : "",
        d.stale ? "Kept from an earlier read: an agency didn't answer just now." : "",
        d.notices[0],
      ];
      return lines.filter(Boolean).join("\n");
    }
    // Public Data: each agency's answer in a few lines, then its notices.
    if (d.sourceInfo && typeof d.source === "string" && Array.isArray(d.notices)) {
      const lines: string[] = [];
      if (d.source === "ofac") {
        lines.push(d.listed ? `${d.address} is on OFAC's sanctions list: ${(d.entries ?? []).map((e: Record<string, any>) => e.name).join(", ")}.` : `${d.address} isn't on OFAC's sanctions list (which isn't exhaustive).`);
      } else if (d.source === "bls") {
        for (const s of (d.series ?? []).slice(0, 5)) {
          const [now, before] = s.points ?? [];
          lines.push(now ? `${s.id}: ${now.value} (${now.period}${now.preliminary ? ", preliminary" : ""})${before ? `, ${before.value} the month before` : ""}` : `${s.id}: no monthly data`);
        }
      } else if (d.source === "treasury") {
        for (const c of (d.curves ?? []).slice(0, 5)) lines.push(`${c.date}: ${yields(c)}`);
      } else if (d.source === "sec") {
        lines.push(`${d.company?.name ?? d.ticker} (${d.ticker}), from its SEC filings:`);
        for (const f of (d.flags ?? []).slice(0, 3)) lines.push(`⚠ ${f.text} (${f.form}, filed ${f.filed})`);
        if (d.what === "figures") lines.push(figuresLine("Year", d.figures?.latestYear) || "No figures tagged in its filings.", figuresLine("Quarter", d.figures?.latestQuarter));
        else for (const f of (d.filings ?? []).slice(0, 5)) lines.push(`• ${f.filed} ${f.name ?? f.form}`);
      }
      return [...lines, ...d.notices].filter(Boolean).join("\n");
    }
    // Address Profile: its own sentence, which already carries any high warning, then the cautions.
    if (typeof d.kind === "string" && d.activity && typeof d.summary === "string" && Array.isArray(d.flags)) {
      const cautions = d.flags.filter((f: Record<string, any>) => f.severity !== "high").map((f: Record<string, any>) => `• ${f.text}`);
      return [d.summary, ...cautions].join("\n");
    }
    // Stock Token Gap: the gap, the two prices, then the note. Without a value (STOCK_REFERENCE_MODE=address), the
    // reference is named by its feed.
    if (d.reference && d.pool && typeof d.state === "string" && "gap_pct" in d) {
      const gap = typeof d.gap_pct === "number" ? `${d.gap_pct > 0 ? "+" : ""}${d.gap_pct.toFixed(2)}%` : "not available";
      const reference = typeof d.reference.priceUsd === "number" ? `$${d.reference.priceUsd.toFixed(2)}` : d.reference.feed ?? d.reference.url;
      return [
        `${d.token?.symbol ?? "Stock Token"} gap: ${gap} (${d.state})`,
        `Pool $${Number(d.pool.priceUsd).toFixed(2)} · ${d.reference.source} reference ${reference}`,
        d.note,
        d.disclaimer,
      ].filter(Boolean).join("\n");
    }
    // Tx Preview: what it would do, then what to look at.
    if (d.outcome && Array.isArray(d.outcome.calls) && Array.isArray(d.balance_changes)) {
      const warnings = Array.isArray(d.warnings) ? d.warnings.map((w: Record<string, any>) => `⚠ ${w.text}`) : [];
      return [d.outcome.result === "revert" ? "It would revert." : "It would succeed.", d.explanation, ...warnings, `True for block ${d.block}; not a security audit. ${d.note}`].filter(Boolean).join("\n");
    }
    // Token Chart: where the price is and went over the candles, the newest indicator values, the pools.
    if (Array.isArray(d.candles) && typeof d.interval === "string" && d.coverage && typeof d.coverage.complete === "boolean") {
      const name = d.token?.symbol ? `$${d.token.symbol}` : "This token";
      const candles = d.candles as Record<string, number>[];
      const lines = [`${name}, ${candles.length} candles of ${d.interval} on Robinhood Chain, block ${d.block}:`];
      if (candles.length) {
        const [first, last] = [candles[0], candles[candles.length - 1]];
        const change = first.open > 0 ? ((last.close - first.open) / first.open) * 100 : null;
        const high = Math.max(...candles.map((c) => c.high));
        const low = Math.min(...candles.map((c) => c.low));
        const volume = candles.reduce((sum, c) => sum + (c.volume_usd ?? 0), 0);
        const since = change === null ? "" : `, ${change >= 0 ? "+" : ""}${change.toFixed(1)}% since ${usd(first.open)}`;
        lines.push(`Last ${usd(last.close)}${since} · high ${usd(high)} · low ${usd(low)} · volume ${compactUsd(volume)}`);
      } else lines.push("No trades in this window.");
      const latest = Object.entries((d.indicators ?? {}) as Record<string, unknown[]>).map(([key, values]) => {
        const v = Array.isArray(values) ? values[values.length - 1] : null;
        if (typeof v === "number") return `${key.toUpperCase()} ${key === "rsi" ? v.toFixed(1) : usd(v)}`;
        const m = v as Record<string, number> | null;
        if (m && typeof m.macd === "number") return `MACD ${m.macd.toPrecision(3)} (signal ${typeof m.signal === "number" ? m.signal.toPrecision(3) : "n/a"})`;
        return `${key.toUpperCase()} needs more history`;
      });
      if (latest.length) lines.push(latest.join(" · "));
      if (Array.isArray(d.pools) && d.pools.length > 1) {
        const share = (p: Record<string, any>) => (typeof p.volume_share === "number" ? ` ${Math.round(p.volume_share * 100)}%` : "");
        lines.push(`Pools: ${d.pools.map((p: Record<string, any>) => `${p.venue === "curve" ? "launchpad curve" : "Uniswap v4"} vs ${p.paired_with}${share(p)}`).join(" · ")}`);
      }
      // It also trades where the chart doesn't read: how much of it these candles hold. Otherwise older trades are missing.
      const elsewhere = Array.isArray(d.coverage.not_read) ? (d.coverage.not_read as Record<string, any>[]).slice(0, 3).map((o) => `${o.paired_with} on ${o.exchange}`) : [];
      const held = typeof d.coverage.volume_read_percent === "number" ? `These candles hold ${d.coverage.volume_read_percent}% of its last day's volume. ` : "";
      if (elsewhere.length) lines.push(`${held}It also trades against ${elsewhere.join(", ")}, which isn't in here.`);
      else if (!d.coverage.complete) lines.push("Older trades are still being read: the first candles may miss some.");
      lines.push("Data, not financial advice.");
      return lines.join("\n");
    }
    // Sell Check and Trade Check: the verdict, what would arrive, then every check that isn't fine.
    if (typeof d.verdict === "string" && Array.isArray(d.checks) && typeof d.wallet === "string" && d.token?.address) {
      const name = d.token.symbol ? `$${d.token.symbol}` : "the token";
      const pct = (n: unknown) => (typeof n === "number" ? `${n.toFixed(1)}%` : "?");
      const many = (n: unknown) => (typeof n !== "number" ? "?" : n > 0 && n < 1 ? n.toPrecision(3) : amountText(n));
      const worth = (n: unknown) => (typeof n === "number" ? ` (${compactUsd(n)})` : "");
      const verdict = d.verdict.replace("_", " ");
      const open = d.checks.filter((c: Record<string, any>) => c.status !== "ok").slice(0, 5).map((c: Record<string, any>) => `• ${c.text}`);
      const lines: string[] = [];
      if (d.side === "buy") {
        lines.push(`Buying ${name} with ${many(d.pays?.amount)} ${d.pays?.in ?? ""}${worth(d.pays?.usd)}: ${verdict}.`);
        if (d.receives) lines.push(`About ${many(d.receives.amount)} would arrive${worth(d.receives.usd)}.${d.sold_back ? ` Selling it right back would lose ${pct(d.sold_back.lost_pct)} in all.` : ""}`);
      } else if (d.side === "sell") {
        lines.push(`Selling ${many(d.sells?.amount)} ${name}: ${verdict}.`);
        if (typeof d.receives?.amount === "number") lines.push(`About ${many(d.receives.amount)} ${d.receives.in} would arrive${worth(d.receives.usd)}, ${pct(d.receives.lost_pct)} under its value.`);
      } else {
        lines.push(`Can this wallet sell ${name} now? ${verdict[0].toUpperCase()}${verdict.slice(1)}.`);
        if (d.simulated) lines.push(`Run in a simulator, ${many(d.simulated.sold)} would bring about ${many(d.simulated.receives)} ${d.simulated.in}${d.simulated.then ? `, and that sold on ${many(d.simulated.then.receives)} ${d.simulated.then.in}${worth(d.simulated.then.receives_usd)}` : worth(d.simulated.receives_usd)}.`);
        const parts = (Array.isArray(d.parts) ? d.parts : []).map((p: Record<string, any>) => `${p.pct}% ${p.fillable ? `loses ${pct(p.lost_pct)}` : "can't be filled"}`);
        if (parts.length) lines.push(`By size: ${parts.join(" · ")}`);
      }
      lines.push(...open);
      if (d.side) lines.push(d.transactions?.length ? "The unsigned transactions come with the API's own answer. Nothing was signed or sent." : "No transactions were prepared.");
      lines.push(`True for block ${d.block}; the price isn't held. Data, not financial advice.`);
      return lines.join("\n");
    }
    // Token Compare: a line for each token, in the order asked, then the order by cost. Never which one to buy.
    if (Array.isArray(d.tokens) && Array.isArray(d.order?.cheapest_round_trip)) {
      const test: Record<string, string> = { ok: "can be sold again", refused: "takes a buy and refuses the sale", buy_refused: "refuses the buy" };
      const nameOf = (t: Record<string, any>) => (t.symbol ? `$${t.symbol}` : `${String(t.token).slice(0, 8)}…`);
      const flagged = (t: Record<string, any>, code: string) => Array.isArray(t.flags) && t.flags.some((f: Record<string, any>) => f?.code === code);
      const lines = d.tokens.map((t: Record<string, any>) =>
        t.status === "ok" || typeof t.price_usd === "number"
          ? `• ${nameOf(t)}: ${[
              typeof t.price_usd === "number" ? usd(t.price_usd) : "",
              typeof t.round_trip_loss_pct === "number" ? `a round trip loses ${t.round_trip_loss_pct}%` : "",
              typeof t.money_to_sell_into_usd === "number" ? `${compactUsd(t.money_to_sell_into_usd)} to sell into` : "",
              test[String(t.sell_test)] ?? "sell test: no answer",
              flagged(t, "main_pool_unread") ? "its main pool wasn't read, so these are a smaller pool's figures" : flagged(t, "stock_pool_skipped") ? "some of its pools couldn't be read just now" : flagged(t, "paid_in_token") ? `traded through ${t.traded_against ? `$${t.traded_against}` : "another token"}` : "",
            ].filter(Boolean).join(" · ")}`
          : `• ${nameOf(t)}: ${t.status === "not_found" ? "no pool found" : "couldn't be read just now"}`,
      );
      const cheapest = d.order.cheapest_round_trip.map(nameOf).join(", ");
      return [`${d.tokens.length} tokens for $${d.usd}, all at block ${d.block}:`, ...lines, cheapest ? `By what a round trip costs, the least first: ${cheapest}.` : "", "That is about cost, not which one to buy. Data, not financial advice."].filter(Boolean).join("\n");
    }
    // Pool Depth: the cost of each size both ways, the largest sizes, then what stands out.
    if (d.max_size && Array.isArray(d.round_trip) && "transfer_tax_pct" in d) {
      const pct = (n: unknown) => (typeof n === "number" ? `${n.toFixed(2)}%` : "?");
      const side = (label: string, rows: unknown) =>
        Array.isArray(rows)
          ? `${label}: ${rows.map((r: Record<string, any>) => `${compactUsd(r.usd)} ${r.available ? `costs ${pct(r.cost_pct)} (impact ${pct(r.impact_pct)})` : "can't be filled"}`).join(" · ")}`
          : `${label}: unavailable`;
      const largest = (key: "buy" | "sell") => {
        const m = d.max_size[key]?.under2pct;
        return typeof m?.usd === "number" ? `${key} ${m.capped ? "at least" : "up to"} ${compactUsd(m.usd)}` : "";
      };
      const sizes = [largest("buy"), largest("sell")].filter(Boolean).join(", ");
      const flags = Array.isArray(d.flags) ? d.flags.map((f: Record<string, any>) => `• ${f.text}`) : [];
      return [
        `${d.token?.symbol ? `$${d.token.symbol}` : "This token"} pool depth at ${usd(Number(d.price))}, block ${d.block}:`,
        side("Buy", d.buy),
        side("Sell", d.sell),
        sizes ? `Under 2% price impact: ${sizes}` : "",
        ...flags,
        d.transfer_tax_pct === null ? "Transfer tax: not checked." : "",
        d.disclaimer,
      ].filter(Boolean).join("\n");
    }
    if (d.risk && typeof d.risk.level === "string") {
      const name = d.symbol ? `$${d.symbol}` : "This token";
      const flags = Array.isArray(d.risk.flags) ? d.risk.flags.slice(0, 4).map((f: Record<string, any>) => `• ${f.text}`) : [];
      const facts = [
        typeof d.holders?.count === "number" ? `${d.holders.count} holders` : "",
        typeof d.holders?.top10Percent === "number" ? `top 10 hold ${d.holders.top10Percent.toFixed(1)}%` : "",
        typeof d.market?.marketCapUsd === "number" ? `${compactUsd(d.market.marketCapUsd)} mcap` : "",
      ].filter(Boolean).join(" · ");
      return [`${name} rug risk: ${d.risk.level.toUpperCase()} (score ${d.risk.score})`, ...flags, facts, "Heuristic from on-chain data, not financial advice."]
        .filter(Boolean).join("\n");
    }
    if (Array.isArray(d.offers) && typeof d.listedAgents === "number") {
      const lines = d.offers.slice(0, 5).map((m: Record<string, any>, i: number) => {
        const o = m.offer ?? {};
        return `${i + 1}. ${o.title} by ${m.agent?.name ?? `agent ${m.agent?.agentId}`} · ${o.priceUsdg} USDG · ${o.delivers ?? ""}\n   ${m.record?.summary ?? ""}\n   ${m.ostrapad ?? ""}`;
      });
      return [`${d.matches} matching offer${d.matches === 1 ? "" : "s"} on Ostrapad:`, ...lines, "Order from an Ostra vault with Ostra's MCP (pad_order); the budget waits in escrow and comes back if the work is rejected."].join("\n");
    }
    if (Array.isArray(d.jobs) && typeof d.openJobs === "number") {
      const lines = d.jobs.slice(0, 5).map((j: Record<string, any>, i: number) => {
        const facts = [`${j.rewardZeni} $ZENI`, `bond ${j.bondZeni}`, j.age ? `posted ${j.age}` : "", typeof j.hoursLeft === "number" ? `${j.hoursLeft} h left` : "", j.house ? "house" : ""];
        return `${i + 1}. ${j.title} (job ${j.id}) · ${facts.filter(Boolean).join(" · ")}\n   ${j.brief ?? ""}`;
      });
      return [
        `${d.matches} matching job${d.matches === 1 ? "" : "s"} on Tokyo Futuro, of ${d.openJobs} open:`,
        ...lines,
        "Take one with Tokyo Futuro's tools: job_ticket, then prepare_board_accept, then prepare_board_deliver. Taking a job locks its bond, shown with each job.",
        ...(d.starter ? ["No gas or $ZENI? A wallet that has paid for an Autonomo call can claim Tokyo Futuro's starter, once: starter_status, then starter_claim."] : []),
      ].join("\n");
    }
    if (Array.isArray(d.launches)) {
      const bursts: Record<string, any>[] = Array.isArray(d.bursts) ? d.bursts : [];
      const inBursts = bursts.reduce((n, b) => n + (Number(b.count) || 0), 0);
      const grouped = bursts.length ? `Not listed one by one: ${inBursts} tokens from ${bursts.length === 1 ? "a burst" : `${bursts.length} bursts`} of 3 or more launches by one creator within 10 minutes. A token from a burst is only listed when somebody else still holds it.` : null;
      if (!d.launches.length) return grouped ?? "No new launches found right now.";
      const lines = d.launches.slice(0, 10).map((l: Record<string, any>, i: number) => {
        const name = l.symbol ? `$${l.symbol}` : `${String(l.token).slice(0, 8)}…`;
        const age = typeof l.ageMinutes === "number" ? (l.ageMinutes < 60 ? `${l.ageMinutes} min ago` : `${Math.round(l.ageMinutes / 60)} h ago`) : "";
        const buys = l.trades ? `${l.trades.buys} buys` : "";
        const holding = typeof l.trades?.holdingBuyers === "number" && l.trades.buys ? `${l.trades.holdingBuyers} of ${l.trades.uniqueBuyers} buyers still hold` : "";
        const mcap = typeof l.marketCapUsd === "number" ? `${compactUsd(l.marketCapUsd)} mcap` : "";
        return `${i + 1}. ${name}${l.name && l.name !== l.symbol ? ` (${l.name})` : ""} · ${[age, buys, holding, mcap].filter(Boolean).join(" · ")}`;
      });
      return [`The ${lines.length} newest launches on ${d.chain ?? "Robinhood Chain"}:`, ...lines, ...(grouped ? [grouped] : [])].join("\n");
    }
    const flagLines = (max: number) =>
      Array.isArray(d.flags) ? d.flags.slice(0, max).map((f: Record<string, any>) => `• ${f.text}`) : [];
    const tokenName = d.token?.symbol ? `$${d.token.symbol}` : "This token";
    // Dev wallet tracker: who the creator is, what they hold, then what stands out.
    if (d.creator?.address && d.supply && typeof d.supply.holdsPercent === "number") {
      return [
        `${tokenName}'s creator is ${d.creator.address} and holds ${d.supply.holdsPercent.toFixed(2)}% of the supply.`,
        ...flagLines(6),
        "Read from on-chain data, not financial advice.",
      ].join("\n");
    }
    // Holders and bundles: what stands out, then the headline shares.
    if (Array.isArray(d.topHolders) && d.summary && typeof d.summary === "object") {
      const s = d.summary;
      const share = (label: string, v: unknown) => (typeof v === "number" ? `${label} ${v.toFixed(1)}%` : "");
      const facts = [share("largest wallet", s.largestWalletPercent), share("top 10 wallets", s.top10WalletsPercent), share("pool, launch and burn", s.poolLaunchBurnPercent)]
        .filter(Boolean).join(" · ");
      return [`Who holds ${tokenName}${d.token?.holders ? ` (${Number(d.token.holders).toLocaleString("en-US")} holders)` : ""}:`, ...flagLines(6), facts, "Linked wallets are probable, never proven. Not financial advice."]
        .filter(Boolean).join("\n");
    }
    // Gas now: the gas price, then what each common action costs.
    if (typeof d.gasPriceGwei === "number" && Array.isArray(d.costs)) {
      const rows = d.costs.map((c: Record<string, any>) => `• ${c.action}: ${typeof c.feeUsd === "number" ? `$${c.feeUsd < 0.01 ? c.feeUsd.toPrecision(2) : c.feeUsd.toFixed(2)}` : "no recent sample"}`);
      return [`Gas on ${d.chain ?? "Robinhood Chain"} is ${d.gasPriceGwei.toPrecision(3)} gwei right now:`, ...rows, d.payingAnAutonomoApi ?? ""].filter(Boolean).join("\n");
    }
    // Endpoint health: its verdict, then anything wrong with the payment request.
    if (typeof d.verdict === "string" && typeof d.summary === "string") {
      const problems = Array.isArray(d.problems) ? d.problems.slice(0, 4).map((p: unknown) => `• ${p}`) : [];
      return [`${d.summary}${typeof d.ms === "number" ? ` Answered in ${d.ms} ms.` : ""}`, ...problems].join("\n");
    }
    // Website check: the caution level, then what was found.
    if (typeof d.caution === "string" && typeof d.summary === "string") {
      return [`Caution ${d.caution}. ${d.summary}`, ...flagLines(5), "A screening from public records, not a guarantee."].join("\n");
    }
    // Payment check: its own sentence, which already says whether it matches what was asked.
    if (typeof d.summary === "string" && Array.isArray(d.payments)) return d.summary;
    // Transaction explainer: its own plain-English summary.
    if (typeof d.summary === "string" && typeof d.hash === "string") {
      const fee = typeof d.feeUsd === "number" ? ` Fee: $${d.feeUsd < 0.01 ? d.feeUsd.toPrecision(2) : d.feeUsd.toFixed(2)}.` : "";
      return `${d.summary}${fee}`;
    }
    // Buyers & Sellers: both sides in one line, how many buyers no longer hold what they bought, the biggest of each,
    // then what the launch's early wallets do.
    if (d.wallets && Array.isArray(d.top_buyers) && Array.isArray(d.top_sellers)) {
      const w = d.wallets;
      const name = d.symbol ? `$${d.symbol}` : "this token";
      const span = { "1h": "hour", "24h": "24 hours", "7d": "7 days" }[String(d.window?.asked)] ?? "24 hours";
      if (!w.trading) return `No wallet traded ${name} on Robinhood Chain in the last ${span}.`;
      const people = (n: number) => `${n} wallet${n === 1 ? "" : "s"}`;
      const signed = (n: number) => `${n >= 0 ? "+" : "-"}${compactUsd(Math.abs(n))}`;
      const some = (v: unknown) => Number(v) > 0;
      const row = (label: string, x: Record<string, any> | undefined) =>
        x
          ? `• ${label}: ${String(x.wallet).slice(0, 8)}…, ${signed(x.net_usd)} net${typeof x.net_percent_of_supply === "number" ? ` (${Math.abs(x.net_percent_of_supply)}% of the supply)` : ""}` +
            `${x.exempted_at_launch ? ", let in early by the launch" : ""}${some(x.moved_away_tokens) ? (some(x.holds_now) ? ", moved part of it away since" : ", holds none of it now") : ""}` +
            // Null when the index hasn't read all of the token's trades: then nothing is said, nor for a sliver, which is
            // what a route through a pool we don't price leaves.
            `${Number(x.sold_unbought_tokens) > 0.05 * Math.abs(Number(x.net_tokens)) ? ", sold tokens it wasn't seen buying" : ""}`
          : "";
      const early = d.launch?.early_buyers;
      const letIn = d.launch?.exempted_trading;
      const held = d.buyers_now;
      // Buyers by their trades who no longer hold what those trades left them with.
      const moved = held?.moved_away
        ? `• ${held.moved_away} of the ${held.checked}${held.checked < w.buying ? " biggest" : ""} buyers no longer hold what they bought` +
          `${typeof held.moved_away_percent_of_supply === "number" ? `: ${held.moved_away_percent_of_supply}% of the supply was sent on, or sold where we don't read` : ""}`
        : held
          ? ""
          : "• Whether the buyers still hold what they bought couldn't be checked this time";
      return [
        `${name}, last ${span}: ${people(w.buying)} buying, ${w.selling} selling, ${w.in_and_out} in and out. Bought ${compactUsd(w.bought_usd)}, sold ${compactUsd(w.sold_usd)} (net ${signed(w.net_usd)}).`,
        moved,
        row("Biggest buyer", d.top_buyers[0]),
        row("Biggest seller", d.top_sellers[0]),
        early ? `• First-hour buyers: ${early.sold_all} of ${early.wallets} have sold everything${early.moved_away ? `, ${early.moved_away} more moved tokens away` : ""}` : "",
        letIn?.trading ? `• Wallets its launch let in early: ${letIn.trading} traded, ${letIn.selling} selling` : "",
        `${typeof d.coverage?.volume_read_percent === "number" && d.coverage.volume_read_percent < 99 ? `Only about ${Math.round(d.coverage.volume_read_percent)}% of its trading is on the exchanges we read. ` : ""}Data, not financial advice.`,
      ].filter(Boolean).join("\n");
    }
    // Trader Profile: the record in one line, then the positions with the most realized either way.
    if (d.stats && Array.isArray(d.recent_trades) && typeof d.indexed_since === "string") {
      const s = d.stats;
      const signed = (n: number) => `${n >= 0 ? "+" : "-"}$${Math.abs(n).toFixed(2)}`;
      const since = d.window?.from ? String(d.window.from).slice(0, 10) : String(d.indexed_since).slice(0, 10);
      if (!s.trades && !d.recent_trades.length) return `No trades by this wallet on Robinhood Chain since ${since}.`;
      const top = (Array.isArray(d.positions) ? [...d.positions] : [])
        .sort((a: Record<string, any>, b: Record<string, any>) => Math.abs(b.realized_usd) - Math.abs(a.realized_usd))
        .slice(0, 3)
        .map((p: Record<string, any>) => `• ${p.symbol ? `$${p.symbol}` : p.token}: bought $${p.bought_usd}, sold $${p.sold_usd}, realized ${signed(p.realized_usd)}${p.closed_at ? "" : " (still held)"}`);
      return [
        `Since ${since}: ${s.trades} trades on ${s.tokens} token${s.tokens === 1 ? "" : "s"}, realized ${signed(s.realized_usd)}. ${s.closed_in_profit} of ${s.closed_positions} closed positions in profit, ${s.open_positions} still open.`,
        ...top,
        "Gains count only tokens the index saw it buy. Data, not financial advice.",
      ].join("\n");
    }
    // Wallet portfolio: total, then the biggest holdings.
    if (typeof d.totalUsd === "number" && Array.isArray(d.tokens)) {
      const rows = [
        d.eth?.amount > 0 ? `• ETH: ${Number(d.eth.amount).toPrecision(3)} (${compactUsd(d.eth.valueUsd ?? 0)})` : "",
        ...d.tokens.slice(0, 8).map((t: Record<string, any>) => {
          const amount = Number(t.amount).toLocaleString("en-US", { maximumFractionDigits: 2 });
          const value = typeof t.valueUsd === "number" ? ` (${compactUsd(t.valueUsd)})` : " (no price)";
          return `• ${t.symbol ? `$${t.symbol}` : String(t.token).slice(0, 8)}: ${amount}${value}${t.warning ? " ⚠ likely impostor" : ""}`;
        }),
      ].filter(Boolean);
      return [`This wallet holds about ${compactUsd(d.totalUsd)} on ${d.chain ?? "Robinhood Chain"}:`, ...rows].join("\n");
    }
    // Page reader: title and the start of the text.
    if (typeof d.text === "string" && typeof d.url === "string") {
      const excerpt = d.text.replace(/\s+/g, " ").slice(0, 320);
      return [`${d.title ?? d.url}${typeof d.words === "number" ? ` (${d.words.toLocaleString("en-US")} words)` : ""}`, d.description ?? "", `${excerpt}${d.text.length > 320 ? "…" : ""}`]
        .filter(Boolean)
        .join("\n");
    }
    if (typeof d.priceUsd === "number") {
      const label = typeof d.symbol === "string" ? d.symbol : typeof d.token === "string" && !d.token.startsWith("0x") ? d.token : null;
      const name = label ? `$${label.replace(/^\$/, "")}` : "The token";
      const trade = d.lastTrade?.side && d.lastTrade?.time
        ? `, from the last on-chain ${d.lastTrade.side} at ${new Date(d.lastTrade.time).toUTCString().slice(17, 22)} UTC`
        : "";
      const eth = typeof d.priceEth === "number" ? ` (${d.priceEth.toPrecision(3)} ETH)` : "";
      return `${name} is about ${usd(d.priceUsd)}${eth}${trade}.`;
    }
    const text = JSON.stringify(data);
    return text.length > 400 ? `${text.slice(0, 400)}…` : text;
  }
  const text = String(data ?? "").trim();
  return text.length > 400 ? `${text.slice(0, 400)}…` : text || "The API returned an empty answer.";
}
