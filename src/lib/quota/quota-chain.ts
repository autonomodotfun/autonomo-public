import "server-only";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  encodeFunctionData,
  erc20Abi,
  getAddress,
  http,
  keccak256,
  TransactionReceiptNotFoundError,
  WaitForTransactionReceiptTimeoutError,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { TOKEN } from "@/lib/constants";
import { USDG } from "@/lib/payments/payments";
import type { QuotaChain } from "@/lib/quota/quota-settle";

// The quota wallet on Robinhood Chain: a plain wallet holding a float of USDG that pays for quota calls once a day
// (quota-settle.ts), and some ETH for gas. The team tops it up by hand; nothing else can draw on it, so its key can
// lose at most the float.
//
// Env: QUOTA_KEEPER_PRIVATE_KEY   the quota wallet's key. Without it, quota calls aren't paid for (settlement skips)
//                                 and the gateway doesn't check the float; with it, quota calls stop once the float,
//                                 less what it already owes, can't pay for one more.

const robinhood = defineChain({
  id: TOKEN.chainId,
  name: TOKEN.chainName,
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [TOKEN.rpcUrl] } },
});
const transport = () => http(process.env.ROBINHOOD_RPC_URL?.trim() || TOKEN.rpcUrl, { timeout: 15_000 });
let reader: ReturnType<typeof createPublicClient> | null = null;
const publicClient = () => (reader ??= createPublicClient({ chain: robinhood, transport: transport() }));

function account() {
  const key = process.env.QUOTA_KEEPER_PRIVATE_KEY?.trim();
  if (!key) return null;
  return privateKeyToAccount((key.startsWith("0x") ? key : `0x${key}`) as Hex);
}

/** The quota wallet's address, or null when its key isn't set. */
export function quotaWallet(): string | null {
  return account()?.address ?? null;
}

const usdgOf = (wallet: string) =>
  publicClient().readContract({ address: USDG.address, abi: erc20Abi, functionName: "balanceOf", args: [getAddress(wallet)] });

// The float as the gateway sees it: read at most every few minutes per server, so quota calls don't each cost a read.
const FLOAT_FRESH_MS = 5 * 60_000;
const FLOAT_RETRY_MS = 30_000;
let cached: { at: number; value: bigint } | null = null;
let failedAt = 0;

/**
 * What the quota wallet holds in USDG (6-decimal units), read at most every five minutes, or null when no quota wallet
 * is set. Throws when it can't be read: then the gateway serves no quota calls, rather than serve them on credit.
 */
export async function quotaFloat(now = Date.now()): Promise<bigint | null> {
  const wallet = quotaWallet();
  if (!wallet) return null;
  if (cached && now - cached.at < FLOAT_FRESH_MS) return cached.value;
  if (now - failedAt < FLOAT_RETRY_MS) throw new Error("the quota wallet's balance couldn't be read lately");
  try {
    const value = await usdgOf(wallet);
    cached = { at: now, value };
    return value;
  } catch (e) {
    failedAt = now;
    throw e;
  }
}

/** The quota wallet as quota-settle.ts uses it. Null when its key isn't set. */
export function quotaChain(): QuotaChain | null {
  const acct = account();
  if (!acct) return null;
  const wallet = createWalletClient({ account: acct, chain: robinhood, transport: transport() });
  return {
    wallet: acct.address,
    usdg: () => usdgOf(acct.address),
    gas: async () => {
      const [balance, price] = await Promise.all([publicClient().getBalance({ address: acct.address }), publicClient().getGasPrice()]);
      return { balance, price };
    },
    sign: async (to, amount) => {
      const request = await wallet.prepareTransactionRequest({
        account: acct,
        chain: robinhood,
        to: USDG.address,
        data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [getAddress(to), amount] }),
      });
      const raw = await wallet.signTransaction(request);
      return { raw, hash: keccak256(raw) };
    },
    send: async (raw) => {
      await publicClient().sendRawTransaction({ serializedTransaction: raw });
    },
    receipt: async (hash, waitMs) => {
      try {
        const r =
          waitMs > 0
            ? await publicClient().waitForTransactionReceipt({ hash, timeout: waitMs })
            : await publicClient().getTransactionReceipt({ hash });
        return r.status === "success" ? "success" : "reverted";
      } catch (e) {
        if (e instanceof TransactionReceiptNotFoundError || e instanceof WaitForTransactionReceiptTimeoutError) return null;
        throw e;
      }
    },
  };
}
