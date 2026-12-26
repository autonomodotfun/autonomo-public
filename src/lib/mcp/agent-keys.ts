import "server-only";
import { eq, sql } from "drizzle-orm";
import { createPublicClient, defineChain, http, parseAbiItem, type Hex } from "viem";
import { getDb, schema } from "@/db";
import { TOKEN } from "@/lib/constants";
import { ALLOWANCE_ABI, FIRST_VERSION_ABI, allowanceEnv, hasPayeeRule } from "./allowance-rules";
import type { KeyRow, KeysAnswer } from "./agent-keys-answer";

// What the agent keys page and /connect ask about the allowance contract: a wallet's open keys and the listed payees
// (/api/agent-keys). The contract has no list of either, only events. A browser that looks for them has to search every
// block since the deployment, which took the public node 10 seconds after three weeks and grows by the day. So this
// keeps what it found, with the last block it read, and each request only reads the blocks since.
//
// Kept in desk_state under one name per contract. The allowance watch's cron moves it on every 10 minutes, so there is
// never much left to read. The last minute of blocks is read again each time and never kept: a node that is a little
// behind can answer "nothing" for blocks it doesn't have yet, and what is kept is never looked at again.

const { deskState } = schema;

const OPENED = parseAbiItem("event Opened(bytes32 indexed id, address indexed owner, bytes32 keyHash, address token, uint128 totalCap, uint128 perCallCap, uint128 dailyCap, uint64 expiry)");
const PAYEE_SET = parseAbiItem("event PayeeSet(address indexed recipient, uint64 payableFrom)");

/** Read and kept this many blocks at a time (about 1.3 days), so a first read that is cut off goes on from there. */
const STEP = 1_000_000n;
/** About a minute of blocks (~8.7 a second), read again each time. */
const UNSETTLED = 600n;
/** The place is written once it can move on by this much: about 6 minutes. */
const KEEP_EVERY = 3_000n;
/** Requests this close together share one read of the chain. */
const SHARED_MS = 2_000;
/** A wallet's newest keys, at most this many. */
const MOST_KEYS = 100;

/** What was found up to `block`: every key opened (owner, id, hash of its secret) and the payees listed (address, payable from). */
type Found = { block: bigint; opened: [string, Hex, Hex][]; payees: [Hex, string][] };
type Now = Found & { time: bigint };

const robinhood = defineChain({
  id: TOKEN.chainId,
  name: TOKEN.chainName,
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [TOKEN.rpcUrl] } },
});
const client = () => createPublicClient({ chain: robinhood, transport: http(process.env.ROBINHOOD_RPC_URL?.trim() || TOKEN.rpcUrl, { timeout: 8_000, retryCount: 1 }) });
type Client = ReturnType<typeof client>;

const placeName = (contract: string) => `mcp_allowance_found:${contract.toLowerCase()}`;

function parseFound(value: string | undefined): Found | null {
  if (!value) return null;
  try {
    const v = JSON.parse(value) as { block: string; opened: Found["opened"]; payees: Found["payees"] };
    return Array.isArray(v.opened) && Array.isArray(v.payees) ? { ...v, block: BigInt(v.block) } : null;
  } catch {
    return null;
  }
}

/** One kind of event in a range. A paid node can refuse a long range that a shorter one answers, so it is split then. */
async function inRange<T>(from: bigint, to: bigint, get: (from: bigint, to: bigint) => Promise<T[]>): Promise<T[]> {
  try {
    return await get(from, to);
  } catch (e) {
    const said = `${(e as { details?: string }).details ?? (e as Error).message}`;
    // Being rate limited isn't a range problem: splitting would only send more requests.
    if ((e as { status?: number }).status === 429 || /too many requests|rate.?limit/i.test(said)) throw e;
    if (to - from < 500n || !/exceed|limit|too many|spans|allowed|range/i.test(said)) throw e;
    const mid = from + (to - from) / 2n;
    return [...(await inRange(from, mid, get)), ...(await inRange(mid + 1n, to, get))];
  }
}

/** `found`, with what happened after it up to `to`. */
async function readOn(c: Client, contract: Hex, found: Found, to: bigint): Promise<Found> {
  const from = found.block + 1n;
  if (from > to) return found;
  const [opened, set] = await Promise.all([
    inRange(from, to, (a, b) => c.getLogs({ address: contract, event: OPENED, fromBlock: a, toBlock: b, strict: true })),
    inRange(from, to, (a, b) => c.getLogs({ address: contract, event: PAYEE_SET, fromBlock: a, toBlock: b, strict: true })),
  ]);
  // In the order they happened: a payee's latest event counts, and one that is payable from 0 took it off the list.
  const payees = new Map(found.payees.map(([address, since]) => [address.toLowerCase(), [address, since] as [Hex, string]]));
  for (const l of set.sort((a, b) => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1))) {
    const { recipient, payableFrom } = l.args;
    if (payableFrom === 0n) payees.delete(recipient.toLowerCase());
    else payees.set(recipient.toLowerCase(), [recipient, String(payableFrom)]);
  }
  return {
    block: to,
    opened: [...found.opened, ...opened.map((l): [string, Hex, Hex] => [l.args.owner.toLowerCase(), l.args.id, l.args.keyHash])],
    payees: [...payees.values()],
  };
}

/** What this server instance has kept, per contract: saves asking the database each time. */
const kept = new Map<string, Found>();

/** Everything up to the chain's latest block. What is older than a minute is kept for the next time. */
async function readNow(c: Client, contract: Hex, after: bigint): Promise<Now> {
  const name = placeName(contract);
  const db = await getDb();
  let found = kept.get(name) ?? null;
  if (!found) {
    const [row] = await db.select({ value: deskState.value }).from(deskState).where(eq(deskState.name, name)).limit(1);
    const start = BigInt(process.env.AGENT_ALLOWANCE_START_BLOCK?.trim() || "0");
    found = parseFound(row?.value) ?? { block: start > 0n ? start - 1n : -1n, opened: [], payees: [] };
  }
  let latest = await c.getBlock({ blockTag: "latest" });
  // The page just saw a transaction land in `after`: this node may be a moment behind the one it asked.
  for (let i = 0; i < 4 && latest.number < after && after - latest.number < 1_000n; i++) {
    await new Promise((r) => setTimeout(r, 400));
    latest = await c.getBlock({ blockTag: "latest" });
  }
  const settled = latest.number - UNSETTLED;
  while (settled - found.block >= KEEP_EVERY) {
    found = await readOn(c, contract, found, settled - found.block > STEP ? found.block + STEP : settled);
    const value = JSON.stringify({ ...found, block: String(found.block) });
    // Two at once can write over each other. Either is right up to its own block, and the next one reads on from there.
    await db.insert(deskState).values({ name, value }).onConflictDoUpdate({ target: deskState.name, set: { value, updatedAt: sql`now()` } });
    kept.set(name, found);
  }
  kept.set(name, found);
  return { ...(await readOn(c, contract, found, latest.number)), time: latest.timestamp };
}

let shared: { name: string; at: number; now: Promise<Now> } | null = null;

/** readNow, shared by the requests of the same moment, unless one needs a newer block than that read has. */
async function current(c: Client, contract: Hex, after: bigint): Promise<Now> {
  const name = placeName(contract);
  if (shared && shared.name === name && Date.now() - shared.at < SHARED_MS) {
    const now = await shared.now.catch(() => null);
    // A made-up block far ahead isn't waited for, or it would make every request read the chain again.
    if (now && (now.block >= after || after - now.block > 1_000n)) return now;
  }
  const mine = { name, at: Date.now(), now: readNow(c, contract, after) };
  shared = mine;
  mine.now.catch(() => shared === mine && (shared = null));
  return mine.now;
}

/** Moves the kept place on, so a visitor's request has little to read. For the cron. */
export async function keepFound(): Promise<string | null> {
  const { contract } = allowanceEnv();
  if (!contract) return null;
  return String((await readNow(client(), contract, 0n)).block);
}

/**
 * The listed payees and, with `owner`, that wallet's open keys as the contract has them now. `after`: a block the
 * answer must include, such as the one the page's own transaction landed in.
 */
export async function agentKeys(owner: Hex | null, after = 0n): Promise<KeysAnswer | null> {
  const { on, contract } = allowanceEnv();
  if (!on || !contract) return null;
  const c = client();
  const now = await current(c, contract, after);
  const theirs = owner ? now.opened.filter(([o]) => o === owner.toLowerCase()).slice(-MOST_KEYS) : [];
  // The first version's allowance is one field shorter (no payeesAsOf), so it is read in its own shape.
  const rule = hasPayeeRule(contract);
  const keys = await Promise.all(
    theirs.map(async ([, id, keyHash]): Promise<KeyRow | null> => {
      const a = rule
        ? await c.readContract({ address: contract, abi: ALLOWANCE_ABI, functionName: "allowanceOf", args: [id] })
        : { ...(await c.readContract({ address: contract, abi: FIRST_VERSION_ABI, functionName: "allowanceOf", args: [id] })), payeesAsOf: null };
      if (a.closed || a.expiry <= now.time) return null;
      return {
        id,
        keyHash,
        token: a.token,
        expiry: String(a.expiry),
        totalCap: String(a.totalCap),
        spent: String(a.spent),
        perCallCap: String(a.perCallCap),
        dailyCap: String(a.dailyCap),
        day: String(a.day),
        daySpent: String(a.daySpent),
        payeesAsOf: a.payeesAsOf === null ? null : String(a.payeesAsOf),
      };
    }),
  );
  return {
    contract,
    block: String(now.block),
    time: String(now.time),
    payees: now.payees.map(([address, from]) => ({ address, from })),
    keys: owner ? keys.filter((k) => k !== null) : null,
  };
}

/** For the tests: a new server instance. */
export function forgetKept() {
  kept.clear();
  shared = null;
}
