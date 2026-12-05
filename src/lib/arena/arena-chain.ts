import "server-only";
import { createPublicClient, defineChain, erc20Abi, http, isAddress, isHex, type Hex } from "viem";
import { parseSiweMessage, validateSiweMessage } from "viem/siwe";
import { TOKEN } from "@/lib/constants";

// The Arena's chain reads: a wallet's Autonomo-token balance, and the entry signature (an ordinary wallet's, or a
// smart wallet's through ERC-1271). Both free, on Robinhood Chain.

const robinhood = defineChain({
  id: TOKEN.chainId,
  name: TOKEN.chainName,
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [TOKEN.rpcUrl] } },
});

let client: ReturnType<typeof makeClient> | null = null;
function makeClient() {
  const url = process.env.ROBINHOOD_RPC_URL?.trim() || TOKEN.rpcUrl;
  return createPublicClient({ chain: robinhood, transport: http(url, { batch: { batchSize: 50 }, timeout: 15_000 }) });
}
export const chainClient = () => (client ??= makeClient());

/** The wallet's Autonomo-token balance in base units. Throws when the chain can't be read. */
export async function tokenBalance(wallet: string): Promise<bigint> {
  return chainClient().readContract({ address: TOKEN.address, abi: erc20Abi, functionName: "balanceOf", args: [wallet as Hex] });
}

/** Many balances at once; a wallet whose balance couldn't be read maps to null. */
export async function tokenBalances(wallets: string[]): Promise<Map<string, bigint | null>> {
  const out = new Map<string, bigint | null>();
  for (let i = 0; i < wallets.length; i += 50) {
    const batch = wallets.slice(i, i + 50);
    const got = await Promise.allSettled(batch.map((w) => tokenBalance(w)));
    batch.forEach((w, j) => out.set(w, got[j].status === "fulfilled" ? (got[j] as PromiseFulfilledResult<bigint>).value : null));
  }
  return out;
}

/** How old an entry signature may be: long enough to read the wallet's prompt, short enough not to be reused later. */
const FRESH_MS = 15 * 60_000;

/**
 * Checks a signed Sign-In with Ethereum message for this site and returns the wallet that signed it, lowercased, or
 * why it can't be accepted. No nonce is stored: the message must be fresh, and replaying one only repeats the same
 * entry for the same wallet.
 */
export async function signerOf(message: string, signature: unknown, host: string, now = new Date()): Promise<{ wallet: string } | { error: string }> {
  if (!message || message.length > 2000 || !isHex(signature)) return { error: "Send the signed message and its signature." };
  let parsed: ReturnType<typeof parseSiweMessage>;
  try {
    parsed = parseSiweMessage(message);
  } catch {
    return { error: "That isn't a Sign-In with Ethereum message." };
  }
  if (!parsed.address || !isAddress(parsed.address)) return { error: "The message names no wallet." };
  if (!validateSiweMessage({ message: parsed, domain: host, time: now })) return { error: `The message must be for ${host} and not expired.` };
  const issued = parsed.issuedAt?.getTime();
  if (!issued || issued > now.getTime() + 60_000 || now.getTime() - issued > FRESH_MS) return { error: "The message is too old: sign a new one." };
  const ok = await chainClient()
    .verifyMessage({ address: parsed.address, message, signature })
    .catch(() => false);
  return ok ? { wallet: parsed.address.toLowerCase() } : { error: "The signature doesn't match the wallet." };
}
