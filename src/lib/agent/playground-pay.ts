import "server-only";
import { x402Client } from "@x402/core/client";
import { toClientEvmSigner } from "@x402/evm";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { and, eq, gte, ne, sql } from "drizzle-orm";
import { createPublicClient, createWalletClient, defineChain, erc20Abi, formatUnits, http, maxUint256, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getDb, schema } from "@/db";
import { returnCostlyCall, reserveCostlyCall } from "@/lib/agent/agent-limits";
import { TOKEN } from "@/lib/constants";
import { OFFICIAL_OWNER } from "@/lib/directory/track-record";

// The Agent Playground's wallet: pays Autonomo gateways in $AUTONOMO on behalf of visitors.
//
// Env:
//   PLAYGROUND_AGENT_PRIVATE_KEY   A dedicated wallet holding only $AUTONOMO for the playground (plus a little ETH
//                                  on Robinhood Chain for the one-time Permit2 approval). Without it, paying is off.
//   PLAYGROUND_DAILY_AUTONOMO      Optional: whole $AUTONOMO the agent may spend per rolling 24 h (default 30000).
//   ROBINHOOD_RPC_URL              Optional: a private RPC, instead of the public one. Server-side only: it holds a key.
//
// Limits are enforced here, never by the model or the page: only $AUTONOMO, at most 5,000 per payment, only
// this site's /x/ gateways, and a daily budget counted from the gateway payment log. Two kinds of API have their own:
//   - An API another team runs. Its team sets the price and is paid, so it could ask the agent for its own API all day
//     at a price it raised first. At most 3,000 per payment, and 8,000 in 24 hours over all of them together.
//   - An official API priced above the ordinary limit (Insider Check, while it cost $1). Paid only when the caller says it may be
//     (`costly`), and only a few times a day for everyone together (AGENT_COSTLY_DAILY, agent-limits.ts).

const WHOLE = 10n ** 18n;
const MAX_PER_PAYMENT = 5_000n * WHOLE;
const MAX_PER_COSTLY_PAYMENT = 15_000n * WHOLE;
const MAX_PER_OUTSIDE_PAYMENT = 3_000n * WHOLE;
const OUTSIDE_DAILY = 8_000n * WHOLE;
const CALL_TIMEOUT_MS = 45_000;
const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
const EXPLORER = "https://robinhoodchain.blockscout.com";

const robinhood = defineChain({
  id: TOKEN.chainId,
  name: TOKEN.chainName,
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [TOKEN.rpcUrl] } },
});

const rpcUrl = () => process.env.ROBINHOOD_RPC_URL?.trim() || TOKEN.rpcUrl;

function agentAccount() {
  const key = process.env.PLAYGROUND_AGENT_PRIVATE_KEY?.trim();
  return key && /^0x[0-9a-fA-F]{64}$/.test(key) ? privateKeyToAccount(key as Hex) : null;
}

export function playgroundPaymentsEnabled() {
  return agentAccount() !== null;
}

function dailyBudget() {
  const n = Number(process.env.PLAYGROUND_DAILY_AUTONOMO);
  return BigInt(Number.isInteger(n) && n > 0 ? n : 30_000) * 10n ** 18n;
}

/** $AUTONOMO the agent spent in the last 24 hours, from settled gateway payments: all of it, or only on other teams' APIs. */
async function spentToday(payer: string, outsideOnly = false) {
  const db = await getDb();
  const { gatewayCalls, gateways } = schema;
  const [row] = await db
    .select({ total: sql<string>`coalesce(sum(${gatewayCalls.amount}::numeric), 0)::text` })
    .from(gatewayCalls)
    .leftJoin(gateways, eq(gateways.id, gatewayCalls.gatewayId))
    .where(
      and(
        outsideOnly ? ne(sql`coalesce(lower(${gateways.owner}), '')`, OFFICIAL_OWNER) : undefined,
        eq(gatewayCalls.payer, payer.toLowerCase()),
        eq(gatewayCalls.settled, true),
        eq(sql`lower(${gatewayCalls.asset})`, TOKEN.address.toLowerCase()),
        gte(gatewayCalls.createdAt, new Date(Date.now() - 24 * 3600 * 1000)),
      ),
    );
  return BigInt(row?.total.split(".")[0] ?? "0");
}

/** Whether another team runs this gateway. One we can't find counts as theirs, which has the lower limits. */
async function runByOthers(slug: string) {
  const db = await getDb();
  const [row] = await db.select({ owner: schema.gateways.owner }).from(schema.gateways).where(eq(schema.gateways.slug, slug)).limit(1);
  return row?.owner.toLowerCase() !== OFFICIAL_OWNER;
}

/** What one payment to this kind of API may be, in the smallest unit. */
export function paymentLimit({ outside, costly }: { outside: boolean; costly: boolean }) {
  if (outside) return MAX_PER_OUTSIDE_PAYMENT;
  return costly ? MAX_PER_COSTLY_PAYMENT : MAX_PER_PAYMENT;
}

/** Only gateways on this site may be paid. */
function payable(url: URL) {
  const site = new URL(process.env.NEXT_PUBLIC_SITE_URL || "https://autonomo.fun");
  return url.protocol === "https:" && url.host === site.host && url.pathname.startsWith("/x/");
}

/**
 * The x402 client the agent pays with: $AUTONOMO only, and never more than `amount` (in its smallest unit).
 * The client's own list of tokens it pays without being told to includes USDG on Robinhood Chain (since @x402/evm
 * 2.31.0), so the choice below is strict: a price list with no $AUTONOMO price within the limit is refused, never
 * paid in another token.
 */
export function payingClient(scheme: ExactEvmScheme, amount: bigint) {
  return x402Client.fromConfig({
    schemes: [{ network: TOKEN.network, client: scheme }],
    spendControls: {
      allowedAssets: [{ network: TOKEN.network, asset: TOKEN.address, maxAmountPerPayment: amount.toString() }],
      maxAmountPerPayment: false,
    },
    paymentRequirementsSelector: (_v, reqs) => {
      const own = reqs.find((r) => r.asset.toLowerCase() === TOKEN.address.toLowerCase());
      if (!own) throw new Error(`No ${TOKEN.symbol} price within the agent's limit, so nothing was paid.`);
      return own;
    },
  });
}

export type PayResult =
  | { ok: true; amount: string; data: unknown; tx: string | null; explorer: string | null }
  | { ok: false; error: string; resting?: boolean };

export type PayOptions = {
  /** This API may cost more than an ordinary call. */
  costly?: boolean;
  /** How long to wait for the answer (default 45 s). */
  timeoutMs?: number;
};

/** Pays for one call to an Autonomo gateway in $AUTONOMO and returns what it bought. */
export async function payAndCall(rawUrl: string, amountWhole: string, { costly = false, timeoutMs = CALL_TIMEOUT_MS }: PayOptions = {}): Promise<PayResult> {
  const account = agentAccount();
  if (!account) return { ok: false, error: "The agent's wallet isn't live yet." };
  const url = new URL(rawUrl);
  if (!payable(url)) return { ok: false, error: "The agent only pays Autonomo gateways." };

  const outside = await runByOthers(url.pathname.split("/")[2] ?? "");
  const amount = BigInt(amountWhole) * WHOLE;
  if (amount <= 0n || amount > paymentLimit({ outside, costly })) return { ok: false, error: "That price is above the agent's limit." };
  if ((await spentToday(account.address)) + amount > dailyBudget()) {
    return { ok: false, resting: true, error: "The agent spent today's budget. It's resting until tomorrow." };
  }
  if (outside && (await spentToday(account.address, true)) + amount > OUTSIDE_DAILY) {
    return { ok: false, error: "The agent spent what it may in a day on other teams' APIs. Try this one tomorrow." };
  }

  const pub = createPublicClient({ chain: robinhood, transport: http(rpcUrl()) });
  const balance = await pub.readContract({ address: TOKEN.address as Hex, abi: erc20Abi, functionName: "balanceOf", args: [account.address] });
  if (balance < amount) return { ok: false, resting: true, error: "The agent's wallet is out of $AUTONOMO for now." };

  // $AUTONOMO pays through Permit2: one on-chain approval, then every payment is just a signature.
  const allowance = await pub.readContract({ address: TOKEN.address as Hex, abi: erc20Abi, functionName: "allowance", args: [account.address, PERMIT2] });
  if (allowance < amount) {
    const wallet = createWalletClient({ account, chain: robinhood, transport: http(rpcUrl()) });
    const hash = await wallet.writeContract({ address: TOKEN.address as Hex, abi: erc20Abi, functionName: "approve", args: [PERMIT2, maxUint256] });
    await pub.waitForTransactionReceipt({ hash });
  }

  // Counted before paying, in one step, so visitors asking at the same moment can't go over it together.
  const overLimit = amount > MAX_PER_PAYMENT;
  if (overLimit && !(await reserveCostlyCall())) return { ok: false, error: "This API costs the most, so the agent calls it only a few times a day, and today's calls are used. Try it tomorrow." };

  const client = payingClient(new ExactEvmScheme(toClientEvmSigner(account, pub), { rpcUrl: rpcUrl() }), amount);

  const res = await wrapFetchWithPayment(fetch, client)(url, { signal: AbortSignal.timeout(timeoutMs) });
  const settlement = decode(res.headers.get("payment-response"));
  if (res.status !== 200) {
    // Not awaited: cancelling can wait on a copy of the body that nobody reads, which froze failed payments.
    void res.body?.cancel().catch(() => {});
    if (overLimit) await returnCostlyCall().catch(() => {});
    return { ok: false, error: `The API answered ${res.status}, so no payment was taken.` };
  }
  const text = (await res.text()).slice(0, 50_000);
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    // Plain-text APIs are fine.
  }
  const tx = typeof settlement?.transaction === "string" ? settlement.transaction : null;
  return { ok: true, amount: formatUnits(amount, 18), data, tx, explorer: tx ? `${EXPLORER}/tx/${tx}` : null };
}

function decode(h: string | null) {
  if (!h) return null;
  try {
    return JSON.parse(Buffer.from(h, "base64").toString("utf8"));
  } catch {
    return null;
  }
}
