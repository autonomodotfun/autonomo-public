import { createPublicClient, erc20Abi, http, parseAbiItem, zeroAddress, type Hex } from "viem";
import type { HolderChain } from "@/lib/private/holder-list";

// Reads the token from a Robinhood Chain node. Every reader asks for the same thing, all holders, never for one wallet of
// its own: the node must not learn who is asking either.
//
// The list needs what wallets held at the last seven midnights. Robinhood's public node forgets old balances within
// minutes, but keeps every transfer. So the balances are read now, and the transfers since each midnight are taken back
// off them. That works on any node, and gives exactly what an archive node would say.

/** Deployed at this address on nearly every chain, Robinhood's included. */
const MULTICALL = "0xcA11bde05977b3631167028862bE2a173976CA11";
/** Balances read in one request. */
const AT_ONCE = 500;
/** Blocks searched for transfers in one request, and how many such requests run side by side. */
const SPAN = 100_000;
const SEARCHES = 4;
/** Below this, a node that refuses a search isn't refusing its size. */
const LEAST_SPAN = 1_000;
/** A little behind the newest block: a node behind the same address may not have that one yet. */
const BEHIND = 20;
/** How long the balances read count as now. Well within what the public node keeps. */
const FRESH_MS = 60_000;

const TRANSFER = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
type Move = { block: number; from: Hex; to: Hex; value: bigint };

/** What a node answered when it refused: its HTTP status and its own words. Never the whole error, which also holds the
 * address and the request, where a number such as 429 can stand by chance. */
export function nodeSaid(e: unknown): { status: number | null; words: string } {
  let status: number | null = null;
  let words = "";
  for (let at = e as { status?: unknown; details?: unknown; cause?: unknown } | undefined, i = 0; at && typeof at === "object" && i < 10; at = at.cause as typeof at, i++) {
    if (status === null && typeof at.status === "number") status = at.status;
    if (!words && typeof at.details === "string") words = at.details;
  }
  return { status, words };
}

export function holderChain(a: { rpcUrl: string; token: Hex; now?: () => number }): HolderChain & { contracts: (wallets: Hex[]) => Promise<boolean[]> } {
  const client = createPublicClient({ transport: http(a.rpcUrl, { timeout: 30_000, retryCount: 4, retryDelay: 400 }) });
  const token = { address: a.token, abi: erc20Abi } as const;
  const clock = a.now ?? Date.now;
  const times = new Map<number, number>();

  async function search(from: number, to: number): Promise<Move[]> {
    try {
      const logs = await client.getLogs({ address: a.token, event: TRANSFER, strict: true, fromBlock: BigInt(from), toBlock: BigInt(to) });
      return logs.map((l) => ({ block: Number(l.blockNumber), from: l.args.from.toLowerCase() as Hex, to: l.args.to.toLowerCase() as Hex, value: l.args.value }));
    } catch (e) {
      // Too many blocks or too many transfers for this node: in two halves. Not when it only wants us to slow down.
      const { status, words } = nodeSaid(e);
      const slower = status === 429 || /too many requests|rate limit/i.test(words);
      if (to - from < LEAST_SPAN || slower || !/limit|exceed|range|too (many|large|big)|more than|results|size/i.test(words)) throw e;
      const mid = Math.floor((from + to) / 2);
      return [...(await search(from, mid)), ...(await search(mid + 1, to))];
    }
  }
  /** Every transfer from one block to another, both included. */
  async function movesIn(from: number, to: number) {
    const spans: [number, number][] = [];
    for (let b = from; b <= to; b += SPAN) spans.push([b, Math.min(to, b + SPAN - 1)]);
    const found: Move[][] = [];
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(SEARCHES, spans.length) }, async () => {
        while (next < spans.length) {
          const i = next++;
          found[i] = await search(...spans[i]);
        }
      }),
    );
    return found.flat();
  }

  /** The block the balances are read at, and every transfer from `from` up to it. */
  let base: { top: number; from: number; moves: Move[]; at: number } | null = null;
  let held: { wallets: Hex[]; top: number; values: bigint[] } | null = null;
  let turn: Promise<unknown> = Promise.resolve();
  /** One at a time, so two readers don't both search the week. */
  function alone<T>(work: () => Promise<T>): Promise<T> {
    const mine = turn.then(work);
    turn = mine.catch(() => {});
    return mine;
  }

  async function reach(block: number) {
    if (!base || clock() - base.at > FRESH_MS || base.top < block) {
      const top = Math.max(block, Number(await client.getBlockNumber({ cacheTime: 0 })) - BEHIND);
      // Only what came since the last time is searched. After a long sleep, only what this block needs.
      if (base && block <= base.top + SPAN) base = top > base.top ? { ...base, top, moves: [...base.moves, ...(await movesIn(base.top + 1, top))], at: clock() } : { ...base, at: clock() };
      else base = { top, from: block + 1, moves: await movesIn(block + 1, top), at: clock() };
    }
    if (block + 1 < base.from) base = { ...base, moves: [...(await movesIn(block + 1, base.from - 1)), ...base.moves], from: block + 1 };
    return base;
  }

  async function balancesNow(wallets: Hex[], top: number) {
    if (held && held.top === top && held.wallets === wallets) return held.values;
    const values: bigint[] = [];
    for (let i = 0; i < wallets.length; i += AT_ONCE) {
      const contracts = wallets.slice(i, i + AT_ONCE).map((w) => ({ ...token, functionName: "balanceOf", args: [w] }) as const);
      values.push(...(await client.multicall({ contracts, allowFailure: false, blockNumber: BigInt(top), multicallAddress: MULTICALL, batchSize: 0 })));
    }
    held = { wallets, top, values };
    return values;
  }

  return {
    latest: async () => {
      const b = await client.getBlock();
      return { block: Number(b.number), unix: Number(b.timestamp) };
    },
    unixOf: async (block) => {
      const seen = times.get(block);
      if (seen !== undefined) return seen;
      const t = Number((await client.getBlock({ blockNumber: BigInt(block) })).timestamp);
      times.set(block, t);
      return t;
    },
    supply: (block) =>
      alone(async () => {
        const { top, moves } = await reach(block);
        let supply = await client.readContract({ ...token, functionName: "totalSupply", blockNumber: BigInt(top) });
        for (const m of moves) {
          if (m.block <= block) continue;
          if (m.from === zeroAddress) supply -= m.value;
          if (m.to === zeroAddress) supply += m.value;
        }
        return supply;
      }),
    balances: (wallets, block) =>
      alone(async () => {
        const { top, moves } = await reach(block);
        const now = await balancesNow(wallets, top);
        const since = new Map<Hex, bigint>();
        for (const m of moves) {
          if (m.block <= block) continue;
          since.set(m.from, (since.get(m.from) ?? 0n) + m.value);
          since.set(m.to, (since.get(m.to) ?? 0n) - m.value);
        }
        return wallets.map((w, i) => {
          // Tokens are made from and burned to the zero address, which holds none itself.
          const then = w === zeroAddress ? 0n : now[i] + (since.get(w.toLowerCase() as Hex) ?? 0n);
          if (then < 0n) throw new Error("the node left transfers out");
          return then;
        });
      }),
    /** Which of these are contracts. A wallet with a delegate (EIP-7702, as Robinhood's own app makes them) is still a wallet. */
    contracts: async (wallets) => {
      const out: boolean[] = [];
      for (let i = 0; i < wallets.length; i += 10) {
        const codes = await Promise.all(wallets.slice(i, i + 10).map((address) => client.getCode({ address })));
        out.push(...codes.map((c) => !!c && c !== "0x" && !c.toLowerCase().startsWith("0xef0100")));
      }
      return out;
    },
  };
}
