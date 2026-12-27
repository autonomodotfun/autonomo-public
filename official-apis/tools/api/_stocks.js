// Robinhood's Stock Tokens: the public list Robinhood publishes at https://api.robinhood.com/rhj/assets (no login,
// 60 requests a second). It names each token's contract on Robinhood Chain, its symbol, multiplier and status, and is
// the only allowlist of real Stock Tokens: a search by symbol finds impostors (Dec 1, 2026: two unrelated "TSLA"
// tokens with 32,073 and 6,386 holders). Read at most every 10 minutes; the last good copy is kept when a read fails.

const LIST_URL = "https://api.robinhood.com/rhj/assets";
const LIST_MS = 10 * 60_000;
const RETRY_MS = 60_000; // after a failed read, wait a minute before asking again...
const FIRST_MS = 2_000; // ...or this long while there is no copy at all
const TIMEOUT_MS = 4_000;

let list = null; // { at, byAddress: Map(address -> token), bySymbol: Map(SYMBOL -> token) }
let lastTry = 0;
let pending = null;

/** One entry of Robinhood's list, as this API uses it. Null for an entry without a Robinhood Chain address. */
export function stockFromAsset(a) {
  const d = (a?.deployments ?? []).find((x) => Number(x.chainId) === 4663 && /^0x[0-9a-fA-F]{40}$/.test(x.contractAddress ?? ""));
  const symbol = String(a?.tokenSymbol ?? "").trim();
  if (!d || !symbol) return null;
  return {
    address: d.contractAddress.toLowerCase(),
    symbol,
    name: String(a.tokenName ?? "").trim() || null,
    issuer: "Robinhood",
    status: String(a.status ?? "").replace(/^ASSET_STATUS_/, "").toLowerCase() || null,
    multiplier: a.currentMultiplier ? Number(a.currentMultiplier) : null,
    pendingMultiplier: a.pendingMultiplier ? Number(a.pendingMultiplier) : null,
    decimals: Number.isInteger(a.tokenDecimals) ? a.tokenDecimals : null,
    isin: a.isin ?? null,
  };
}

/** Builds the two lookups from the list's JSON. Throws when it isn't the list. */
export function parseStockList(json) {
  if (!Array.isArray(json?.assets)) throw new Error("Robinhood's list came back without assets");
  const byAddress = new Map();
  const bySymbol = new Map();
  for (const a of json.assets) {
    const t = stockFromAsset(a);
    if (!t) continue;
    byAddress.set(t.address, t);
    bySymbol.set(t.symbol.toUpperCase(), t);
  }
  if (!byAddress.size) throw new Error("Robinhood's list came back empty");
  return { byAddress, bySymbol };
}

async function load() {
  const res = await fetch(LIST_URL, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Robinhood's list answered ${res.status}`);
  return { at: Date.now(), ...parseStockList(await res.json()) };
}

/**
 * Robinhood's Stock Tokens: { byAddress, bySymbol, at }, or null when the list has never been read. Never throws: a
 * failed read keeps the last good copy, and tries again a minute later. While the list is being read, everyone who asks waits
 * for that same read: until Dec 27, 2026 only the first did on a server that had just started, and the others were told there was
 * no list, so Token Compare left out every pool paid in a Stock Token but the first token's.
 */
export async function stockTokens() {
  const now = Date.now();
  if (list && now - list.at < LIST_MS) return list;
  if (pending) return pending;
  if (now - lastTry < (list ? RETRY_MS : FIRST_MS)) return list;
  lastTry = now;
  pending = load()
    .then((fresh) => (list = fresh))
    .catch((e) => {
      console.error("stock token list:", e.message);
      return list;
    })
    .finally(() => (pending = null));
  return pending;
}

/** For tests: replace the list kept in memory. */
export function setStockTokensForTest(json) {
  list = json ? { at: Date.now(), ...parseStockList(json) } : null;
  lastTry = 0;
}
