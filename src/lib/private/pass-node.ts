import { createPublicClient, http, parseAbi, type Hex } from "viem";
import type { PassNode } from "@/lib/private/pass-local";

// Reads the list of passes from a Robinhood Chain node, for the local program. Always the whole list, in the same order as
// anyone else who reads it: asking for one place in it would say whose pass this is.

const ABI = parseAbi(["function count() view returns (uint256)", "function commitments(uint256 from, uint256 max) view returns (uint256[])"]);
const PAGE = 1_000;

export function passNode(a: { rpcUrl: string; contract: Hex }): PassNode {
  const client = createPublicClient({ transport: http(a.rpcUrl, { timeout: 30_000, retryCount: 4, retryDelay: 400 }) });
  const at = { address: a.contract, abi: ABI } as const;
  return {
    unix: async () => Number((await client.getBlock()).timestamp),
    async list() {
      const total = Number(await client.readContract({ ...at, functionName: "count" }));
      const list: bigint[] = [];
      while (list.length < total) {
        const page = await client.readContract({ ...at, functionName: "commitments", args: [BigInt(list.length), BigInt(Math.min(PAGE, total - list.length))] });
        if (!page.length) throw new Error("The list of passes can't be read.");
        list.push(...page);
      }
      return list;
    },
  };
}
