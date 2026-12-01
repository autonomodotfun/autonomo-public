import { pad, toHex, type Hex } from "viem";

// The desk's universe: every Robinhood Chain launchpad token that graduated from its bonding curve to its Uniswap v4
// pool, read for free from the PoolManager's Initialize events (the launchpad's hook marks its pools). Tokens still on
// a curve can't reach the desk's $10,000 liquidity floor (a curve graduates at about 4.2 ETH), so they're left out.
// Scanned forward from the last block read, so each run only reads what's new.

export const POOL_MANAGER = "0x8366a39cc670b4001a1121b8f6a443a643e40951";
const V4_INITIALIZE = "0xdd466e674ea557f56295e2d0218a125ea4b4f0f6f3307b95f85e6110838d6438"; // topics: id, currency0, currency1
const LAUNCHPAD_HOOK = 0xe5e702641ea86f4ae6cc3cdaed2b886f976be044n;
/** The launchpad's first launch is at block 27,027,321. */
export const LAUNCHPAD_START = 27_000_000n;

const START_SPAN = 4_000_000n;
const MAX_SPAN = 8_000_000n;
const MIN_SPAN = 2_000n;

type Log = { topics: Hex[]; data: Hex; blockNumber: Hex };
export type Graduation = { token: string; poolId: string; block: number };
type Rpc = { request: (args: { method: "eth_getLogs"; params: [Record<string, unknown>] }) => Promise<unknown> };

/** The launchpad's pools among Initialize events of ETH pools: currency1 is the token, the hook is the launchpad's. */
export function graduationsFrom(logs: Log[]): Graduation[] {
  return logs
    .filter((l) => l.topics.length >= 4 && l.data.length >= 2 + 64 * 3 && BigInt(`0x${l.data.slice(2 + 128, 2 + 192)}`) === LAUNCHPAD_HOOK)
    .map((l) => ({ token: `0x${l.topics[3].slice(26)}`.toLowerCase(), poolId: l.topics[1].toLowerCase(), block: Number(BigInt(l.blockNumber)) }));
}

const tooMany = (e: unknown) => /exceed|too many results|limit of|response size|more than/i.test(`${(e as { details?: string }).details ?? (e as Error).message}`);

/**
 * Reads graduations from `from` to `to`, at most `maxQueries` log requests, halving the range when the RPC says a
 * range matched too many logs. Returns what it found and the last block it fully read, so the next run carries on.
 * Any other error (a rate limit, say) ends the scan where it got to.
 */
export async function scanGraduations(rpc: Rpc, from: bigint, to: bigint, maxQueries = 40) {
  const found: Graduation[] = [];
  let at = from;
  let span = START_SPAN;
  // Below the last range that matched too many logs, so the span doesn't keep growing into the same failure.
  let ceiling = MAX_SPAN;
  let queries = 0;
  while (at <= to && queries < maxQueries) {
    const end = at + span - 1n > to ? to : at + span - 1n;
    queries++;
    try {
      const logs = (await rpc.request({
        method: "eth_getLogs",
        params: [{ address: POOL_MANAGER, topics: [V4_INITIALIZE, null, pad("0x00")], fromBlock: toHex(at), toBlock: toHex(end) }],
      })) as Log[];
      found.push(...graduationsFrom(logs));
      at = end + 1n;
      span = span * 2n > ceiling ? ceiling : span * 2n;
    } catch (e) {
      if (!tooMany(e) || span <= MIN_SPAN) break;
      ceiling = span / 2n;
      span /= 4n;
    }
  }
  return { found, scannedTo: at - 1n };
}
