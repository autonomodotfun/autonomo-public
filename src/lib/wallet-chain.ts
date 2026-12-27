import { numberToHex } from "viem";
import { TOKEN } from "@/lib/constants";

// Which network a wallet is on, and moving it to Robinhood Chain.
//
// EIP-1193 says eth_chainId answers "0x1237". A wallet in another app, connected through WalletConnect as on a phone,
// answers the number 4663 instead: the library in the page answers for it, whichever wallet it is. So the answer is never
// compared as text.

type Provider = { request(args: { method: string; params?: unknown[] }): Promise<unknown> };

/** The chain ID in what a wallet answered: 4663, "4663", "0x1237" or "eip155:4663". Null when it holds none. */
export function chainNumber(answer: unknown): number | null {
  const text = typeof answer === "string" ? answer.trim().replace(/^eip155:/, "") : typeof answer === "number" || typeof answer === "bigint" ? String(answer) : "";
  if (!/^(0x[0-9a-f]+|\d+)$/i.test(text)) return null;
  const id = Number(text);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** The network the wallet is on, or null when it can't or won't say. */
export async function walletChain(provider: Provider): Promise<number | null> {
  return chainNumber(await provider.request({ method: "eth_chainId" }).catch(() => null));
}

/** The wallet doesn't know the network yet. Some phone wallets wrap the code in an error of their own. */
const unknownChain = (e: unknown) => {
  const error = e as { code?: number; data?: { originalError?: { code?: number } } } | null;
  return error?.code === 4902 || error?.data?.originalError?.code === 4902;
};

/** Moves the wallet to Robinhood Chain, adding it there first when it's new to it. Throws when the wallet won't. */
export async function onRobinhood(provider: Provider) {
  if ((await walletChain(provider)) === TOKEN.chainId) return;
  const chainId = numberToHex(TOKEN.chainId);
  const move = () => provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
  try {
    await move();
  } catch (e) {
    // What WalletConnect says, with no code, of a wallet that was connected without this network and can't change it.
    if (/chain is not approved/i.test(String((e as Error | null)?.message))) {
      throw new Error(`Your wallet is connected without ${TOKEN.chainName}. Turn on ${TOKEN.chainName} in the wallet, disconnect it here, then connect it again.`);
    }
    if (!unknownChain(e)) throw e;
    await provider.request({
      method: "wallet_addEthereumChain",
      params: [
        {
          chainId,
          chainName: TOKEN.chainName,
          nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
          rpcUrls: [TOKEN.rpcUrl],
          blockExplorerUrls: [TOKEN.explorer],
        },
      ],
    });
    // Most wallets move to a network they just added. One that didn't is asked to.
    const now = await walletChain(provider);
    if (now !== null && now !== TOKEN.chainId) await move();
  }
}
