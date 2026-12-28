import "server-only";
import { sql } from "drizzle-orm";
import { unstable_cache } from "next/cache";
import { erc20Abi, formatUnits, pad, toHex, type Hex } from "viem";
import { getDb, schema } from "@/db";
import { TOKEN } from "@/lib/constants";
import { blockAt, client, dayPriceUsd } from "@/lib/payments/pool-price";
import { averageBalance, dayName, dayOf, dayStart, holderMinUsd, holderVerdict, partnerPasses, type BalanceChange } from "@/lib/payments/holder-rules";

// Reads what the holder price needs from Robinhood Chain: a wallet's average Autonomo-token balance over the previous
// full UTC day, worked back from its balance now and its token transfers since that day began. The rules are in
// holder-rules.ts. The answer for a wallet and a day can't change once the day is over, so it is kept in the shared
// data cache for two days and worked out at most once per wallet per day.
//
// A wallet that can't be read (the chain is slow, it moved tokens more than MAX_CHANGES times, the token price isn't
// known) gets no holder price: it pays the list price, and is never refused for it.
//
// A Partner Pass (holder-rules.ts) is read the same way from the partner's token, at the same time, and cached the same
// way. A pass that can't be read is left out: the wallet can still qualify by its Autonomo-token.
//
// Env: HOLDER_PRICE_USD   the dollar value to hold on average (default 20; 0 turns the holder price off).

const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const DAY_S = 86_400;
/** More token moves than this since the day began, and the average isn't worked out: no holder price. */
const MAX_CHANGES = 5_000;
/** Fresh reads one server may start in a minute, so random addresses in a header can't run up the RPC bill. Each wallet
 * takes one read per token: the Autonomo-token and each Partner Pass. */
const FRESH_PER_MINUTE = 120;
/** Fresh reads all servers together may start in an hour. A flood adds servers, each with its own count above, so this is
 * what holds the bill. Past it a wallet not read yet today pays the list price until the next hour; one already read
 * keeps its answer for the day. Counted in router_hits, whose rows go after an hour. */
const FRESH_PER_HOUR = 3_000;
/** How long a paid call waits for a fresh read before going ahead at the list price. */
export const HOLDER_WAIT_MS = 4_000;

type Log = { blockNumber: Hex; data: Hex; topics: Hex[] };

async function logsBetween(token: Hex, topics: (Hex | null)[], from: bigint, to: bigint, seen = { n: 0 }): Promise<Log[]> {
  try {
    const logs = (await client.request({
      method: "eth_getLogs",
      params: [{ address: token, topics, fromBlock: toHex(from), toBlock: toHex(to) }],
    })) as unknown as Log[];
    seen.n += logs.length;
    if (seen.n > MAX_CHANGES) throw new Error("too many token moves to average");
    return logs;
  } catch (e) {
    const message = `${(e as { details?: string }).details ?? (e as Error).message}`;
    if ((e as { status?: number }).status === 429 || /too many requests|rate.?limit|too many token moves/i.test(message)) throw e;
    if (to - from < 500n || !/exceed|limit|too many|spans|allowed/i.test(message)) throw e;
    const mid = from + (to - from) / 2n;
    return [...(await logsBetween(token, topics, from, mid, seen)), ...(await logsBetween(token, topics, mid + 1n, to, seen))];
  }
}

// The blocks a day starts and ends at, the same for every wallet: kept per server.
const dayBlocks = new Map<number, Promise<{ from: bigint; to: bigint }>>();
function blocksOf(day: number) {
  let hit = dayBlocks.get(day);
  if (!hit) {
    hit = Promise.all([blockAt(dayStart(day)), blockAt(dayStart(day + 1))]).then(([from, to]) => ({ from, to }));
    hit.catch(() => dayBlocks.delete(day));
    if (dayBlocks.size > 10) dayBlocks.clear();
    dayBlocks.set(day, hit);
  }
  return hit;
}

let freshMinute = 0;
let freshCount = 0;

type Token = { address: Hex; decimals: number };
const OWN: Token = { address: TOKEN.address as Hex, decimals: TOKEN.decimals };

/** Counts one fresh read for all servers together; true once the hour has had too many. A counter that can't be reached
 * doesn't stop anyone: the limit per server still holds. */
async function pastHourly(now = Date.now()) {
  const { routerHits } = schema;
  const hour = new Date(Math.floor(now / 3_600_000) * 3_600_000);
  try {
    const db = await getDb();
    const [row] = await db
      .insert(routerHits)
      .values({ key: "holder:fresh", minute: hour, n: 1 })
      .onConflictDoUpdate({ target: [routerHits.key, routerHits.minute], set: { n: sql`${routerHits.n} + 1` } })
      .returning({ n: routerHits.n });
    return row.n > FRESH_PER_HOUR;
  } catch (e) {
    console.error("holder read count failed", e instanceof Error ? e.name : e);
    return false;
  }
}

/** What a wallet held of a token on average over a day that is over, in whole tokens (a decimal string), and whether it
 * has code. */
async function measureDay(token: Token, wallet: string, day: number) {
  const minute = Math.floor(Date.now() / 60_000);
  if (minute !== freshMinute) [freshMinute, freshCount] = [minute, 0];
  if (++freshCount > FRESH_PER_MINUTE) throw new Error("too many fresh holder reads this minute");
  if (await pastHourly()) throw new Error("too many fresh holder reads this hour");

  const latest = await client.getBlock();
  // A node a little behind may not have the whole day yet; its answer would be cached for good.
  if (Number(latest.timestamp) < dayStart(day + 1) + 30) throw new Error("the day isn't over on this node yet");
  const { from, to } = await blocksOf(day);
  const owner = pad(wallet as Hex);
  const [balance, out, into, code] = await Promise.all([
    client.readContract({ address: token.address, abi: erc20Abi, functionName: "balanceOf", args: [wallet as Hex], blockNumber: latest.number }),
    logsBetween(token.address, [TRANSFER, owner], from, latest.number),
    logsBetween(token.address, [TRANSFER, null, owner], from, latest.number),
    client.getCode({ address: wallet as Hex, blockNumber: latest.number }),
  ]);
  const changes: BalanceChange[] = [
    ...out.map((l) => ({ block: BigInt(l.blockNumber), delta: -BigInt(l.data) })),
    ...into.map((l) => ({ block: BigInt(l.blockNumber), delta: BigInt(l.data) })),
  ];
  const average = averageBalance(balance, changes, from, to, latest.number);
  const c = (code ?? "0x").toLowerCase();
  return {
    averageTokens: formatUnits(average, token.decimals),
    // A plain wallet, or one with an EIP-7702 delegation: the same key holds it on Base. Anything else is a contract.
    plainWallet: c === "0x" || c.startsWith("0xef0100"),
    moves: changes.length,
  };
}

const cachedDay = unstable_cache((wallet: string, day: number) => measureDay(OWN, wallet, day), ["holder-day-v1"], { revalidate: 2 * DAY_S });
const cachedPartnerDay = unstable_cache(
  (address: string, decimals: number, wallet: string, day: number) => measureDay({ address: address as Hex, decimals }, wallet, day),
  ["partner-day-v1"],
  { revalidate: 2 * DAY_S },
);

/** Where a wallet stands on one Partner Pass. */
export type PartnerStanding = { symbol: string; partner: string; averageTokens: number; minTokens: number; qualifies: boolean };

export type HolderStatus = {
  wallet: string;
  /** The day measured, "2026-12-04". */
  day: string;
  /** The day the answer holds for: the day after. */
  validOn: string;
  averageTokens: number;
  averageUsd: number;
  minUsd: number;
  minTokens: number;
  /** The token price it was valued at: the measured day's average, the one API prices follow today. */
  tokenUsd: number;
  /** It gets the holder price today: by its Autonomo-token, or by a Partner Pass. */
  qualifies: boolean;
  /** What it qualifies by: "autonomo", a pass's symbol ("PAPA"), or null when it doesn't. */
  via: string | null;
  /** Its standing on each Partner Pass that could be read. */
  partners: PartnerStanding[];
  /** Not a contract: the holder price also applies to its payments in USDC on Base. */
  plainWallet: boolean;
};

/** Whether a wallet gets the holder price today, and why. Null when it can't be worked out right now. */
export async function holderStatus(wallet: string, now = Date.now()): Promise<HolderStatus | null> {
  const minUsd = holderMinUsd();
  if (!(minUsd > 0) || !/^0x[0-9a-fA-F]{40}$/.test(wallet)) return null;
  const today = dayOf(now / 1000);
  const w = wallet.toLowerCase();
  // Read at the same time as the Autonomo-token, so a pass adds no wait. A pass that fails is only left out.
  const passReads = partnerPasses().map((p) =>
    cachedPartnerDay(p.address.toLowerCase(), p.decimals, w, today - 1).then(
      (m): PartnerStanding => {
        const averageTokens = Number(m.averageTokens);
        return { symbol: p.symbol, partner: p.partner, averageTokens, minTokens: p.minTokens, qualifies: averageTokens >= p.minTokens };
      },
      (e) => {
        console.error(`${p.symbol} holder check failed`, e instanceof Error ? e.message : e);
        return null;
      },
    ),
  );
  try {
    const [measured, tokenUsd] = await Promise.all([cachedDay(w, today - 1), dayPriceUsd(now)]);
    const averageTokens = Number(measured.averageTokens);
    const verdict = holderVerdict(averageTokens, tokenUsd, minUsd);
    const partners = (await Promise.all(passReads)).filter((p): p is PartnerStanding => p !== null);
    const pass = partners.find((p) => p.qualifies);
    return {
      wallet: wallet.toLowerCase(),
      day: dayName(today - 1),
      validOn: dayName(today),
      averageTokens,
      averageUsd: verdict.averageUsd,
      minUsd,
      minTokens: verdict.minTokens,
      tokenUsd,
      qualifies: verdict.qualifies || !!pass,
      via: verdict.qualifies ? "autonomo" : (pass?.symbol ?? null),
      partners,
      plainWallet: measured.plainWallet,
    };
  } catch (e) {
    console.error("holder check failed", e instanceof Error ? e.message : e);
    return null;
  }
}

/** holderStatus, or null when it takes longer than `ms`. The read goes on, so the next call finds it cached. */
export function holderStatusWithin(wallet: string, ms = HOLDER_WAIT_MS) {
  return Promise.race([holderStatus(wallet), new Promise<null>((r) => setTimeout(() => r(null), ms))]);
}
