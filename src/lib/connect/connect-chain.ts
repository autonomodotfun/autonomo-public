import "server-only";
import { createPublicClient, defineChain, http, type Hex } from "viem";
import { TOKEN } from "@/lib/constants";
import { allowanceDeps } from "@/lib/mcp/allowance-chain";

// What approving needs from the chain: the key as the contract has it, and whether a signature is a wallet's.
const robinhood = defineChain({
  id: TOKEN.chainId,
  name: TOKEN.chainName,
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [TOKEN.rpcUrl] } },
});
const client = () => createPublicClient({ chain: robinhood, transport: http(process.env.ROBINHOOD_RPC_URL?.trim() || TOKEN.rpcUrl, { timeout: 10_000 }) });

export const connectChain = {
  allowanceOf: (id: Hex) => allowanceDeps().chain.allowanceOf(id),
  verify: (p: { address: Hex; message: string; signature: Hex }) => client().verifyMessage(p),
};
