import type { Cost } from "@/lib/desk/desk-run";
import { USDG_TOKEN } from "@/lib/desk/desk-run";

// What a trade costs, measured for free before the desk pays for a report: a KyberSwap route from USDG into the token
// and a second one straight back. What doesn't come back is the pool's fees, any token tax and the price impact, both
// ways. The sale is priced as if the buy hadn't happened, so in a small pool this says more than would really be lost:
// what the desk wants, since it sells later, after others may have. Safe Swap's `round_trip_loss_pct`, which it gets with
// its paid quote, counts the desk's own money. Routes are quotes only: nothing is built, signed or sent.

const KYBER = "https://aggregator-api.kyberswap.com/robinhood/api/v1";
const KYBER_TIMEOUT_MS = 10_000;

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

/** What a route would pay out, in the output token's base units. Null: KyberSwap has no route. Throws when it didn't answer. */
async function routeOut(tokenIn: string, tokenOut: string, amountIn: bigint, origin: string | null, fetcher: Fetcher) {
  const url = new URL(`${KYBER}/routes`);
  url.searchParams.set("tokenIn", tokenIn);
  url.searchParams.set("tokenOut", tokenOut);
  url.searchParams.set("amountIn", amountIn.toString());
  if (origin) url.searchParams.set("origin", origin);
  let res: Response;
  try {
    res = await fetcher(url.toString(), {
      headers: { "x-client-id": process.env.KYBER_CLIENT_ID?.trim() || "autonomo", accept: "application/json" },
      signal: AbortSignal.timeout(KYBER_TIMEOUT_MS),
    });
  } catch (e) {
    throw new Error(`KyberSwap didn't answer (${e instanceof Error ? e.name : "error"})`);
  }
  const json = (await res.json().catch(() => null)) as { code?: number; data?: { routeSummary?: { amountOut?: string } } } | null;
  if (res.status >= 500 || res.status === 429 || !json) throw new Error(`KyberSwap answered ${res.status}`);
  if (json.code !== 0 || !json.data) return null;
  const out = json.data.routeSummary?.amountOut;
  if (typeof out !== "string" || !/^\d+$/.test(out)) throw new Error("KyberSwap's route has no amount");
  return BigInt(out);
}

/**
 * What buying `usd` dollars of a token and selling it straight back would lose, in percent. `origin` is the wallet
 * that would trade, when there is one: KyberSwap prices some routes per wallet.
 */
export async function roundTripCost(token: string, usd: number, origin: string | null = null, fetcher: Fetcher = fetch): Promise<Cost> {
  const amountIn = BigInt(Math.floor(usd * 1e6)); // USDG has 6 decimals
  if (amountIn <= 0n) return { ok: false, error: "Nothing to measure" };
  try {
    const bought = await routeOut(USDG_TOKEN, token, amountIn, origin, fetcher);
    if (bought === null || bought === 0n) return { ok: false, noRoute: true, error: "KyberSwap has no route to buy it" };
    const back = await routeOut(token, USDG_TOKEN, bought, origin, fetcher);
    if (back === null) return { ok: false, noRoute: true, error: "KyberSwap has no route to sell it back" };
    const percent = Math.max(0, (1 - Number((back * 1_000_000n) / amountIn) / 1_000_000) * 100);
    return { ok: true, percent: Math.round(percent * 100) / 100 };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
