// An official API's answer, for a person to read: the result first, then the warnings, the few numbers that matter, and
// everything else in folds. Used where a visitor gets an answer themselves (src/app/private). No network and nothing
// server-only, so tests can run it on every API's saved example.
//
// An API that isn't listed in SHOW, or a field added later, still shows: whatever has no place of its own is read into
// the folds by its name. Nothing is left out without a word, and the raw answer is always one press away.
//
// Names and texts in an answer can be written by strangers (whoever launched a token named it). They are only ever shown
// as plain text, without invisible characters, and only links to known explorers become links.

export type Tone = "bad" | "careful" | "plain";
/** `copy`: the whole value, where the one shown is cut short. */
export type Fact = { label: string; value: string; copy?: string };
export type Group = { title: string; facts: Fact[]; rows: { title: string; facts: Fact[] }[]; /** Rows that are only in the raw answer. */ more: number; /** Shown without pressing anything. */ open?: boolean };
export type Readable = {
  /** What was asked about: a token's symbol, an address, or nothing for an API that takes nothing. */
  title: string | null;
  /** Its name and chain. */
  sub: string | null;
  address: string | null;
  result: { label: string; tone: Tone; detail: string | null } | null;
  /** The checks that didn't run, in a sentence. A quiet result must not hide that it rests on fewer checks. */
  unchecked: string | null;
  lines: string[];
  flags: { tone: Tone; text: string }[];
  facts: Fact[];
  notes: string[];
  at: string | null;
  link: string | null;
  groups: Group[];
};

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Obj = { [key: string]: Json };
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const at = (v: Json | undefined, path: string): Json | undefined => path.split(".").reduce<Json | undefined>((o, k) => (isObj(o) && Object.hasOwn(o, k) ? o[k] : undefined), v);

/** Text from an answer: nothing invisible, nothing that reorders what is around it, and an end. */
function clean(v: unknown, most = 600): string {
  const text = String(v).replace(/[\p{Cf}\p{Cc}\p{Z}\s]+/gu, " ").replace(/\p{M}{4,}/gu, "").trim();
  const letters = [...text];
  return letters.length > most ? `${letters.slice(0, most - 1).join("")}…` : text;
}

// ---------- values ----------

const HEX = /^0x[0-9a-f]{40,}$/i;
export const shortHex = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
/** Small numbers keep the digits that say something: 0.0000665, not 0. */
const plainNumber = (n: number, digits = 4) =>
  n.toLocaleString("en-US", n !== 0 && Math.abs(n) < 1 ? { maximumSignificantDigits: digits, maximumFractionDigits: 20 } : { maximumFractionDigits: Math.abs(n) >= 1_000 ? 0 : Math.abs(n) < 10 ? 4 : 2 });
const money = (n: number) => {
  const a = Math.abs(n);
  const text =
    a >= 1e9 ? `${(a / 1e9).toFixed(1)}B` : a >= 1e6 ? `${(a / 1e6).toFixed(1)}M` : a >= 1e4 ? `${(a / 1e3).toFixed(1)}K` : a >= 1 ? a.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(a) ? 0 : 2, maximumFractionDigits: 2 }) : plainNumber(a);
  return `${n < 0 ? "-" : ""}$${text}`;
};
const percent = (n: number) => `${Number.isInteger(n) ? n : Math.abs(n) < 1 ? plainNumber(n, 2) : n.toFixed(1)}%`;
const day = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
function time(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${day(d)}, ${d.toISOString().slice(11, 16)} UTC`;
}

/** The words of a field's name: marketCapUsd, smallBuyCost_pct, top10Percent. */
const wordsOf = (key: string) =>
  key
    .replace(/YoY/g, " a year")
    .replace(/MoM/g, " a month")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([a-z])(\d)/g, "$1 $2")
    .split(/[\s_]+/)
    .filter(Boolean);
const UNITS: Record<string, "usd" | "percent" | "eth"> = { usd: "usd", percent: "percent", pct: "percent", eth: "eth" };
const KEEP: Record<string, string> = { eth: "ETH", usd: "USD", usdg: "USDG", usdc: "USDC", tx: "transaction", url: "link", id: "ID", cpi: "CPI", dex: "DEX", rsi: "RSI", ema: "EMA", sma: "SMA", atr: "ATR", vwap: "VWAP", macd: "MACD", ofac: "OFAC", sec: "SEC", "24": "24", avg: "average" };

/** A field's name as a label. Its unit goes with the value, so it isn't said twice. */
export function labelOf(key: string): string {
  const words = wordsOf(clean(key, 60)).map((w) => w.toLowerCase());
  if (words.length > 1 && UNITS[words.at(-1)!]) words.pop();
  // "price 24 h" reads better than "price24h".
  const text = words.map((w) => KEEP[w] ?? w).join(" ").replace(/\b(\d+) h\b/g, "$1h").replace(/ percent of supply$/, ", of the supply");
  return text ? text[0].toUpperCase() + text.slice(1) : key;
}

/** One value in words, by its kind and its field's name. */
export function valueOf(key: string, v: Json): { value: string; copy?: string } {
  if (v === null || v === "") return { value: "–" };
  if (typeof v === "boolean") return { value: v ? "Yes" : "No" };
  const words = wordsOf(key).map((w) => w.toLowerCase());
  const unit = words.map((w) => UNITS[w]).filter(Boolean).at(-1);
  if (typeof v === "string") {
    if (HEX.test(v)) return { value: shortHex(v), copy: v };
    if (ISO.test(v)) return { value: time(v) };
    // Token amounts travel as decimal text, so that no digit is lost. Shown, they are numbers.
    if (/^-?\d{1,40}\.\d+$/.test(v)) return valueOf(key, Number(v));
    if (/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))) return { value: day(new Date(v)) };
    // The name of a check or a field: creatorHoldings.
    if (/^[a-z]+([A-Z][a-z]+)+$/.test(v) && !/name|symbol|title/i.test(key)) return { value: labelOf(v) };
    // One of the API's own words, such as "in_and_out", rather than a name.
    const text = /^[a-z]+([_ -][a-z]+)*$/.test(v) && !/name|symbol|title/i.test(key) ? v.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) : clean(v);
    return { value: text || "–" };
  }
  if (typeof v !== "number") return { value: clean(JSON.stringify(v), 200) };
  if (!Number.isFinite(v)) return { value: "–" };
  if (unit === "usd") return { value: money(v) };
  if (key === "rate") return { value: `${Number(v.toFixed(2))}%` };
  if (unit === "percent") return { value: percent(v) };
  if (unit === "eth") return { value: `${Math.abs(v) >= 1 ? Number(v.toFixed(2)).toLocaleString("en-US") : plainNumber(v)} ETH` };
  if (/price|open|high|low|close/.test(key)) return { value: plainNumber(v, 6) };
  return { value: words.some((w) => ["block", "cik", "id"].includes(w)) ? String(v) : plainNumber(v) };
}
const factOf = (label: string, key: string, v: Json): Fact => ({ label, ...valueOf(key, v) });

// ---------- what each API shows first ----------

/** With the size it was measured for: usually $100, and less when that much couldn't be. */
const COST = "Lost on buying and selling";
/** The numbers that matter, per API: what to call them and where they are. One that an answer lacks is left out. */
export const SHOW: Readonly<Record<string, readonly (readonly [string, string])[]>> = {
  "token-risk": [
    ["Price", "market.priceUsd"], ["Market cap", "market.marketCapUsd"], ["Holders", "holders.count"], ["Top 10 hold", "holders.top10Percent"], ["Largest wallet", "holders.largestPercent"],
    ["Creator holds", "supply.creatorPercent"], ["Can be sold into the pool", "market.exitLiquidityUsd"], ["Buys, 24h", "trading.buys24h"], ["Sells, 24h", "trading.sells24h"], ["Launched", "launch.launchedAt"],
  ],
  "token-report": [
    ["Price", "price.usd"], ["Market cap", "price.marketCapUsd"], ["Change, 24h", "price.change24hPercent"], ["Volume, 24h", "price.volume24hUsd"], ["Can be sold into the pool", "price.exitLiquidityUsd"],
    [COST, "cost.roundTripLossPercent"], ["Holders", "holders.count"], ["Top 10 wallets", "holders.top10WalletsPercent"], ["Largest wallet", "holders.largestWalletPercent"],
    ["Linked groups", "holders.linkedGroupsPercent"], ["Creator holds", "dev.holdsPercent"], ["Creator sold", "dev.soldPercent"], ["Creator's other launches", "dev.otherLaunches"], ["Launched", "token.launchedAt"],
  ],
  "token-lookup": [["Price", "priceUsd"], ["Market cap", "marketCapUsd"], ["Last trade", "lastTrade.side"], ["Traded", "lastTrade.time"], ["In ETH", "priceEth"]],
  "holders-bundles": [
    ["Holders", "token.holders"], ["Top 10 wallets", "summary.top10WalletsPercent"], ["Largest wallet", "summary.largestWalletPercent"], ["Linked groups", "summary.linkedGroupsPercent"],
    ["Snipers", "snipers.count"], ["Snipers bought", "summary.snipersBoughtPercent"], ["Snipers still hold", "summary.snipersStillHoldPercent"], ["Pool, launch and burns", "summary.poolLaunchBurnPercent"],
  ],
  "dev-wallet": [
    ["Still holds", "supply.holdsPercent"], ["Bought", "supply.boughtPercent"], ["Sold", "supply.soldPercent"], ["Burned", "supply.burnedPercent"], ["Locked", "supply.lockedPercent"], ["Sent elsewhere", "supply.sentPercent"],
    ["Fees claimed", "fees.claimedEth"], ["Fees waiting", "fees.pendingEth"], ["Creator", "creator.address"],
  ],
  "insider-check": [["Wallets acting together", "verdict.control"], ["Launches by the same people", "verdict.serial"], ["First buy", "launch.firstBuyEth"], ["Launched", "launch.at"], ["Creator", "launch.creator"]],
  "buyers-sellers": [
    ["Buying", "wallets.buying"], ["Selling", "wallets.selling"], ["In and out", "wallets.in_and_out"], ["New buyers", "wallets.new_buyers"], ["Bought", "wallets.bought_usd"], ["Sold", "wallets.sold_usd"], ["Net", "wallets.net_usd"],
  ],
  "new-launches": [["Launches listed", "count"]],
  "stock-token-gap": [["Gap", "gap_pct"], ["Price in the pool", "pool.priceUsd"], ["Reference price", "reference.priceUsd"], ["Reference", "reference.source"], ["Can be sold into the pool", "pool.exitLiquidityUsd"], ["Volume, 24h", "pool.volume24hUsd"]],
  "pool-depth": [
    ["Price", "price"], ["Largest buy under 2% impact", "max_size.buy.under2pct.usd"], ["Largest sale under 2% impact", "max_size.sell.under2pct.usd"], ["Largest buy under 5% impact", "max_size.buy.under5pct.usd"],
    ["Largest sale under 5% impact", "max_size.sell.under5pct.usd"], ["Transfer tax", "transfer_tax_pct"],
  ],
  "token-chart": [["Candles of", "interval"]],
  "wallet-portfolio": [["Worth", "totalUsd"], ["ETH", "eth.amount"], ["Tokens without a price", "unpriced"], ["Warnings", "warnings"]],
  "trader-profile": [
    ["Result of what was sold", "stats.realized_usd"], ["Bought", "stats.bought_usd"], ["Sold", "stats.sold_usd"], ["Trades", "stats.trades"], ["Tokens", "stats.tokens"], ["Positions closed", "stats.closed_positions"],
    ["Closed in profit", "stats.closed_in_profit"], ["Still open", "stats.open_positions"], ["Read since", "window.from"],
  ],
  "address-profile": [["Kind", "kind"], ["Contract", "contract.name"], ["Code published", "contract.verified"], ["Transactions", "activity.transactions"], ["Balance", "activity.balance.usd"], ["First seen", "activity.firstTx.time"]],
  "tx-explainer": [["Status", "status"], ["When", "time"], ["From", "from"], ["To", "to"], ["Value", "valueEth"], ["Fee", "feeUsd"]],
  "payment-check": [["Paid", "paid"], ["x402 payment", "x402Settlement"], ["Status", "status"], ["When", "time"], ["Confirmations", "confirmations"]],
  "gas-now": [["Gas price, in gwei", "gasPriceGwei"], ["ETH", "ethUsd"]],
  "wallet-check": [["On OFAC's list", "sanctions.listed"], ["Listed contacts found", "exposure.listedCounterparties.length"], ["Open approvals", "approvals.count"], ["Without a limit", "approvals.unlimited"]],
  "key-exposure": [["Public key", "verdict"], ["Kind", "kind"], ["Chain", "chain"]],
  "stock-company": [
    ["Company", "company.name"], ["Industry", "company.industry"], ["Latest annual report", "filings.latestAnnual.filed"], ["Latest quarterly report", "filings.latestQuarterly.filed"],
    ["Insiders bought, 90 days", "insiders.openMarket.buys.valueUsd"], ["Insiders sold, 90 days", "insiders.openMarket.sells.valueUsd"],
  ],
  "macro-brief": [["Inflation, a year", "inflation.cpiYoY.value"], ["Core inflation, a year", "inflation.coreCpiYoY.value"], ["Unemployment", "labor.unemploymentRate.value"], ["10-year Treasury", "rates.yields.10y"], ["2-year Treasury", "rates.yields.2y"]],
};
/** The list that is the answer itself, and what each of its rows shows first. It stands open; the whole rows are in a fold. */
const LEAD: Readonly<Record<string, readonly [list: string, title: string, facts: readonly (readonly [string, string])[]]>> = {
  "new-launches": ["launches", "Newest first", [["Market cap", "marketCapUsd"], ["Age, in minutes", "ageMinutes"], ["Buys", "trades.buys"], ["Sells", "trades.sells"], ["Buyers", "trades.uniqueBuyers"], ["Token", "token"]]],
  "wallet-portfolio": ["tokens", "What it holds", [["Worth", "valueUsd"], ["Amount", "amount"], ["Price", "priceUsd"], ["Warning", "warning"], ["Token", "token"]]],
  "trader-profile": ["positions", "Its positions", [["Result of what was sold", "realized_usd"], ["Bought", "bought_usd"], ["Sold", "sold_usd"], ["Still holds", "still_holds"], ["Token", "token"]]],
  "buyers-sellers": ["top_buyers", "Largest buyers", [["Net", "net_usd"], ["Bought", "bought_usd"], ["Sold", "sold_usd"], ["Still holds, of the supply", "holds_percent_of_supply"]]],
  "holders-bundles": ["topHolders", "Largest holders", [["Holds", "percent"], ["Kind", "kind"], ["Address", "address"]]],
  "gas-now": ["costs", "What common actions cost", [["Cost", "feeUsd"], ["In ETH", "feeEth"]]],
  "payment-check": ["payments", "The payment", [["Amount", "amount"], ["Paid in", "asset"], ["From", "from"], ["To", "to"]]],
};
/** Fields whose name doesn't say their unit. */
const UNIT_OF: Readonly<Record<string, string>> = {
  "token-report:price.usd": "usd", "pool-depth:price": "priceUsd", "wallet-portfolio:eth.amount": "eth", "pool-depth:max_size.buy.under2pct.usd": "usd",
  "macro-brief:inflation.cpiYoY.value": "rate", "macro-brief:inflation.coreCpiYoY.value": "rate", "macro-brief:labor.unemploymentRate.value": "rate", "macro-brief:rates.yields.10y": "rate", "macro-brief:rates.yields.2y": "rate",
};

// ---------- the result ----------

const LIGHT: Record<string, 0 | 1 | 2> = { green: 0, orange: 1, red: 2 };
const LEVEL: Record<string, 0 | 1 | 2> = { low: 0, medium: 1, high: 2 };
/** The words the public page of a report uses (SHARE_VERDICT in src/lib/agent/report-share.ts). Never "safe". */
const RESULT = [
  { label: "No major red flags found", tone: "plain" },
  { label: "Be careful", tone: "careful" },
  { label: "High risk", tone: "bad" },
] as const;

function resultOf(slug: string, d: Obj): Readable["result"] {
  const [light, level, score] = [LIGHT[String(at(d, "verdict.light"))], LEVEL[String(at(d, "risk.level"))], at(d, "risk.score")];
  if (slug === "token-report" || slug === "token-risk") {
    if (light === undefined && level === undefined) return null;
    const worst = Math.max(light ?? 0, level ?? 0);
    // A low score would speak against a light that is worse than it. The scale isn't out of 100: it adds up points
    // (official-apis/tools/api/_riskscore.js), so the number says little without it.
    return { ...RESULT[worst], detail: typeof score === "number" && worst === (level ?? -1) ? `Risk score ${score}. From 3 it's medium, from 6 high.` : null };
  }
  if (slug === "wallet-check" && at(d, "sanctions.listed") === true) return { label: "On a sanctions list", tone: "bad", detail: null };
  if ((slug === "tx-explainer" || slug === "payment-check") && d.status === "failed") return { label: "This transaction failed", tone: "bad", detail: null };
  if (slug === "payment-check" && typeof d.paid === "boolean") return d.paid ? { label: "Paid", tone: "plain", detail: null } : { label: "No payment found in it", tone: "careful", detail: null };
  return null;
}

/** The checks by the names the APIs give them. One that is added later is shown by its own name. */
const CHECKS: Record<string, string> = {
  holderConcentration: "who holds it", creatorHoldings: "what the creator holds", creatorSales: "the creator's sales", launchBlockBuyers: "who bought in the launch block", holderCount: "the number of holders",
  creatorTransfers: "what the creator sent to other wallets", botVolume: "trading by bots", sells24h: "sales in the last 24 hours", liquidity: "what a seller can get out", contract: "its contract",
};
function uncheckedOf(slug: string, d: Obj): string | null {
  // Insider Check names the steps it cut short by wallet: how many there are is what a reader can use.
  const cut = slug === "insider-check" ? at(d, "checks.incomplete") : null;
  if (Array.isArray(cut) && cut.length) return `${cut.length === 1 ? "One step" : `${cut.length} steps`} of this check couldn't finish, so something may be missing.`;
  const named = [at(d, "risk.checks.notRun"), at(d, "risk.notRun")]
    .flatMap((v) => (Array.isArray(v) ? v : []))
    .filter((v): v is string => typeof v === "string" && !!v)
    .map((v) => (Object.hasOwn(CHECKS, v) ? CHECKS[v] : labelOf(v).toLowerCase()));
  // A part of the report that is null didn't answer.
  if (slug === "token-report") for (const [part, name] of [["risk", "the risk score"], ["price", "the price"], ["dev", "the creator"]]) if (d[part] === null) named.push(name);
  return named.length ? `Not checked: ${[...new Set(named)].slice(0, 12).join(", ")}.` : null;
}

const TONE: Record<string, Tone> = { proven: "bad", probable: "careful", possible: "careful", high: "bad", block: "bad", critical: "bad", warn: "careful", warning: "careful", medium: "careful", caution: "careful" };
const ORDER: Record<Tone, number> = { bad: 0, careful: 1, plain: 2 };

/** Every warning in the answer, wherever it stands, the worst first and none twice. */
function flagsOf(d: Obj): Readable["flags"] {
  const own = (["verdict.flags", "verdict.reasons", "risk.flags", "flags", "holders.flags", "dev.flags", "site.flags"] as const).flatMap((path) => {
    const list = at(d, path);
    return Array.isArray(list) ? list : [];
  });
  const seen = new Set<string>();
  return own
    .flatMap((f): Readable["flags"] => {
      const text = clean(isObj(f) ? (f.text ?? f.message ?? "") : typeof f === "string" ? f : "", 400);
      // The report repeats its score's warnings in one line, and lists them too.
      if (!text || seen.has(text) || (isObj(f) && /^risk_/.test(String(f.code ?? "")) && Array.isArray(at(d, "risk.flags")) && (at(d, "risk.flags") as Json[]).length)) return [];
      seen.add(text);
      return [{ tone: TONE[String(isObj(f) ? (f.severity ?? f.level ?? f.strength) : "")] ?? "plain", text }];
    })
    .sort((a, b) => ORDER[a.tone] - ORDER[b.tone]);
}

// ---------- everything else ----------

/** Said at the top already, or of no use to a person. */
const TOLD = new Set(["flags", "summary", "note", "notes", "disclaimer", "explorer", "updatedAt", "readAt", "as_of", "name", "symbol", "limits", "notices", "chainNote", "costNote", "siteNote"]);
/** The same inside a list, whose rows keep their names. */
const TOLD_IN_ROW = new Set(["explorer", "flags"]);
const MOST_ROWS = 10;
const MOST_FACTS = 40;

/** A group of fields as facts, one level of names deep for each level it holds: "Curve: buys". */
function factsIn(v: Obj, before = ""): { facts: Fact[]; lists: [string, Json[]][] } {
  const facts: Fact[] = [];
  const lists: [string, Json[]][] = [];
  for (const [k, x] of Object.entries(v)) {
    if (before === "" && TOLD.has(k)) continue;
    if (TOLD_IN_ROW.has(k)) continue;
    const label = before ? `${before}: ${labelOf(k).toLowerCase().replace(/\b(eth|usd|usdg|cpi)\b/g, (w) => w.toUpperCase())}` : labelOf(k);
    if (Array.isArray(x)) {
      if (x.some(isObj)) lists.push([label, x]);
      else facts.push({ label, value: x.length ? x.slice(0, 12).map((y) => valueOf(k, y).value).join(", ") + (x.length > 12 ? `, and ${x.length - 12} more` : "") : "None" });
    } else if (isObj(x)) {
      const inner = factsIn(x, label);
      facts.push(...inner.facts);
      lists.push(...inner.lists);
    } else facts.push(factOf(label, k, x));
  }
  return { facts, lists };
}

/** What to call a row of a list: its symbol, its name, its address, its size or its time. */
const NAME_KEYS = ["symbol", "name", "title", "action", "usd", "form", "insider", "type", "time", "date", "wallet", "address", "token", "pool", "hash", "tx"];
function rowOf(x: Json, i: number): { title: string; facts: Fact[] } {
  if (!isObj(x)) return { title: `${i + 1}`, facts: [{ label: "Value", value: valueOf("", x).value }] };
  const key = NAME_KEYS.find((k) => x[k] !== undefined && x[k] !== null && typeof x[k] !== "object" && x[k] !== "");
  const title = key ? (key === "symbol" ? `$${clean(x[key], 40).replace(/^\$+/, "")}` : clean(valueOf(key, x[key]).value, 80)) : `${i + 1}`;
  const { [key ?? ""]: _, ...rest } = x;
  const { facts, lists } = factsIn(rest as Obj, " ");
  const tidy = facts.map((f) => ({ ...f, label: f.label.replace(/^ : ?/, "").replace(/^./, (c) => c.toUpperCase()) }));
  return { title, facts: [...tidy, ...lists.map(([label, l]) => ({ label: label.replace(/^ : ?/, "").replace(/^./, (c) => c.toUpperCase()), value: l.length === 1 ? "1, in the raw answer" : `${l.length}, in the raw answer` }))].slice(0, MOST_FACTS) };
}

/** The facts at these places. One that isn't there is left out. */
function pick(d: Obj, show: readonly (readonly [string, string])[], unit: (path: string) => string = (p) => p.split(".").at(-1)!): Fact[] {
  return show.flatMap(([label, path]): Fact[] => {
    const list = path.endsWith(".length") ? at(d, path.slice(0, -7)) : null;
    const v = Array.isArray(list) ? list.length : at(d, path);
    return v === undefined || v === null || typeof v === "object" ? [] : [factOf(label, unit(path), v)];
  });
}

/** A chart in numbers: where the price ended, and how far it went. */
function chartFacts(d: Obj): Fact[] {
  const candles = (Array.isArray(d.candles) ? d.candles : []).filter(isObj);
  const all = (k: string) => candles.map((c) => c[k]).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const [close, high, low, volume] = [all("close"), all("high"), all("low"), all("volume_usd")];
  if (!close.length || !high.length || !low.length) return [];
  const last = isObj(d.indicators) ? Object.entries(d.indicators).flatMap(([k, v]) => (Array.isArray(v) && typeof v.at(-1) === "number" ? [factOf(labelOf(k), k.startsWith("rsi") ? k : "price", v.at(-1)!)] : [])) : [];
  return [
    factOf("Last price", "priceUsd", close.at(-1)!), factOf("Highest", "priceUsd", Math.max(...high)), factOf("Lowest", "priceUsd", Math.min(...low)),
    ...(volume.length ? [factOf("Volume", "usd", volume.reduce((a, b) => a + b, 0))] : []), { label: "Candles", value: String(candles.length) }, ...last,
  ];
}

function groupsOf(slug: string, d: Obj): Group[] {
  const groups: Group[] = [];
  const top: Fact[] = [];
  const add = (title: string, list: Json[]) => groups.push({ title, facts: [], rows: list.slice(0, MOST_ROWS).map(rowOf), more: Math.max(0, list.length - MOST_ROWS) });
  // The newest candle is the one to read first.
  const shown = Array.isArray(d.candles) ? { ...d, candles: [...d.candles].reverse() } : d;
  const lead = LEAD[slug];
  const first = lead && Array.isArray(d[lead[0]]) ? (d[lead[0]] as Json[]).filter(isObj) : [];
  if (first.length) {
    const rows = first.slice(0, MOST_ROWS).map((x, i) => ({ title: rowOf(x, i).title, facts: pick(x, lead[2]) }));
    groups.push({ title: lead[1], facts: [], rows, more: Math.max(0, first.length - MOST_ROWS), open: true });
  }
  for (const [k, v] of Object.entries(shown)) {
    if (TOLD.has(k)) continue;
    if (Array.isArray(v) && v.some(isObj)) add(first.length && k === lead[0] ? `${labelOf(k)}, in full` : labelOf(k), v);
    else if (isObj(v)) {
      const { facts, lists } = factsIn(v, "");
      if (facts.length) groups.push({ title: labelOf(k), facts, rows: [], more: 0 });
      for (const [label, list] of lists) add(`${labelOf(k)}: ${label.toLowerCase()}`, list);
    } else top.push(...factsIn({ [k]: v }, "").facts);
  }
  return top.length ? [...groups, { title: "Other", facts: top, rows: [], more: 0 }] : groups;
}

// ---------- the whole answer ----------

const EXPLORERS = new Set(["robinhoodchain.blockscout.com", "base.blockscout.com", "basescan.org"]);
function explorerLink(v: Json | undefined): string | null {
  try {
    const u = new URL(String(v));
    return u.protocol === "https:" && EXPLORERS.has(u.hostname) && !u.username && !u.port ? u.href : null;
  } catch {
    return null;
  }
}
const CHAINS: Record<string, string> = { robinhood: "Robinhood Chain", base: "Base" };

/** Null when the answer isn't an object: it is then only shown as it came. */
export function readable(slug: string, answer: unknown): Readable | null {
  if (!isObj(answer)) return null;
  const d = answer;
  const token = isObj(d.token) ? d.token : null;
  const text = (v: Json | undefined, most = 60) => (typeof v === "string" && v ? clean(v, most) || null : null);
  const symbol = text(token?.symbol ?? d.symbol, 24);
  const name = text(token?.name ?? d.name);
  const address = [token?.address, d.token, d.wallet, d.address, d.hash].find((v): v is string => typeof v === "string" && HEX.test(v)) ?? null;
  const chain = text(d.chain ?? token?.chain);

  const result = resultOf(slug, d);
  const facts = pick(d, SHOW[slug] ?? [], (path) => UNIT_OF[`${slug}:${path}`] ?? path.split(".").at(-1)!);
  const cost = facts.find((f) => f.label === COST);
  if (cost) cost.label = typeof at(d, "cost.forUsd") === "number" ? `${COST} ${valueOf("usd", at(d, "cost.forUsd")!).value}` : COST;
  if (slug === "token-chart") facts.push(...chartFacts(d));
  const said = at(d, "verdict.facts");
  const lines = [...(Array.isArray(said) ? said : []), d.summary].filter((v): v is string => typeof v === "string" && !!v).map((v) => clean(v));
  const notes = [at(d, "risk.meaning"), d.chainNote, d.costNote, d.siteNote, at(d, "history.note"), d.note, ...(Array.isArray(d.notes) ? d.notes : []), ...(Array.isArray(d.limits) ? d.limits : []), ...(Array.isArray(d.notices) ? d.notices : []), d.disclaimer]
    // The view and the copied text both end with that on their own.
    .filter((v): v is string => typeof v === "string" && !!v && !/^data, not financial advice\b/i.test(v))
    .map((v) => clean(v, 900));
  // "No scam pattern found" stands right above, in the result and its note.
  const flags = flagsOf(d).filter((f) => f.tone !== "plain" || !notes.some((n) => n.startsWith(f.text)));
  const when = [d.updatedAt, d.as_of, d.readAt, isObj(d.cost) ? d.cost.measuredAt : null].find((v): v is string => typeof v === "string" && ISO.test(v));
  return {
    title: symbol ? `$${symbol.replace(/^\$+/, "")}` : (name ?? (address ? shortHex(address) : null)),
    sub: [symbol ? name : null, chain ? (CHAINS[chain] ?? chain) : null].filter(Boolean).join(" · ") || null,
    address, result, unchecked: uncheckedOf(slug, d), lines, flags, facts, notes, at: when ? time(when) : null, link: explorerLink(d.explorer) ?? explorerLink(at(d, "links.explorer")), groups: groupsOf(slug, d),
  };
}

/** The same in a few lines of text, to paste somewhere. Made on the device: copying it tells nobody anything. */
export function asText(name: string, r: Readable): string {
  return [
    [name, r.title].filter(Boolean).join(": "),
    r.address,
    r.result && `${r.result.label}.${r.result.detail ? ` ${r.result.detail}` : ""}`,
    // Copied text travels without the notes that stand beside the result here.
    r.result?.label === RESULT[0].label && "That doesn't make a token safe.",
    r.unchecked,
    ...r.lines,
    ...r.flags.map((f) => `- ${f.text}`),
    ...r.facts.map((f) => `${f.label}: ${f.copy ?? f.value}`),
    `${r.at ? `Read on ${r.at}. ` : ""}Not financial advice.`,
  ]
    .filter(Boolean)
    .join("\n");
}

// ---------- what was typed ----------

const LENGTH: Record<string, [name: string, digits: number]> = { hash: ["transaction hash", 64], wallet: ["wallet address", 40], address: ["address", 40] };
/** What is wrong with what was typed, before anything is asked, or null. A token can also be given another way, so there
 * only what can't be one is turned away. */
export function inputError(needs: string, typed: string): string | null {
  const v = typed.trim();
  const digits = /^0x/i.test(v) ? (/^0x[0-9a-f]*$/i.test(v) ? v.length - 2 : 0) : null;
  if (needs === "token") {
    if (digits === 64) return "That is a transaction hash. Enter the token's contract address: 0x and 40 characters.";
    return /^[A-Za-z0-9$]{1,100}$/.test(v) && (digits === null || digits === 40) ? null : "Enter the token's contract address: 0x and 40 characters.";
  }
  const [name, want] = LENGTH[needs] ?? ["value", 0];
  if (!want) return /^[A-Za-z0-9$]{1,100}$/.test(v) ? null : "Enter a value.";
  if (digits === want) return null;
  if (needs === "hash" && digits === 40) return "That is an address. This API needs a transaction hash: 0x and 64 characters.";
  if (digits === 64) return `That is a transaction hash. This API needs a ${name}: 0x and ${want} characters.`;
  return `Enter a ${name}: 0x and ${want} characters.`;
}
