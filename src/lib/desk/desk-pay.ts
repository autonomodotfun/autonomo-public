import "server-only";
import { x402Client } from "@x402/core/client";
import { toClientEvmSigner } from "@x402/evm";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { and, eq, gte, sql } from "drizzle-orm";
import { createPublicClient, defineChain, erc20Abi, formatUnits, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getDb, schema } from "@/db";
import { TOKEN } from "@/lib/constants";
import { USDG } from "@/lib/payments/payments";

// The desk's wallet: pays Autonomo's official gateways in USDG, like any outside agent, for the Token Reports and
// Safe Swap quotes behind its decisions. USDG pays by signature (EIP-3009), so the wallet needs no approval and no ETH.
//
// Env:
//   DESK_PRIVATE_KEY   A dedicated hot wallet holding only the desk's USDG float. Without it, the desk pays nothing
//                      and its cycle only reads free data.
//   DESK_DAILY_USD     Optional: dollars the desk may spend per UTC day (default 5). The hard stop.
//
// Its address belongs in TRACK_RECORD_EXCLUDE, so its calls never count as an outside customer of any API.

const MAX_PER_PAYMENT = 250_000n; // $0.25 in USDG units: room for a report at $0.10 and a quote at $0.02 to go up again
const EXPLORER = "https://robinhoodchain.blockscout.com";
const SELL_RESERVE = 0.5; // dollars kept back from the daily budget for sell quotes: selling is never refused

const robinhood = defineChain({
  id: TOKEN.chainId,
  name: TOKEN.chainName,
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [TOKEN.rpcUrl] } },
});
const rpcUrl = () => process.env.ROBINHOOD_RPC_URL?.trim() || TOKEN.rpcUrl;

function account() {
  const key = process.env.DESK_PRIVATE_KEY?.trim();
  return key && /^0x[0-9a-fA-F]{64}$/.test(key) ? privateKeyToAccount(key as Hex) : null;
}

/** The desk wallet's address, lowercased, or null when no key is set. */
export const deskWallet = () => account()?.address.toLowerCase() ?? null;

export function dailyBudgetUsd() {
  const n = Number(process.env.DESK_DAILY_USD);
  return Number.isFinite(n) && n > 0 ? n : 5;
}

/** Dollars the desk paid today (UTC), from settled gateway payments. */
export async function spentTodayUsd(payer: string) {
  const db = await getDb();
  const { gatewayCalls } = schema;
  const day = new Date();
  day.setUTCHours(0, 0, 0, 0);
  const [row] = await db
    .select({ total: sql<string>`coalesce(sum(${gatewayCalls.amount}::numeric), 0)::text` })
    .from(gatewayCalls)
    .where(
      and(
        eq(gatewayCalls.payer, payer),
        eq(gatewayCalls.settled, true),
        eq(sql`lower(${gatewayCalls.asset})`, USDG.address.toLowerCase()),
        gte(gatewayCalls.createdAt, day),
      ),
    );
  return Number(row?.total ?? 0) / 10 ** USDG.decimals;
}

export type Receipt = { api: string; amount: string; tx: string | null };
export type PaidCall =
  | { ok: true; status: number; data: unknown; receipt: Receipt }
  | { ok: false; status: number; error: string; data?: unknown; budget?: boolean };

/** Only this site's gateways are ever paid. */
function payable(url: URL) {
  const site = new URL(process.env.NEXT_PUBLIC_SITE_URL || "https://autonomo.fun");
  return url.protocol === "https:" && url.host === site.host && url.pathname.startsWith("/x/");
}

/**
 * Pays for one call to an official gateway in USDG and returns its answer. `purpose` is "sell" for a sell quote, which
 * may use the reserve kept back from the daily budget; anything else stops at the budget less that reserve.
 */
export async function deskPay(rawUrl: string, purpose: "buy" | "sell" = "buy"): Promise<PaidCall> {
  const acct = account();
  if (!acct) return { ok: false, status: 0, error: "The desk has no wallet (DESK_PRIVATE_KEY)." };
  const url = new URL(rawUrl);
  if (!payable(url)) return { ok: false, status: 0, error: "The desk only pays Autonomo gateways." };
  const room = dailyBudgetUsd() - (purpose === "sell" ? 0 : SELL_RESERVE) - (await spentTodayUsd(acct.address.toLowerCase()));
  if (room < 0.1) return { ok: false, status: 0, budget: true, error: "Today's budget is spent." };

  const pub = createPublicClient({ chain: robinhood, transport: http(rpcUrl()) });
  let price = null as string | null; // the USDG amount picked from the price list, for the receipt
  const client = x402Client.fromConfig({
    schemes: [{ network: TOKEN.network, client: new ExactEvmScheme(toClientEvmSigner(acct, pub), { rpcUrl: rpcUrl() }) }],
    spendControls: {
      allowedAssets: [{ network: TOKEN.network, asset: USDG.address, maxAmountPerPayment: MAX_PER_PAYMENT.toString() }],
      maxAmountPerPayment: false,
    },
    paymentRequirementsSelector: (_v, reqs) => {
      const usdg = reqs.find((r) => r.network === TOKEN.network && r.asset.toLowerCase() === USDG.address.toLowerCase() && r.scheme === "exact");
      if (!usdg) throw new Error("No USDG price on this API, so nothing was paid.");
      price = usdg.amount;
      return usdg;
    },
  });

  let res: Response;
  try {
    res = await wrapFetchWithPayment(fetch, client)(url, { signal: AbortSignal.timeout(60_000) });
  } catch (e) {
    return { ok: false, status: 0, error: e instanceof Error ? e.message : String(e) };
  }
  const text = (await res.text()).slice(0, 400_000);
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {}
  if (res.status !== 200) return { ok: false, status: res.status, error: `The API answered ${res.status}, so nothing was charged.`, data };
  const settled = decode(res.headers.get("payment-response"));
  const tx = typeof settled?.transaction === "string" ? settled.transaction : null;
  return {
    ok: true,
    status: 200,
    data,
    receipt: { api: url.pathname.split("/")[2] ?? "", amount: price ? formatUnits(BigInt(price), USDG.decimals) : "", tx: tx ? `${EXPLORER}/tx/${tx}` : null },
  };
}

/** The desk wallet's USDG, for the admin page. */
export async function deskBalanceUsd() {
  const acct = account();
  if (!acct) return null;
  const pub = createPublicClient({ chain: robinhood, transport: http(rpcUrl()) });
  const raw = await pub.readContract({ address: USDG.address, abi: erc20Abi, functionName: "balanceOf", args: [acct.address] });
  return Number(formatUnits(raw, USDG.decimals));
}

function decode(h: string | null): Record<string, any> | null {
  if (!h) return null;
  try {
    return JSON.parse(Buffer.from(h, "base64").toString("utf8"));
  } catch {
    return null;
  }
}
