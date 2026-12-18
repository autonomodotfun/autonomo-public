import "server-only";
import { createPublicClient, defineChain, http } from "viem";
import { TOKEN } from "@/lib/constants";

// The Verified and Bonded badges read Robinhood Chain's public RPC, never the APIs' paid provider (ROBINHOOD_RPC_URL),
// which bills every read. The directory refreshes them every 5 minutes all day, since crawlers ask for some project
// page in nearly every 5-minute window, and each refresh reads every listed wallet's balance and bond, and the
// bond's settings and slash list.
//
// Reads asked for at the same moment go out as one Multicall3 call, so the number of wallets doesn't set the number
// of requests. A refresh that fails keeps the badges of the last one (Next serves a cached read's old value while its
// refresh fails); with none to keep, a page shows no badges and is rebuilt a minute later (queries.ts).

/** Multicall3, at the address it has on every chain. */
const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";

export const badgeClient = createPublicClient({
  chain: defineChain({
    id: TOKEN.chainId,
    name: TOKEN.chainName,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [TOKEN.rpcUrl] } },
    contracts: { multicall3: { address: MULTICALL3 } },
  }),
  transport: http(TOKEN.rpcUrl, { timeout: 15_000 }),
  // A wallet's bond is three reads and its balance one, 36 bytes each: 16 KB of calldata holds a hundred wallets.
  batch: { multicall: { batchSize: 16_384 } },
});
