import type { Market } from "@/lib/desk/analysts";

// Free market reads for the desk: DexScreener answers up to 30 tokens per call, with price, liquidity, volume and
// change for each pool. The desk reads the deepest pool of each token. Nothing here is paid.

export const DEX_BATCH = 30;
const DEX_TIMEOUT_MS = 8_000;

const USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";
const ETH_QUOTES = new Set(["0x0000000000000000000000000000000000000000", "0x0bd7d308f8e1639fab988df18a8011f41eacad73"]); // ETH, WETH

export type MarketRow = Market & { symbol: string | null; pairCreatedAt: Date | null; pool: string | null };

const num = (v: unknown) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const low = (v: unknown) => String(v ?? "").toLowerCase();

/** Each token's deepest pool, from one DexScreener answer. Tokens with no pool are left out. */
export function marketsFrom(pairs: unknown): Map<string, MarketRow> {
  const out = new Map<string, MarketRow>();
  if (!Array.isArray(pairs)) return out;
  for (const p of pairs as Record<string, any>[]) {
    const token = low(p.baseToken?.address);
    const liquidityUsd = num(p.liquidity?.usd);
    const have = out.get(token);
    if (have && (have.liquidityUsd ?? 0) >= (liquidityUsd ?? 0)) continue;
    // The other side of the pool in dollars: USDG as it is, ETH at the pair's own ETH price (price / priceNative).
    const quote = low(p.quoteToken?.address);
    const quoteAmount = num(p.liquidity?.quote);
    const priceUsd = num(p.priceUsd);
    const priceNative = num(p.priceNative);
    const exitUsd =
      quoteAmount === null ? null : quote === USDG ? quoteAmount : ETH_QUOTES.has(quote) && priceUsd && priceNative ? (quoteAmount * priceUsd) / priceNative : null;
    out.set(token, {
      symbol: p.baseToken?.symbol ?? null,
      priceUsd,
      liquidityUsd,
      exitUsd,
      volume24hUsd: num(p.volume?.h24),
      change1h: num(p.priceChange?.h1),
      change24h: num(p.priceChange?.h24),
      pairCreatedAt: num(p.pairCreatedAt) ? new Date(Number(p.pairCreatedAt)) : null,
      pool: low(p.pairAddress) || null,
    });
  }
  return out;
}

/**
 * Market rows for these tokens, 30 per call, and which tokens were really read: a token in `read` with no row has no
 * pool on DexScreener. A batch DexScreener doesn't answer is in neither (the tokens keep their last numbers), so one
 * bad call never stops a cycle.
 */
export async function readMarkets(tokens: string[], fetcher: typeof fetch = fetch) {
  const rows = new Map<string, MarketRow>();
  const read = new Set<string>();
  for (let i = 0; i < tokens.length; i += DEX_BATCH) {
    const batch = tokens.slice(i, i + DEX_BATCH);
    try {
      const res = await fetcher(`https://api.dexscreener.com/tokens/v1/robinhood/${batch.join(",")}`, {
        signal: AbortSignal.timeout(DEX_TIMEOUT_MS),
        headers: { accept: "application/json" },
      });
      if (!res.ok) continue;
      for (const [token, row] of marketsFrom(await res.json())) rows.set(token, row);
      for (const t of batch) read.add(t);
    } catch {
      // Next batch.
    }
  }
  return { rows, read };
}
