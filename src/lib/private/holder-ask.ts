import type { Hex } from "viem";

// What the page asks before a pass is bought: does this wallet have the holder price today (POST /api/private/holder)?
// "No" and "couldn't tell" are different answers. On the second the page must not go on at the full price by itself.

export type HolderAnswer =
  | { is: "holder"; until: bigint; signature: Hex }
  | { is: "not-holder" }
  /** It couldn't be worked out, or the site didn't answer. */
  | { is: "unknown" };

const TRIES = 2;
const PAUSE_MS = 1_500;

/** Asks, and asks once more when the answer is "couldn't tell": the site goes on with a slow read, so it often has it then. */
export async function askHolder(wallet: string, send: typeof fetch = fetch, pause = PAUSE_MS): Promise<HolderAnswer> {
  for (let i = 0; i < TRIES; i++) {
    if (i) await new Promise((r) => setTimeout(r, pause));
    try {
      const res = await send("/api/private/holder", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wallet }),
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) continue;
      const a = (await res.json()) as { known?: boolean; holder?: boolean; until?: string; signature?: Hex };
      if (a.known !== true) continue;
      if (a.holder === true && a.until && a.signature) return { is: "holder", until: BigInt(a.until), signature: a.signature };
      if (a.holder === false) return { is: "not-holder" };
    } catch {
      // No answer, or not one of ours: the same as "couldn't tell".
    }
  }
  return { is: "unknown" };
}
