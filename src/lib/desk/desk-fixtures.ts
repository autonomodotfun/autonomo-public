import type { Market, TokenReport } from "@/lib/desk/analysts";

// Shared test data for the desk's tests: a clean Token Report and a healthy market, each overridable.

export const TOKEN_A = "0x00000000000000000000000000000000000000aa";
export const TOKEN_B = "0x00000000000000000000000000000000000000bb";

export function cleanReport(over: Partial<TokenReport> = {}, token = TOKEN_A): TokenReport {
  return {
    token: { address: token, symbol: "CLEAN", ageHours: 200, creator: "0x1111111111111111111111111111111111111111" },
    verdict: { light: "green", facts: ["A seller can get about $20.0k out of the pool."], flags: [] },
    price: { usd: 0.001, liquidityUsd: 40_000, exitLiquidityUsd: 20_000 },
    risk: { level: "low", score: 0, flags: [{ severity: "info", text: "No major red flags in holder or trading data" }] },
    holders: { count: 900, largestWalletPercent: 3, top10WalletsPercent: 12, linkedGroupsPercent: 0, snipersStillHoldPercent: 0 },
    dev: { holdsPercent: 0, boughtPercent: 0, soldPercent: 0, sentPercent: 0, burnedPercent: 0, lockedPercent: 0, otherLaunches: 0, flags: [] },
    site: { domain: "clean.example", caution: "low", ageDays: 400 },
    ...over,
  };
}

export function healthyMarket(over: Partial<Market> = {}): Market {
  return { priceUsd: 0.001, liquidityUsd: 40_000, exitUsd: 20_000, volume24hUsd: 12_000, change1h: 1, change24h: 8, ...over };
}
