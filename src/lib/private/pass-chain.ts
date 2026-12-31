import "server-only";
import { getAddress, isAddress, parseAbi, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { TOKEN } from "@/lib/constants";
import { client } from "@/lib/payments/pool-price";
import { HOLDER_SIGNATURE_S, HOLDER_TYPES, passDomain, type PassHome } from "@/lib/private/pass-rules";
import { readLine, type Line } from "@/lib/private/line-rules";
import { passList } from "@/lib/private/pass-list";

// PrivatePass on Robinhood Chain (contracts/robinhood/src/PrivatePass.sol), as the server uses it.
//
// Env: PRIVATE_PASS              "on" turns private calls on; anything else, or nothing, leaves them off.
//      PRIVATE_PASS_ADDRESS      the contract.
//      PRIVATE_PASS_PRICER_KEY   signs holder prices. A wallet that holds nothing; the worst a thief can do with it is
//                                buy passes at half price. Without it, passes sell at the list price only.
//      PRIVATE_LINE_KEY          the public key of the private line's desk (scripts/private-line.ts), and
//      PRIVATE_LINE_RELAYS       the relays it listens on. Without them, calls go straight to the site.

const passAbi = parseAbi(["function count() view returns (uint256)", "function commitments(uint256 from, uint256 max) view returns (uint256[])"]);

/** Which contract private calls are paid with, or null while they are off. */
export function passHome(on = process.env.PRIVATE_PASS, address = process.env.PRIVATE_PASS_ADDRESS): PassHome | null {
  const a = address?.trim() ?? "";
  return on?.trim().toLowerCase() === "on" && isAddress(a, { strict: false }) ? { chainId: TOKEN.chainId, contract: getAddress(a) } : null;
}

/** The private line, or null when there is none. One set up wrong is no line: the page then says the address is visible. */
export function passLine(): Line | null {
  try {
    return readLine(process.env.PRIVATE_LINE_KEY, process.env.PRIVATE_LINE_RELAYS);
  } catch (e) {
    console.error("private line:", e instanceof Error ? e.message : "bad settings");
    return null;
  }
}

const lists = new Map<string, ReturnType<typeof passList>>();
export function rootAt(home: PassHome, count: number) {
  let list = lists.get(home.contract);
  if (!list) {
    const at = { address: home.contract, abi: passAbi } as const;
    list = passList({
      count: async () => Number(await client.readContract({ ...at, functionName: "count" })),
      commitments: (from, max) => client.readContract({ ...at, functionName: "commitments", args: [BigInt(from), BigInt(max)] }),
    });
    lists.set(home.contract, list);
  }
  return list.rootAt(count);
}

function pricer(raw = process.env.PRIVATE_PASS_PRICER_KEY) {
  const key = raw?.trim();
  return key ? privateKeyToAccount((key.startsWith("0x") ? key : `0x${key}`) as Hex) : null;
}
export const holderPassOn = () => !!process.env.PRIVATE_PASS_PRICER_KEY?.trim();

/** Signs the holder price for a wallet, for an hour. Null when no key is set. */
export async function signHolder(home: PassHome, buyer: Hex, now = Date.now()) {
  const account = pricer();
  if (!account) return null;
  const until = BigInt(Math.floor(now / 1000) + HOLDER_SIGNATURE_S);
  const signature = await account.signTypedData({ domain: passDomain(home), types: HOLDER_TYPES, primaryType: "HolderPrice", message: { buyer, until } });
  return { until: until.toString(), signature };
}
