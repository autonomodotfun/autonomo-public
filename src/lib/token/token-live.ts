import "server-only";
import { unstable_cache } from "next/cache";
import { erc20Abi, formatUnits, type Hex } from "viem";
import { TOKEN } from "@/lib/constants";
import { TOKEN_WALLETS } from "@/data/token-facts";
import { BURN_DEAD } from "@/lib/payments/burn";
import { client } from "@/lib/payments/pool-price";
import { limitedAtBuild } from "@/lib/prerender";
import { REWARDS_VESTING } from "@/lib/rewards/rewards";

// The live numbers on /token: the supply, what sits at the dead address, and what each wallet named on the page holds.
// One round of reads, kept for 5 minutes.

const HOLDERS = { ...TOKEN_WALLETS, vesting: REWARDS_VESTING } as const;
export type TokenHolder = keyof typeof HOLDERS;

/** Whole tokens as text, so the copy that is kept can be saved as JSON. */
export type TokenLive = { supply: string; burned: string; holders: Record<TokenHolder, string> };

async function readLive(): Promise<TokenLive> {
  const token = { address: TOKEN.address as Hex, abi: erc20Abi } as const;
  const names = Object.keys(HOLDERS) as TokenHolder[];
  const [supply, burned, ...held] = await Promise.all([
    client.readContract({ ...token, functionName: "totalSupply" }),
    client.readContract({ ...token, functionName: "balanceOf", args: [BURN_DEAD as Hex] }),
    ...names.map((n) => client.readContract({ ...token, functionName: "balanceOf", args: [HOLDERS[n] as Hex] })),
  ]);
  const whole = (v: bigint) => formatUnits(v, TOKEN.decimals);
  const holders = {} as TokenLive["holders"];
  names.forEach((n, i) => (holders[n] = whole(held[i])));
  return { supply: whole(supply), burned: whole(burned), holders };
}

const cachedLive = unstable_cache(readLive, ["token-live"], { revalidate: 300 });

/** The token's live numbers as read from the chain, kept for 5 minutes. Null when the chain can't be read. */
export async function tokenLiveOrNull() {
  return limitedAtBuild(cachedLive).catch((e) => (console.error("token live read failed", e), null));
}
