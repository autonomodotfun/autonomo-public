// What Robinhood's Stock Tokens are worth, for launches paired with one of them instead of ETH or USDG. Used by Token Lookup, New
// Launches and Risk Checker. On Dec 27, 2026 those three gave no price for launches against DJT, SPY or RDDT, while Token Compare did.
//
// Only Robinhood's own list counts (_stocks.js), at the share's reference price (_smstocks.js). Anything else has no price here.

import { QUOTES } from "./_lib.js";
import { readReferences } from "./_smstocks.js";
import { stockTokens } from "./_stocks.js";

const WAIT_MS = 5_000;

/** Map(address -> { decimals, usd, symbol }) of the Stock Tokens among these quotes. Without one that can't be read. Never throws. */
export async function stockQuotes(quotes, { list = stockTokens, referencesOf = readReferences } = {}) {
  const asked = [...new Set(quotes.map((q) => String(q ?? "").toLowerCase()))].filter((q) => q && !QUOTES[q]);
  if (!asked.length) return new Map();
  const read = async () => {
    const known = await list();
    const stocks = asked.map((q) => known?.byAddress.get(q)).filter(Boolean);
    const refs = stocks.length ? await referencesOf(stocks) : new Map();
    return new Map(stocks.flatMap((s) => (refs.get(s.address)?.usd > 0 ? [[s.address, { decimals: s.decimals ?? 18, usd: refs.get(s.address).usd, symbol: s.symbol }]] : [])));
  };
  return Promise.race([read().catch(() => new Map()), new Promise((resolve) => setTimeout(() => resolve(new Map()), WAIT_MS).unref?.())]);
}
